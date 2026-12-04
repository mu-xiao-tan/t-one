package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"testing"
)

func TestHTTPSProbeBlocksEntireMixedDNSAnswerAndNonPublicTargets(t *testing.T) {
	public := netip.AddrFrom4([4]byte{8, 8, 8, 8})
	for _, blocked := range []netip.Addr{
		netip.MustParseAddr("127.0.0.1"), netip.MustParseAddr("10.0.0.1"), netip.MustParseAddr("::ffff:169.254.169.254"),
		netip.MustParseAddr("100.64.0.1"), netip.MustParseAddr("192.0.2.1"), netip.MustParseAddr("64:ff9b::a00:1"), netip.MustParseAddr("2001:db8::2"),
		netip.AddrFrom16([16]byte{0x20, 0x02, 0x0a, 0x01}), netip.AddrFrom4([4]byte{168, 63, 129, 16}), netip.MustParseAddr("fe80::1%eth0"),
	} {
		t.Run(blocked.String(), func(t *testing.T) {
			lookup := func(_ context.Context, network, host string) ([]netip.Addr, error) {
				if network != "ip" || host != "status.company.net." {
					t.Fatalf("unexpected lookup %s %s", network, host)
				}
				return []netip.Addr{public, blocked}, nil
			}
			dial := func(context.Context, string, string) (net.Conn, error) {
				t.Error("a mixed DNS response must not open any socket")
				return nil, errors.New("unexpected dial")
			}
			got := (probeNetwork{lookup: lookup, dial: dial}).get(context.Background(), "https://status.company.net/health")
			if got.Error == nil || *got.Error != "blocked" || got.Status != nil || got.DurationMS != nil {
				t.Fatalf("mixed DNS outcome = %+v", got)
			}
		})
	}
	for _, target := range []string{"http://status.company.net/", "https://status.company.net:8443/", "https://status.company.net./", "https://user@status.company.net/", "https://status.company.net/?", "https://status.company.net/#", "https://127.0.0.1/", "https://status.local/"} {
		t.Run(target, func(t *testing.T) {
			got := (probeNetwork{}).get(context.Background(), target)
			if got.Error == nil || *got.Error != "blocked" {
				t.Fatalf("unsupported target got %+v", got)
			}
		})
	}
}

func TestHTTPSProbePinsSocketAndRejectsUntrustedCertificate(t *testing.T) {
	hello := make(chan string, 1)
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		t.Error("HTTP request reached an untrusted TLS endpoint")
		w.WriteHeader(http.StatusOK)
	}))
	server.TLS = &tls.Config{GetConfigForClient: func(info *tls.ClientHelloInfo) (*tls.Config, error) {
		hello <- info.ServerName
		return nil, nil
	}}
	server.StartTLS()
	defer server.Close()
	t.Setenv("HTTPS_PROXY", "http://127.0.0.1:1")
	public := netip.AddrFrom4([4]byte{8, 8, 4, 4})
	calls := 0
	lookup := func(context.Context, string, string) ([]netip.Addr, error) {
		calls++
		return []netip.Addr{public}, nil
	}
	dialed := make(chan string, 1)
	dial := func(ctx context.Context, network, address string) (net.Conn, error) {
		dialed <- address
		return (&net.Dialer{}).DialContext(ctx, network, server.Listener.Addr().String())
	}
	got := (probeNetwork{lookup: lookup, dial: dial, roots: x509.NewCertPool()}).get(context.Background(), "https://status.company.net:443/check")
	if calls != 1 || got.Error == nil || *got.Error != "unreachable" || got.Status != nil {
		t.Fatalf("certificate failure outcome = %+v, DNS calls = %d", got, calls)
	}
	select {
	case address := <-dialed:
		if address != netip.AddrPortFrom(public, 443).String() {
			t.Fatalf("dial destination = %q, want checked public IP:443", address)
		}
	default:
		t.Fatal("probe did not dial the checked address")
	}
	select {
	case name := <-hello:
		if name != "status.company.net" {
			t.Fatalf("TLS ServerName = %q, want configured DNS name", name)
		}
	default:
		t.Fatal("probe did not perform TLS handshake")
	}
}

func TestHTTPSProbeDoesNotFollowRedirectOrWaitForBody(t *testing.T) {
	requests := make(chan string, 2)
	releaseBody := make(chan struct{})
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests <- r.URL.Path
		if r.Method != http.MethodGet || r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" || r.ContentLength != 0 {
			t.Errorf("unexpected HTTPS probe request: %s with size %d", r.Method, r.ContentLength)
		}
		w.Header().Set("Location", "https://example.com/should-not-follow")
		w.WriteHeader(http.StatusFound)
		w.(http.Flusher).Flush()
		<-releaseBody // The body remains unavailable until after the probe result is asserted.
	}))
	defer server.Close()
	defer close(releaseBody)
	roots := x509.NewCertPool()
	roots.AddCert(server.Certificate())
	name := server.Certificate().DNSNames[0]
	lookup := func(_ context.Context, _, host string) ([]netip.Addr, error) {
		if host != name+"." {
			return nil, errors.New("unexpected redirect lookup")
		}
		return []netip.Addr{netip.AddrFrom4([4]byte{8, 8, 8, 8})}, nil
	}
	dial := func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, server.Listener.Addr().String())
	}
	got := (probeNetwork{lookup: lookup, dial: dial, roots: roots}).get(context.Background(), "https://"+name+"/check")
	if got.Error != nil || got.Status == nil || *got.Status != http.StatusFound || got.DurationMS == nil || *got.DurationMS >= probeTimeout.Milliseconds() {
		t.Fatalf("probe should report the redirect response without following it or reading the body: %+v", got)
	}
	select {
	case path := <-requests:
		if path != "/check" {
			t.Fatalf("unexpected probe path %q", path)
		}
	default:
		t.Fatal("server did not receive the probe")
	}
	select {
	case path := <-requests:
		t.Fatalf("unexpected second probe %q", path)
	default:
	}
}
