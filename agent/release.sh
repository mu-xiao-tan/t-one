#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 5 || $# -gt 6 || ! $1 =~ ^agent-v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-rc\.[1-9][0-9]*)?$ ]]; then
  echo '用法：bash release.sh agent-vX.Y.Z[-rc.N] 输出目录 系统 构建类型 Go 命令 [测试发布 HTTPS 根地址]' >&2
  exit 1
fi
version=${1#agent-v}
os=$3 build=$4 go=$5
exe=t-one-agent
case "$os/$build" in
  linux/standard) baseline=4.18.0 ;;
  windows/standard) baseline=10.0.14393; exe+=.exe ;;
  windows/compat) baseline=6.1.7601; exe+=.exe ;;
  *) echo '不支持的 Agent 发布构建' >&2; exit 1 ;;
esac
channel=stable
if [[ $version == *-rc.* ]]; then channel=prerelease; fi
preview_url=${6:-}
if [[ $# == 6 && ( $channel != prerelease || ! $preview_url =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?(/[A-Za-z0-9_-]+)*$ ) ]]; then
  echo '测试发布地址只可用于 RC，须为不带凭据、查询、片段及尾斜线的 HTTPS 根地址' >&2
  exit 1
fi
if [[ -n $preview_url ]]; then channel=preview; fi
: "${SIGNING_KEY:?缺少 Agent 发布签名私钥}" "${PUBLIC_KEY:?缺少 Agent 发布信任公钥}"
[[ $PUBLIC_KEY =~ ^[A-Za-z0-9+/]{43}=$ ]]
umask 077
work=$(mktemp -d)
trap 'rm -r -- "$work"' EXIT
key="$work/signing.pem"
printf '%s\n' "$SIGNING_KEY" > "$key"
unset SIGNING_KEY
openssl pkey -in "$key" -pubout -outform DER -out "$work/signing.der"
# DER 前缀必须是 Ed25519 SPKI，防止用其他能签名的密钥生成不可用的包。
printf '%s' '302a300506032b6570032100' | xxd -r -p > "$work/pinned.der"
printf '%s' "$PUBLIC_KEY" | base64 -d >> "$work/pinned.der"
cmp "$work/signing.der" "$work/pinned.der"
mkdir -p -- "$2"
profile="t-one-agent-$os-amd64-$build"
asset="$2/$profile"
archive_suffix=tar.gz
if [[ $channel == preview ]]; then archive_suffix=tgz; fi
mkdir "$work/package"
ldflags="-X main.version=$version -X main.build=$build -X main.releaseKey=$PUBLIC_KEY"
if [[ -n $preview_url ]]; then ldflags+=" -X main.previewReleaseURL=$preview_url"; fi
CGO_ENABLED=0 GOOS="$os" GOARCH=amd64 GOAMD64=v1 GOTOOLCHAIN=local "$go" build -trimpath \
  -ldflags "$ldflags" -o "$work/package/$exe" ./cmd/t-one-agent
if [[ $os == linux ]]; then "$work/package/$exe" version; fi
chmod 0755 "$work/package/$exe"
tar --format=ustar -czf "$asset.$archive_suffix" -C "$work/package" "$exe"
size=$(wc -c < "$asset.$archive_suffix")
hash=$(sha256sum "$asset.$archive_suffix" | cut -d' ' -f1)
jq -cn --arg channel "$channel" --arg version "$version" --arg os "$os" --arg build "$build" --arg minKernel "$baseline" --arg sha256 "$hash" --argjson size "$size" \
  '{schema:1,channel:$channel,version:$version,os:$os,arch:"amd64",build:$build,minKernel:$minKernel,protocolMin:1,protocolMax:1,size:$size,sha256:$sha256}' > "$asset.manifest.json"
openssl pkeyutl -sign -rawin -inkey "$key" -in "$asset.manifest.json" -out "$asset.manifest.sig"
openssl pkeyutl -verify -rawin -pubin -keyform DER -inkey "$work/pinned.der" -in "$asset.manifest.json" -sigfile "$asset.manifest.sig"
(cd "$2"; sha256sum "$profile.$archive_suffix" "$profile.manifest.json" "$profile.manifest.sig" >> SHA256SUMS)
