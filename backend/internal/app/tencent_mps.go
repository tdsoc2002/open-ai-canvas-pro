package app

import (
	"encoding/json"
	"errors"
	"net/url"
	"path"
	"strconv"
	"strings"
	"time"

	"yingce/backend/internal/outbound"
	"yingce/backend/internal/protocol"
)

const (
	tencentMPSURL                  = "https://mps.tencentcloudapi.com"
	tencentMPSEnhanceProtocol      = "tencent-mps-enhance-video"
	tencentMPSEraseProtocol        = "tencent-mps-erase-subtitles"
	tencentMPSImageUpscaleProtocol = "tencent-mps-image-upscale"
	tencentMPSBucketHeader         = "X-Lj-Tencent-Mps-Output-Bucket"
	tencentMPSRegionHeader         = "X-Lj-Tencent-Mps-Output-Region"
	tencentMPSOutputPrefix         = "/yingce-mps/"
)

type tencentMPSOutput struct {
	Bucket string
	Region string
}

func isTencentMPSProtocol(id string) bool {
	return isTencentMPSVideoProtocol(id) || id == tencentMPSImageUpscaleProtocol
}

func isTencentMPSVideoProtocol(id string) bool {
	return id == tencentMPSEnhanceProtocol || id == tencentMPSEraseProtocol
}

func usesTencentMPSResolutionTiers(protocolID string, config *ModelCapabilityConfig) bool {
	return protocolID == tencentMPSEnhanceProtocol && config != nil && config.Video != nil && len(config.Video.Resolutions) > 0
}

func isTencentMPSURL(value string) bool {
	return strings.TrimSuffix(strings.TrimSpace(value), "/") == tencentMPSURL
}

func splitTencentMPSHeaders(headers []OutboundHeader) ([]OutboundHeader, tencentMPSOutput) {
	var output tencentMPSOutput
	var upstream []OutboundHeader
	for _, header := range headers {
		switch strings.ToLower(strings.TrimSpace(header.Name)) {
		case strings.ToLower(tencentMPSBucketHeader):
			output.Bucket = strings.ToLower(strings.TrimSpace(header.Value))
		case strings.ToLower(tencentMPSRegionHeader):
			output.Region = strings.ToLower(strings.TrimSpace(header.Value))
		default:
			upstream = append(upstream, header)
		}
	}
	return upstream, output
}

func (output tencentMPSOutput) objectURL(objectPath string) *url.URL {
	return &url.URL{Scheme: "https", Host: output.Bucket + ".cos." + output.Region + ".myqcloud.com", Path: objectPath}
}

func (output tencentMPSOutput) valid() bool {
	return output.Bucket != "" && output.Region != "" && outbound.IsStandardTencentCOSBucketURL(output.objectURL(""))
}

func tencentMPSTemplateID(value string) (int64, error) {
	id, err := strconv.ParseInt(strings.TrimSpace(value), 10, 64)
	if err != nil || id < 1 {
		return 0, BadAuthRequest("请填写有效的腾讯云 MPS 模板 ID")
	}
	return id, nil
}

func prepareTencentMPSRequest(config providerConfig, request *protocol.GenerationRequest, sessionID string) error {
	if config.ChannelID == "" || !isTencentMPSURL(config.BaseURL) || !config.tencentMPSOutput.valid() {
		return BadAuthRequest("腾讯云 MPS 模型必须关联已配置 COS 输出桶的官方系统渠道")
	}
	output := map[string]any{
		"bucket":    config.tencentMPSOutput.Bucket,
		"region":    config.tencentMPSOutput.Region,
		"outputDir": tencentMPSOutputPrefix + sessionID + "/",
	}
	if isTencentMPSVideoProtocol(config.InterfaceType) {
		id, err := tencentMPSTemplateID(request.Model)
		if err != nil {
			return err
		}
		output["definition"] = id
	}
	request.Extra["tencentMPS"] = output
	return nil
}

type tencentMPSSubtask struct {
	Status     string
	ErrCode    int
	ErrCodeExt string
	ErrMsg     string
	Message    string
	Output     struct {
		Path          string
		Duration      float64
		OutputStorage struct {
			Type             string
			CosOutputStorage tencentMPSOutput
		}
	}
}

func finishTencentMPSPoll(data []byte, protocolID string, state *protocol.PollResult) error {
	if state.Status != protocol.StatusSucceeded {
		return nil
	}
	var payload struct {
		Response struct {
			ImageProcessTaskResultSet []*tencentMPSSubtask
			WorkflowTask              struct {
				MediaProcessResultSet []struct {
					TranscodeTask *tencentMPSSubtask
				}
				SmartEraseTaskResult *tencentMPSSubtask
			}
			ScheduleTask struct {
				ActivityResultSet []struct {
					ActivityResItem struct {
						TranscodeTask  *tencentMPSSubtask
						SmartEraseTask *tencentMPSSubtask
					}
				}
			}
		}
	}
	if err := json.Unmarshal(data, &payload); err != nil {
		return err
	}
	workflow := payload.Response.WorkflowTask
	imageUpscale := protocolID == tencentMPSImageUpscaleProtocol
	var child *tencentMPSSubtask
	if imageUpscale {
		if results := payload.Response.ImageProcessTaskResultSet; len(results) == 1 {
			child = results[0]
		}
	} else {
		child = workflow.SmartEraseTaskResult
		if protocolID == tencentMPSEnhanceProtocol {
			child = nil
			if len(workflow.MediaProcessResultSet) > 0 {
				child = workflow.MediaProcessResultSet[0].TranscodeTask
			}
		}
		if activities := payload.Response.ScheduleTask.ActivityResultSet; len(activities) > 0 {
			item := activities[0].ActivityResItem
			child = item.SmartEraseTask
			if protocolID == tencentMPSEnhanceProtocol {
				child = item.TranscodeTask
			}
		}
	}
	if child == nil {
		state.Status, state.Message = protocol.StatusFailed, "腾讯云 MPS 未返回对应的处理子任务"
		return nil
	}
	if child.Status != "SUCCESS" || child.ErrCode != 0 || child.ErrCodeExt != "" || child.ErrMsg != "" {
		state.Status = protocol.StatusFailed
		state.Message = firstNonEmpty(child.Message, child.ErrCodeExt, child.ErrMsg, "腾讯云 MPS 媒体处理失败")
		return nil
	}
	output := child.Output
	location := output.OutputStorage.CosOutputStorage
	if output.OutputStorage.Type != "COS" || !location.valid() || !validTencentMPSObjectPath(output.Path, protocolID) {
		state.Status, state.Message = protocol.StatusFailed, "腾讯云 MPS 未返回有效的 COS 结果"
		return nil
	}
	objectURL := location.objectURL(output.Path).String()
	if imageUpscale {
		state.Result = &protocol.Result{Images: []protocol.MediaReference{{Kind: "image", URL: objectURL}}}
		return nil
	}
	state.Result = &protocol.Result{Videos: []protocol.MediaReference{{Kind: "video", URL: objectURL}}}
	if output.Duration > 0 {
		state.Result.Usage = map[string]any{"outputDurationSeconds": output.Duration}
	}
	return nil
}

func validTencentMPSObjectPath(value, protocolID string) bool {
	extension := ".mp4"
	if protocolID == tencentMPSImageUpscaleProtocol {
		extension = ".png"
	}
	return strings.HasPrefix(value, tencentMPSOutputPrefix) && path.Clean(value) == value && strings.EqualFold(path.Ext(value), extension)
}

// Sign on download so the recovery checkpoint only needs the unsigned object address.
func signTencentMPSResultURL(config providerConfig, value string) (string, error) {
	object, err := url.Parse(value)
	if err != nil || !outbound.IsStandardTencentCOSBucketURL(object) || object.RawQuery != "" || object.Fragment != "" || !validTencentMPSObjectPath(object.Path, config.InterfaceType) {
		return "", errors.New("腾讯云 MPS 结果地址无效")
	}
	setting := ossSettingValue{
		Provider: tencentCOSProvider, Endpoint: "https://" + object.Host,
		Bucket:      strings.SplitN(object.Hostname(), ".", 2)[0],
		AccessKeyID: config.APIKey, AccessKeySecret: config.SecretKey,
	}
	return signedCOSObjectURL(setting, object.Path, time.Now().Add(time.Hour))
}
