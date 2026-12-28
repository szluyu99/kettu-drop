package main

import (
	"archive/zip"
	"encoding/json"
	"fmt"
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
	"time"
	"unicode"
	"unicode/utf8"
)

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
	w.Header().Set("X-Frame-Options", "DENY")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	ip, _, _ := net.SplitHostPort(r.RemoteAddr)
	origin := r.Header.Get("Origin")
	peer := net.ParseIP(ip)
	local := peer.IsPrivate() || peer.IsLoopback()
	sameOrigin := origin == "" || origin == "http://"+s.host
	validPath := r.URL.Path == s.key || r.URL.Path == s.key+"/file"
	if !local || r.Host != s.host || !sameOrigin || !validPath {
		answer(w, 404, "链接无效")
		return
	}
	s.mu.Lock()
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
		s.mu.Unlock()
		http.ServeContent(w, r, s.name, info.ModTime(), reader)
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
	if step == "status" {
		defer s.mu.Unlock()
		answer(w, 200, s.status())
		return
	}
	s.mu.Unlock()
	if s.sending || step != "chunk" && step != "finish" {
		answer(w, 403, "无效操作")
		return
	}
	select {
	case s.slot <- struct{}{}:
		defer func() { <-s.slot }()
	default:
		answer(w, 503, "正在接收")
		return
	}
	name, e := url.PathUnescape(r.Header.Get("X-Name"))
	size, e1 := strconv.ParseInt(r.Header.Get("X-Size"), 10, 64)
	index, e2 := strconv.Atoi(r.Header.Get("X-Index"))
	if e != nil || e1 != nil || e2 != nil || !safe(name) || size < 1 || size > maxUpload || index < 0 || index > int(maxUpload/minChunk) {
		answer(w, 400, "请检查文件大小或简化文件名")
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || !time.Now().Before(s.until) {
		answer(w, 410, "已过期")
		return
	}
	if s.name != "" && (s.name != name || s.size != size) {
		answer(w, 409, "请选择原文件")
		return
	}
	if step == "finish" {
		if s.offset != size {
			answer(w, 409, "尚未传完")
			return
		}
		if s.done == "" {
			if err := s.finish(); err != nil {
				answer(w, 507, "保存失败，请检查下载目录权限与剩余空间")
				return
			}
		}
		answer(w, 200, s.status())
		return
	}
	// The last block can be short. Prior blocks must have one of the negotiated sizes.
	n := r.ContentLength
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
	if s.file == nil {
		if err = os.MkdirAll(s.dest, 0700); err == nil {
			s.file, err = os.CreateTemp(s.dest, ".drop-*.part")
		}
		if err != nil {
			answer(w, 507, "请允许 Kettu Drop 写入下载目录")
			return
		}
		s.name = name
		s.size = size
		s.until = time.Now().Add(2 * time.Hour)
		s.report("state")
	}
	f := s.file
	if _, err = f.Seek(s.offset, 0); err != nil {
		answer(w, 507, "无法续传")
		return
	}
	h := crc32.NewIEEE()
	tracker := &progress{session: s, initial: s.offset, previous: time.Now()}
	s.mu.Unlock()
	copied, err := io.CopyN(io.MultiWriter(f, h, tracker), r.Body, n)
	s.mu.Lock()
	if s.closed {
		return
	}
	if err != nil || copied != n || h.Sum32() != uint32(expected) {
		s.report("state")
		_, diskError := err.(*os.PathError)
		if f.Truncate(s.offset) != nil || diskError {
			answer(w, 507, "写入失败，请检查 Mac 磁盘空间")
			return
		}
		answer(w, 422, "请重试此块")
		return
	}
	if f.Sync() != nil {
		f.Truncate(s.offset)
		answer(w, 507, "磁盘写入失败")
		return
	}
	s.checks = append(s.checks, uint32(expected))
	s.lengths = append(s.lengths, n)
	s.offset += n
	s.report("state")
	answer(w, 200, Msg{"next": index + 1})
}

func (s *transfer) finish() error {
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
		s.until = time.Now().Add(90 * time.Second)
		s.report("received")
		return nil
	}
	return fmt.Errorf("conflict")
}
