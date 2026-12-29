package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// Only paths returned by a native picker are persisted. Never accept an arbitrary path from the page.
func preferences() string {
	d, e := os.UserConfigDir()
	if e != nil {
		return ""
	}
	return filepath.Join(d, "local.kettudrop.transfer", "folder.json")
}
func destination(fallback string) string {
	var path string
	b, e := os.ReadFile(preferences())
	if e == nil && json.Unmarshal(b, &path) == nil && filepath.IsAbs(path) {
		return path
	}
	return fallback
}
func saveDestination(dir string) error {
	name := preferences()
	if err := os.MkdirAll(filepath.Dir(name), 0700); err != nil {
		return err
	}
	b, _ := json.Marshal(dir)
	return os.WriteFile(name, b, 0600)
}

func pick(ctx context.Context, action, dir string) string {
	script := `POSIX path of (choose folder with prompt "Kettu Drop · 选择收件目录")`
	if action == "send" {
		script = `on run argv
set dialogTitle to "Kettu Drop · 发送至手机"
try
    set startFolder to (POSIX file (item 1 of argv)) as alias
on error
    return POSIX path of (choose file with prompt dialogTitle)
end try
return POSIX path of (choose file with prompt dialogTitle default location startFolder)
end run`
	}
	out, e := exec.CommandContext(ctx, "/usr/bin/osascript", "-e", script, dir).Output()
	if e != nil {
		return ""
	}
	return filepath.Clean(strings.TrimSuffix(string(out), "\n"))
}

// Produce a small local JPEG with macOS ImageIO through sips. Nothing is served to the phone.
func thumbnail(dest string, x receipt) string {
	if x.Size > 12<<20 || !x.current(dest) {
		return ""
	}
	switch strings.ToLower(filepath.Ext(x.Name)) {
	case ".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif", ".heic", ".heif":
	default:
		return ""
	}
	d, e := os.MkdirTemp("", "drop-preview-")
	if e != nil {
		return ""
	}
	defer os.RemoveAll(d)
	out := filepath.Join(d, "preview.jpg")
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	defer cancel()
	if exec.CommandContext(ctx, "/usr/bin/sips", "-Z", "960", "-s", "format", "jpeg", "-s", "formatOptions", "78", filepath.Join(dest, x.Name), "--out", out).Run() != nil {
		return ""
	}
	b, e := os.ReadFile(out)
	if e != nil || len(b) > 540000 || !x.current(dest) {
		return ""
	}
	return base64.StdEncoding.EncodeToString(b)
}
