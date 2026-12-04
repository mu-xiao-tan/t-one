#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 1 ]]; then
  echo '用法：bash setup-go-compat.sh 工具链目录' >&2
  exit 1
fi
root=$(realpath -m -- "$1")
version=$(awk '$1 == "go" {print $2; exit}' go.mod)
# Go 版本与专用补丁及其 SHA-256 一起更新，禁止透明换回官方 SDK。
[[ $version == 1.27.4 ]]
asset=go-for-win7-linux-amd64.zip
sha256=057979a62b77ce5104644b1ea413fdf41c1bed5d22523ad99d464fbf03d22f6d
mkdir -- "$root"
work=$(mktemp -d)
trap 'rm -r -- "$work"' EXIT
curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --retry 2 --max-time 240 \
  "https://github.com/XTLS/go-win7/releases/download/patched-$version/$asset" -o "$work/$asset"
printf '%s  %s\n' "$sha256" "$work/$asset" | sha256sum -c - >&2
unzip -q "$work/$asset" -d "$root"
mapfile -t matches < <(find "$root" -type f -path '*/bin/go')
[[ ${#matches[@]} == 1 ]]
cmd=${matches[0]}
[[ $(GOTOOLCHAIN=local "$cmd" version) == "go version go$version linux/amd64" ]]
printf '%s\n' "$cmd"
