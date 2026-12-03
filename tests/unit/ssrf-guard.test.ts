import { describe, expect, it } from 'vitest';
import { isBlockedIp, isPrivateIpv4, isPrivateIpv6, validateOutboundUrl } from '../../server/ssrfGuard';

describe('SSRF Protection Guard', () => {
  it('blocks loopback, RFC1918 private networks, link-local, and cloud metadata IPs', () => {
    const blockedUrls = [
      'http://127.0.0.1/admin',
      'http://127.0.0.1:3000/api/health',
      'http://localhost:3000/api/health',
      'http://sub.localhost/secret',
      'http://[::1]:8080/',
      'http://[::ffff:127.0.0.1]/',
      'http://169.254.169.254/latest/meta-data/iam/security-credentials/',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://10.0.0.1/internal',
      'http://172.16.5.4/internal',
      'http://192.168.1.1/router',
      'http://0.0.0.0/',
      'file:///etc/passwd',
      'ftp://example.com/file',
      'https://admin:password@api.example.com/data',
    ];

    for (const url of blockedUrls) {
      expect(() => validateOutboundUrl(url)).toThrow();
    }
  });

  it('correctly classifies private IPv4 and IPv6 ranges', () => {
    expect(isPrivateIpv4('10.20.30.40')).toBe(true);
    expect(isPrivateIpv4('172.31.255.254')).toBe(true);
    expect(isPrivateIpv4('192.168.0.1')).toBe(true);
    expect(isPrivateIpv4('169.254.169.254')).toBe(true);
    expect(isPrivateIpv4('1.1.1.1')).toBe(false);
    expect(isPrivateIpv4('8.8.8.8')).toBe(false);

    expect(isPrivateIpv6('::1')).toBe(true);
    expect(isPrivateIpv6('fe80::1')).toBe(true);
    expect(isPrivateIpv6('fc00::1')).toBe(true);
    expect(isPrivateIpv6('::ffff:169.254.169.254')).toBe(true);
    expect(isBlockedIp('2606:4700:4700::1111')).toBe(false);
  });

  it('allows valid public HTTPS endpoints and explicit local MCP paths', () => {
    expect(validateOutboundUrl('https://api.github.com/repos/modelcontextprotocol/servers')).toBe(
      'https://api.github.com/repos/modelcontextprotocol/servers'
    );
    expect(validateOutboundUrl('https://1.1.1.1/dns-query')).toBe('https://1.1.1.1/dns-query');
    expect(validateOutboundUrl('/api/mcp/demo-tools', { allowLocalMcpPath: true, localPort: 3000 })).toBe(
      'http://127.0.0.1:3000/api/mcp/demo-tools'
    );
  });
});
