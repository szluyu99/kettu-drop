package main

import (
	"bytes"
	"fmt"
	"hash/crc32"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestLostResponseAndCorruptedRetry(t *testing.T) {
	s := fixture(t, "")
	original := []byte("abc")
	post := func(data string, expected int) {
		req := httptest.NewRequest("POST", "http://"+s.host+s.key, bytes.NewBufferString(data))
		req.RemoteAddr = "127.0.0.1:4181"
		req.Header.Set("X-Upload", strings.Repeat("a", 32))
		req.Header.Set("X-Revision", "0")
		req.Header.Set("X-Name", "test.bin")
		req.Header.Set("X-Size", "3")
		req.Header.Set("X-Step", "chunk")
		req.Header.Set("X-Index", "0")
		req.Header.Set("X-CRC", fmt.Sprint(crc32.ChecksumIEEE(original)))
		w := httptest.NewRecorder()
		s.ServeHTTP(w, req)
		if w.Code != expected {
			t.Fatalf("HTTP %d, want %d", w.Code, expected)
		}
	}
	post("abc", 200)
	post("abd", 422)
	post("abc", 200)
	if len(s.checks) != 1 || s.offset != 3 {
		t.Fatal("retry changed progress")
	}
	part := s.file.Name()
	s.close()
	if _, err := os.Stat(part); !os.IsNotExist(err) {
		t.Fatal("partial upload was not removed")
	}
}

func TestChangedDownloadAndAccessScope(t *testing.T) {
	path := filepath.Join(t.TempDir(), "sample")
	if err := os.WriteFile(path, []byte("abc"), 0600); err != nil {
		t.Fatal(err)
	}
	s := fixture(t, path)
	if err := os.WriteFile(path, []byte("def"), 0600); err != nil {
		t.Fatal(err)
	}
	then := time.Now().Add(-time.Hour)
	if err := os.Chtimes(path, then, then); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		host, origin, remote, path string
		want                       int
	}{
		{s.host, "", "127.0.0.1:9911", s.key + "/file", http.StatusConflict},
		{s.host, "", "127.0.0.1:9911", "/wrong", 404},
		{s.host, "https://example.org", "127.0.0.1:9911", s.key, 404},
		{"example.org", "", "127.0.0.1:9911", s.key, 404},
		{s.host, "", "192.0.2.1:9911", s.key, 404},
	} {
		r := httptest.NewRequest("GET", "http://"+tc.host+tc.path, nil)
		r.RemoteAddr = tc.remote
		r.Header.Set("Origin", tc.origin)
		w := httptest.NewRecorder()
		s.ServeHTTP(w, r)
		if w.Code != tc.want {
			t.Fatalf("HTTP %d, want %d", w.Code, tc.want)
		}
	}
}

func TestVariableChunksResume(t *testing.T) {
	s := fixture(t, "")
	const total = 12<<20 + 3
	post := func(index int, offset int64, data []byte, want int) {
		t.Helper()
		r := httptest.NewRequest("POST", "http://"+s.host+s.key, bytes.NewReader(data))
		r.RemoteAddr = "127.0.0.1:3211"
		for k, v := range map[string]any{"Upload": strings.Repeat("a", 32), "Revision": 0, "Name": "mixed", "Step": "chunk", "Size": total, "Index": index, "Offset": offset, "CRC": crc32.ChecksumIEEE(data)} {
			r.Header.Set("X-"+k, fmt.Sprint(v))
		}
		w := httptest.NewRecorder()
		s.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("status %d: %s", w.Code, w.Body.String())
		}
	}
	a, b := bytes.Repeat([]byte{1}, 8<<20), bytes.Repeat([]byte{2}, 4<<20)
	post(0, 0, a, 200)
	post(1, 1, b, 409)
	post(1, 8<<20, b[:123], 409)
	post(1, 8<<20, b, 200)
	post(0, 0, a, 200)
	if s.offset != 12<<20 || len(s.lengths) != 2 || s.lengths[1] != 4<<20 {
		t.Fatal("bad resume offset")
	}
	post(2, s.offset, []byte("end"), 200)
	if s.offset != total {
		t.Fatal("short tail")
	}
}
