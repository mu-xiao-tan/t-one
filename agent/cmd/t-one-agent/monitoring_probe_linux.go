package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"time"
	"unicode"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
)

const probeTimeout = 4 * time.Second

var probeResolver = &net.Resolver{PreferGo: true, StrictErrors: true}

var probePublicIPv6 = netip.PrefixFrom(netip.AddrFrom16([16]byte{0x20}), 3)

// IsGlobalUnicast includes many non-public and special-purpose networks.
// The ranges below include the IANA special-purpose registries inside the
// otherwise routable space, plus virtual platform service addresses.
var probeSpecialNetworks = [...]netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"), netip.MustParsePrefix("10.0.0.0/8"),
	netip.MustParsePrefix("100.64.0.0/10"), netip.MustParsePrefix("127.0.0.0/8"),
	netip.MustParsePrefix("169.254.0.0/16"),
	netip.MustParsePrefix("172.16.0.0/12"), netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("192.0.2.0/24"), netip.PrefixFrom(netip.AddrFrom4([4]byte{192, 31, 196, 0}), 24),
	netip.PrefixFrom(netip.AddrFrom4([4]byte{192, 52, 193, 0}), 24), netip.PrefixFrom(netip.AddrFrom4([4]byte{192, 88, 99, 0}), 24),
	netip.MustParsePrefix("192.168.0.0/16"), netip.PrefixFrom(netip.AddrFrom4([4]byte{192, 175, 48, 0}), 24),
	netip.MustParsePrefix("198.18.0.0/15"), netip.MustParsePrefix("198.51.100.0/24"),
	netip.PrefixFrom(netip.AddrFrom4([4]byte{168, 63, 129, 16}), 32), // Azure platform virtual IP
	netip.MustParsePrefix("203.0.113.0/24"), netip.MustParsePrefix("240.0.0.0/4"),
	netip.PrefixFrom(netip.AddrFrom16([16]byte{0x20, 0x01}), 23), // IETF protocol assignments
	netip.MustParsePrefix("2001:db8::/32"),
	netip.PrefixFrom(netip.AddrFrom16([16]byte{0x20, 0x02}), 16),                         // 6to4
	netip.PrefixFrom(netip.AddrFrom16([16]byte{0x26, 0x20, 0x00, 0x4f, 0x80, 0x00}), 48), // AS112
	netip.PrefixFrom(netip.AddrFrom16([16]byte{0x3f, 0xff}), 20),                         // documentation
}

func isPublicProbeIP(ip netip.Addr) bool {
	ip = ip.Unmap()
	if !ip.IsGlobalUnicast() || ip.Zone() != "" || (ip.Is6() && !probePublicIPv6.Contains(ip)) {
		return false
	}
	for _, blocked := range probeSpecialNetworks {
		if blocked.Contains(ip) {
			return false
		}
	}
	return true
}

func probeHost(target string) (string, bool) {
	u, err := url.Parse(target)
	if err != nil || len(target) > 240 || !strings.HasPrefix(target, "https://") || u.User != nil || u.Opaque != "" || strings.ContainsAny(target, "\\?#") || strings.IndexFunc(target, unicode.IsSpace) >= 0 {
		return "", false
	}
	host := u.Hostname()
	if u.Host != host && u.Host != host+":443" {
		return "", false
	}
	host = strings.ToLower(host)
	domain, tld, dot := strings.Cut(host, ".")
	if !dot || domain == "" || len(host) > 253 || net.ParseIP(host) != nil {
		return "", false
	}
	tld = tld[strings.LastIndexByte(tld, '.')+1:]
	switch tld {
	case "alt", "arpa", "example", "internal", "invalid", "lan", "local", "localdomain", "localhost", "onion", "test":
		return "", false
	}
	if len(tld) == 0 || tld[0] < 'a' || tld[0] > 'z' {
		return "", false
	}
	for label := range strings.SplitSeq(host, ".") {
		if len(label) == 0 || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return "", false
		}
		for i := range len(label) {
			c := label[i]
			if !(c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '-') {
				return "", false
			}
		}
	}
	return host, true
}

type probeNetwork struct {
	lookup func(context.Context, string, string) ([]netip.Addr, error)
	dial   func(context.Context, string, string) (net.Conn, error)
	roots  *x509.CertPool // nil selects system trust
}

func (network probeNetwork) get(ctx context.Context, target string) client.MonitoringProbe {
	result := client.MonitoringProbe{URL: target}
	blocked, unreachable := "blocked", "unreachable"
	host, ok := probeHost(target)
	if !ok {
		result.Error = &blocked
		return result
	}
	started := time.Now()
	ctx, cancel := context.WithTimeout(ctx, probeTimeout)
	defer cancel()
	// Fully qualify the lookup to avoid resolver search domains. Never dial a hostname.
	addresses, err := network.lookup(ctx, "ip", host+".")
	if err != nil || len(addresses) == 0 {
		result.Error = &unreachable
		return result
	}
	if len(addresses) > 32 {
		result.Error = &blocked
		return result
	}
	var v4, v6 netip.Addr
	for _, ip := range addresses {
		if !isPublicProbeIP(ip) {
			result.Error = &blocked
			return result
		}
		ip = ip.Unmap()
		if ip.Is4() && !v4.IsValid() {
			v4 = ip
		} else if ip.Is6() && !v6.IsValid() {
			v6 = ip
		}
	}
	transport := &http.Transport{
		DialContext: func(ctx context.Context, protocol, addr string) (net.Conn, error) {
			if !strings.EqualFold(addr, host+":443") {
				return nil, errors.New("unexpected probe socket destination")
			}
			var dialErr error
			for _, ip := range [...]netip.Addr{v4, v6} {
				if ip.IsValid() {
					conn, err := network.dial(ctx, protocol, netip.AddrPortFrom(ip, 443).String())
					if err == nil {
						return conn, nil
					}
					dialErr = err
				}
			}
			return nil, dialErr
		},
		TLSClientConfig:        &tls.Config{MinVersion: tls.VersionTLS12, ServerName: host, RootCAs: network.roots},
		DisableKeepAlives:      true,
		DisableCompression:     true,
		MaxResponseHeaderBytes: 16 << 10,
	}
	defer transport.CloseIdleConnections()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		result.Error = &blocked
		return result
	}
	// A bare RoundTrip sends no cookies or authorization, follows no redirects and reads no body.
	response, err := transport.RoundTrip(request)
	if err != nil {
		result.Error = &unreachable
		return result
	}
	response.Body.Close()
	if response.StatusCode < 100 || response.StatusCode > 599 {
		result.Error = &unreachable
		return result
	}
	duration := time.Since(started).Milliseconds()
	result.Status, result.DurationMS = &response.StatusCode, &duration
	return result
}
