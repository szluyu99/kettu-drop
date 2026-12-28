package main

import (
	"crypto/rand"
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	qr "github.com/skip2/go-qrcode"
)

//go:embed phone.html
var page []byte

const (
	maxChunk     int64 = 64 << 20
	minChunk     int64 = 4 << 20
	initialChunk int64 = 8 << 20
	maxUpload    int64 = 8 << 30
)

type Msg = map[string]any

var out sync.Mutex

func emit(m Msg) { out.Lock(); defer out.Unlock(); json.NewEncoder(os.Stdout).Encode(m) }

func fail(s string) { emit(Msg{"type": "error", "text": s}) }

type transfer struct {
	mu                    sync.Mutex
	srv                   *http.Server
	dest, host, key, code string
	name, done, note      string
	lengths               []int64
	checks                []uint32
	size, offset          int64
	until                 time.Time
	file                  *os.File
	sending, closed       bool
	modified              time.Time
	slot                  chan struct{}
	event                 func(Msg)
}

func (s *transfer) status() Msg {
	return Msg{
		"name": s.name, "size": s.size, "until": s.until.Unix(),
		"checks": s.checks, "lengths": s.lengths, "offset": s.offset, "chunk": initialChunk, "done": s.done,
		"note": s.note, "download": s.sending,
	}
}

func (s *transfer) report(kind string) {
	m := s.status()
	m["type"] = kind
	delete(m, "checks")
	delete(m, "lengths")
	m["url"] = "http://" + s.host + s.key
	m["qr"] = s.code
	s.event(m)
}

func (s *transfer) close() {
	if s.srv != nil {
		s.srv.Close()
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return
	}
	s.closed = true
	if s.file != nil {
		s.file.Close()
		if !s.sending {
			os.Remove(s.file.Name())
		}
	}
}

func localIP() string {
	all, _ := net.Interfaces()
	var fallback string
	for _, v := range all {
		if v.Flags&net.FlagUp == 0 || !strings.HasPrefix(v.Name, "en") {
			continue
		}
		addresses, _ := v.Addrs()
		for _, a := range addresses {
			ip, _, _ := net.ParseCIDR(a.String())
			if ip.To4() != nil && ip.IsPrivate() {
				if v.Name == "en0" {
					return ip.String()
				}
				if fallback == "" {
					fallback = ip.String()
				}
			}
		}
	}
	return fallback
}

func start(ip, dest, path string) (*transfer, error) {
	if ip == "" {
		return nil, fmt.Errorf("请连接 Wi-Fi 或有线局域网")
	}
	raw := make([]byte, 24)
	if _, e := rand.Read(raw); e != nil {
		return nil, e
	}
	s := &transfer{
		dest: dest, checks: []uint32{}, lengths: []int64{}, event: emit,
		until: time.Now().Add(time.Hour), slot: make(chan struct{}, 1),
		key: "/" + base64.RawURLEncoding.EncodeToString(raw),
	}
	if path != "" {
		f, e := os.Open(path)
		if e != nil {
			return nil, e
		}
		st, e := f.Stat()
		if e != nil || !st.Mode().IsRegular() {
			f.Close()
			return nil, fmt.Errorf("请选择普通文件")
		}
		s.file = f
		s.size = st.Size()
		s.modified = st.ModTime()
		s.name = filepath.Base(path)
		s.sending = true
	}
	l, e := net.Listen("tcp4", ip+":0")
	if e != nil {
		s.close()
		return nil, e
	}
	s.host = l.Addr().String()
	png, e := qr.Encode("http://"+s.host+s.key, qr.Medium, 360)
	if e != nil {
		l.Close()
		s.close()
		return nil, e
	}
	s.code = base64.StdEncoding.EncodeToString(png)
	s.srv = &http.Server{Handler: s, ReadHeaderTimeout: 8 * time.Second, ReadTimeout: 10 * time.Minute, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 16384}
	go s.srv.Serve(l)
	return s, nil
}
