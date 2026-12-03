import dns from 'dns/promises';
import net from 'net';

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  'instance-data',
]);

export function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 10) return true; // RFC1918 10.0.0.0/8
  if (a === 127) return true; // Loopback 127.0.0.0/8
  if (a === 0) return true; // "This network" 0.0.0.0/8
  if (a === 169 && b === 254) return true; // Link-local & cloud metadata 169.254.0.0/16
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918 172.16.0.0/12
  if (a === 192 && b === 168) return true; // RFC1918 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmarking 198.18.0.0/15
  if (a >= 224) return true; // Multicast & Reserved
  return false;
}

export function isPrivateIpv6(ip: string): boolean {
  const lower = ip.toLowerCase().trim();
  if (
    lower === '::1' ||
    lower === '::' ||
    lower.startsWith('fc') ||
    lower.startsWith('fd') ||
    lower.startsWith('fe80') ||
    lower.startsWith('ff')
  ) {
    return true;
  }
  // IPv4-mapped IPv6 addresses (e.g., ::ffff:127.0.0.1 or ::ffff:169.254.169.254)
  if (lower.startsWith('::ffff:')) {
    const mappedV4 = lower.slice(7);
    if (net.isIP(mappedV4) === 4) {
      return isPrivateIpv4(mappedV4);
    }
    return true;
  }
  return false;
}

export function isBlockedIp(ip: string): boolean {
  const version = net.isIP(ip);
  if (version === 4) return isPrivateIpv4(ip);
  if (version === 6) return isPrivateIpv6(ip);
  return true;
}

/**
 * Synchronous static validation of outbound HTTP/MCP URLs to block private IPs,
 * loopback hosts, cloud metadata endpoints, and non-HTTP schemes.
 * Relative paths starting with `/api/mcp/` resolve strictly against the local Kshri Flow server.
 */
export function validateOutboundUrl(
  rawUrl: string,
  options?: { allowLocalMcpPath?: boolean; localPort?: number }
): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error('URL cannot be empty');
  }

  if (options?.allowLocalMcpPath && trimmed.startsWith('/api/mcp/')) {
    const port = options.localPort || Number(process.env.PORT) || 3000;
    return `http://127.0.0.1:${port}${trimmed}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid URL: ${trimmed}`);
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Disallowed URL scheme "${parsed.protocol}". Only http: and https: are allowed.`);
  }

  if (parsed.username || parsed.password) {
    throw new Error('Credentials embedded inside URL userinfo are blocked. Use Credential Vault instead.');
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.localhost')
  ) {
    throw new Error(`SSRF Guard: Outbound requests to internal host "${hostname}" are blocked.`);
  }

  const ipVersion = net.isIP(hostname);
  if (ipVersion === 4 && isPrivateIpv4(hostname)) {
    throw new Error(`SSRF Guard: Outbound requests to private IPv4 address "${hostname}" are blocked.`);
  }
  if (ipVersion === 6 && isPrivateIpv6(hostname)) {
    throw new Error(`SSRF Guard: Outbound requests to private IPv6 address "${hostname}" are blocked.`);
  }

  return parsed.toString();
}

/**
 * Production SSRF & DNS-Rebinding Guard.
 * Performs static URL checks AND resolves all A/AAAA DNS records for non-IP hostnames,
 * blocking any domain that resolves to loopback, RFC1918 private networks, or cloud metadata IPs.
 */
export async function validateOutboundUrlWithDns(
  rawUrl: string,
  options?: { allowLocalMcpPath?: boolean; localPort?: number }
): Promise<string> {
  const trimmed = rawUrl.trim();
  if (options?.allowLocalMcpPath && trimmed.startsWith('/api/mcp/')) {
    return validateOutboundUrl(trimmed, options);
  }

  const safeUrl = validateOutboundUrl(trimmed, options);
  const parsed = new URL(safeUrl);
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');

  // If already a public IP literal, static check already passed
  if (net.isIP(hostname) !== 0) {
    return safeUrl;
  }

  try {
    const records = await dns.lookup(hostname, { all: true });
    if (!records || records.length === 0) {
      throw new Error(`SSRF Guard: Host "${hostname}" did not resolve to any IP address.`);
    }
    for (const rec of records) {
      if (isBlockedIp(rec.address)) {
        throw new Error(
          `SSRF Guard: Host "${hostname}" resolved to restricted internal/metadata address (${rec.address}) and was blocked.`
        );
      }
    }
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('SSRF Guard:')) {
      throw err;
    }
    // Fail-closed if DNS lookup cannot verify non-private resolution
    throw new Error(
      `SSRF Guard: Could not safely resolve host "${hostname}" (${err instanceof Error ? err.message : String(err)}).`
    );
  }

  return safeUrl;
}
