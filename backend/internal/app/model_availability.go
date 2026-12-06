package app

import (
	"time"

	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

const (
	publicModelAvailabilityMinimumSamples = 10
	publicModelDurationMinimumSamples     = 3
	maxPlausibleGenerationDuration        = 2 * time.Hour
)

type publicModelTaskSeenKey struct {
	model  publicModelAvailabilityKey
	taskID string
}

type publicModelAvailabilityKey struct {
	channelID string
	modelKey  string
}

type publicModelAvailabilityAccumulator struct {
	total   int
	success int
	latest  time.Time
}

// publicModelAvailability builds a deliberately small public read model. The
// current binary Available field remains owned by the catalog/route-health
// logic; these values describe only recorded user-facing create outcomes.
func (s *Service) publicModelAvailability(channels []PublicChannelCatalog, now time.Time) (map[publicModelAvailabilityKey]*PublicModelAvailability, error) {
	if now.IsZero() {
		now = time.Now().UTC()
	}
	now = now.UTC()
	dayStart := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
	trendFrom := dayStart.AddDate(0, 0, -6)
	channelIDs := make([]string, 0, len(channels))
	known := make(map[publicModelAvailabilityKey]struct{})
	for _, channel := range channels {
		if channel.ID == "" {
			continue
		}
		channelIDs = append(channelIDs, channel.ID)
		for _, item := range channel.Models {
			known[publicModelAvailabilityKey{channelID: channel.ID, modelKey: item.ModelKey}] = struct{}{}
		}
	}
	result := make(map[publicModelAvailabilityKey]*PublicModelAvailability, len(known))
	if len(channelIDs) == 0 || len(known) == 0 {
		return result, nil
	}

	// 30 秒 TTL 缓存，避免每次模型目录请求都全量扫描 api_call_logs。
	s.modelAvailabilityMu.RLock()
	if s.modelAvailabilityCache != nil && time.Since(s.modelAvailabilityAt) < 30*time.Second {
		cached := make(map[publicModelAvailabilityKey]*PublicModelAvailability, len(s.modelAvailabilityCache))
		for k, v := range s.modelAvailabilityCache {
			cached[k] = v
		}
		s.modelAvailabilityMu.RUnlock()
		return cached, nil
	}
	s.modelAvailabilityMu.RUnlock()

	from := trendFrom
	logs, err := s.repo.PublicModelAvailabilityLogs(repository.PublicModelAvailabilityFilter{From: from, To: now, ChannelIDs: channelIDs})
	if err != nil {
		return nil, err
	}
	completedTasks, err := s.repo.PublicCompletedTaskTimings(from.Add(-2*time.Hour), now)
	if err != nil {
		return nil, err
	}
	taskDurationByID := make(map[string]int64, len(completedTasks))
	for _, task := range completedTasks {
		if task.CompletedAt == nil {
			continue
		}
		start := task.CreatedAt
		if task.StartedAt != nil && !task.StartedAt.IsZero() {
			start = *task.StartedAt
		}
		duration := task.CompletedAt.Sub(start)
		if duration > 0 && duration <= maxPlausibleGenerationDuration {
			taskDurationByID[task.ID] = duration.Milliseconds()
		}
	}

	// 从趋势数据逆序遍历导出最近结果，避免第二次全表扫描。
	recentMap := make(map[publicModelAvailabilityKey][]bool)
	for i := len(logs) - 1; i >= 0; i-- {
		log := logs[i]
		key := publicModelAvailabilityKey{channelID: log.ChannelID, modelKey: log.Model}
		if _, ok := known[key]; !ok {
			continue
		}
		if len(recentMap[key]) < 10 {
			recentMap[key] = append(recentMap[key], log.Status == model.ApiCallStatusSucceeded)
		}
	}

	last24 := make(map[publicModelAvailabilityKey]*publicModelAvailabilityAccumulator)
	durations24h := make(map[publicModelAvailabilityKey][]int64)
	durations7d := make(map[publicModelAvailabilityKey][]int64)
	seenTasks := make(map[publicModelTaskSeenKey]struct{})
	trend := make([]map[publicModelAvailabilityKey]*publicModelAvailabilityAccumulator, 7)
	for index := range trend {
		trend[index] = make(map[publicModelAvailabilityKey]*publicModelAvailabilityAccumulator)
	}
	dayAgo := now.Add(-24 * time.Hour)
	for _, log := range logs {
		key := publicModelAvailabilityKey{channelID: log.ChannelID, modelKey: log.Model}
		if _, ok := known[key]; !ok {
			continue
		}
		in24h := !log.CreatedAt.Before(dayAgo)
		if in24h {
			addAvailabilityLog(last24, key, log)
		}
		segment := int(log.CreatedAt.Sub(from) / (24 * time.Hour))
		if segment >= 0 && segment < len(trend) {
			addAvailabilityLog(trend[segment], key, log)
		}
		if log.Status != model.ApiCallStatusSucceeded {
			continue
		}
		var durationMs int64
		if log.TaskID != "" {
			seenKey := publicModelTaskSeenKey{model: key, taskID: log.TaskID}
			if _, exists := seenTasks[seenKey]; exists {
				continue
			}
			durationMs = taskDurationByID[log.TaskID]
			if durationMs > 0 {
				seenTasks[seenKey] = struct{}{}
			}
		} else if log.DurationMs > 0 && log.DurationMs <= maxPlausibleGenerationDuration.Milliseconds() {
			durationMs = log.DurationMs
		}
		if durationMs > 0 {
			durations7d[key] = append(durations7d[key], durationMs)
			if in24h {
				durations24h[key] = append(durations24h[key], durationMs)
			}
		}
	}

	for key := range known {
		primary := last24[key]
		results := make([]bool, len(recentMap[key]))
		copy(results, recentMap[key])
		// 将倒序取出的切片反转，使得从左到右表示时间演进（最右侧为最新一次调用）
		for i, j := 0, len(results)-1; i < j; i, j = i+1, j-1 {
			results[i], results[j] = results[j], results[i]
		}
		item := &PublicModelAvailability{
			EstimatedDurationMs: estimatedModelDurationMs(durations24h[key], durations7d[key]),
			Trend7d:             make([]PublicModelAvailabilityDay, 0, 7),
			RecentResults:       results,
			DataState:           publicAvailabilityState(sampleCount(primary), publicModelAvailabilityMinimumSamples),
			ComputedAt:          now,
		}
		if primary != nil {
			item.SampleCount = primary.total
			if primary.total >= publicModelAvailabilityMinimumSamples {
				item.Rate24h = publicAvailabilityRate(primary)
			}
			if !primary.latest.IsZero() {
				latest := primary.latest.UTC()
				item.DataThrough = &latest
			}
		}
		for index := range trend {
			bucket := trend[index][key]
			bucketStart := from.Add(time.Duration(index) * 24 * time.Hour)
			day := PublicModelAvailabilityDay{
				Day:         bucketStart.UTC().Format("2006-01-02"),
				SampleCount: sampleCount(bucket),
				DataState:   publicAvailabilityState(sampleCount(bucket), publicModelAvailabilityMinimumSamples),
			}
			if bucket != nil {
				if bucket.total >= publicModelAvailabilityMinimumSamples {
					day.Rate = publicAvailabilityRate(bucket)
				}
				if item.DataThrough == nil || bucket.latest.After(*item.DataThrough) {
					latest := bucket.latest.UTC()
					item.DataThrough = &latest
				}
			}
			item.Trend7d = append(item.Trend7d, day)
		}
		result[key] = item
	}
	s.modelAvailabilityMu.Lock()
	s.modelAvailabilityCache = result
	s.modelAvailabilityAt = time.Now()
	s.modelAvailabilityMu.Unlock()
	return result, nil
}

func addAvailabilityLog(target map[publicModelAvailabilityKey]*publicModelAvailabilityAccumulator, key publicModelAvailabilityKey, log model.ApiCallLog) {
	item := target[key]
	if item == nil {
		item = &publicModelAvailabilityAccumulator{}
		target[key] = item
	}
	item.total++
	if log.Status == model.ApiCallStatusSucceeded {
		item.success++
	}
	if log.CreatedAt.After(item.latest) {
		item.latest = log.CreatedAt
	}
}

func sampleCount(item *publicModelAvailabilityAccumulator) int {
	if item == nil {
		return 0
	}
	return item.total
}

func publicAvailabilityRate(item *publicModelAvailabilityAccumulator) *float64 {
	if item == nil || item.total == 0 {
		return nil
	}
	rate := float64(item.success) / float64(item.total)
	return &rate
}

func estimatedModelDurationMs(last24h []int64, last7d []int64) *int64 {
	samples := last24h
	if len(samples) < publicModelDurationMinimumSamples {
		samples = last7d
	}
	if len(samples) < publicModelDurationMinimumSamples {
		return nil
	}
	median := percentile(samples, 0.5)
	if median <= 0 {
		return nil
	}
	return &median
}

func publicAvailabilityState(samples int, minimum int) PublicModelAvailabilityDataState {
	switch {
	case samples == 0:
		return PublicModelAvailabilityNoData
	case samples < minimum:
		return PublicModelAvailabilityInsufficient
	default:
		return PublicModelAvailabilityReady
	}
}

func attachPublicModelAvailability(channels []PublicChannelCatalog, availability map[publicModelAvailabilityKey]*PublicModelAvailability) {
	for channelIndex := range channels {
		for modelIndex := range channels[channelIndex].Models {
			item := channels[channelIndex].Models[modelIndex]
			if value := availability[publicModelAvailabilityKey{channelID: channels[channelIndex].ID, modelKey: item.ModelKey}]; value != nil {
				channels[channelIndex].Models[modelIndex].Availability = value
			}
		}
	}
}
