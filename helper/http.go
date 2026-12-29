package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"hash"
	"hash/crc32"
	"io"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unicode"
	"unicode/utf8"
)

// Only the original upload can reuse an incomplete block. Its bytes are never
// included in the confirmed offset until the entire block passes CRC and Sync.
type partialBlock struct {
	length, written int64
	expected        uint32
	digest          hash.Hash32
	times           blockTimes
}

// Bound a silent body, not the total duration of a slow transfer.
type idleReader struct {
	io.ReadCloser
	controller *http.ResponseController
	renew      time.Time
	elapsed    time.Duration
}

func (r *idleReader) Read(b []byte) (int, error) {
	if now := time.Now(); !now.Before(r.renew) {
		r.controller.SetReadDeadline(now.Add(12 * time.Second))
		r.renew = now.Add(time.Second)
	}
	start := time.Now()
	n, err := r.ReadCloser.Read(b)
	r.elapsed += time.Since(start)
	return n, err
}

func storageError(err error) string {
	switch {
	case errors.Is(err, syscall.EIO):
		return "收件目录读写失败（EIO），请改用 Mac 本地目录"
	case errors.Is(err, syscall.ENOSPC), errors.Is(err, syscall.EDQUOT):
		return "收件磁盘空间或配额不足"
	case errors.Is(err, syscall.EROFS):
		return "收件目录为只读，请更换目录"
	case errors.Is(err, syscall.ENOTSUP), errors.Is(err, syscall.EXDEV):
		return "此磁盘不支持所需的文件操作，请改用 Mac 本地目录"
	case os.IsPermission(err):
		return "没有写入权限，请在 Mac 上重新选择收件目录"
	default:
		return "无法保存文件，请检查 Mac 收件目录"
	}
}

func answer(w http.ResponseWriter, n int, x any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(n)
	json.NewEncoder(w).Encode(x)
}

func safe(name string) bool {
	return len(name) > 0 && len(name) < 236 && utf8.ValidString(name) && !strings.HasPrefix(name, ".") &&
		strings.TrimSpace(name) == name && !strings.ContainsAny(name, "/:\\") && !strings.ContainsFunc(name, func(r rune) bool { return unicode.IsControl(r) || unicode.Is(unicode.Cf, r) })
}

func (s *transfer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("X-Frame-Options", "DENY")
	w.Header().Set("Referrer-Policy", "no-referrer")
	ip, _, _ := net.SplitHostPort(r.RemoteAddr)
	origin := r.Header.Get("Origin")
	peer := net.ParseIP(ip)
	local := peer.IsPrivate() || peer.IsLoopback()
	s.mu.Lock()
	sameOrigin := origin == "" || origin == "http://"+s.host
	validPath := r.URL.Path == s.key || r.URL.Path == s.key+"/file"
	if !local || r.Host != s.host || !sameOrigin || !validPath {
		s.mu.Unlock()
		answer(w, 404, "链接无效")
		return
	}
	if s.closed || time.Now().After(s.until) {
		s.mu.Unlock()
		answer(w, 410, "已过期")
		return
	}
	if r.URL.Path == s.key+"/file" {
		if !s.sending || r.Method != "GET" && r.Method != "HEAD" {
			s.mu.Unlock()
			answer(w, 404, "无文件")
			return
		}
		info, e := s.file.Stat()
		if e != nil || info.Size() != s.size || !info.ModTime().Equal(s.modified) {
			s.mu.Unlock()
			answer(w, 409, "文件已改变")
			return
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": s.name}))
		// Use a private offset per request so HTTP Range requests can overlap.
		reader := io.NewSectionReader(s.file, 0, s.size)
		if r.Method == "GET" {
			s.readers++
			s.report("state")
			defer func() {
				s.mu.Lock()
				defer s.mu.Unlock()
				s.readers--
				if !s.closed {
					s.report("state")
				}
			}()
		}
		s.mu.Unlock()
		http.ServeContent(&downloadWriter{w, &progress{session: s, previous: time.Now()}}, r, s.name, info.ModTime(), reader)
		return
	}
	if r.Method == "GET" {
		s.mu.Unlock()
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Write(page)
		return
	}
	step := r.Header.Get("X-Step")
	if r.Method != "POST" {
		s.mu.Unlock()
		answer(w, 405, "请求无效")
		return
	}
	id := r.Header.Get("X-Upload")
	if step == "status" {
		defer s.mu.Unlock()
		m := s.status()
		m["mine"] = s.owner == id && id != ""
		if s.done == "" && !s.sending {
			m["checks"], m["lengths"] = s.checks, s.lengths
		}
		answer(w, 200, m)
		return
	}
	s.mu.Unlock()
	if s.sending || !validID(id) {
		answer(w, 403, "无效操作")
		return
	}
	body := &idleReader{ReadCloser: r.Body, controller: http.NewResponseController(w)}
	if r.ContentLength > 0 {
		r.Body = body
	}
	if step == "probe" {
		s.probe(w, r)
		return
	}
	// One extra 4 MiB block may arrive while its predecessor is being written.
	// Bound the allocation and revalidate the endpoint and revision after waiting.
	ahead := step == "chunk" && r.Header.Get("X-Ahead") == "1" && r.Header.Get("X-Skip") == ""
	if ahead {
		s.mu.Lock()
		allowed := !s.ahead && s.owner == id && !s.closed && s.done == "" && s.name != "" &&
			r.ContentLength == minChunk && r.Header.Get("X-Revision") == strconv.FormatInt(s.revision, 10)
		if allowed {
			s.ahead = true
		}
		s.mu.Unlock()
		if !allowed {
			answer(w, 503, "等待前一块")
			return
		}
		defer func() { s.mu.Lock(); s.ahead = false; s.mu.Unlock() }()
		buf := make([]byte, minChunk)
		if _, err := io.ReadFull(body, buf); err != nil {
			answer(w, 408, "分块中断")
			return
		}
		r.Body = io.NopCloser(bytes.NewReader(buf))
		select {
		case s.slot <- struct{}{}:
		case <-r.Context().Done():
			return
		case <-time.After(10 * time.Second):
			answer(w, 503, "等待前一块")
			return
		}
	} else {
		select {
		case s.slot <- struct{}{}:
		default:
			answer(w, 503, "正在接收")
			return
		}
	}
	defer func() { <-s.slot }()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || r.URL.Path != s.key || r.Host != s.host || !time.Now().Before(s.until) {
		answer(w, 410, "已过期")
		return
	}
	revision, errRev := strconv.ParseInt(r.Header.Get("X-Revision"), 10, 64)
	if errRev != nil || revision < 0 {
		answer(w, 400, "缺少上传版本")
		return
	}
	// A dropped acknowledgement must not reset a new upload.
	if revision+1 == s.revision && s.name == "" && ((step == "next" && s.owner == id) || (step == "cancel" && s.owner == "")) {
		answer(w, 200, s.status())
		return
	}
	if revision != s.revision {
		answer(w, 423, "进度已变化，请刷新页面")
		return
	}
	if step == "next" {
		if s.done == "" || s.owner != id {
			answer(w, 423, "请在原页面继续发送")
			return
		}
		s.reset(id)
		answer(w, 200, s.status())
		return
	}
	if s.owner != "" && s.owner != id && (s.name == "" || s.done != "" || time.Now().Before(s.lease)) {
		answer(w, 423, "其他页面正在发送，请稍后重试")
		return
	}
	if step == "cancel" {
		if s.done == "" {
			s.reset("")
		}
		answer(w, 200, s.status())
		return
	}
	if step == "disk" && s.name == "" {
		s.measure(w, r)
		return
	}
	if step == "duplicate" && s.name == "" {
		s.duplicate(w, r)
		return
	}
	if step != "chunk" && step != "finish" && step != "recover" {
		answer(w, 400, "无效操作")
		return
	}
	name, e := url.PathUnescape(r.Header.Get("X-Name"))
	size, e1 := strconv.ParseInt(r.Header.Get("X-Size"), 10, 64)
	index, e2 := strconv.Atoi(r.Header.Get("X-Index"))
	if e != nil || e1 != nil || e2 != nil || !safe(name) || size < 1 || size > maxUpload || index < 0 || index > int(maxUpload/minChunk) {
		answer(w, 400, "请检查文件大小或简化文件名")
		return
	}
	if s.name != "" && (s.name != name || s.size != size) {
		answer(w, 409, "请选择原文件")
		return
	}
	if step == "finish" {
		if s.file == nil && s.done == "" || s.owner != id && index != len(s.checks) {
			answer(w, 409, "尚未接收")
			return
		}
		if s.offset != size {
			answer(w, 409, "尚未传完")
			return
		}
		if s.done == "" {
			s.owner = id
			if err := s.finish(r.Header); err != nil {
				answer(w, 507, storageError(err))
				return
			}
		}
		answer(w, 200, s.status())
		return
	}
	// The last block can be short. Prior blocks must have one of the negotiated sizes.
	var skip int64
	if raw := r.Header.Get("X-Skip"); raw != "" {
		var err error
		skip, err = strconv.ParseInt(raw, 10, 64)
		if err != nil || skip <= 0 || skip >= maxChunk || step != "chunk" {
			answer(w, 400, "无效续传位置")
			return
		}
	}
	n := r.ContentLength + skip
	if step == "recover" {
		n, _ = strconv.ParseInt(r.Header.Get("X-Length"), 10, 64)
	} else if r.ContentLength <= 0 {
		answer(w, 409, "缺少分块内容")
		return
	}
	if s.done != "" {
		answer(w, 409, "文件已保存")
		return
	}
	if ahead && index > len(s.checks) {
		answer(w, 503, "等待前一块")
		return
	}
	if index > len(s.checks) || n < 1 || n > maxChunk {
		answer(w, 409, "分块顺序或长度错误")
		return
	}
	start := s.offset
	if index < len(s.checks) {
		if n != s.lengths[index] {
			answer(w, 409, "分块大小不符，请刷新续传")
			return
		}
		for _, length := range s.lengths[index:] {
			start -= length
		}
	} else if n > size-start || (n != size-start && (n < minChunk || (n&(n-1)) != 0)) {
		answer(w, 409, "分块长度与文件不符")
		return
	}
	if raw := r.Header.Get("X-Offset"); raw != "" && raw != strconv.FormatInt(start, 10) {
		answer(w, 409, "进度已变化，请刷新续传")
		return
	}
	expected, err := strconv.ParseUint(r.Header.Get("X-CRC"), 10, 32)
	if err != nil {
		answer(w, 400, "缺少校验值")
		return
	}
	partial := s.partial
	canResume := s.owner == id && index == len(s.checks) && partial.length == n && partial.expected == uint32(expected)
	if step == "recover" {
		// The body may have arrived in full even if the phone never saw the ACK.
		if index < len(s.checks) {
			if s.owner != id || s.checks[index] != uint32(expected) || index+2 < len(s.checks) {
				answer(w, 409, "分块不匹配，请刷新续传")
				return
			}
			answer(w, 200, Msg{"next": index + 1})
			return
		}
		if canResume {
			skip = partial.written
		}
		answer(w, 200, Msg{"skip": skip})
		return
	}
	if skip != 0 && (!canResume || skip != partial.written) {
		answer(w, 422, "请重新核对续传位置")
		return
	}
	if index < len(s.checks) {
		// A retry may follow a lost acknowledgement. Consume the body before replying.
		digest := crc32.NewIEEE()
		s.mu.Unlock()
		_, readErr := io.CopyN(digest, r.Body, n)
		s.mu.Lock()
		if s.closed {
			return
		}
		if readErr != nil || digest.Sum32() != uint32(expected) {
			answer(w, 422, "重传分块校验失败")
			return
		}
		if s.checks[index] != uint32(expected) {
			answer(w, 409, "文件内容不一致")
			return
		}
		answer(w, 200, Msg{"next": index + 1})
		return
	}
	if s.owner != "" && s.owner != id && (index != len(s.checks) || r.Header.Get("X-Offset") != strconv.FormatInt(s.offset, 10)) {
		answer(w, 423, "续传进度已变化")
		return
	}
	if s.file == nil {
		if err = os.MkdirAll(s.dest, 0700); err == nil {
			s.file, err = os.CreateTemp(s.dest, ".drop-*.part")
		}
		if err != nil {
			answer(w, 507, storageError(err))
			return
		}
		s.started = time.Now()
		s.name = name
		s.size = size
		s.until = time.Now().Add(2 * time.Hour)
		s.moved = false
		s.report("state")
	} else if s.moved {
		s.moved = false
		s.report("state")
	}
	s.owner = id
	s.lease = time.Now().Add(8 * time.Second)
	f := s.file
	if skip == 0 && partial.written > 0 {
		if err := f.Truncate(s.offset); err != nil {
			answer(w, 507, storageError(err))
			return
		}
	}
	s.partial = partialBlock{}
	if _, err = f.Seek(s.offset+skip, 0); err != nil {
		answer(w, 507, storageError(err))
		return
	}
	var times blockTimes
	h := crc32.NewIEEE()
	if skip > 0 {
		times = partial.times
		h = partial.digest
	}
	if s.buffer == nil {
		s.buffer = make([]byte, 256<<10)
	}
	tracker := &progress{session: s, initial: s.offset + skip, previous: time.Now()}
	s.mu.Unlock()
	copied, err := io.CopyBuffer(io.MultiWriter(timedWriter{f, &times.disk}, timedWriter{h, &times.hash}, tracker), io.LimitReader(r.Body, n-skip), s.buffer)
	copied += skip
	times.receive += body.elapsed
	s.mu.Lock()
	if s.closed {
		return
	}
	if err != nil || copied != n || h.Sum32() != uint32(expected) {
		_, diskError := err.(*os.PathError)
		if copied < n && !diskError {
			w.Header().Set("Connection", "close")
			if copied > 0 {
				s.partial = partialBlock{n, copied, uint32(expected), h, times}
			}
			s.report("state")
			answer(w, 408, "分块中断，可继续发送")
			return
		}
		s.report("state")
		if rollback := f.Truncate(s.offset); rollback != nil || diskError {
			answer(w, 507, storageError(errors.Join(err, rollback)))
			return
		}
		answer(w, 422, "请重试此块")
		return
	}
	syncStart := time.Now()
	if err := f.Sync(); err != nil {
		f.Truncate(s.offset)
		answer(w, 507, storageError(err))
		return
	}
	s.times.disk += times.disk + time.Since(syncStart)
	s.times.hash += times.hash
	s.times.receive += times.receive
	s.until = time.Now().Add(2 * time.Hour)
	s.lease = time.Now().Add(8 * time.Second)
	s.checks = append(s.checks, uint32(expected))
	s.lengths = append(s.lengths, n)
	s.offset += n
	s.event(Msg{"type": "progress", "sent": s.offset, "offset": s.offset, "size": s.size})
	answer(w, 200, Msg{"next": index + 1})
}

func (s *transfer) finish(headers http.Header) error {
	info, err := s.file.Stat()
	if err != nil || info.Size() != s.size {
		return fmt.Errorf("size")
	}
	if strings.EqualFold(filepath.Ext(s.name), ".zip") {
		z, err := zip.NewReader(s.file, s.size)
		if err != nil {
			s.note = "已保存，但无法读取 ZIP 目录，请检查原包是否完整。"
		} else {
			s.note = fmt.Sprintf("ZIP 目录可读，共 %d 项。未解压检查内容。", len(z.File))
		}
	}
	ext := filepath.Ext(s.name)
	base := strings.TrimSuffix(s.name, ext)
	for i := 0; i < 1000; i++ {
		name := s.name
		if i > 0 {
			name = fmt.Sprintf("%s (%d)%s", base, i, ext)
		}
		err = os.Link(s.file.Name(), filepath.Join(s.dest, name))
		if os.IsExist(err) {
			continue
		}
		if err != nil {
			return err
		}
		s.file.Close()
		os.Remove(s.file.Name())
		s.file = nil
		s.done = name
		s.timing = s.timingText(headers)
		s.fingerprint = stamp(info)
		s.recent = append([]receipt{{Name: name, Original: s.name, Size: s.size, Stamp: s.fingerprint, Folder: s.dest, Note: s.note}}, s.recent...)
		if len(s.recent) > 15 {
			s.recent = s.recent[:15]
		}
		s.until = time.Now().Add(10 * time.Minute)
		s.report("received")
		return nil
	}
	return fmt.Errorf("conflict")
}
