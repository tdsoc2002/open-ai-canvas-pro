#!/bin/sh
set -eu

root_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
require_all=false

if [ "${1:-}" = "--all" ]; then
  require_all=true
  shift
fi

expected_goos=${1:-}
expected_goarch=${2:-}

if [ -z "$expected_goos" ] || [ -z "$expected_goarch" ]; then
  echo "usage: $0 [--all] <goos> <goarch>" >&2
  exit 2
fi

case "$expected_goos" in
  linux|darwin|windows) ;;
  *)
    echo "unsupported payment package OS: $expected_goos" >&2
    exit 2
    ;;
esac

case "$expected_goarch" in
  amd64|arm64) ;;
  *)
    echo "unsupported payment package architecture: $expected_goarch" >&2
    exit 2
    ;;
esac

if [ "${PAYMENT_PLUGIN_SMOKE_TEST:-0}" = "1" ]; then
  current_sys=$(uname -s)
  case "$expected_goos:$current_sys" in
    linux:Linux|darwin:Darwin) ;;
    *)
      echo "cannot run payment smoke test for $expected_goos/$expected_goarch on $current_sys" >&2
      exit 1
      ;;
  esac
fi

temporary_dir=$(mktemp -d)
trap 'rm -rf "$temporary_dir"' EXIT HUP INT TERM

read_hex() {
  od -An -tx1 -j"$2" -N"$3" "$1" | tr -d '[:space:]'
}

payment_artifact_name() {
  goos=$1
  goarch=$2
  if [ "$goos" = "windows" ]; then
    printf 'provider-%s-%s.exe\n' "$goos" "$goarch"
  else
    printf 'provider-%s-%s\n' "$goos" "$goarch"
  fi
}

verify_platform_magic() {
  path=$1
  goos=$2
  goarch=$3
  magic=$(read_hex "$path" 0 4)
  case "$goos" in
    linux)
      if [ "$magic" != "7f454c46" ]; then
        echo "$path is not an ELF executable (magic=$magic)" >&2
        return 1
      fi
      if [ "$(read_hex "$path" 4 2)" != "0201" ]; then
        echo "$path is not a 64-bit little-endian ELF executable" >&2
        return 1
      fi
      expected_machine=3e00
      if [ "$goarch" = "arm64" ]; then
        expected_machine=b700
      fi
      machine=$(read_hex "$path" 18 2)
      ;;
    darwin)
      if [ "$magic" != "cffaedfe" ]; then
        echo "$path is not a 64-bit little-endian Mach-O executable (magic=$magic)" >&2
        return 1
      fi
      expected_machine=07000001
      if [ "$goarch" = "arm64" ]; then
        expected_machine=0c000001
      fi
      machine=$(read_hex "$path" 4 4)
      ;;
    windows)
      # DOS e_lfanew points to the PE signature followed by the COFF machine.
      pe_offset=$(od -An -tu4 -j60 -N4 "$path" | tr -d '[:space:]')
      if [ "${magic%????}" != "4d5a" ] || [ -z "$pe_offset" ] || [ "$(read_hex "$path" "$pe_offset" 4)" != "50450000" ]; then
        echo "$path is not a Windows PE executable (magic=$magic)" >&2
        return 1
      fi
      expected_machine=6486
      if [ "$goarch" = "arm64" ]; then
        expected_machine=64aa
      fi
      machine=$(read_hex "$path" "$((pe_offset + 4))" 2)
      ;;
  esac
  if [ "$machine" != "$expected_machine" ]; then
    echo "$path architecture does not match $goos/$goarch (machine=$machine)" >&2
    return 1
  fi
}

verify_packaged_file() {
  package_file=$1
  relative_path=$2
  source_file=$3
  archived_file=$4
  if ! unzip -p "$package_file" "$relative_path" >"$archived_file"; then
    echo "cannot read $relative_path from $package_file" >&2
    return 1
  fi
  if ! cmp -s "$source_file" "$archived_file"; then
    echo "$relative_path in $package_file differs from the directory file" >&2
    return 1
  fi
}

# The Alpine smoke image has no JSON runtime. Accept only the three scalar
# fields of the one-line invalid_request reply, independent of field order.
verify_smoke_response() {
  LC_ALL=C awk '
    NR != 1 || !sub(/^[ \t]*\{[ \t]*/, "") { exit 1 }
    {
      do {
        if (sub(/^"ok"[ \t]*:[ \t]*false/, "")) ok++
        else if (sub(/^"code"[ \t]*:[ \t]*"invalid_request"/, "")) code++
        else if (sub(/^"message"[ \t]*:[ \t]*"([^"\\[:cntrl:]]|\\["\\\/bfnrt]|\\u[[:xdigit:]][[:xdigit:]][[:xdigit:]][[:xdigit:]])*"/, "")) message++
        else exit 1
      } while (sub(/^[ \t]*,[ \t]*/, ""))
      if (ok != 1 || code != 1 || message > 1 || !/^[ \t]*\}[ \t]*$/) exit 1
    }
    END { if (!NR) exit 1 }
  ' "$1"
}

all_targets="linux/amd64 linux/arm64 darwin/amd64 darwin/arm64 windows/amd64 windows/arm64"
verify_targets="$expected_goos/$expected_goarch"
if [ "$require_all" = true ]; then
  verify_targets="$all_targets"
  if [ "$expected_goos/$expected_goarch" != "linux/amd64" ]; then
    echo "--all currently expects canonical linux/amd64 as the host verification target" >&2
    exit 2
  fi
fi

for package_id in official-payment-wechat-native official-payment-alipay-page official-payment-alipay-qr official-payment-xunhupay official-payment-zhifufm official-payment-epay; do
  backend_dir="$root_dir/$package_id/backend"
  provider="$backend_dir/provider"
  package_file="$root_dir/$package_id.yingce-plugin"
  expected_artifact=$(payment_artifact_name "$expected_goos" "$expected_goarch")

  test -f "$provider"
  test -f "$package_file"
  if [ "$(uname -s)" = "Linux" ] || [ "$(uname -s)" = "Darwin" ]; then
    test -x "$provider"
  fi

  verify_platform_magic "$provider" "$expected_goos" "$expected_goarch"
  manifest="$root_dir/$package_id/manifest.json"
  if [ ! -s "$manifest" ]; then
    echo "missing or empty $manifest" >&2
    exit 1
  fi
  verify_packaged_file "$package_file" manifest.json "$manifest" "$temporary_dir/$package_id-manifest.json"
  verify_packaged_file "$package_file" backend/provider "$provider" "$temporary_dir/$package_id-provider"

  test -f "$backend_dir/$expected_artifact"
  if ! cmp -s "$provider" "$backend_dir/$expected_artifact"; then
    echo "$package_id backend/provider does not match $expected_artifact" >&2
    exit 1
  fi
  verify_packaged_file "$package_file" "backend/$expected_artifact" "$backend_dir/$expected_artifact" "$temporary_dir/$package_id-$expected_artifact"

  for target in $verify_targets; do
    target_goos=${target%/*}
    target_goarch=${target#*/}
    artifact_name=$(payment_artifact_name "$target_goos" "$target_goarch")
    artifact_path="$backend_dir/$artifact_name"
    test -f "$artifact_path"
    verify_platform_magic "$artifact_path" "$target_goos" "$target_goarch"
    verify_packaged_file "$package_file" "backend/$artifact_name" "$artifact_path" "$temporary_dir/$package_id-$artifact_name"
  done

  if [ "${PAYMENT_PLUGIN_SMOKE_TEST:-0}" = "1" ]; then
    printf 'invalid-json\n' | "$provider" >"$temporary_dir/response"
    if ! verify_smoke_response "$temporary_dir/response"; then
      echo "$package_id returned an unexpected payment smoke response" >&2
      exit 1
    fi
  fi
done
