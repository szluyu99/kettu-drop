package main

import (
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"time"
)

type receipt struct {
	Name, Original, Stamp, Folder, Note string
	Size                                int64
}

func stamp(f os.FileInfo) string { return strconv.FormatInt(f.ModTime().UnixNano(), 10) }
func validID(id string) bool     { _, err := hex.DecodeString(id); return len(id) == 32 && err == nil }
func (s *transfer) reset(owner string) {
	if s.file != nil {
		s.file.Close()
		os.Remove(s.file.Name())
		s.file = nil
	}
	s.name, s.done, s.note, s.fingerprint, s.owner = "", "", "", "", owner
	s.size, s.offset = 0, 0
	s.times, s.timing = blockTimes{}, ""
	s.partial = partialBlock{}
	s.checks, s.lengths = []uint32{}, []int64{}
	s.started, s.lease = time.Time{}, time.Time{}
	s.revision++
	s.until = time.Now().Add(10 * time.Minute)
	s.report("state")
}

// Only receipts from the selected destination can be matched or previewed.
func (x receipt) current(folder string) bool {
	if !safe(x.Name) || x.Folder != folder || x.Stamp == "" {
		return false
	}
	info, e := os.Lstat(filepath.Join(folder, x.Name))
	return e == nil && info.Mode().IsRegular() && info.Size() == x.Size && stamp(info) == x.Stamp
}

func (s *transfer) duplicate(w http.ResponseWriter, r *http.Request) {
	name, e := url.PathUnescape(r.Header.Get("X-Name"))
	size, _ := strconv.ParseInt(r.Header.Get("X-Size"), 10, 64)
	if e != nil || !safe(name) || size <= 0 {
		answer(w, 400, "文件名或大小无效")
		return
	}
	want := r.Header.Get("X-Digest")
	for _, x := range s.recent {
		if x.Size != size || (x.Name != name && x.Original != name) || !x.current(s.dest) {
			continue
		}
		if want == "" {
			answer(w, 200, Msg{"candidate": true})
			return
		}
		if len(want) != 64 {
			break
		}
		s.mu.Unlock()
		ok := sameFile(r, x, want)
		s.mu.Lock()
		if s.closed {
			answer(w, 410, "已关闭")
			return
		}
		if ok && x.current(s.dest) {
			if s.owner != "" {
				s.until = time.Now().Add(10 * time.Minute)
				s.report("state")
			}
			answer(w, 200, Msg{"duplicate": x.Name, "note": x.Note})
			return
		}
	}
	answer(w, 200, Msg{})
}

func sameFile(r *http.Request, x receipt, want string) bool {
	f, err := os.Open(filepath.Join(x.Folder, x.Name))
	if err != nil {
		return false
	}
	defer f.Close()
	h := sha256.New()
	buf := make([]byte, 1<<20)
	for r.Context().Err() == nil {
		n, e := f.Read(buf)
		h.Write(buf[:n])
		if e == io.EOF {
			return hex.EncodeToString(h.Sum(nil)) == want
		}
		if e != nil {
			return false
		}
	}
	return false
}

const probeSize = 1 << 20

func (s *transfer) probe(w http.ResponseWriter, r *http.Request) {
	if r.ContentLength != probeSize {
		answer(w, 400, "测速大小无效")
		return
	}
	if _, err := io.CopyN(io.Discard, r.Body, probeSize); err != nil {
		answer(w, 422, "数据不完整")
		return
	}
	answer(w, 200, Msg{})
}

func (s *transfer) measure(w http.ResponseWriter, r *http.Request) {
	if r.ContentLength != probeSize || time.Since(s.lastTest) < 3*time.Second {
		answer(w, 429, "请稍后重试")
		return
	}
	s.lastTest = time.Now()
	s.mu.Unlock()
	rates, err := diskTest(s.dest, r)
	s.mu.Lock()
	if err != nil {
		answer(w, 507, storageError(err))
		return
	}
	if s.closed {
		answer(w, 410, "已关闭")
		return
	}
	s.rates = rates
	s.report("state")
	answer(w, 200, rates)
}
func diskTest(dest string, r *http.Request) (Msg, error) {
	b := make([]byte, probeSize)
	if _, e := io.ReadFull(r.Body, b); e != nil {
		return nil, e
	}
	if e := os.MkdirAll(dest, 0700); e != nil {
		return nil, e
	}
	f, e := os.CreateTemp(dest, ".drop-speed-*.part")
	if e != nil {
		return nil, e
	}
	defer os.Remove(f.Name())
	defer f.Close()
	rate := func(start time.Time) int64 { return int64(16 * probeSize / time.Since(start).Seconds()) }
	start := time.Now()
	for i := 0; i < 16; i++ {
		b[0] = byte(i)
		_ = sha256.Sum256(b)
	}
	mac := rate(start)
	start = time.Now()
	for i := 0; i < 16; i++ {
		if _, e = f.Write(b); e != nil {
			return nil, e
		}
	}
	if e = f.Sync(); e != nil {
		return nil, e
	}
	disk := rate(start)
	measured := func(key string) int64 {
		x, _ := strconv.ParseInt(r.Header.Get(key), 10, 64)
		if x < 0 || x > 1e12 {
			return 0
		}
		return x
	}
	return Msg{"disk": disk, "mac": mac, "net": measured("X-Rate"), "phone": measured("X-Phone-Rate")}, nil
}
