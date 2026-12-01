package client_test

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
)

func TestUsesHTTPSApplicationBaseWithoutSendingCredentialsAcrossRedirects(t *testing.T) {
	var leaked bool
	other := httptest.NewTLSServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { leaked = true }))
	defer other.Close()
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data, _ := io.ReadAll(r.Body)
		if r.URL.Path != "/test/api/hostAgents/v1/enroll" || r.Header.Get("Authorization") != "" || !strings.Contains(string(data), "device-invite") {
			t.Errorf("wrong enrollment request to %s", r.URL.Path)
		}
		http.Redirect(w, r, other.URL, http.StatusTemporaryRedirect)
	}))
	defer server.Close()

	// Trust the test certificate without allowing redirects, like the default transport.
	c := server.Client()
	c.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	transport := client.Transport{Client: c}
	if _, err := transport.Enroll(context.Background(), server.URL+"/test", "device-invite"); err == nil || !strings.Contains(err.Error(), "307") {
		t.Fatalf("redirect should fail before enrollment, got %v", err)
	}
	if leaked {
		t.Fatal("redirect target received request")
	}
}

func TestAuthenticatedHeartbeatReadsBoundedResponse(t *testing.T) {
	const token = "an-opaque-device-credential-for-test"
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/main/api/hostAgents/v1/heartbeat" || r.Header.Get("Authorization") != "Bearer "+token {
			t.Errorf("unexpected request to %s", r.URL.Path)
		}
		if r.Header.Get("Content-Type") != "application/json" {
			t.Error("expected JSON")
		}
		fmt.Fprintln(w, `{"data":{"revision":2,"intervalSeconds":15,"update":null}}`)
	}))
	defer server.Close()
	transport := client.Transport{Client: server.Client()}
	policy, err := transport.Heartbeat(context.Background(), server.URL+"/main", token, client.Heartbeat{Version: "0.1.0", OS: "linux", Arch: "amd64", Build: "standard", AppliedRevision: 1, IntervalSeconds: 30})
	if err != nil || policy.Revision != 2 || policy.IntervalSeconds == nil || *policy.IntervalSeconds != 15 {
		t.Fatalf("device could not apply assigned 15s policy: %+v %v", policy, err)
	}
}
