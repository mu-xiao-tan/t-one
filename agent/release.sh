#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 5 || ! $1 =~ ^agent-v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-rc\.[1-9][0-9]*)?$ ]]; then
  echo '用法：bash release.sh agent-vX.Y.Z[-rc.N] 输出目录 系统 构建类型 Go 命令' >&2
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
mkdir "$work/package"
CGO_ENABLED=0 GOOS="$os" GOARCH=amd64 GOAMD64=v1 GOTOOLCHAIN=local "$go" build -trimpath \
  -ldflags "-X main.version=$version -X main.build=$build -X main.releaseKey=$PUBLIC_KEY" -o "$work/package/$exe" ./cmd/t-one-agent
if [[ $os == linux ]]; then "$work/package/$exe" version; fi
chmod 0755 "$work/package/$exe"
tar --format=ustar -czf "$asset.tar.gz" -C "$work/package" "$exe"
size=$(wc -c < "$asset.tar.gz")
hash=$(sha256sum "$asset.tar.gz" | cut -d' ' -f1)
jq -cn --arg channel "$channel" --arg version "$version" --arg os "$os" --arg build "$build" --arg minKernel "$baseline" --arg sha256 "$hash" --argjson size "$size" \
  '{schema:1,channel:$channel,version:$version,os:$os,arch:"amd64",build:$build,minKernel:$minKernel,protocolMin:1,protocolMax:1,size:$size,sha256:$sha256}' > "$asset.manifest.json"
openssl pkeyutl -sign -rawin -inkey "$key" -in "$asset.manifest.json" -out "$asset.manifest.sig"
openssl pkeyutl -verify -rawin -pubin -keyform DER -inkey "$work/pinned.der" -in "$asset.manifest.json" -sigfile "$asset.manifest.sig"
(cd "$2"; sha256sum "$profile.tar.gz" "$profile.manifest.json" "$profile.manifest.sig" >> SHA256SUMS)
