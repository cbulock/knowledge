//go:build !linux

package main

// Native standalone readers do not run the Linux companion.
func reservePublisher(string) (func(), error) { return func() {}, nil }
