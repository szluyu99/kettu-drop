package main

import (
	"bytes"
	"crypto/rand"
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	qr "github.com/skip2/go-qrcode"
)

//go:embed phone.html
var html []byte

//go:embed sha256.js
var hashBundle []byte
var page = bytes.Replace(html, []byte("/* hash bundle */"), hashBundle, 1)

const (
	maxChunk     int64 = 64 << 20
	minChunk     int64 = 4 << 20
	initialChunk int64 = 8 << 20
	maxUpload    int64 = (1 << 53) - 1
)

type Msg = map[string]any

var out sync.Mutex

func emit(m Msg) { out.Lock(); defer out.Unlock(); json.NewEncoder(os.Stdout).Encode(m) }

func fail(s string) { emit(Msg{"type": "error", "text": s}) }

type transfer struct {
	mu                       sync.Mutex
	srv                      *http.Server
	dest, host, key, code    string
	addresses                []string
	offline, moved           bool
	name, done, note         string
	lengths                  []int64
	checks                   []uint32
	size, offset             int64
	until                    time.Time
	file                     *os.File
	sending, closed          bool
	modified                 time.Time
	slot                     chan struct{}
	ahead                    bool
	partial                  partialBlock
	buffer                   []byte
	event                    func(Msg)
	owner                    string
	revision                 int64
	lease, started, lastTest time.Time
	recent                   []receipt
	rates                    Msg
	readers                  int
	fingerprint              string
	times                    blockTimes
	timing                   string
}

func (s *transfer) status() Msg {
	return Msg{
		"name": s.name, "size": s.size, "until": s.until.Unix(),
		"offset": s.offset, "chunk": initialChunk, "done": s.done,
		"note": s.note, "download": s.sending, "revision": s.revision, "speed": s.rates, "timing": s.timing,
	}
}

func (s *transfer) report(kind string) {
	m := s.status()
	m["type"] = kind
	m["url"] = "http://" + s.host + s.key
	m["qr"] = s.code
	m["folder"] = s.dest
	m["networks"] = s.addresses
	m["offline"] = s.offline
	m["moved"] = s.moved
	m["reading"] = s.readers > 0
	if !s.started.IsZero() {
		m["start"] = s.started.UnixMilli()
	}
	if s.done != "" {
		m["stamp"] = s.fingerprint
		if len(s.recent) > 0 {
			m["receivedFolder"] = s.recent[0].Folder
		}
	}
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

func networks() []string {
	all, _ := net.Interfaces()
	var found []string
	for _, v := range all {
		if v.Flags&net.FlagUp == 0 || !strings.HasPrefix(v.Name, "en") {
			continue
		}
		addresses, _ := v.Addrs()
		for _, a := range addresses {
			ip, _, _ := net.ParseCIDR(a.String())
			if ip.To4() != nil && ip.IsPrivate() {
				if v.Name == "en0" {
					found = append([]string{ip.String()}, found...)
				} else {
					found = append(found, ip.String())
				}
			}
		}
	}
	return found
}

func start(ip, dest, path string) (*transfer, error) {
	if ip == "" {
		return nil, fmt.Errorf("请连接 Wi-Fi 或有线局域网")
	}
	s := &transfer{
		dest: dest, checks: []uint32{}, lengths: []int64{}, event: emit,
		until: time.Now().Add(time.Hour), slot: make(chan struct{}, 1),
		addresses: networks(),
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
	if err := s.listen(ip); err != nil {
		s.close()
		return nil, err
	}
	return s, nil
}

// Build a fresh endpoint before retiring the old one. The file, verified offset,
// history and expiry belong to the transfer and survive an address change.
func (s *transfer) listen(ip string) error {
	raw := make([]byte, 24)
	if _, err := rand.Read(raw); err != nil {
		return err
	}
	key := "/" + base64.RawURLEncoding.EncodeToString(raw)
	l, err := net.Listen("tcp4", ip+":0")
	if err != nil {
		return err
	}
	host := l.Addr().String()
	png, err := qr.Encode("http://"+host+key, qr.Medium, 360)
	if err != nil {
		l.Close()
		return err
	}
	old := s.srv
	s.host, s.key, s.code = host, key, base64.StdEncoding.EncodeToString(png)
	s.srv = &http.Server{Handler: s, ReadHeaderTimeout: 8 * time.Second, ReadTimeout: 10 * time.Minute, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 16384}
	go s.srv.Serve(l)
	if old != nil {
		old.Close()
	}
	return nil
}

// Keep a valid choice even when the ordering of the network interfaces changes.
func (s *transfer) checkNetwork(ips []string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	ip, _, _ := net.SplitHostPort(s.host)
	if s.closed || s.readers > 0 || s.ahead || len(s.slot) > 0 {
		return ip
	}
	missing := !slices.Contains(ips, ip)
	changed := !slices.Equal(s.addresses, ips) || missing != s.offline
	if missing && len(ips) > 0 && s.listen(ips[0]) == nil {
		ip = ips[0]
		missing = false
		changed = true
		s.moved = true
		s.lease = time.Time{}
		if s.name == "" {
			s.owner = ""
		}
	}
	if changed {
		s.addresses = ips
		s.offline = missing
		s.report("state")
	}
	return ip
}

func localIP() string {
	ips := networks()
	if len(ips) > 0 {
		return ips[0]
	}
	return ""
}
