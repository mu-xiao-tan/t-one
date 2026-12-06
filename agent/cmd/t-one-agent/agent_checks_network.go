package main

import (
	"context"
	"crypto/tls"
	"errors"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
)

func validNetworkCheck(target client.CheckTarget) bool {
	// 新检测有独立的域名、端口字段，不受旧版完整 URL 长度的限制。
	if !validCheckHost(target.Host) || target.Port == 0 || target.Name != "" {
		return false
	}
	if target.Kind == "tcp" {
		return target.Scheme == "" && target.Path == "" && target.StatusMin == 0 && target.StatusMax == 0
	}
	if target.Kind != "http" || target.Scheme != "https" && target.Scheme != "http" ||
		target.StatusMin < 100 || target.StatusMax > 599 || target.StatusMin > target.StatusMax ||
		len(target.Path) > 240 || !strings.HasPrefix(target.Path, "/") ||
		strings.ContainsAny(target.Path, `\?#`) {
		return false
	}
	for i := range len(target.Path) {
		if target.Path[i] <= 32 || target.Path[i] >= 127 {
			return false
		}
	}
	_, err := url.PathUnescape(target.Path)
	return err == nil
}

func validCheckHost(host string) bool {
	dot := strings.LastIndexByte(host, '.')
	if dot < 1 || dot+1 == len(host) || len(host) > 253 {
		return false
	}
	tld := host[dot+1:]
	if tld[0] < 'a' || tld[0] > 'z' {
		return false
	}
	switch tld {
	case "alt", "arpa", "example", "internal", "invalid", "lan", "local", "localdomain", "localhost", "onion", "test":
		return false
	}
	for label := range strings.SplitSeq(host, ".") {
		if len(label) == 0 || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for i := range len(label) {
			c := label[i]
			if !(c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '-') {
				return false
			}
		}
	}
	return true
}

func (network probeNetwork) runCheck(ctx context.Context, target client.CheckTarget) (string, int) {
	if !validNetworkCheck(target) {
		return "blocked", 0
	}
	// 先验证整个 DNS 答案，再向已验证的数字地址拨号；不能退回按域名拨号。
	addresses, err := network.lookup(ctx, "ip", target.Host+".")
	if err != nil || len(addresses) == 0 {
		return "unreachable", 0
	}
	if len(addresses) > 32 {
		return "blocked", 0
	}
	var v4, v6 netip.Addr
	for _, ip := range addresses {
		if !isPublicProbeIP(ip) {
			return "blocked", 0
		}
		ip = ip.Unmap()
		if ip.Is4() && !v4.IsValid() {
			v4 = ip
		} else if ip.Is6() && !v6.IsValid() {
			v6 = ip
		}
	}
	if target.Kind == "tcp" {
		conn, err := network.dialCheck(ctx, target.Port, v4, v6)
		if err != nil {
			return "unreachable", 0
		}
		conn.Close()
		return "reachable", 0
	}
	address := net.JoinHostPort(target.Host, strconv.Itoa(int(target.Port)))
	transport := &http.Transport{
		DialContext: func(ctx context.Context, protocol, destination string) (net.Conn, error) {
			if protocol != "tcp" || destination != address {
				return nil, errors.New("检测套接字目标不匹配")
			}
			return network.dialCheck(ctx, target.Port, v4, v6)
		},
		TLSClientConfig:        &tls.Config{MinVersion: tls.VersionTLS12, ServerName: target.Host, RootCAs: network.roots},
		DisableKeepAlives:      true,
		DisableCompression:     true,
		MaxResponseHeaderBytes: 16 << 10,
	}
	defer transport.CloseIdleConnections()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, target.Scheme+"://"+address+target.Path, nil)
	if err != nil {
		return "blocked", 0
	}
	if target.LegacyAuthority != "" {
		request.Host = target.LegacyAuthority
	}
	// 直接 RoundTrip，不使用代理、认证、重定向或响应正文。
	response, err := transport.RoundTrip(request)
	if err != nil {
		return "unreachable", 0
	}
	response.Body.Close()
	if response.StatusCode < 100 || response.StatusCode > 599 {
		return "unreachable", 0
	}
	return "reachable", response.StatusCode
}

func (network probeNetwork) dialCheck(ctx context.Context, port uint16, v4, v6 netip.Addr) (net.Conn, error) {
	var lastErr error
	for _, ip := range [...]netip.Addr{v4, v6} {
		if ip.IsValid() {
			conn, err := network.dial(ctx, "tcp", netip.AddrPortFrom(ip, port).String())
			if err == nil {
				return conn, nil
			}
			lastErr = err
		}
	}
	return nil, lastErr
}
