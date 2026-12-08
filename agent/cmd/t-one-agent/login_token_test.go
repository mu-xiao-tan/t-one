package main

import (
	"strings"
	"testing"
)

func TestEnrollmentTokenAcceptsTerminalPasteWithoutChangingTheToken(t *testing.T) {
	const valid = "tai_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-ABCDE"
	for _, tc := range []struct {
		name, input, want string
	}{
		{"普通粘贴与换行", " \t" + valid + "\r\n", valid},
		{"带终端粘贴标记", "\x1b[200~" + valid + "\x1b[201~", valid},
		{"缺少结束标记", "\x1b[200~" + valid, ""},
		{"不拼接断开的 Token", valid[:20] + " " + valid[20:], ""},
		{"不用已绑定设备的凭据", "tad_" + valid[4:], ""},
		{"不能截断多余字符", valid + strings.Repeat("x", 300), ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := enrollmentToken(tc.input); got != tc.want {
				t.Fatal("登录输入未按预期接受原邀请或拒绝无效内容")
			}
		})
	}
}
