#!/bin/sh
set -eu

root_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
repo_dir=$(CDPATH= cd -- "$root_dir/.." && pwd)
payment_plugins="official-payment-wechat-native official-payment-alipay-page official-payment-alipay-qr official-payment-xunhupay official-payment-zhifufm official-payment-epay"
payments_only=false
default_payment_targets="linux/amd64 linux/arm64 darwin/amd64 darwin/arm64 windows/amd64 windows/arm64"

request_package_version() {
  node -e 'const manifest = JSON.parse(require("node:fs").readFileSync(0, "utf8")); if (manifest.contributes?.providers?.length) process.stdout.write(manifest.version);'
}

package_plugin() (
  package_id=$1
  package_dir="$root_dir/$package_id"
  output_file="$root_dir/$package_id.yingce-plugin"
  stage=$(mktemp -d "$root_dir/.$package_id.XXXXXX")
  temporary_file="$stage/candidate.zip"
  trap 'rm -rf "$stage"' EXIT
  (
    cd "$package_dir"
    if [ "$package_id" = kling-v4-official ] || [ "$package_id" = tack2ai-seedance-25-td ]; then
      cp -R manifest.json README.md docs "$stage/"
      if [ "$package_id" = kling-v4-official ]; then
        cp LICENSE "$stage/"
      fi
      cd "$stage"
      export TZ=UTC
      find . -type f -exec chmod 644 {} + -exec touch -t 200001010000 {} +
    fi
    find manifest.json README.md docs assets web backend LICENSE -type f 2>/dev/null | LC_ALL=C sort | zip -X -q "$temporary_file" -@
  )
  if [ -f "$output_file" ]; then
    version=$(request_package_version < "$package_dir/manifest.json")
    if [ -n "$version" ]; then
      unzip -p "$output_file" manifest.json > "$stage/previous-manifest.json"
      if [ "$(request_package_version < "$stage/previous-manifest.json")" = "$version" ]; then
        if ! cmp -s "$output_file" "$temporary_file"; then
          unzip -q "$output_file" -d "$stage/previous"
          unzip -q "$temporary_file" -d "$stage/candidate"
          if ! diff -qr "$stage/previous" "$stage/candidate"; then
            echo "插件 $package_id@$version 的内容已变化，请递增版本后重新打包。" >&2
            exit 1
          fi
        fi
        exit 0
      fi
    fi
  fi
  mv "$temporary_file" "$output_file"
)

if [ "${1:-}" = "--protocol" ] && [ "$#" -eq 2 ]; then
  case "$2" in ''|*[!a-z0-9-]*|official-payment-*) exit 2 ;; esac
  [ -f "$root_dir/$2/manifest.json" ]
  node "$root_dir/embed-documentation.mjs" "$2"
  package_plugin "$2"
  exit 0
fi

if [ "${1:-}" = "--payments-only" ]; then
  payments_only=true
  shift
fi
if [ "$#" -ne 0 ]; then
  echo "usage: $0 [--payments-only | --protocol ID]" >&2
  exit 2
fi

# Payment backends are executable plugin payloads. Unset PAYMENT_PLUGIN_GOOS
# builds every supported host platform into the package. Docker image builds
# set PAYMENT_PLUGIN_GOOS/GOARCH to the image TARGETOS/TARGETARCH only.
payment_cgo=${PAYMENT_PLUGIN_CGO_ENABLED:-0}

case "$payment_cgo" in
  0|1) ;;
  *)
    echo "PAYMENT_PLUGIN_CGO_ENABLED must be 0 or 1" >&2
    exit 2
    ;;
esac

if [ -n "${PAYMENT_PLUGIN_GOOS:-}${PAYMENT_PLUGIN_GOARCH:-}" ]; then
  requested_target="${PAYMENT_PLUGIN_GOOS:-}/${PAYMENT_PLUGIN_GOARCH:-}"
  payment_targets=
  for target in $default_payment_targets; do
    if [ "$target" = "$requested_target" ]; then
      payment_targets=$target
      break
    fi
  done
  if [ -z "$payment_targets" ]; then
    echo "unsupported PAYMENT_PLUGIN_GOOS/PAYMENT_PLUGIN_GOARCH: $requested_target (expected one of $default_payment_targets)" >&2
    exit 2
  fi
  canonical_target="$payment_targets"
else
  payment_targets="$default_payment_targets"
  canonical_target="linux/amd64"
fi

payment_artifact_name() {
  goos=$1
  goarch=$2
  if [ "$goos" = "windows" ]; then
    printf 'provider-%s-%s.exe\n' "$goos" "$goarch"
  else
    printf 'provider-%s-%s\n' "$goos" "$goarch"
  fi
}

clean_payment_backends() {
  package_id=$1
  backend_dir="$root_dir/$package_id/backend"
  mkdir -p "$backend_dir"
  rm -f \
    "$backend_dir/provider" \
    "$backend_dir"/provider-linux-* \
    "$backend_dir"/provider-darwin-* \
    "$backend_dir"/provider-windows-*.exe \
    "$backend_dir"/provider-windows-*.exe.tmp
  rm -rf \
    "$backend_dir/linux-amd64" \
    "$backend_dir/linux-arm64" \
    "$backend_dir/darwin-amd64" \
    "$backend_dir/darwin-arm64" \
    "$backend_dir/windows-amd64" \
    "$backend_dir/windows-arm64"
}

build_payment_provider() {
  package_id=$1
  command_path=$2
  goos=$3
  goarch=$4
  backend_dir="$payment_stage/$package_id/backend"
  artifact_name=$(payment_artifact_name "$goos" "$goarch")
  output_file="$backend_dir/$artifact_name"
  (
    cd "$repo_dir/backend"
    CGO_ENABLED="$payment_cgo" \
      GOOS="$goos" \
      GOARCH="$goarch" \
      go build -trimpath -ldflags='-s -w' -o "$output_file" "$command_path"
  )
  chmod 0755 "$output_file"

  build_info=$(go version -m "$output_file")
  printf '%s\n' "$build_info" | grep -F "GOOS=$goos" >/dev/null
  printf '%s\n' "$build_info" | grep -F "GOARCH=$goarch" >/dev/null
  printf '%s\n' "$build_info" | grep -F "CGO_ENABLED=$payment_cgo" >/dev/null

  if [ "$goos/$goarch" = "$canonical_target" ]; then
    cp "$output_file" "$backend_dir/provider"
    chmod 0755 "$backend_dir/provider"
  fi
}

# Stage complete payment packages next to the originals. A failed build, version
# check or zip must not erase previously published executables or mix targets.
payment_stage=$(mktemp -d "$root_dir/.payment-build.XXXXXX")
trap 'rm -rf "$payment_stage"' EXIT
cp "$root_dir/embed-documentation.mjs" "$root_dir/package-directories.mjs" "$payment_stage/"
for payment_plugin in $payment_plugins; do
  source_dir="$root_dir/$payment_plugin"
  candidate="$payment_stage/$payment_plugin"
  mkdir -p "$candidate/backend"
  cp -R "$source_dir/manifest.json" "$source_dir/README.md" "$source_dir/docs" "$candidate/"
  for item in assets web LICENSE; do
    if [ -e "$source_dir/$item" ]; then
      cp -R "$source_dir/$item" "$candidate/"
    fi
  done
done
node "$payment_stage/embed-documentation.mjs"

for target in $payment_targets; do
  target_goos=${target%/*}
  target_goarch=${target#*/}
  build_payment_provider official-payment-wechat-native ./cmd/payment-wechat "$target_goos" "$target_goarch"
  build_payment_provider official-payment-alipay-page ./cmd/payment-alipay "$target_goos" "$target_goarch"
  build_payment_provider official-payment-alipay-qr ./cmd/payment-alipay-qr "$target_goos" "$target_goarch"
  build_payment_provider official-payment-xunhupay ./cmd/payment-xunhupay "$target_goos" "$target_goarch"
  build_payment_provider official-payment-zhifufm ./cmd/payment-zhifufm "$target_goos" "$target_goarch"
  build_payment_provider official-payment-epay ./cmd/payment-epay "$target_goos" "$target_goarch"
done

(
  root_dir="$payment_stage"
  for payment_plugin in $payment_plugins; do
    package_plugin "$payment_plugin"
  done
)

if [ "$payments_only" = false ]; then
  package_ids=$(node "$root_dir/package-directories.mjs")
  for package_id in $package_ids; do
    case " $payment_plugins " in
      *" $package_id "*) continue ;;
    esac
    set -- "$@" "$package_id"
  done
  if [ "$#" -gt 0 ]; then
    node "$root_dir/embed-documentation.mjs" "$@"
    for package_id in "$@"; do
      package_plugin "$package_id"
    done
  fi
fi

for payment_plugin in $payment_plugins; do
  candidate="$payment_stage/$payment_plugin"
  destination="$root_dir/$payment_plugin"
  clean_payment_backends "$payment_plugin"
  mv "$candidate"/backend/* "$destination/backend/"
  mv "$candidate/README.md" "$candidate/manifest.json" "$destination/"
  mv "$candidate/docs/interface.md" "$destination/docs/"
  mv "$payment_stage/$payment_plugin.yingce-plugin" "$root_dir/"
done
