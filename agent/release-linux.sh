#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 2 || ! $1 =~ ^agent-v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-rc\.[1-9][0-9]*)?$ ]]; then
  echo '用法：bash release-linux.sh agent-vX.Y.Z[-rc.N] 输出目录' >&2
  exit 1
fi
version=${1#agent-v}
baseline=4.18.0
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
profile=t-one-agent-linux-amd64-standard
asset="$2/$profile"
mkdir "$work/package"
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 GOAMD64=v1 go build -trimpath \
  -ldflags "-X main.version=$version -X main.releaseKey=$PUBLIC_KEY" -o "$work/package/t-one-agent" ./cmd/t-one-agent
"$work/package/t-one-agent" version
chmod 0755 "$work/package/t-one-agent"
tar --format=ustar -czf "$asset.tar.gz" -C "$work/package" t-one-agent
size=$(wc -c < "$asset.tar.gz")
hash=$(sha256sum "$asset.tar.gz" | cut -d' ' -f1)
jq -cn --arg channel "$channel" --arg version "$version" --arg minKernel "$baseline" --arg sha256 "$hash" --argjson size "$size" \
  '{schema:1,channel:$channel,version:$version,os:"linux",arch:"amd64",build:"standard",minKernel:$minKernel,protocolMin:1,protocolMax:1,size:$size,sha256:$sha256}' > "$asset.manifest.json"
openssl pkeyutl -sign -rawin -inkey "$key" -in "$asset.manifest.json" -out "$asset.manifest.sig"
openssl pkeyutl -verify -rawin -pubin -keyform DER -inkey "$work/pinned.der" -in "$asset.manifest.json" -sigfile "$asset.manifest.sig"
(cd "$2"; sha256sum "$profile.tar.gz" "$profile.manifest.json" "$profile.manifest.sig" > SHA256SUMS)
