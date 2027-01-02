import dns from 'node:dns/promises';
import net from 'node:net';

export interface ParsedRelayTarget {
  host: string;
  port: number;
  key: string;
  explicitTls: boolean | null;
}

export interface ValidatedRelayTarget extends ParsedRelayTarget {
  resolvedIp: string;
  ipFamily: 4 | 6;
}

const BLOCKED_PORTS = new Set([
  20, 21, 22, 23, 25, 53, 67, 68, 69, 110, 111, 123, 135, 137, 138, 139,
  143, 161, 162, 389, 445, 465, 514, 587, 636, 993, 995, 1433, 1521,
  2049, 2375, 2376, 3306, 3389, 5432, 5900, 6379, 9200, 11211, 27017,
]);

export function parseRelayTarget(raw: string | null | undefined): ParsedRelayTarget | null {
  let s = (raw ?? '').trim();
  if (!s || s.length > 255) return null;

  let explicitTls: boolean | null = null;
  if (/^wss:\/\//i.test(s)) {
    explicitTls = true;
    s = s.slice(6);
  } else if (/^https:\/\//i.test(s)) {
    explicitTls = true;
    s = s.slice(8);
  } else if (/^ws:\/\//i.test(s)) {
    explicitTls = false;
    s = s.slice(5);
  } else if (/^http:\/\//i.test(s)) {
    explicitTls = false;
    s = s.slice(7);
  }

  const slashIdx = s.indexOf('/');
  if (slashIdx >= 0) s = s.slice(0, slashIdx);
  const queryIdx = s.indexOf('?');
  if (queryIdx >= 0) s = s.slice(0, queryIdx);
  if (!s) return null;

  let host = s;
  let port = explicitTls === true ? 443 : 25565;

  if (s.startsWith('[')) {
    const endBracket = s.indexOf(']');
    if (endBracket < 0) return null;
    host = s.slice(1, endBracket);
    const rest = s.slice(endBracket + 1);
    if (rest.startsWith(':')) {
      const p = Number(rest.slice(1));
      if (!Number.isInteger(p) || p < 1 || p > 65535) return null;
      port = p;
    } else if (rest.length > 0) {
      return null;
    }
  } else {
    const colonIdx = s.lastIndexOf(':');
    if (colonIdx > 0 && s.indexOf(':') === colonIdx) {
      const p = Number(s.slice(colonIdx + 1));
      if (!Number.isInteger(p) || p < 1 || p > 65535) return null;
      host = s.slice(0, colonIdx);
      port = p;
    }
  }

  host = host.trim().toLowerCase();
  if (!host || host.length > 253) return null;
  // Basic hostname / IP sanity check
  if (net.isIP(host) === 0 && !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/.test(host)) {
    return null;
  }

  const formattedHost = host.includes(':') ? `[${host}]` : host;
  return {
    host,
    port,
    key: `${formattedHost}:${port}`,
    explicitTls,
  };
}

function ipv4ToInt(ip: string): number {
  const parts = ip.split('.').map(Number);
  return (((parts[0] << 24) >>> 0) + ((parts[1] << 16) >>> 0) + ((parts[2] << 8) >>> 0) + (parts[3] >>> 0)) >>> 0;
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const clean = ip.trim().toLowerCase();
  const v = net.isIP(clean);
  if (v === 4) {
    const n = ipv4ToInt(clean);
    const inCidr = (base: string, maskBits: number) => {
      const mask = maskBits === 0 ? 0 : (0xffffffff << (32 - maskBits)) >>> 0;
      return (n & mask) === (ipv4ToInt(base) & mask);
    };
    return (
      inCidr('0.0.0.0', 8) ||        // "This" network
      inCidr('10.0.0.0', 8) ||       // Private RFC1918
      inCidr('100.64.0.0', 10) ||    // Carrier-grade NAT RFC6598
      inCidr('127.0.0.0', 8) ||      // Loopback
      inCidr('169.254.0.0', 16) ||   // Link-local / cloud metadata
      inCidr('172.16.0.0', 12) ||    // Private RFC1918
      inCidr('192.0.0.0', 24) ||     // IETF protocol assignments
      inCidr('192.0.2.0', 24) ||     // TEST-NET-1
      inCidr('192.168.0.0', 16) ||   // Private RFC1918
      inCidr('198.18.0.0', 15) ||    // Benchmarking
      inCidr('198.51.100.0', 24) ||  // TEST-NET-2
      inCidr('203.0.113.0', 24) ||   // TEST-NET-3
      inCidr('224.0.0.0', 4) ||      // Multicast
      inCidr('240.0.0.0', 4)         // Reserved / broadcast
    );
  }
  if (v === 6) {
    if (clean === '::' || clean === '::1') return true;
    // IPv4-mapped IPv6 ::ffff:a.b.c.d
    const v4Mapped = clean.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (v4Mapped) return isPrivateOrReservedIp(v4Mapped[1]);
    // Unique local fc00::/7, link-local fe80::/10, multicast ff00::/8
    if (clean.startsWith('fc') || clean.startsWith('fd')) return true;
    if (/^fe[89ab]/.test(clean)) return true;
    if (clean.startsWith('ff')) return true;
    return false;
  }
  return true;
}

export class RelayTargetError extends Error {
  readonly code: number;
  readonly wsCloseCode: number;

  constructor(message: string, httpStatus = 403, wsCloseCode = 4403) {
    super(message);
    this.code = httpStatus;
    this.wsCloseCode = wsCloseCode;
  }
}

export async function validateRelayTarget(
  raw: string | null | undefined,
  allowTargets: Set<string>,
  denyTargets: Set<string>,
): Promise<ValidatedRelayTarget> {
  const parsed = parseRelayTarget(raw);
  if (!parsed) {
    throw new RelayTargetError('无效的目标服务器地址', 400, 4400);
  }
  if (denyTargets.has(parsed.key) || denyTargets.has(parsed.host)) {
    throw new RelayTargetError('目标服务器已被禁止中转', 403, 4403);
  }

  const explicitlyAllowed = allowTargets.has(parsed.key) || allowTargets.has(parsed.host);
  if (!explicitlyAllowed && BLOCKED_PORTS.has(parsed.port)) {
    throw new RelayTargetError(`不允许中转到系统端口 ${parsed.port}`, 403, 4403);
  }

  if (net.isIP(parsed.host) !== 0) {
    if (!explicitlyAllowed && isPrivateOrReservedIp(parsed.host)) {
      throw new RelayTargetError('目标为内网或回环地址，禁止通过公网中转', 403, 4403);
    }
    return {
      ...parsed,
      resolvedIp: parsed.host,
      ipFamily: net.isIP(parsed.host) === 6 ? 6 : 4,
    };
  }

  if (!explicitlyAllowed && (parsed.host === 'localhost' || parsed.host.endsWith('.local') || parsed.host.endsWith('.internal'))) {
    throw new RelayTargetError('不允许中转到本机或内网域名', 403, 4403);
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = await dns.lookup(parsed.host, { all: true, verbatim: false });
  } catch {
    throw new RelayTargetError(`无法解析目标域名：${parsed.host}`, 502, 4502);
  }
  if (!records || records.length === 0) {
    throw new RelayTargetError(`目标域名无有效解析记录：${parsed.host}`, 502, 4502);
  }

  if (!explicitlyAllowed) {
    for (const rec of records) {
      if (isPrivateOrReservedIp(rec.address)) {
        throw new RelayTargetError('目标域名解析到内网或受限地址，禁止中转', 403, 4403);
      }
    }
  }

  // Prefer IPv4 when available for widest upstream compatibility
  const chosen = records.find((r) => r.family === 4) ?? records[0];
  return {
    ...parsed,
    resolvedIp: chosen.address,
    ipFamily: chosen.family === 6 ? 6 : 4,
  };
}
