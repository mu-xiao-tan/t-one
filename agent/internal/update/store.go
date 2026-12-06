package update

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"path"
	"strconv"
	"strings"
	"time"
)

const (
	OfficialStoreURL = "https://github.com/mu-xiao-tan/t-one/releases"
	officialMetadata = "https://api.github.com/repos/mu-xiao-tan/t-one/releases"
	releaseTagPrefix = "agent-v"
	maxMetadataBytes = 8 << 20
	maxManifestBytes = 16 << 10
	maxArchiveBytes  = 64 << 20
)

// Store trusts a build-supplied Ed25519 key, never a key or URL from device policy.
// An empty PreviewURL selects the official stable channel. URL overrides the
// official endpoint only for a loopback test server with an explicit client.
type Store struct {
	URL       string
	Client    *http.Client
	PublicKey ed25519.PublicKey
	// PreviewURL is the build-fixed HTTPS base for explicitly assigned preview assets.
	PreviewURL string
}

// Identity is the installed host and Agent build, not data from the release.
type Identity struct {
	OS, Arch, Build string
	Protocol        int
	Kernel          string // uname release, including any distributor suffix
}

type releaseStore struct {
	assets, metadata string
	client           http.Client
	key              ed25519.PublicKey
	official         bool
	preview          bool
}

type releaseTag struct {
	Tag        string `json:"tag_name"`
	Draft      *bool  `json:"draft"`
	Prerelease *bool  `json:"prerelease"`
}

func (r releaseTag) stable(version string) bool {
	return r.Tag == releaseTagPrefix+version && r.Draft != nil && !*r.Draft && r.Prerelease != nil && !*r.Prerelease
}

type manifest struct {
	Schema      int
	Channel     string
	Version     string
	OS          string
	Arch        string
	Build       string
	MinKernel   string
	ProtocolMin int
	ProtocolMax int
	Size        int64
	SHA256      string
}

type release struct {
	archive string
	size    int64
	digest  [32]byte
}

func (s Store) open() (releaseStore, error) {
	if len(s.PublicKey) != ed25519.PublicKeySize {
		return releaseStore{}, errors.New("no trusted Agent release signing key")
	}
	if s.PreviewURL != "" {
		base := strings.TrimSuffix(s.PreviewURL, "/")
		u, err := url.Parse(base)
		if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery ||
			u.Fragment != "" || strings.Contains(base, "#") || u.RawPath != "" || (u.Path != "" && path.Clean(u.Path) != u.Path) {
			return releaseStore{}, errors.New("unsupported Agent preview release store URL")
		}
		r := releaseStore{assets: base, key: s.PublicKey, preview: true}
		r.configureClient(s.Client)
		return r, nil
	}
	base := s.URL
	if base == "" {
		base = OfficialStoreURL
	}
	base = strings.TrimSuffix(base, "/")
	r := releaseStore{assets: base, metadata: officialMetadata, key: s.PublicKey, official: base == OfficialStoreURL}
	if !r.official {
		u, err := url.Parse(base)
		if err != nil || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || u.RawPath != "" || path.Clean(u.Path) != u.Path && u.Path != "" ||
			(u.Scheme != "http" && u.Scheme != "https") || !net.ParseIP(u.Hostname()).IsLoopback() || s.Client == nil {
			return releaseStore{}, errors.New("unsupported Agent release store URL")
		}
		r.metadata = base
	}
	r.configureClient(s.Client)
	return r, nil
}

func (s *releaseStore) configureClient(client *http.Client) {
	if client != nil {
		s.client = *client
	}
	s.client.Jar = nil
	s.client.CheckRedirect = s.checkRedirect
}

func (s releaseStore) checkRedirect(req *http.Request, via []*http.Request) error {
	// The GitHub assets endpoint redirects to a signed, time-limited CDN URL.
	// Reject redirects for metadata, loopback tests, and elsewhere.
	if !s.official || len(via) >= 5 || via[0].URL.Host != "github.com" ||
		!strings.HasPrefix(via[0].URL.String(), s.assets+"/download/") ||
		req.URL.Scheme != "https" || req.URL.User != nil || req.URL.Fragment != "" {
		return errors.New("unexpected Agent release redirect")
	}
	switch req.URL.Host {
	case "release-assets.githubusercontent.com", "objects.githubusercontent.com", "github-releases.githubusercontent.com":
		return nil
	default:
		return errors.New("untrusted Agent release redirect host")
	}
}

func (s *releaseStore) get(ctx context.Context, address, accept string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, errors.New("invalid Agent release request")
	}
	req.Header.Set("Accept", accept)
	req.Header.Set("Accept-Encoding", "identity")
	res, err := s.client.Do(req)
	if err != nil {
		// net/http errors can include the CDN's signed URL.
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, errors.New("Agent release request failed")
	}
	if res.StatusCode != http.StatusOK || res.Uncompressed || (res.Header.Get("Content-Encoding") != "" && res.Header.Get("Content-Encoding") != "identity") {
		res.Body.Close()
		return nil, fmt.Errorf("Agent release request refused (HTTP %d or unexpected encoding)", res.StatusCode)
	}
	return res, nil
}

func (s *releaseStore) read(ctx context.Context, address, accept string, limit int64) ([]byte, error) {
	// 发布信息和签名体积小；大包下载单独使用更新命令的剩余时间。
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	res, err := s.get(ctx, address, accept)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.ContentLength > limit {
		return nil, errors.New("Agent release response exceeds size limit")
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err != nil || int64(len(data)) > limit {
		return nil, errors.New("Agent release response truncated or exceeds size limit")
	}
	return data, nil
}

func (s *releaseStore) resolve(ctx context.Context, target string) (string, error) {
	if s.preview {
		if !previewVersion(target) {
			return "", errors.New("preview update requires an explicit X.Y.Z-rc.N target (N ≥ 1)")
		}
		return target, nil
	}
	const accept = "application/vnd.github+json"
	if target != "" {
		if !stableVersion(target) {
			return "", errors.New("update target must be a stable SemVer version")
		}
		data, err := s.read(ctx, s.metadata+"/tags/"+releaseTagPrefix+target, accept, maxMetadataBytes)
		if err != nil {
			return "", err
		}
		var tag releaseTag
		if json.Unmarshal(data, &tag) != nil || !tag.stable(target) {
			return "", errors.New("requested Agent release is not a stable release")
		}
		return target, nil
	}

	// The repository publishes both app and Agent releases; GitHub's latest
	// endpoint can point to the app. Select the greatest stable Agent tag.
	var latest string
	for page := 1; page <= 10; page++ {
		data, err := s.read(ctx, s.metadata+"?per_page=100&page="+strconv.Itoa(page), accept, maxMetadataBytes)
		if err != nil {
			return "", err
		}
		var tags []releaseTag
		if json.Unmarshal(data, &tags) != nil || tags == nil || len(tags) > 100 {
			return "", errors.New("invalid Agent release list")
		}
		for _, tag := range tags {
			version, ok := strings.CutPrefix(tag.Tag, releaseTagPrefix)
			if ok && stableVersion(version) && tag.stable(version) && (latest == "" || compareVersion(version, latest) > 0) {
				latest = version
			}
		}
		if len(tags) < 100 {
			if latest == "" {
				return "", errors.New("no stable Agent release found")
			}
			return latest, nil
		}
	}
	return "", errors.New("Agent release list exceeds discovery limit")
}

func (s *releaseStore) verify(ctx context.Context, version string, host Identity) (release, error) {
	if !assetComponent(host.Arch) || host.Protocol < 1 ||
		!(host.OS == "linux" && host.Build == "standard" || host.OS == "windows" && (host.Build == "standard" || host.Build == "compat")) {
		return release{}, errors.New("invalid local Agent build identity")
	}
	base := s.assets + "/download/" + releaseTagPrefix + version + "/t-one-agent-" + host.OS + "-" + host.Arch + "-" + host.Build
	body, err := s.read(ctx, base+".manifest.json", "application/octet-stream", maxManifestBytes)
	if err != nil {
		return release{}, err
	}
	sig, err := s.read(ctx, base+".manifest.sig", "application/octet-stream", ed25519.SignatureSize)
	if err != nil {
		return release{}, err
	}
	if !ed25519.Verify(s.key, body, sig) {
		return release{}, errors.New("invalid Agent release signature")
	}
	m, err := decodeManifest(bytes.NewReader(body))
	if err != nil {
		return release{}, err
	}
	channel := "stable"
	if s.preview {
		channel = "preview"
	}
	if m.Schema != 1 || m.Channel != channel || m.Version != version || m.OS != host.OS || m.Arch != host.Arch || m.Build != host.Build {
		return release{}, errors.New("Agent release manifest target does not match this request and build")
	}
	kernel, _, _ := strings.Cut(host.Kernel, "-")
	kernel, _, _ = strings.Cut(kernel, "+")
	if !stableVersion(kernel) || !stableVersion(m.MinKernel) || compareVersion(kernel, m.MinKernel) < 0 || m.ProtocolMin < 1 || m.ProtocolMax < m.ProtocolMin || host.Protocol < m.ProtocolMin || host.Protocol > m.ProtocolMax {
		return release{}, errors.New("Agent release is incompatible with the kernel or device protocol")
	}
	suffix := ".tar.gz"
	if s.preview {
		// 开发服务器可能把 .gz 后缀当成传输编码解压；测试源提供原始签名压缩包。
		suffix = ".tgz"
	}
	out := release{archive: base + suffix, size: m.Size}
	if m.Size < 1 || m.Size > maxArchiveBytes || len(m.SHA256) != hex.EncodedLen(len(out.digest)) || strings.ToLower(m.SHA256) != m.SHA256 {
		return release{}, errors.New("invalid Agent release size or digest")
	}
	if _, err := hex.Decode(out.digest[:], []byte(m.SHA256)); err != nil {
		return release{}, errors.New("invalid Agent release digest")
	}
	return out, nil
}

func decodeManifest(r io.Reader) (manifest, error) {
	var m manifest
	dec := json.NewDecoder(r)
	invalid := errors.New("invalid Agent release manifest format")
	if token, err := dec.Token(); err != nil || token != json.Delim('{') {
		return m, invalid
	}
	fields := map[string]any{
		"schema": &m.Schema, "channel": &m.Channel, "version": &m.Version,
		"os": &m.OS, "arch": &m.Arch, "build": &m.Build, "minKernel": &m.MinKernel,
		"protocolMin": &m.ProtocolMin, "protocolMax": &m.ProtocolMax, "size": &m.Size, "sha256": &m.SHA256,
	}
	for dec.More() {
		token, err := dec.Token()
		key, ok := token.(string)
		dst, found := fields[key]
		if err != nil || !ok || !found || dec.Decode(dst) != nil {
			return m, invalid
		}
		delete(fields, key)
	}
	if token, err := dec.Token(); err != nil || token != json.Delim('}') || len(fields) != 0 {
		return m, invalid
	}
	if _, err := dec.Token(); err != io.EOF {
		return m, invalid
	}
	return m, nil
}

func assetComponent(s string) bool {
	return len(s) > 0 && len(s) <= 32 && strings.IndexFunc(s, func(c rune) bool {
		return (c < 'a' || c > 'z') && (c < '0' || c > '9') && c != '_'
	}) == -1
}

func stableVersion(v string) bool {
	if len(v) > 96 || strings.Count(v, ".") != 2 {
		return false
	}
	for _, part := range strings.SplitN(v, ".", 3) {
		if !numericVersionPart(part) {
			return false
		}
	}
	return true
}

func previewVersion(v string) bool {
	base, rc, ok := strings.Cut(v, "-rc.")
	return len(v) <= 96 && ok && rc != "0" && numericVersionPart(rc) && stableVersion(base)
}

func numericVersionPart(s string) bool {
	if len(s) == 0 || len(s) > 1 && s[0] == '0' {
		return false
	}
	for i := range len(s) {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

func installedVersion(v string) bool {
	base, rc, prerelease := strings.Cut(v, "-rc.")
	return len(v) <= 96 && stableVersion(base) && (!prerelease || numericVersionPart(rc))
}

// Arguments must already be valid versions. Compare component lengths before
// lexicographic order so long numeric components cannot overflow.
func compareVersion(a, b string) int {
	a, aRC, aPrerelease := strings.Cut(a, "-rc.")
	b, bRC, bPrerelease := strings.Cut(b, "-rc.")
	for range 3 {
		var x, y string
		x, a, _ = strings.Cut(a, ".")
		y, b, _ = strings.Cut(b, ".")
		if len(x) != len(y) {
			return len(x) - len(y)
		}
		if order := strings.Compare(x, y); order != 0 {
			return order
		}
	}
	if aPrerelease != bPrerelease {
		if aPrerelease {
			return -1
		}
		return 1
	}
	if aPrerelease {
		if len(aRC) != len(bRC) {
			return len(aRC) - len(bRC)
		}
		return strings.Compare(aRC, bRC)
	}
	return 0
}
