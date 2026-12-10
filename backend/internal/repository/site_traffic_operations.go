package repository

import (
	"time"

	"gorm.io/gorm"
)

type SiteTrafficVisitorMixCounts struct {
	Visitors              int64
	FirstObservedVisitors int64
	ReturningVisitors     int64
}

type SiteTrafficEndpointPageCounts struct {
	Page   string
	Visits int64
}

type SiteTrafficEndpointSideCounts struct {
	UndeterminedVisits int64
	Pages              []SiteTrafficEndpointPageCounts
}

type SiteTrafficEndpointCounts struct {
	Visits int64
	First  SiteTrafficEndpointSideCounts
	Last   SiteTrafficEndpointSideCounts
}

type SiteTrafficPathPairCounts struct {
	From   string
	To     string
	Visits int64
}

type SiteTrafficPathCounts struct {
	Visits          int64
	AmbiguousVisits int64
	Rows            []SiteTrafficPathPairCounts
}

type SiteTrafficOperationsAggregates struct {
	VisitorMix SiteTrafficVisitorMixCounts
	Endpoints  SiteTrafficEndpointCounts
	Paths      SiteTrafficPathCounts
}

type siteTrafficEndpointRow struct {
	Visits         int64
	Endpoint       string
	Page           string
	EndpointVisits int64
}

type siteTrafficPathRow struct {
	Visits          int64
	AmbiguousVisits int64
	FromPage        string
	ToPage          string
	PairVisits      int64
}

// 独立聚合只回传计数，NewDB 保留取消上下文。
func (r *Repository) siteTrafficOperations(from, to, retentionStart time.Time) (SiteTrafficOperationsAggregates, error) {
	result := SiteTrafficOperationsAggregates{
		Endpoints: SiteTrafficEndpointCounts{
			First: SiteTrafficEndpointSideCounts{Pages: make([]SiteTrafficEndpointPageCounts, 0, 13)},
			Last:  SiteTrafficEndpointSideCounts{Pages: make([]SiteTrafficEndpointPageCounts, 0, 13)},
		},
		Paths: SiteTrafficPathCounts{Rows: make([]SiteTrafficPathPairCounts, 0, 10)},
	}
	fresh := func() *gorm.DB { return r.db.Session(&gorm.Session{NewDB: true}) }
	// firstObserved仅表示保留窗内未观察到前置PV，不是个人真实首访或统计启用时间。
	if err := fresh().Raw(`WITH current_visitors AS (
		SELECT DISTINCT visitor_hash FROM site_traffic_events WHERE `+siteTrafficCurrentPagesSQL+`
			AND type = ? AND received_at_epoch >= ? AND received_at_epoch < ?
	), prior_visitors AS (
		SELECT DISTINCT visitor_hash FROM site_traffic_events WHERE `+siteTrafficCurrentPagesSQL+`
			AND type = ? AND received_at_epoch >= ? AND received_at_epoch < ?
	)
	SELECT COUNT(*) AS visitors,
		COUNT(CASE WHEN p.visitor_hash IS NULL THEN 1 END) AS first_observed_visitors,
		COUNT(p.visitor_hash) AS returning_visitors
	FROM current_visitors c LEFT JOIN prior_visitors p ON p.visitor_hash = c.visitor_hash`,
		"page_view", from.Unix(), to.Unix(), "page_view", retentionStart.Unix(), from.Unix()).
		Scan(&result.VisitorMix).Error; err != nil {
		return SiteTrafficOperationsAggregates{}, err
	}

	var endpoints []siteTrafficEndpointRow
	// 同一收到秒多页时不以随机事件ID判先后；同秒同页重复PV仍可确定端点。
	if err := fresh().Raw(`WITH pv AS (
		SELECT session_hash, received_at_epoch, page FROM site_traffic_events WHERE `+siteTrafficCurrentPagesSQL+`
			AND type = ? AND received_at_epoch >= ? AND received_at_epoch < ?
	), bounds AS (
		SELECT session_hash, MIN(received_at_epoch) AS first_epoch, MAX(received_at_epoch) AS last_epoch
		FROM pv GROUP BY session_hash
	), endpoint_buckets AS (
		SELECT 'first' AS endpoint, b.session_hash, MIN(p.page) AS page, COUNT(DISTINCT p.page) AS page_count
		FROM bounds b JOIN pv p ON p.session_hash = b.session_hash AND p.received_at_epoch = b.first_epoch
		GROUP BY b.session_hash
		UNION ALL
		SELECT 'last' AS endpoint, b.session_hash, MIN(p.page) AS page, COUNT(DISTINCT p.page) AS page_count
		FROM bounds b JOIN pv p ON p.session_hash = b.session_hash AND p.received_at_epoch = b.last_epoch
		GROUP BY b.session_hash
	), endpoint_counts AS (
		SELECT endpoint, CASE WHEN page_count = 1 THEN page ELSE '' END AS page, COUNT(*) AS endpoint_visits
		FROM endpoint_buckets GROUP BY endpoint, CASE WHEN page_count = 1 THEN page ELSE '' END
	), totals AS (
		SELECT COUNT(*) AS visits FROM bounds
	)
	SELECT t.visits, COALESCE(c.endpoint, '') AS endpoint, COALESCE(c.page, '') AS page,
		COALESCE(c.endpoint_visits, 0) AS endpoint_visits
	FROM totals t LEFT JOIN endpoint_counts c ON 1 = 1
	ORDER BY c.endpoint ASC, c.endpoint_visits DESC, c.page ASC`, "page_view", from.Unix(), to.Unix()).
		Scan(&endpoints).Error; err != nil {
		return SiteTrafficOperationsAggregates{}, err
	}
	for _, row := range endpoints {
		result.Endpoints.Visits = row.Visits
		var side *SiteTrafficEndpointSideCounts
		switch row.Endpoint {
		case "first":
			side = &result.Endpoints.First
		case "last":
			side = &result.Endpoints.Last
		default:
			continue
		}
		if row.Page == "" {
			side.UndeterminedVisits = row.EndpointVisits
		} else {
			side.Pages = append(side.Pages, SiteTrafficEndpointPageCounts{Page: row.Page, Visits: row.EndpointVisits})
		}
	}

	var paths []siteTrafficPathRow
	// LEAD作用于完整秒桶序列，不能先删除歧义桶后拼接；这里只是接收投影关联，不是真实直接跳转。
	if err := fresh().Raw(`WITH buckets AS (
		SELECT session_hash, received_at_epoch, MIN(page) AS page, COUNT(DISTINCT page) AS page_count
		FROM site_traffic_events WHERE `+siteTrafficCurrentPagesSQL+`
			AND type = ? AND received_at_epoch >= ? AND received_at_epoch < ?
		GROUP BY session_hash, received_at_epoch
	), sequenced AS (
		SELECT session_hash, page, page_count,
			LEAD(page) OVER (PARTITION BY session_hash ORDER BY received_at_epoch) AS next_page,
			LEAD(page_count) OVER (PARTITION BY session_hash ORDER BY received_at_epoch) AS next_page_count
		FROM buckets
	), pairs AS (
		SELECT DISTINCT session_hash, page AS from_page, next_page AS to_page FROM sequenced
		WHERE page_count = 1 AND next_page_count = 1 AND page <> next_page
	), top_pairs AS (
		SELECT from_page, to_page, COUNT(*) AS pair_visits FROM pairs GROUP BY from_page, to_page
		ORDER BY pair_visits DESC, from_page ASC, to_page ASC LIMIT 10
	), totals AS (
		SELECT COUNT(DISTINCT session_hash) AS visits,
			COUNT(DISTINCT CASE WHEN page_count > 1 THEN session_hash END) AS ambiguous_visits FROM buckets
	)
	SELECT t.visits, t.ambiguous_visits, COALESCE(p.from_page, '') AS from_page,
		COALESCE(p.to_page, '') AS to_page, COALESCE(p.pair_visits, 0) AS pair_visits
	FROM totals t LEFT JOIN top_pairs p ON 1 = 1
	ORDER BY p.pair_visits DESC, p.from_page ASC, p.to_page ASC`, "page_view", from.Unix(), to.Unix()).
		Scan(&paths).Error; err != nil {
		return SiteTrafficOperationsAggregates{}, err
	}
	for _, row := range paths {
		result.Paths.Visits, result.Paths.AmbiguousVisits = row.Visits, row.AmbiguousVisits
		if row.FromPage != "" {
			result.Paths.Rows = append(result.Paths.Rows, SiteTrafficPathPairCounts{From: row.FromPage, To: row.ToPage, Visits: row.PairVisits})
		}
	}

	return result, nil
}
