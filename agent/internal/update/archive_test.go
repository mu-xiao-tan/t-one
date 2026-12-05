package update

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"io"
	"net/http"
	"testing"
	"testing/synctest"
	"time"
)

type releaseTestTransport func(*http.Request) (*http.Response, error)

func (roundTrip releaseTestTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	return roundTrip(req)
}

func TestSlowReleaseArchiveCanFinishWithinUpdateDeadline(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		const payload = "signed archive bytes"
		client := &http.Client{Transport: releaseTestTransport(func(req *http.Request) (*http.Response, error) {
			// Simulate an archive arriving after the old two-minute cutoff.
			timer := time.NewTimer(150 * time.Second)
			defer timer.Stop()
			select {
			case <-req.Context().Done():
				return nil, req.Context().Err()
			case <-timer.C:
				return &http.Response{StatusCode: http.StatusOK, ContentLength: int64(len(payload)), Body: io.NopCloser(bytes.NewBufferString(payload))}, nil
			}
		})}
		store, err := (Store{Client: client, PublicKey: make(ed25519.PublicKey, ed25519.PublicKeySize)}).open()
		if err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithTimeout(t.Context(), 4*time.Minute)
		defer cancel()
		var got bytes.Buffer
		err = store.download(ctx, &got, release{archive: OfficialStoreURL + "/download/test.tar.gz", size: int64(len(payload)), digest: sha256.Sum256([]byte(payload))})
		if err != nil || got.String() != payload {
			t.Fatalf("download = %q, %v; want the verified archive", got.String(), err)
		}
	})
}
