package client

// InventoryProfile 是本机静态资料。不可可靠采集的字段省略，不以零值代替。
type InventoryProfile struct {
	Addresses       *InventoryAddresses `json:"addresses,omitempty"`
	CPU             int                 `json:"cpu"`
	MemoryBytes     uint64              `json:"memoryBytes,omitempty"`
	SystemDiskBytes uint64              `json:"systemDiskBytes,omitempty"`
	OS              string              `json:"os"`
	Architecture    string              `json:"architecture"`
	Kernel          string              `json:"kernel,omitempty"`
}

type InventoryAddresses struct {
	PublicIPs  []string `json:"publicIps"`
	PrivateIPs []string `json:"privateIps"`
}
