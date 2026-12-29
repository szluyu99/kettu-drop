package main

import (
	"bytes"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestNetworkChange(t *testing.T) {
	s := fixture(t, "")
	host, key, until := s.host, s.key, s.until
	// Leave a valid manual choice alone and hide the QR during a transient outage.
	s.checkNetwork([]string{"192.0.2.1", "127.0.0.1"})
	if s.key != key || s.offline {
		t.Fatal("changed valid selection")
	}
	s.checkNetwork(nil)
	if !s.offline || s.key != key {
		t.Fatal("lost endpoint")
	}
	s.checkNetwork([]string{"127.0.0.1"})
	if s.offline || s.host != host || s.key != key {
		t.Fatal("same address did not recover")
	}
	s.readers = 1
	s.checkNetwork(nil)
	s.readers = 0
	s.slot <- struct{}{}
	s.checkNetwork(nil)
	<-s.slot
	if s.offline || !s.until.Equal(until) {
		t.Fatal("interrupted an active request or changed expiry")
	}
}

func TestRebindPreservesUpload(t *testing.T) {
	s := fixture(t, "")
	data := bytes.Repeat([]byte{0x7d}, 4<<20)
	postStep(t, s, "chunk", "a", 0, data, 4<<20+1, 200)
	oldHost, oldKey, until := s.host, s.key, s.until
	// Simulate removal of an interface without touching the Mac's Wi-Fi.
	s.host = "192.0.2.1:1234"
	if ip := s.checkNetwork([]string{"127.0.0.1"}); ip != "127.0.0.1" || s.key == oldKey || s.host == oldHost || !s.until.Equal(until) {
		t.Fatal("endpoint was not rotated")
	}
	if c, e := net.DialTimeout("tcp", oldHost, time.Second); e == nil {
		c.Close()
		t.Fatal("old listener live")
	}
	res, e := http.Get("http://" + s.host + oldKey)
	if e != nil {
		t.Fatal(e)
	}
	res.Body.Close()
	if res.StatusCode != 404 {
		t.Fatal("old path accepted")
	}
	postStep(t, s, "chunk", "b", 0, []byte{1}, 4<<20+1, 200, "Index", "1", "Offset", "4194304")
	postStep(t, s, "finish", "b", 0, nil, 4<<20+1, 200, "Index", "2")
	actual, e := os.ReadFile(filepath.Join(s.dest, s.done))
	if e != nil || !bytes.Equal(actual, append(data, 1)) {
		t.Fatal("prefix lost")
	}
}
