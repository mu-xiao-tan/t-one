package main

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"sync/atomic"
	"testing"
	"time"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
)

func TestAgentCheckTCPRequiresOnePublicDestination(t *testing.T) {
	const host = "status.company.net"
	public := netip.MustParseAddr("8.8.4.4")
	target := client.CheckTarget{Kind: "tcp", Host: host, Port: 8443}
	lookupCalls, dialCalls := 0, 0
	network := probeNetwork{
		lookup: func(_ context.Context, protocol, fqdn string) ([]netip.Addr, error) {
			lookupCalls++
			if protocol != "ip" || fqdn != host+"." {
				t.Errorf("不符合预期的 DNS 查询 %q %q", protocol, fqdn)
			}
			return []netip.Addr{public}, nil
		},
		dial: func(_ context.Context, protocol, address string) (net.Conn, error) {
			dialCalls++
			if protocol != "tcp" || address != "8.8.4.4:8443" {
				t.Errorf("拨号目标 %q %q 不是指定的已验证 IP 和端口", protocol, address)
			}
			opened, peer := net.Pipe()
			peer.Close()
			return opened, nil
		},
	}
	if outcome, status := network.runCheck(context.Background(), target); outcome != "reachable" || status != 0 || lookupCalls != 1 || dialCalls != 1 {
		t.Fatalf("TCP outcome %s/%d; lookup=%d dial=%d", outcome, status, lookupCalls, dialCalls)
	}
	for _, invalid := range []string{"127.0.0.1", "status.company.net:22", "*.company.net", "user" + "@" + host, "a.net,b.net", "internal.local"} {
		modified := target
		modified.Host = invalid
		if outcome, _ := network.runCheck(context.Background(), modified); outcome != "blocked" {
			t.Errorf("无效目标 %q 未拦截：%s", invalid, outcome)
		}
	}
	for _, blocked := range []string{"10.0.0.4", "::ffff:169.254.169.254", "100.64.0.1", "2001:db8::2"} {
		network.lookup = func(context.Context, string, string) ([]netip.Addr, error) {
			return []netip.Addr{public, netip.MustParseAddr(blocked)}, nil
		}
		if outcome, _ := network.runCheck(context.Background(), target); outcome != "blocked" {
			t.Errorf("混合 DNS 答案 %q 未拦截：%s", blocked, outcome)
		}
	}
	if lookupCalls != 1 || dialCalls != 1 {
		t.Fatalf("无效目标触发网络访问：lookup=%d dial=%d", lookupCalls, dialCalls)
	}
}

func TestAgentCheckHTTPGetsOnlyHeadersFromPinnedEndpoint(t *testing.T) {
	release := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.RequestURI != "/health" || r.Host != "status.company.net:8088" || r.ContentLength != 0 ||
			r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" {
			t.Errorf("收到未预期的检测请求：%s %s %s", r.Method, r.Host, r.RequestURI)
		}
		w.Header().Set("Location", "http://other.company.net/redirected")
		w.WriteHeader(http.StatusFound)
		w.(http.Flusher).Flush()
		<-release
	}))
	defer server.Close()
	defer close(release)
	t.Setenv("HTTP_PROXY", "http://127.0.0.1:1")
	var lookups, dials atomic.Int32
	network := probeNetwork{
		lookup: func(_ context.Context, _, host string) ([]netip.Addr, error) {
			lookups.Add(1)
			if host != "status.company.net." {
				return nil, errors.New("禁止查询重定向域名")
			}
			return []netip.Addr{netip.MustParseAddr("8.8.4.4")}, nil
		},
		dial: func(ctx context.Context, network, address string) (net.Conn, error) {
			dials.Add(1)
			if network != "tcp" || address != "8.8.4.4:8088" {
				return nil, errors.New("检测未连接已验证的数字地址")
			}
			return (&net.Dialer{}).DialContext(ctx, network, server.Listener.Addr().String())
		},
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	target := client.CheckTarget{Kind: "http", Scheme: "http", Host: "status.company.net", Port: 8088, Path: "/health", StatusMin: 200, StatusMax: 299}
	if outcome, status := network.runCheck(ctx, target); outcome != "reachable" || status != 302 || lookups.Load() != 1 || dials.Load() != 1 {
		t.Fatalf("HTTP outcome %s/%d; lookup=%d dial=%d", outcome, status, lookups.Load(), dials.Load())
	}
}

func TestAgentCheckProcessAbsenceRequiresCompleteEnumeration(t *testing.T) {
	for _, tc := range []struct {
		found, complete bool
		want            string
	}{
		{true, true, "present"}, {true, false, "present"}, {false, true, "absent"}, {false, false, "incomplete"},
	} {
		if got := checkProcessOutcome(tc.found, tc.complete); got != tc.want {
			t.Errorf("found=%t complete=%t outcome=%s, want %s", tc.found, tc.complete, got, tc.want)
		}
	}
}

func TestAgentCheckNetworkFastMinimumDoesNotChangeProcessMinimum(t *testing.T) {
	assign := client.CheckAssignment{
		ID: "26ee9999-3a4e-46cb-8b62-eaa45aeb71cd", Revision: 1,
		IntervalSeconds: 10, TimeoutSeconds: 10,
		Target: client.CheckTarget{Kind: "tcp", Host: "status.company.net", Port: 443},
	}
	if !validCheckAssignments([]client.CheckAssignment{assign}) {
		t.Fatal("a 10-second TCP assignment was rejected")
	}
	assign.IntervalSeconds = 9
	if validCheckAssignments([]client.CheckAssignment{assign}) {
		t.Fatal("a 9-second TCP assignment was accepted")
	}
	assign.IntervalSeconds = 10
	assign.Target = client.CheckTarget{Kind: "process", Name: "worker", Match: "commandName"}
	if validCheckAssignments([]client.CheckAssignment{assign}) {
		t.Fatal("process assignments must retain the 30-second minimum")
	}
	assign.IntervalSeconds = 30
	if !validCheckAssignments([]client.CheckAssignment{assign}) {
		t.Fatal("a legacy-name process assignment was rejected")
	}
}
