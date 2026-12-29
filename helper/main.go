package main

import (
	"bufio"
	"context"
	"encoding/json"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"time"
)

type command struct {
	Action string
	Name   string
	IP     string
	URL    string
	ID     int
	Items  []receipt
}

func main() {
	home, err := os.UserHomeDir()
	if err != nil {
		return
	}
	dest := filepath.Join(home, "Downloads", "Kettu Drop")
	commands := make(chan command)
	go func() {
		defer close(commands)
		sc := bufio.NewScanner(os.Stdin)
		for sc.Scan() {
			var c command
			if json.Unmarshal(sc.Bytes(), &c) == nil {
				commands <- c
			}
		}
	}()
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	run(destination(dest), commands, ticker.C, localIP)
	// Cleanup has finished. Ask Kettu to stop the native program so an idle
	// timeout is not counted as an unexpected exit. EOF also ends this wait.
	emit(Msg{"type": "close"})
	timer := time.NewTimer(5 * time.Second)
	defer timer.Stop()
	for {
		select {
		case _, ok := <-commands:
			if !ok {
				return
			}
		case <-timer.C:
			return
		}
	}
}

// One service lifetime per process. Never wait on stdin after the listener expires.
func run(dest string, commands <-chan command, ticks <-chan time.Time, address func() string) {
	var current *transfer
	var picked <-chan string
	var picking, selected string
	var recent []receipt
	var nextScan time.Time

	var cancel context.CancelFunc
	defer func() {
		if cancel != nil {
			cancel()
		}
		if current != nil {
			current.close()
		}
	}()
	busy := func() bool {
		if current == nil {
			return false
		}
		current.mu.Lock()
		defer current.mu.Unlock()
		return current.busy()
	}
	switchTo := func(path, folder, ip string) bool {
		if busy() {
			fail("正在收件，请先完成或停止本次传输")
			return false
		}
		if ip == "" {
			ip = address()
		}
		next, err := start(ip, folder, path)
		if err != nil {
			if current == nil {
				emit(Msg{"type": "off", "folder": dest})
			}
			fail("无法开始，请检查网络和文件权限。" + err.Error())
			return false
		}
		if current != nil {
			// Recheck under the transfer lock. A phone may have started uploading
			// while the local file picker was closing or the new QR was being built.
			current.mu.Lock()
			if current.busy() {
				current.mu.Unlock()
				next.close()
				fail("正在收件，请先完成或停止本次传输")
				return false
			}
			recent = current.recent
			current.until = time.Now()
			current.mu.Unlock()
			current.close()
		}
		dest = folder
		selected = ip
		current = next
		nextScan = time.Now().Add(5 * time.Second)
		current.mu.Lock()
		current.recent = recent
		current.report("state")
		current.mu.Unlock()
		return true
	}
	for {
		select {
		case now := <-ticks:
			if current != nil {
				current.mu.Lock()
				expired := !now.Before(current.until) && current.readers == 0
				current.mu.Unlock()
				if expired {
					return
				}
				if picked == nil && !now.Before(nextScan) {
					nextScan = now.Add(5 * time.Second)
					selected = current.checkNetwork(networks())
				}
			}
			continue
		case path := <-picked:
			cancel()
			cancel = nil
			picked = nil
			if path == "" {
				if current == nil {
					return
				}
				continue
			}
			if picking != "destination" {
				switchTo(path, dest, selected)
				continue
			}
			// The picker may outlive an idle session. Recheck before changing the destination.
			if current != nil {
				if !current.changeFolder(path) {
					fail("传输中，暂时无法更改收件目录")
					continue
				}
			} else {
				emit(Msg{"type": "off", "folder": path})
			}
			dest = path
			if saveDestination(path) != nil {
				fail("未能保存收件目录偏好")
			}
		case c, ok := <-commands:
			if !ok {
				return
			}
			switch c.Action {
			case "clear":
				recent = nil
				if current != nil {
					current.mu.Lock()
					current.recent = nil
					current.mu.Unlock()
				}
			case "thumbnail":
				var data string
				for _, x := range c.Items {
					if x.Name == c.Name {
						data = thumbnail(dest, x)
						break
					}
				}
				emit(Msg{"type": "thumbnail", "thumbnail": c.ID, "data": data, "last": true})
			case "renew", "select", "refresh":
				if current == nil {
					continue
				}
				current.mu.Lock()
				ip := selected
				if c.Action == "select" {
					ip = c.IP
				}
				if c.Action == "refresh" {
					ip = address()
				}
				var file string
				if current.sending {
					file = current.file.Name()
				}
				stale := c.URL != "http://"+current.host+current.key
				current.mu.Unlock()
				if stale || picked != nil {
					continue
				}
				if !slices.Contains(networks(), ip) || net.ParseIP(ip) == nil {
					fail("未检测到所选网络")
					continue
				}
				if file != "" {
					st, e := os.Stat(file)
					orig, e2 := current.file.Stat()
					if e != nil || e2 != nil || !os.SameFile(st, orig) || st.Size() != current.size || !st.ModTime().Equal(current.modified) {
						fail("文件已变化，请重新选择")
						continue
					}
				}
				switchTo(file, dest, ip)
			case "stop":
				return
			case "reveal":
				if safe(c.Name) && filepath.Base(c.Name) == c.Name {
					path := filepath.Join(dest, c.Name)
					if _, err := os.Lstat(path); err != nil {
						fail("文件已移动或删除")
					} else if exec.Command("/usr/bin/open", "-R", path).Run() != nil {
						fail("无法在 Finder 中显示文件")
					}
				}
			case "folder":
				if os.MkdirAll(dest, 0700) != nil || exec.Command("/usr/bin/open", dest).Run() != nil {
					fail("无法打开下载目录")
				}
			case "status", "receive":
				if current == nil {
					recent = c.Items
				}
				if current != nil {
					current.mu.Lock()
					if c.Action == "status" || !current.sending && current.done == "" {
						current.report("state")
						current.mu.Unlock()
						continue
					}
					current.mu.Unlock()
				}
				if c.Action == "receive" && picked == nil {
					switchTo("", dest, selected)
				}
			case "send", "destination":
				if picked != nil {
					continue
				}
				if busy() {
					fail("正在收件，请先完成或停止本次传输")
					continue
				}
				ctx, stop := context.WithCancel(context.Background())
				cancel = stop
				result := make(chan string, 1)
				picked = result
				picking = c.Action
				go func(action, dir string) { result <- pick(ctx, action, dir) }(picking, dest)
			}
		}
		if current == nil && picked == nil {
			return
		}
	}
}

func (s *transfer) changeFolder(path string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || s.busy() {
		return false
	}
	s.dest = path
	s.report("state")
	return true
}

func (s *transfer) busy() bool {
	return s.readers > 0 || s.ahead || len(s.slot) > 0 || s.name != "" && !s.sending && s.done == ""
}
