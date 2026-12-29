package main

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"hash/crc32"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func postStep(t *testing.T, s *transfer, step string, who string, rev int64, data []byte, size int64, want int, extra ...string) string {
	t.Helper()
	req := httptest.NewRequest("POST", "http://"+s.host+s.key, bytes.NewReader(data))
	req.RemoteAddr = "127.0.0.1:12345"
	for key, val := range map[string]any{"Name": "a.bin", "Step": step, "Upload": strings.Repeat(who, 32), "Revision": rev, "Offset": 0, "Size": size, "Index": 0, "CRC": crc32.ChecksumIEEE(data)} {
		req.Header.Set("X-"+key, fmt.Sprint(val))
	}
	for i := 0; i < len(extra); i += 2 {
		req.Header.Set("X-"+extra[i], extra[i+1])
	}
	w := httptest.NewRecorder()
	s.ServeHTTP(w, req)
	if w.Code != want {
		t.Fatalf("%s: got %d want %d: %s", step, w.Code, want, w.Body.String())
	}
	return w.Body.String()
}
func TestContinuousAndDuplicate(t *testing.T) {
	s := fixture(t, "")
	data := []byte("one")
	postStep(t, s, "chunk", "a", 0, data, 3, 200)
	postStep(t, s, "finish", "a", 0, nil, 3, 200)
	postStep(t, s, "next", "b", 0, nil, 3, 423)
	postStep(t, s, "next", "a", 0, nil, 3, 200)
	postStep(t, s, "next", "a", 0, nil, 3, 200)
	postStep(t, s, "chunk", "a", 0, data, 3, 423)
	postStep(t, s, "chunk", "b", 1, data, 3, 423)
	if !strings.Contains(postStep(t, s, "duplicate", "a", 1, nil, 3, 200), "candidate") {
		t.Fatal("no candidate")
	}
	if strings.Contains(postStep(t, s, "duplicate", "a", 1, nil, 3, 200, "Digest", fmt.Sprintf("%x", sha256.Sum256([]byte("two")))), "duplicate") {
		t.Fatal("false duplicate")
	}
	if !strings.Contains(postStep(t, s, "duplicate", "a", 1, nil, 3, 200, "Digest", fmt.Sprintf("%x", sha256.Sum256(data))), "duplicate") {
		t.Fatal("no duplicate")
	}
	postStep(t, s, "chunk", "a", 1, data, 3, 200)
	postStep(t, s, "finish", "a", 1, nil, 3, 200)
	if s.done != "a (1).bin" || len(s.recent) != 2 {
		t.Fatal(s.done)
	}
}
func TestCancelBigAndTimeout(t *testing.T) {
	s := fixture(t, "")
	data := make([]byte, minChunk)
	postStep(t, s, "chunk", "a", 0, data, 32<<30, 200)
	if time.Until(s.until) < 119*time.Minute {
		t.Fatal("missing idle deadline")
	}
	file := s.file.Name()
	postStep(t, s, "cancel", "b", 0, nil, 0, 423)
	postStep(t, s, "cancel", "a", 0, nil, 0, 200)
	postStep(t, s, "cancel", "a", 0, nil, 0, 200) // lost acknowledgement
	if _, err := os.Stat(file); !os.IsNotExist(err) {
		t.Fatal("not cleaned")
	}
	postStep(t, s, "chunk", "a", 0, data, 32<<30, 423)
	postStep(t, s, "chunk", "b", 1, []byte("OK"), 2, 200)
	postStep(t, s, "finish", "b", 1, nil, 2, 200)
}
func TestNativeProbe(t *testing.T) {
	s := fixture(t, "")
	data := make([]byte, probeSize)
	postStep(t, s, "probe", "a", 0, data, 0, 200)
	r := postStep(t, s, "disk", "a", 0, data, 0, 200, "Rate", "45000000", "Phone-Rate", "30000000")
	files, _ := os.ReadDir(s.dest)
	if len(files) > 0 || !strings.Contains(r, "45000000") || s.offset != 0 {
		t.Fatal(r)
	}
}
func TestLoopbackTransfer(t *testing.T) {
	s := fixture(t, "")
	data := bytes.Repeat([]byte{0x35}, 8<<20)
	size := len(data) * 8
	started := time.Now()
	for i := 0; i <= 8; i++ {
		step := "chunk"
		body := data
		if i == 8 {
			step = "finish"
			body = nil
		}
		req, _ := http.NewRequest("POST", "http://"+s.host+s.key, bytes.NewReader(body))
		for k, v := range map[string]any{"Name": "loop.bin", "Step": step, "Upload": strings.Repeat("a", 32), "Revision": 0, "Offset": i * len(data), "Index": i, "Size": size, "CRC": crc32.ChecksumIEEE(body)} {
			req.Header.Set("X-"+k, fmt.Sprint(v))
		}
		res, e := http.DefaultClient.Do(req)
		if e != nil {
			t.Fatal(e)
		}
		io.Copy(io.Discard, res.Body)
		res.Body.Close()
		if res.StatusCode != 200 {
			t.Fatal(res.StatusCode)
		}
	}
	t.Logf("native loopback %.1f MiB/s", 64/time.Since(started).Seconds())
	f, e := os.Open(filepath.Join(s.dest, "loop.bin"))
	if e != nil {
		t.Fatal(e)
	}
	defer f.Close()
	buf := make([]byte, len(data))
	for i := 0; i < 8; i++ {
		if _, e = io.ReadFull(f, buf); e != nil || !bytes.Equal(buf, data) {
			t.Fatal("content")
		}
	}
}

func TestReconnectBeforeFinish(t *testing.T) {
	s := fixture(t, "")
	postStep(t, s, "chunk", "a", 0, []byte("abc"), 3, 200)
	postStep(t, s, "finish", "b", 0, nil, 3, 423, "Index", "1")
	s.lease = time.Now().Add(-time.Second)
	postStep(t, s, "finish", "b", 0, nil, 3, 409)
	result := postStep(t, s, "finish", "b", 0, nil, 3, 200, "Index", "1")
	if s.done != "a.bin" || strings.Contains(result, "checks") {
		t.Fatal(result)
	}
	postStep(t, s, "next", "b", 0, nil, 3, 200)
}

func TestPartialRecovery(t *testing.T) {
	s := fixture(t, "")
	data := []byte("abcdefghi")
	checksum := fmt.Sprint(crc32.ChecksumIEEE(data))
	// A broken request advertises more bytes than it delivers.
	cut := func(skip, end int) {
		req := httptest.NewRequest("POST", "http://"+s.host+s.key, bytes.NewReader(data[skip:end]))
		req.RemoteAddr = "127.0.0.1:12345"
		req.ContentLength = int64(len(data) - skip)
		for k, v := range map[string]string{"Name": "a.bin", "Revision": "0", "Upload": strings.Repeat("a", 32), "Step": "chunk", "Index": "0", "Size": "9", "CRC": checksum} {
			req.Header.Set("X-"+k, v)
		}
		if skip > 0 {
			req.Header.Set("X-Skip", fmt.Sprint(skip))
		}
		w := httptest.NewRecorder()
		s.ServeHTTP(w, req)
		if w.Code != 408 || s.offset != 0 || s.partial.written != int64(end) {
			t.Fatal(w.Code, s.offset, s.partial.written)
		}
	}
	probe := func(want string) {
		got := postStep(t, s, "recover", "a", 0, nil, 9, 200, "Length", "9", "CRC", checksum)
		if strings.TrimSpace(got) != want {
			t.Fatal(got)
		}
	}
	cut(0, 3)
	probe(`{"skip":3}`)
	postStep(t, s, "recover", "b", 0, nil, 9, 423, "Length", "9", "CRC", checksum)
	postStep(t, s, "recover", "a", 1, nil, 9, 423, "Length", "9", "CRC", checksum)
	postStep(t, s, "chunk", "a", 0, data[2:], 9, 422, "Skip", "2", "CRC", checksum)
	cut(3, 6)
	probe(`{"skip":6}`)
	postStep(t, s, "chunk", "a", 0, []byte("bad"), 9, 422, "Skip", "6", "CRC", checksum)
	probe(`{"skip":0}`)
	cut(0, 5)
	postStep(t, s, "chunk", "a", 0, data[5:], 9, 200, "Skip", "5", "CRC", checksum)
	probe(`{"next":1}`)
	postStep(t, s, "recover", "a", 0, nil, 9, 409, "Length", "9", "CRC", "0")
	postStep(t, s, "finish", "a", 0, nil, 9, 200)
	got, err := os.ReadFile(filepath.Join(s.dest, s.done))
	if err != nil || !bytes.Equal(data, got) {
		t.Fatal(err, got)
	}
}

func TestReceiptTiming(t *testing.T) {
	s := fixture(t, "")
	postStep(t, s, "chunk", "a", 0, []byte("abc"), 3, 200)
	postStep(t, s, "finish", "a", 0, nil, 3, 200, "Measured", "1", "Prepare-Us", "1234", "Confirm-Us", "4580")
	for _, part := range []string{"共 1 块", "1.2 ms", "4.6 ms", "Mac 校验", "写入磁盘"} {
		if !strings.Contains(s.timing, part) {
			t.Fatal(part, s.timing)
		}
	}
	first := s.timing
	postStep(t, s, "finish", "a", 0, nil, 3, 200)
	if s.timing != first {
		t.Fatal("second finish changed telemetry")
	}
	postStep(t, s, "next", "a", 0, nil, 3, 200)
	if s.timing != "" || s.times != (blockTimes{}) {
		t.Fatal("timing not reset")
	}
	postStep(t, s, "chunk", "a", 1, []byte("xyz"), 3, 200)
	postStep(t, s, "finish", "a", 1, nil, 3, 200, "Measured", "1", "Prepare-Us", "NaN", "Confirm-Us", "4580")
	if strings.Contains(s.timing, "手机") || !strings.Contains(s.timing, "Mac 校验") {
		t.Fatal(s.timing)
	}
}

func TestChangeFolderKeepsEndpointAndPinsActiveFile(t *testing.T) {
	s := fixture(t, "")
	old, key, host := s.dest, s.key, s.host
	dir := t.TempDir()
	if !s.changeFolder(dir) || s.key != key || s.host != host {
		t.Fatal("idle change rotated the endpoint")
	}
	postStep(t, s, "chunk", "a", 0, []byte("first"), 5, 200)
	if s.changeFolder(old) {
		t.Fatal("redirected an upload")
	}
	postStep(t, s, "finish", "a", 0, nil, 5, 200)
	if !s.changeFolder(old) {
		t.Fatal("failed after receipt")
	}
	postStep(t, s, "next", "a", 0, nil, 5, 200)
	postStep(t, s, "chunk", "a", 1, []byte("second"), 6, 200)
	postStep(t, s, "finish", "a", 1, nil, 6, 200)
	for root, want := range map[string]string{dir: "first", old: "second"} {
		got, e := os.ReadFile(filepath.Join(root, "a.bin"))
		if e != nil || string(got) != want {
			t.Fatal("wrong file location", e)
		}
	}
}
