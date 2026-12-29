package main

import (
	"bytes"
	"encoding/json"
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

func fixture(t *testing.T, path string) *transfer {
	s, e := start("127.0.0.1", t.TempDir(), path)
	if e != nil {
		t.Fatal(e)
	}
	s.event = func(Msg) {}
	t.Cleanup(s.close)
	return s
}

func TestChunks(t *testing.T) {
	s := fixture(t, "")
	os.WriteFile(filepath.Join(s.dest, "a.zip"), []byte("old"), 0600)
	part := bytes.Repeat([]byte("x"), int(maxChunk))
	tail := []byte("end")
	post := func(step string, i int, body []byte, code int) {
		r := httptest.NewRequest("POST", "http://"+s.host+s.key, bytes.NewReader(body))
		r.RemoteAddr = "192.168.1.5:3210"
		r.Header.Set("X-Upload", strings.Repeat("a", 32))
		r.Header.Set("X-Revision", "0")
		r.Header.Set("X-Name", "a.zip")
		r.Header.Set("X-Size", fmt.Sprint(maxChunk+3))
		r.Header.Set("X-Index", fmt.Sprint(i))
		r.Header.Set("X-Step", step)
		r.Header.Set("X-CRC", fmt.Sprint(crc32.ChecksumIEEE(body)))
		if step == "chunk" && i == 1 {
			r.ContentLength = 3
		}
		w := httptest.NewRecorder()
		s.ServeHTTP(w, r)
		if w.Code != code {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	post("chunk", 0, part, 200)
	post("chunk", 0, part, 200)
	post("chunk", 1, tail[:1], 408)
	if s.offset != maxChunk {
		t.Fatal("lost offset")
	}
	post("finish", 1, nil, 409)
	post("chunk", 1, tail, 200)
	post("finish", 2, nil, 200)
	post("finish", 2, nil, 200)
	if !strings.Contains(s.note, "无法") || s.done != "a (1).zip" {
		t.Fatal(s.note, s.done)
	}
	result, _ := os.ReadFile(filepath.Join(s.dest, s.done))
	if !bytes.Equal(result, append(part, tail...)) {
		t.Fatal("corruption")
	}
	old, _ := os.ReadFile(filepath.Join(s.dest, "a.zip"))
	if string(old) != "old" {
		t.Fatal("overwritten")
	}
}

func TestShare(t *testing.T) {
	f := filepath.Join(t.TempDir(), "分享.txt")
	os.WriteFile(f, []byte("hello world"), 0600)
	s := fixture(t, f)
	for suffix, code := range map[string]int{"/file": 206, "/other": 404, "/file/x": 404, "": 200} {
		req, _ := http.NewRequest("GET", "http://"+s.host+s.key+suffix, nil)
		req.Header.Set("Range", "bytes=2-5")
		res, e := http.DefaultClient.Do(req)
		if e != nil {
			t.Fatal(e)
		}
		b, _ := io.ReadAll(res.Body)
		res.Body.Close()
		if res.StatusCode != code || code == 206 && string(b) != "llo " {
			t.Fatal(res.StatusCode)
		}
	}
	for _, bad := range []string{"../a", ".hidden", "a/b", "a:b", "x\\a", "x\n"} {
		if safe(bad) {
			t.Fatal("name", bad)
		}
	}
}

func TestPreview(t *testing.T) {
	if os.Getenv("DROP_PREVIEW") != "1" {
		t.Skip()
	}
	s := fixture(t, "")
	desktop := http.NewServeMux()
	desktop.Handle("/", http.FileServer(http.Dir("../sh.kettu/ui")))
	desktop.HandleFunc("/preview", func(w http.ResponseWriter, r *http.Request) {
		s.mu.Lock()
		defer s.mu.Unlock()
		html, _ := os.ReadFile("../sh.kettu/ui/index.html")
		m := s.status()
		m["qr"] = s.code
		m["url"] = "http://" + s.host + s.key
		m["offset"] = s.offset
		data, _ := json.Marshal(m)
		mock := `<script>window.kettu={theme:{mode:"light"},onTheme(){},onMessage(f){this.f=f},postMessage({action}){this.f({state:action==='stop'?{type:'off'}:` + string(data) + `,items:[]})}}</script>`
		io.WriteString(w, strings.Replace(string(html), "<head>", "<head>"+mock, 1))
	})
	t.Log("http://" + s.host + s.key)
	server := &http.Server{Addr: "127.0.0.1:51807", Handler: desktop}
	time.AfterFunc(5*time.Minute, func() { server.Close() })
	server.ListenAndServe()
}

func TestServiceExit(t *testing.T) {
	for _, mode := range []string{"expired", "stop", "eof", "noNetwork", "invalidReveal"} {
		t.Run(mode, func(t *testing.T) {
			commands := make(chan command, 4)
			ticks := make(chan time.Time)
			done := make(chan struct{})
			dest := t.TempDir()
			go func() {
				defer close(done)
				run(dest, commands, ticks, func() string {
					if mode == "noNetwork" {
						return ""
					}
					return "127.0.0.1"
				})
			}()
			if mode == "invalidReveal" {
				commands <- command{Action: "reveal", Name: "absent"}
			} else {
				commands <- command{Action: "receive"}
			}
			switch mode {
			case "expired":
				select {
				case ticks <- time.Now():
				case <-done:
					t.Fatal("early exit")
				case <-time.After(3 * time.Second):
					t.Fatal("timeout")
				}
				select {
				case ticks <- time.Now().Add(61 * time.Minute):
				case <-done:
					t.Fatal("expired too early")
				case <-time.After(3 * time.Second):
					t.Fatal("timeout")
				}
			case "stop":
				commands <- command{Action: "stop"}
			case "eof":
				close(commands)
			}
			select {
			case <-done:
			case <-time.After(3 * time.Second):
				t.Fatal("service still running")
			}
		})
	}
}
