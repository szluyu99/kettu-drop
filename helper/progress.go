package main

import (
	"fmt"
	"io"
	"net/http"
	"strconv"
	"time"
)

// Observe writes at most twice per second. Only offset is durable.
type progress struct {
	session        *transfer
	previous       time.Time
	initial, count int64
}

func (p *progress) Write(data []byte) (int, error) {
	p.count += int64(len(data))
	if time.Since(p.previous) >= 500*time.Millisecond {
		s := p.session
		s.mu.Lock()
		if !s.closed {
			p.previous = time.Now()
			s.event(Msg{"type": "progress", "sent": p.initial + p.count, "offset": s.offset, "size": s.size})
		}
		s.mu.Unlock()
	}
	return len(data), nil
}

type blockTimes struct{ hash, disk, receive time.Duration }

type timedWriter struct {
	io.Writer
	elapsed *time.Duration
}

func (w timedWriter) Write(b []byte) (int, error) {
	start := time.Now()
	n, err := w.Writer.Write(b)
	*w.elapsed += time.Since(start)
	return n, err
}

// Averages use the number of blocks actually measured on each device.
// Only numeric telemetry is accepted, never strings to display from the phone.
func (s *transfer) timingText(h http.Header) string {
	n := len(s.checks)
	if n == 0 {
		return ""
	}
	line := func(label string, ms float64) string {
		if ms < 0.1 {
			return label + "　< 0.1 ms\n"
		}
		return fmt.Sprintf("%s　%.1f ms\n", label, ms)
	}
	text := fmt.Sprintf("每块平均 · 共 %d 块\n", n)
	count, _ := strconv.Atoi(h.Get("X-Measured"))
	read, e1 := strconv.ParseUint(h.Get("X-Prepare-Us"), 10, 48)
	send, e2 := strconv.ParseUint(h.Get("X-Confirm-Us"), 10, 48)
	client := count > 0 && count <= n && e1 == nil && e2 == nil
	if client {
		div := float64(count) * 1000
		text += line("手机读取与校验", float64(read)/div) + line("发送至确认", float64(send)/div)
	}
	div := float64(n) * 1e6
	text += line("Mac 等待接收", float64(s.times.receive)/div) + line("Mac 校验", float64(s.times.hash)/div) + line("写入磁盘", float64(s.times.disk)/div)
	if client {
		retries, _ := strconv.ParseUint(h.Get("X-Retries"), 10, 32)
		pairs, _ := strconv.ParseUint(h.Get("X-Pairs"), 10, 32)
		text += fmt.Sprintf("本次重试 %d 次", retries)
		if pairs > 0 && pairs <= uint64(count/2) {
			text += fmt.Sprintf(" · 双路 %d 块", 2*pairs)
		}
		text += "\n发送至确认含 Mac 处理及重试，各项有重叠。"
		if count < n {
			text += fmt.Sprintf("手机端仅统计本次 %d 块。", count)
		}
	}
	return text
}

type downloadWriter struct {
	http.ResponseWriter
	p *progress
}

func (w *downloadWriter) Write(b []byte) (int, error) {
	n, err := w.ResponseWriter.Write(b)
	w.p.Write(b[:n])
	return n, err
}
