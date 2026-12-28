package main

import (
	"bufio"
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

type command struct {
	Action string
	Name   string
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
	run(dest, commands, ticker.C, localIP)
}

// One service lifetime per process. Never wait on stdin after the listener expires.
func run(dest string, commands <-chan command, ticks <-chan time.Time, address func() string) {
	var current *transfer
	var picked <-chan string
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
		return current.name != "" && !current.sending && current.done == ""
	}
	switchTo := func(path string) {
		if busy() {
			fail("正在收件，请先完成或停止本次传输")
			return
		}
		next, err := start(address(), dest, path)
		if err != nil {
			fail("无法开始，请检查网络和文件权限。" + err.Error())
			return
		}
		if current != nil {
			// Recheck under the transfer lock. A phone may have started uploading
			// while the local file picker was closing or the new QR was being built.
			current.mu.Lock()
			if current.name != "" && !current.sending && current.done == "" {
				current.mu.Unlock()
				next.close()
				fail("正在收件，请先完成或停止本次传输")
				return
			}
			current.until = time.Now()
			current.mu.Unlock()
			current.close()
		}
		current = next
		current.mu.Lock()
		current.report("state")
		current.mu.Unlock()
	}
	for {
		select {
		case now := <-ticks:
			if current != nil {
				current.mu.Lock()
				expired := !now.Before(current.until)
				current.mu.Unlock()
				if expired {
					return
				}
			}
			continue
		case path := <-picked:
			cancel()
			cancel = nil
			picked = nil
			if path == "" {
				fail("未选择文件")
			} else {
				switchTo(path)
			}
		case c, ok := <-commands:
			if !ok {
				return
			}
			switch c.Action {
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
					switchTo("")
				}
			case "send":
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
				go func() {
					data, e := exec.CommandContext(ctx, "/usr/bin/osascript", "-e", `POSIX path of (choose file with prompt "Kettu Drop · 选择分享给手机的文件")`).Output()
					if e != nil {
						result <- ""
						return
					}
					result <- strings.TrimSuffix(string(data), "\n")
				}()
			}
		}
		if current == nil && picked == nil {
			return
		}
	}
}
