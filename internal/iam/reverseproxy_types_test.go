package iam

import (
	"net/url"
	"testing"
)

func TestReverseProxyUpstreamRawURL(t *testing.T) {
	cases := []struct {
		name     string
		upstream ReverseProxyUpstream
		want     string
	}{
		{
			name:     "service-dns",
			upstream: ReverseProxyUpstream{Scheme: "http", Host: "console-swiss.modelsphere.svc", Port: 80},
			want:     "http://console-swiss.modelsphere.svc:80",
		},
		{
			name:     "ipv6-bracketed",
			upstream: ReverseProxyUpstream{Scheme: "http", Host: "[2001:db8::1]", Port: 8080},
			want:     "http://[2001:db8::1]:8080",
		},
		{
			name:     "ipv6-unbracketed",
			upstream: ReverseProxyUpstream{Scheme: "https", Host: "2001:db8::1", Port: 443},
			want:     "https://[2001:db8::1]:443",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := tc.upstream.RawURL()
			if got != tc.want {
				t.Fatalf("RawURL() = %q, want %q", got, tc.want)
			}
			if _, err := url.Parse(got); err != nil {
				t.Fatalf("url.Parse(%q) failed: %v", got, err)
			}
		})
	}
}
