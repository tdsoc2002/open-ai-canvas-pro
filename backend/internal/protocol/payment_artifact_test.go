package protocol

import (
	"bytes"
	"debug/buildinfo"
	"debug/elf"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
)

var officialPaymentPackages = []struct {
	id, providerID, command string
}{
	{"official-payment-wechat-native", "wechat-native", "yingce/backend/cmd/payment-wechat"},
	{"official-payment-alipay-page", "alipay-page-pay", "yingce/backend/cmd/payment-alipay"},
	{"official-payment-alipay-qr", "alipay-qr-pay", "yingce/backend/cmd/payment-alipay-qr"},
	{"official-payment-xunhupay", "xunhupay-aggregate", "yingce/backend/cmd/payment-xunhupay"},
	{"official-payment-zhifufm", "zhifufm-pay", "yingce/backend/cmd/payment-zhifufm"},
	{"official-payment-epay", "epay", "yingce/backend/cmd/payment-epay"},
}

var officialPaymentTaggedArtifacts = []string{
	"backend/provider-linux-amd64",
	"backend/provider-linux-arm64",
	"backend/provider-darwin-amd64",
	"backend/provider-darwin-arm64",
	"backend/provider-windows-amd64.exe",
	"backend/provider-windows-arm64.exe",
}

func TestOfficialPaymentArtifactsAreCanonicalLinuxAMD64(t *testing.T) {
	for _, want := range officialPaymentPackages {
		t.Run(want.id, func(t *testing.T) {
			root := filepath.Join("..", "..", "..", "plugin-packages")
			providerPath := filepath.Join(root, want.id, "backend", "provider")
			directoryProvider, err := os.ReadFile(providerPath)
			if err != nil {
				t.Fatal(err)
			}
			packageData, err := os.ReadFile(filepath.Join(root, want.id+".yingce-plugin"))
			if err != nil {
				t.Fatal(err)
			}
			pkg, err := ParsePluginPackage(packageData)
			if err != nil {
				t.Fatal(err)
			}
			if pkg.Manifest.Metadata.ID != want.id {
				t.Fatalf("manifest ID = %q, want %q", pkg.Manifest.Metadata.ID, want.id)
			}
			providers := pkg.Manifest.Contributes.PaymentProviders
			if len(providers) != 1 || providers[0].ID != want.providerID {
				t.Fatalf("manifest must declare exactly one payment provider %q", want.providerID)
			}
			packagedProvider := pkg.Files["backend/provider"]
			if !bytes.Equal(directoryProvider, packagedProvider) {
				t.Fatal("directory provider differs from .yingce-plugin backend/provider")
			}
			linuxAMD64 := pkg.Files["backend/provider-linux-amd64"]
			if !bytes.Equal(directoryProvider, linuxAMD64) {
				t.Fatal("canonical backend/provider differs from backend/provider-linux-amd64")
			}
			binary, err := elf.NewFile(bytes.NewReader(directoryProvider))
			if err != nil {
				t.Fatalf("provider is not ELF: %v", err)
			}
			if binary.Class != elf.ELFCLASS64 || binary.Machine != elf.EM_X86_64 {
				t.Fatalf("provider ELF = class %s machine %s, want 64-bit x86-64", binary.Class, binary.Machine)
			}
			// 默认入口已与 Linux amd64 逐字节比对。各渠道共用 RPC 错误格式，还需验证实际编译的命令。
			for _, name := range officialPaymentTaggedArtifacts {
				directoryTagged, err := os.ReadFile(filepath.Join(root, want.id, filepath.FromSlash(name)))
				if err != nil {
					t.Fatalf("missing directory artifact %s: %v", name, err)
				}
				packagedTagged := pkg.Files[name]
				if !bytes.Equal(directoryTagged, packagedTagged) {
					t.Fatalf("directory %s differs from packaged artifact", name)
				}
				taggedInfo, err := buildinfo.Read(bytes.NewReader(directoryTagged))
				if err != nil {
					t.Fatalf("read %s build info: %v", name, err)
				}
				if taggedInfo.Path != want.command {
					t.Fatalf("%s command = %q, want %q", name, taggedInfo.Path, want.command)
				}
				taggedSettings := make(map[string]string, len(taggedInfo.Settings))
				for _, setting := range taggedInfo.Settings {
					taggedSettings[setting.Key] = setting.Value
				}
				wantOS, wantArch := expectedPaymentArtifactPlatform(name)
				if taggedSettings["GOOS"] != wantOS || taggedSettings["GOARCH"] != wantArch || taggedSettings["CGO_ENABLED"] != "0" {
					t.Fatalf("%s build settings = GOOS=%s GOARCH=%s CGO_ENABLED=%s", name, taggedSettings["GOOS"], taggedSettings["GOARCH"], taggedSettings["CGO_ENABLED"])
				}
			}

			if runtime.GOOS == "linux" && runtime.GOARCH == "amd64" {
				smokePaymentProvider(t, providerPath)
				return
			}
			hostCandidates := PaymentRPCBackendCandidates("backend/provider", runtime.GOOS, runtime.GOARCH)
			if len(hostCandidates) == 0 {
				t.Fatalf("no RPC candidates for %s/%s", runtime.GOOS, runtime.GOARCH)
			}
			hostArtifact := hostCandidates[0]
			hostPath := filepath.Join(root, want.id, filepath.FromSlash(hostArtifact))
			if _, err := os.Stat(hostPath); err != nil {
				t.Fatalf("host artifact %s is missing: %v", hostArtifact, err)
			}
			if runtime.GOOS != "windows" {
				smokePaymentProvider(t, hostPath)
			}
		})
	}
}

func expectedPaymentArtifactPlatform(name string) (string, string) {
	switch name {
	case "backend/provider-linux-amd64":
		return "linux", "amd64"
	case "backend/provider-linux-arm64":
		return "linux", "arm64"
	case "backend/provider-darwin-amd64":
		return "darwin", "amd64"
	case "backend/provider-darwin-arm64":
		return "darwin", "arm64"
	case "backend/provider-windows-amd64.exe":
		return "windows", "amd64"
	case "backend/provider-windows-arm64.exe":
		return "windows", "arm64"
	default:
		return "", ""
	}
}

func smokePaymentProvider(t *testing.T, providerPath string) {
	t.Helper()
	fileInfo, err := os.Stat(providerPath)
	if err != nil {
		t.Fatal(err)
	}
	if fileInfo.Mode().Perm()&0o111 == 0 {
		t.Fatal("provider is not executable")
	}
	command := exec.Command(providerPath)
	command.Stdin = bytes.NewBufferString("invalid-json\n")
	output, err := command.Output()
	if err != nil {
		t.Fatalf("provider smoke test failed: %v", err)
	}
	var response struct {
		OK   *bool  `json:"ok"`
		Code string `json:"code"`
	}
	if err := json.Unmarshal(output, &response); err != nil {
		t.Fatalf("provider smoke response is invalid JSON: %v", err)
	}
	if response.OK == nil || *response.OK || response.Code != "invalid_request" {
		t.Fatalf("provider smoke response = %s", output)
	}
}
