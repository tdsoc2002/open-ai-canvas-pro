// 生成输入媒体的准备：把画布上的资源引用转换成供应商可读取的形式（签名 URL 或 data URL）。
//
// 供应商能读取公网地址时优先给签名 URL；不能时才内联为 data URL，避免请求体过大。
// 看图（imageOnly）必然内联，超过模型的单张图片上限时先压缩，见 text_model_image_compression.go。

package app

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"yingce/backend/internal/assets"
	"yingce/backend/internal/model"
)

type generationMediaGroup struct {
	media  []providerMedia
	policy providerMediaHydrationPolicy
	video  bool
}

// 报价和执行共用传输选择。识图规划与 Agent 看图需要原始像素，不能被渠道 URL 设置覆盖。
func (input *canvasGenerationInput) referenceGroups(policy providerMediaHydrationPolicy) ([]generationMediaGroup, error) {
	transport := input.Config.mediaTransport
	inlineVision := input.Mode == "text" && ((input.AgentRequests != nil && input.AgentRequests.Canonical != nil) || metadataString(input.Metadata, "edit") == "layer-planning")
	var groups []generationMediaGroup
	for _, ref := range []struct {
		kind  string
		media []providerMedia
		mode  string
	}{
		{"image", input.ReferenceImages, transport.Image},
		{"video", input.ReferenceVideos, transport.Video},
		{"audio", input.ReferenceAudios, transport.Audio},
	} {
		if len(ref.media) == 0 {
			continue
		}
		group := generationMediaGroup{media: ref.media, policy: policy, video: ref.kind == "video"}
		if !inlineVision {
			var err error
			group.policy, err = referenceMediaPolicy(policy, ref.mode, ref.kind == "image" && input.Mask != nil)
			if err != nil {
				return nil, err
			}
		} else if ref.kind == "image" {
			group.policy = providerMediaHydrationPolicy{imageOnly: true}
			if profile := input.Config.CapabilityConfig; profile != nil && profile.Text != nil {
				limits := profile.Text.References
				if len(ref.media) > limits.MaxImages {
					return nil, errors.New("参考图片数量超过当前模型限制")
				}
				group.policy.maxBytes = limits.MaxImageBytes
			}
		}
		groups = append(groups, group)
	}
	return groups, nil
}

func (s *Service) hydrateGenerationMedia(userID string, input *canvasGenerationInput, policy providerMediaHydrationPolicy) error {
	groups, err := input.referenceGroups(policy)
	if err != nil {
		return err
	}
	tencentEdit := isTencentVODVSConfig(input.Config) && isTencentVODEditOperation(input.videoOperation())
	for _, group := range groups {
		for index := range group.media {
			duration := group.media[index].DurationMs
			if err := s.hydrateProviderMedia(userID, &group.media[index], group.policy); err != nil {
				return err
			}
			if group.video && tencentEdit && duration > 0 {
				// Use the source duration measured at admission.
				group.media[index].DurationMs = duration
			}
		}
	}
	if input.Mask != nil {
		return s.hydrateProviderMedia(userID, input.Mask, policy)
	}
	return nil
}

// 必须内联时原始字节、Base64 和请求 JSON 会同时占用内存。此预算不适用于签名 URL。
const inlineReferenceMemoryBudget int64 = 64 << 20

func (s *Service) hydrateProviderMedia(userID string, media *providerMedia, policy providerMediaHydrationPolicy) error {
	if !strings.HasPrefix(media.StorageKey, "resource:") {
		if policy.explicitTransport == "url" {
			value := strings.TrimSpace(media.URL)
			if value == "" || strings.HasPrefix(value, "data:") {
				return errors.New("URL 模式需要已上传素材或公网地址，请先把素材上传到画布")
			}
			if _, err := ValidateOutboundURL(value); err != nil {
				return err
			}
			media.URL = value
			media.DataURL = ""
			return nil
		}
		if policy.forceBase64 {
			if !strings.HasPrefix(strings.TrimSpace(media.DataURL), "data:") {
				return errors.New("Base64 模式需要已上传素材或内嵌数据，请先把外部链接素材上传到画布")
			}
			media.URL = ""
			return nil
		}
		if policy.requireURL && strings.HasPrefix(strings.TrimSpace(media.DataURL), "data:") {
			return errors.New("当前协议的参考素材不能使用内嵌数据，请先上传到对象存储或提供公网素材地址")
		}
		return nil
	}
	resourceID := strings.TrimPrefix(media.StorageKey, "resource:")
	resource, err := assets.ReferenceResource(s.repo, userID, resourceID)
	if err != nil {
		return fmt.Errorf("读取任务参考资源失败：%w", err)
	}
	if resource.Status != "ready" {
		return errors.New("任务参考资源尚未上传完成")
	}
	if resource.Size < 0 {
		return errors.New("任务参考资源大小无效")
	}
	if policy.imageOnly && !strings.HasPrefix(strings.ToLower(resource.MimeType), "image/") {
		return errors.New("看图资源不是图片")
	}
	if !policy.imageOnly && policy.maxBytes > 0 && resource.Size > policy.maxBytes {
		return errors.New("参考图片文件超过当前模型大小限制")
	}
	// 看图必然内联真实像素，不走签名 URL：URL 交付会让上游自己取回原始字节，
	// 压缩与缓存全部失效，模型声明的单图上限也随之形同虚设。
	// 正常调用方（hydrateGenerationMedia）已经用 imageOnly 覆盖了 preferURL，
	// 这条守卫是给直接传组合策略的调用方兜底，并把"必须读字节"变成显式契约。
	if policy.imageOnly && policy.preferURL && resourceUsesObjectStorage(resource) {
		return errTextModelImageLimitNeedsPixels
	}
	useObjectURL := policy.requireURL || (policy.preferURL && resourceUsesObjectStorage(resource))
	if useObjectURL {
		signedURL, err := s.providerResourceURL(resource, time.Time{})
		if err != nil {
			return fmt.Errorf("生成参考素材地址失败：%w", err)
		}
		media.URL = signedURL
		media.DataURL = ""
		media.MimeType = firstNonEmpty(media.MimeType, resource.MimeType)
		media.Bytes = resource.Size
		media.Width = resource.Width
		media.Height = resource.Height
		media.DurationMs = resource.DurationMs
		return nil
	}
	if files := policy.multipart; files != nil && !policy.imageOnly && !policy.forceBase64 && resource.Size > inlineReferenceMemoryBudget {
		if files.inputs == nil {
			files.inputs = make(map[string]*model.Resource)
		}
		media.MimeType, media.Bytes = resource.MimeType, resource.Size
		media.Width, media.Height, media.DurationMs = resource.Width, resource.Height, resource.DurationMs
		media.URL, media.DataURL = "", dataURL(resource.MimeType, []byte("canvas-input:"+newID()))
		files.inputs[media.DataURL] = resource
		return nil
	}
	// Agent 看图以归属校验后的资源文件为准，不能让附带的内嵌内容替换真实图片。
	if !policy.imageOnly && !policy.forceBase64 && strings.HasPrefix(strings.TrimSpace(media.DataURL), "data:") {
		return nil
	}
	if !policy.imageOnly && resource.Size > inlineReferenceMemoryBudget {
		return fmt.Errorf("参考素材超过内联内存预算 %s，请使用支持 URL 的渠道或缩小参考素材", formatStorageLimit(inlineReferenceMemoryBudget))
	}
	stream, err := s.openResourceRange(resource.UserID, resource, "")
	if err != nil {
		return fmt.Errorf("读取任务参考资源失败：%w", err)
	}
	body := stream.Body
	defer body.Close()
	mimeType := firstNonEmpty(media.MimeType, resource.MimeType)
	width, height := resource.Width, resource.Height
	var data []byte
	if policy.imageOnly {
		input, err := s.modelImageSource(context.Background(), resource, body, policy.maxBytes)
		if err != nil {
			return err
		}
		data, mimeType, width, height = input.Data, input.MIME, input.Width, input.Height
	} else {
		resourceLimit := inlineReferenceMemoryBudget
		if policy.maxBytes > 0 {
			resourceLimit = min(resourceLimit, policy.maxBytes)
		}
		data, err = io.ReadAll(io.LimitReader(body, resourceLimit+1))
		if err != nil {
			return err
		}
		if int64(len(data)) > resourceLimit {
			return fmt.Errorf("任务参考资源超过读取上限 %d 字节", resourceLimit)
		}
	}
	mimeType = normalizedMediaMimeType(mimeType, data)
	media.DataURL = dataURL(mimeType, data)
	if policy.imageOnly || policy.forceBase64 {
		media.URL = ""
	}
	media.MimeType = mimeType
	media.Bytes = int64(len(data))
	media.Width = width
	media.Height = height
	media.DurationMs = resource.DurationMs
	return nil
}

func resourceUsesObjectStorage(resource *model.Resource) bool {
	if resource == nil {
		return false
	}
	provider := strings.ToLower(strings.TrimSpace(resource.Provider))
	return provider != "" && provider != "local"
}

func normalizedMediaMimeType(declared string, data []byte) string {
	declared = strings.TrimSpace(strings.Split(declared, ";")[0])
	if declared != "" && declared != "application/octet-stream" {
		return declared
	}
	detected := strings.TrimSpace(strings.Split(http.DetectContentType(data), ";")[0])
	return defaultString(detected, "application/octet-stream")
}
