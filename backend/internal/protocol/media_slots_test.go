package protocol

import "testing"

func TestMediaRecoveryAdapterSlots(t *testing.T) {
	input := []any{map[string]any{"url": "a", "id": "A"}, nil, map[string]any{"id": "C", "order": 3, "url": "c"}}
	parsed, err := parseImageResponse(map[string]any{"data": input})
	if err != nil {
		t.Fatal(err)
	}
	for _, refs := range [][]MediaReference{parsed.Result.Images, mediaFromArray(input, CapabilityVideo), mediaReferencesFromManifestValue(input, "image", true), mediaPathValues(map[string]any{"data": input}, "data", "video", false)} {
		if len(refs) != 3 || refs[0].ID != "A" || refs[1].URL != "" || refs[2].ID != "C" || refs[2].Order != 3 {
			t.Fatal("lost original slots", refs)
		}
	}
	if len(mediaFromArray([]any{nil, ""}, CapabilityVideo)) != 0 {
		t.Fatal("empty response treated as success")
	}
}
