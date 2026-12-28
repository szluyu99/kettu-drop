package main

import "time"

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
