package app

import (
	"strings"
	"testing"
	"yingce/backend/internal/model"
)

func TestGenerationMediaAssetTitles(t *testing.T) {
	for _, tc := range []struct {
		name, kind, prompt, input, want string
		index, count                    int
	}{
		{"node", "video", "提示词正文", `{"metadata":{"nodeId":"n","assetTitle":"雨夜重逢 · 主镜头"}}`, "雨夜重逢 · 主镜头", 0, 1},
		{"single", "video", "雨夜 主角穿过街道", `{}`, "视频1", 0, 1},
		{"multiple", "image", "雨夜", `{}`, "图片2", 1, 3},
		{"split batch", "image", "雨夜", `{"metadata":{"source":"create-page","conversationId":"c","messageId":"m","batchIndex":2,"batchCount":3}}`, "图片3", 0, 1},
		{"unicode", "audio", strings.Repeat("🌙", 49), `{}`, strings.Repeat("🌙", 48) + "…", 0, 1},
		{"empty", "audio", "", `{}`, "生成音频 · task-123", 0, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := generationMediaAssetTitle(model.Task{ID: "task-123456", Prompt: tc.prompt, InputJSON: tc.input}, tc.kind, tc.index, tc.count)
			if got != tc.want {
				t.Fatalf("title=%q want=%q", got, tc.want)
			}
		})
	}
	context := taskClientContext(`{"metadata":{"assetTitle":"我的素材","apiKey":"not-public"}}`)
	if context == nil || context.AssetTitle != "我的素材" {
		t.Fatalf("missing asset title: %+v", context)
	}
}
