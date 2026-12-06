package main

import (
	"net"
	"net/netip"
	"runtime"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
)

func collectInventoryProfile() *client.InventoryProfile {
	profile := &client.InventoryProfile{CPU: runtime.NumCPU(), OS: runtime.GOOS, Architecture: runtime.GOARCH}
	fillInventoryProfile(profile)
	profile.OS = inventoryText(profile.OS, runtime.GOOS)
	profile.Kernel = inventoryText(profile.Kernel, "")
	if addrs, err := net.InterfaceAddrs(); err == nil {
		profile.Addresses = inventoryAddresses(addrs)
	}
	return profile
}

func inventoryText(value, fallback string) string {
	if value == "" || !utf8.ValidString(value) || utf8.RuneCountInString(value) > 255 ||
		strings.IndexFunc(value, func(r rune) bool { return unicode.IsControl(r) || unicode.Is(unicode.Cf, r) }) >= 0 {
		return fallback
	}
	return value
}

func inventoryAddresses(addrs []net.Addr) *client.InventoryAddresses {
	result := &client.InventoryAddresses{PublicIPs: []string{}, PrivateIPs: []string{}}
	seen := make(map[netip.Addr]struct{}, len(addrs))
	for _, address := range addrs {
		var raw net.IP
		switch value := address.(type) {
		case *net.IPNet:
			raw = value.IP
		case *net.IPAddr:
			raw = value.IP
		}
		ip, ok := netip.AddrFromSlice(raw)
		ip = ip.Unmap()
		if !ok || !ip.IsGlobalUnicast() {
			continue
		}
		if _, duplicate := seen[ip]; duplicate {
			continue
		}
		seen[ip] = struct{}{}
		if isPublicProbeIP(ip) {
			result.PublicIPs = append(result.PublicIPs, ip.String())
		} else {
			result.PrivateIPs = append(result.PrivateIPs, ip.String())
		}
	}
	// 不上报截断清单，以免意外覆盖一条未完整采集的记录。
	if len(result.PublicIPs) > 100 || len(result.PrivateIPs) > 100 {
		return nil
	}
	slices.Sort(result.PublicIPs)
	slices.Sort(result.PrivateIPs)
	return result
}
