package main

import (
	"net"
	"reflect"
	"testing"
)

func TestInventoryAddressesPreserveAllRoutableInterfaces(t *testing.T) {
	inputs := []string{"9.9.9.9", "2001:4860:4860::8888", "10.0.0.3", "100.64.0.8", "fd00::2", "::ffff:10.0.0.3", "127.0.0.1", "fe80::1", "::1"}
	addresses := make([]net.Addr, 0, len(inputs))
	for _, input := range inputs {
		addresses = append(addresses, &net.IPAddr{IP: net.ParseIP(input)})
	}
	got := inventoryAddresses(addresses)
	if got == nil || !reflect.DeepEqual(got.PublicIPs, []string{"2001:4860:4860::8888", "9.9.9.9"}) ||
		!reflect.DeepEqual(got.PrivateIPs, []string{"10.0.0.3", "100.64.0.8", "fd00::2"}) {
		t.Fatalf("地址分组错误：%+v", got)
	}
}

func TestInventoryAddressesNeverReplacesWithTruncatedSet(t *testing.T) {
	addresses := make([]net.Addr, 0, 101)
	for i := range 101 {
		addresses = append(addresses, &net.IPAddr{IP: net.IPv4(10, 0, 0, byte(i+1))})
	}
	if result := inventoryAddresses(addresses); result != nil {
		t.Fatalf("不完整的 IP 集不能用于覆盖：%+v", result)
	}
}
