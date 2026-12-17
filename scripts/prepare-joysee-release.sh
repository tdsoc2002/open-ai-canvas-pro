#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 1 || ! -s "$1/index.html" || ! -d "$1/assets" ]]; then
  printf 'Usage: bash %s <built-vite-dist-directory>\n' "$0" >&2
  exit 1
fi

repo_root=$(cd -- "$(dirname -- "$0")/.." && pwd)
dist_dir=$(cd -- "$1" && pwd)
release_dir=$(mktemp -d "${TMPDIR:-/tmp}/joysee-release.XXXXXX")
trap 'rm -rf "$release_dir"' EXIT
trap 'exit 1' HUP INT TERM

mkdir -p "$release_dir/web/dist" "$release_dir/web/docker"
cp -R "$dist_dir/." "$release_dir/web/dist/"
cp "$repo_root/nginx.conf" "$repo_root/docker/joysee/Web.Dockerfile" "$release_dir/web/"
cp "$repo_root/docker/canvas-web-entrypoint.sh" "$repo_root/docker/canvas-security-headers.conf" "$release_dir/web/docker/"
cp "$repo_root/docker/joysee/joysee-canvas.vhost" "$release_dir/"

trap - EXIT
printf '%s\n' "$release_dir"
