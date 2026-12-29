package main

import (
	"bytes"
	"fmt"
	"hash/crc32"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

func TestAheadRequiresOrderedVerifiedData(t *testing.T) {
	s := fixture(t, "")
	one := bytes.Repeat([]byte{1}, 4<<20)
	two := bytes.Repeat([]byte{2}, 4<<20)
	three := bytes.Repeat([]byte{3}, 4<<20)
	const size = 12 << 20
	postStep(t, s, "chunk", "a", 0, one, size, 200)
	postStep(t, s, "chunk", "b", 0, two, size, 503, "Ahead", "1", "Index", "1", "Offset", "4194304")
	postStep(t, s, "chunk", "a", 0, three, size, 503, "Ahead", "1", "Index", "2", "Offset", "8388608")
	if s.offset != minChunk {
		t.Fatal("unconfirmed gap")
	}
	postStep(t, s, "chunk", "a", 0, two, size, 200, "Index", "1", "Offset", "4194304")
	postStep(t, s, "chunk", "a", 0, three, size, 422, "Ahead", "1", "Index", "2", "Offset", "8388608", "CRC", "0")
	postStep(t, s, "chunk", "a", 0, three, size, 200, "Ahead", "1", "Index", "2", "Offset", "8388608")
	got := postStep(t, s, "recover", "a", 0, nil, size, 200, "Length", "4194304", "Index", "1", "Offset", "4194304", "CRC", fmt.Sprint(crc32.ChecksumIEEE(two)))
	if !strings.Contains(got, `"next":2`) {
		t.Fatal(got)
	}
	postStep(t, s, "finish", "a", 0, nil, size, 200, "Index", "3", "Measured", "3", "Prepare-Us", "45000", "Confirm-Us", "1250000", "Pairs", "1", "Retries", "1")
	data, e := os.ReadFile(filepath.Join(s.dest, s.done))
	if e != nil || !bytes.Equal(data, bytes.Join([][]byte{one, two, three}, nil)) {
		t.Fatal("corruption")
	}
	if !strings.Contains(s.timing, "双路 2 块") || !strings.Contains(s.timing, "重试 1 次") {
		t.Fatal(s.timing)
	}
}

func TestStorageMessages(t *testing.T) {
	for code, part := range map[syscall.Errno]string{syscall.EIO: "EIO", syscall.ENOSPC: "空间", syscall.EROFS: "只读", syscall.EACCES: "权限"} {
		v := storageError(&os.PathError{Op: "write", Path: "private-folder", Err: code})
		if !strings.Contains(v, part) || strings.Contains(v, "private-folder") {
			t.Fatal(v)
		}
	}
}
