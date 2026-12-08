package app

import (
	"net/url"
	"strings"
	"unicode"
	"unicode/utf8"

	"yingce/backend/internal/assets"
	"yingce/backend/internal/model"
)

type HomeCarousel struct {
	Enabled bool                `json:"enabled"`
	Slides  []HomeCarouselSlide `json:"slides"`
}

type HomeCarouselSlide struct {
	ID         string `json:"id"`
	Enabled    bool   `json:"enabled"`
	ResourceID string `json:"resourceId"`
	ImageURL   string `json:"imageUrl,omitempty"`
	Eyebrow    string `json:"eyebrow"`
	Title      string `json:"title"`
	Subtitle   string `json:"subtitle"`
	Link       string `json:"link"`
}

func normalizeHomeCarousel(value HomeCarousel) (HomeCarousel, error) {
	if value.Slides == nil {
		value.Slides = []HomeCarouselSlide{}
	}
	if len(value.Slides) > 12 {
		return value, BadAuthRequest("首页轮播最多配置 12 张海报")
	}
	seen := make(map[string]bool, len(value.Slides))
	enabledCount := 0
	for i := range value.Slides {
		slide := &value.Slides[i]
		slide.ID = strings.TrimSpace(slide.ID)
		slide.ResourceID = strings.TrimSpace(slide.ResourceID)
		slide.ImageURL = ""
		slide.Eyebrow = normalizeAppearanceSingleLine(slide.Eyebrow)
		slide.Title = normalizeAppearanceSingleLine(slide.Title)
		slide.Subtitle = normalizeAppearanceSingleLine(slide.Subtitle)
		if slide.ID == "" || len(slide.ID) > 80 || seen[slide.ID] {
			return value, BadAuthRequest("轮播项标识无效或重复")
		}
		for _, ch := range slide.ID {
			if unicode.IsControl(ch) {
				return value, BadAuthRequest("轮播项标识不能包含控制字符")
			}
		}
		seen[slide.ID] = true
		if slide.ResourceID == "" || len(slide.ResourceID) > 80 {
			return value, BadAuthRequest("请上传轮播海报图片")
		}
		if err := validateAppearanceCopy(slide.Eyebrow, "轮播角标", 24, false); err != nil {
			return value, err
		}
		if err := validateAppearanceCopy(slide.Title, "轮播标题", 60, false); err != nil {
			return value, err
		}
		if err := validateAppearanceCopy(slide.Subtitle, "轮播副标题", 100, false); err != nil {
			return value, err
		}
		link, err := normalizeHomeCarouselLink(slide.Link)
		if err != nil {
			return value, err
		}
		slide.Link = link
		if slide.Enabled {
			enabledCount++
		}
	}
	if value.Enabled && enabledCount == 0 {
		return value, BadAuthRequest("开启自定义首页轮播前请至少添加并启用 1 张海报")
	}
	return value, nil
}

func normalizeHomeCarouselLink(raw string) (string, error) {
	candidate := strings.TrimSpace(raw)
	if candidate == "" {
		return "", nil
	}
	if utf8.RuneCountInString(candidate) > 500 {
		return "", BadAuthRequest("轮播跳转链接不能超过 500 个字符")
	}
	for _, ch := range candidate {
		if unicode.IsControl(ch) {
			return "", BadAuthRequest("轮播跳转链接不能包含控制字符")
		}
	}
	switch candidate {
	case "action:new-canvas", "action:agent-canvas", "action:video-mode", "action:image-mode":
		return candidate, nil
	}
	if strings.HasPrefix(candidate, "/") && !strings.HasPrefix(candidate, "//") {
		return candidate, nil
	}
	parsed, err := url.Parse(candidate)
	if err == nil && parsed.Scheme == "https" && parsed.Host != "" {
		return parsed.String(), nil
	}
	return "", BadAuthRequest("轮播跳转须为站内路径（以 / 开头）、内置动作或 HTTPS 链接")
}

func homeCarouselReferenced(value HomeCarousel, id string) bool {
	for _, slide := range value.Slides {
		if slide.ResourceID == id {
			return true
		}
	}
	return false
}

func homeCarouselEnabledReferenced(value HomeCarousel, id string) bool {
	if !value.Enabled {
		return false
	}
	for _, slide := range value.Slides {
		if slide.Enabled && slide.ResourceID == id {
			return true
		}
	}
	return false
}

func (s *Service) validateHomeCarouselResources(actor *model.User, value, before HomeCarousel) error {
	for _, slide := range value.Slides {
		if slide.ResourceID == "" {
			continue
		}
		current := ""
		if homeCarouselReferenced(before, slide.ResourceID) {
			current = slide.ResourceID
		}
		if err := s.validateAppearanceResource(actor, AppearanceAssetCarouselImage, slide.ResourceID, current); err != nil {
			return err
		}
		resource, err := s.repo.Resource(slide.ResourceID)
		if err != nil {
			return err
		}
		maxBytes, _ := AppearanceAssetMaxBytes(AppearanceAssetCarouselImage)
		if resource.Size <= 0 || resource.Size > maxBytes {
			return BadAuthRequest("轮播海报大小超过允许范围")
		}
	}
	return nil
}

func publicHomeCarousel(value HomeCarousel, revision string) HomeCarousel {
	if !value.Enabled {
		return HomeCarousel{Slides: []HomeCarouselSlide{}}
	}
	slides := make([]HomeCarouselSlide, 0, len(value.Slides))
	for _, slide := range value.Slides {
		if !slide.Enabled || slide.ResourceID == "" {
			continue
		}
		item := slide
		item.ImageURL = "/api/public/appearance/carousel/" + url.PathEscape(slide.ResourceID) + "?v=" + url.QueryEscape(revision)
		slides = append(slides, item)
	}
	if len(slides) == 0 {
		return HomeCarousel{Slides: []HomeCarouselSlide{}}
	}
	return HomeCarousel{Enabled: true, Slides: slides}
}

func (s *Service) PrepareHomeCarouselDelivery(actor *model.User, id string, options ResourceAccessOptions, rangeHeader string) (*ResourceDelivery, error) {
	if actor != nil {
		if err := s.RequireAdmin(actor); err != nil {
			return nil, err
		}
	}
	_, value, err := s.readAppearance()
	if err != nil {
		return nil, err
	}
	referenced := homeCarouselReferenced(value.HomeCarousel, id)
	if actor == nil && !homeCarouselEnabledReferenced(value.HomeCarousel, id) {
		return nil, NotFound("轮播海报未发布")
	}
	resource, err := s.repo.Resource(id)
	if err != nil {
		return nil, NotFound("轮播海报不存在")
	}
	if actor != nil && resource.UserID != actor.ID && !referenced {
		return nil, Forbidden("不能预览其他管理员的未发布海报")
	}
	if resource.Kind != "image" {
		return nil, BadAuthRequest("首页轮播仅支持图片海报")
	}
	if err := validateAppearanceResourceType(AppearanceAssetCarouselImage, resource); err != nil {
		return nil, err
	}
	if options.Purpose == "" {
		options.Purpose = assets.PurposeDisplay
	}
	return s.prepareResourceDelivery(resource.UserID, resource, options, rangeHeader)
}
