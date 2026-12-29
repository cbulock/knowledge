package main

import (
	"errors"
	"golang.org/x/sys/unix"
	"os"
	"path/filepath"
)

// The companion uses the same advisory file lock around each document commit.
func reservePublisher(dir string) (func(), error) {
	f, err := os.OpenFile(filepath.Join(dir, "shelf", "stage", "publish.lock"), os.O_CREATE|os.O_WRONLY, 0600)
	if err != nil {
		return nil, err
	}
	if err = unix.Flock(int(f.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
		f.Close()
		return nil, errors.New("collection update in progress, retry shortly")
	}
	return func() { _ = f.Close() }, nil
}
