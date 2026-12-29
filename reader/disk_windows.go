package main

import "golang.org/x/sys/windows"

func available(path string) (uint64, error) {
	var n uint64
	p, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return 0, err
	}
	err = windows.GetDiskFreeSpaceEx(p, &n, nil, nil)
	return n, err
}
func syncFolder(path string) error { return nil }
