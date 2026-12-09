// SSRF protection for user-supplied URL fetching.
import dns from 'dns';
import net from 'net';
import { Agent } from 'undici';

/**
 * DNS answers that only ever return the addresses that were validated. The
 * HTTP client would otherwise resolve the hostname again, which lets a
 * short-TTL record pass the check and then point the connection elsewhere.
 */
export function pinnedLookup(addresses: dns.LookupAddress[]) {
  return (
    _hostname: string,
    options: { all?: boolean },
    callback: (err: Error | null, address: string | dns.LookupAddress[], family?: number) => void
  ): void => {
    if (options.all) {
      callback(null, addresses);
      return;
    }
    const { address, family } = addresses[0];
    callback(null, address, family);
  };
}

const BLOCKED_HOSTNAMES = new Set([
  'metadata.google.internal',
  'metadata.goog',
]);

function isPrivateIPv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => Number.isNaN(p))) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;                   // loopback/private
  if (a === 169 && b === 254) return true;                             // link-local (cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true;                    // private
  if (a === 192 && b === 168) return true;                             // private
  if (a === 100 && b >= 64 && b <= 127) return true;                   // CGNAT
  if (a >= 224) return true;                                           // multicast/reserved
  return false;
}

/**
 * Expand an IPv6 address into its eight 16-bit groups. Handles `::`
 * compression, a trailing embedded IPv4 (e.g. ::ffff:127.0.0.1) and a zone
 * id. Returns null for anything that is not a valid address.
 */
function expandIPv6(ip: string): number[] | null {
  const address = ip.replace(/%.+$/, '');
  const halves = address.split('::');
  if (halves.length > 2) return null;

  const parseSection = (section: string): number[] | null => {
    if (section === '') return [];
    const tokens = section.split(':');
    const groups: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (token.includes('.')) {
        // Dotted quad is only valid as the last token
        if (i !== tokens.length - 1 || !net.isIPv4(token)) return null;
        const [a, b, c, d] = token.split('.').map(Number);
        groups.push((a << 8) | b, (c << 8) | d);
        continue;
      }
      if (!/^[0-9a-f]{1,4}$/i.test(token)) return null;
      groups.push(parseInt(token, 16));
    }
    return groups;
  };

  const head = parseSection(halves[0]);
  if (!head) return null;

  if (halves.length === 1) {
    return head.length === 8 ? head : null;
  }
  const tail = parseSection(halves[1]);
  if (!tail) return null;
  const fill = 8 - head.length - tail.length;
  if (fill < 0) return null;
  return [...head, ...new Array<number>(fill).fill(0), ...tail];
}

const embeddedIPv4 = (hi: number, lo: number) =>
  `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;

function isPrivateIPv6(ip: string): boolean {
  const groups = expandIPv6(ip);
  if (!groups) return true; // not a parseable address - reject
  const [g0, g1, g2, , , g5, g6, g7] = groups;
  const zero = (from: number, to: number) =>
    groups.slice(from, to + 1).every((group) => group === 0);

  if (zero(0, 5)) return true;                           // ::/96: unspecified, loopback, deprecated IPv4-compatible
  if (zero(0, 4) && g5 === 0xffff) {
    return isPrivateIPv4(embeddedIPv4(g6, g7));          // IPv4-mapped ::ffff:0:0/96
  }
  if (g0 === 0x64 && g1 === 0xff9b && zero(2, 5)) {
    // NAT64 well-known prefix 64:ff9b::/96: the last 32 bits are the IPv4 target
    return isPrivateIPv4(embeddedIPv4(g6, g7));
  }
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0x0001) return true; // 64:ff9b:1::/48 (local-use NAT64)
  if (g0 === 0x2002) {
    // 6to4 2002::/16 carries the IPv4 address in bits 16-47
    return isPrivateIPv4(embeddedIPv4(g1, g2));
  }
  if ((g0 & 0xffc0) === 0xfe80) return true;             // link-local fe80::/10
  if ((g0 & 0xffc0) === 0xfec0) return true;             // site-local fec0::/10
  if ((g0 & 0xfe00) === 0xfc00) return true;             // unique local fc00::/7
  if ((g0 & 0xff00) === 0xff00) return true;             // multicast ff00::/8
  if (g0 === 0x0100 && zero(1, 3)) return true;          // discard-only 100::/64
  return false;
}

function isPrivateIp(ip: string): boolean {
  return net.isIPv4(ip) ? isPrivateIPv4(ip) : isPrivateIPv6(ip);
}

export class UnsafeUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeUrlError';
  }
}

/**
 * Validate that a URL is safe to fetch server-side:
 * - http/https scheme only
 * - not a blocked metadata hostname
 * - resolves to a public IP (blocks localhost/private/link-local/metadata ranges)
 * - respects a hostname allowlist when one is provided
 */
export async function assertSafeUrl(
  rawUrl: string,
  allowedHostSuffixes?: string[]
): Promise<URL> {
  return (await resolveSafeUrl(rawUrl, allowedHostSuffixes)).url;
}

async function resolveSafeUrl(rawUrl: string, allowedHostSuffixes?: string[]) {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new UnsafeUrlError('Invalid URL provided');
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new UnsafeUrlError('Only http and https URLs are allowed');
  }

  // URL.hostname keeps brackets for IPv6 literals ([::1]) - strip them
  const hostname = url.hostname
    .toLowerCase()
    .replace(/\.$/, '')
    .replace(/^\[/, '')
    .replace(/\]$/, '');

  if (BLOCKED_HOSTNAMES.has(hostname)) {
    throw new UnsafeUrlError('This hostname is not allowed');
  }

  if (allowedHostSuffixes && allowedHostSuffixes.length > 0) {
    const allowed = allowedHostSuffixes.some(
      (suffix) => hostname === suffix || hostname.endsWith(`.${suffix}`)
    );
    if (!allowed) {
      throw new UnsafeUrlError('This host is not in the allowed list');
    }
  }

  // Literal IP in the URL
  if (net.isIP(hostname)) {
    if (isPrivateIp(hostname)) {
      throw new UnsafeUrlError('Requests to private IP addresses are not allowed');
    }
    return { url, addresses: [{ address: hostname, family: net.isIP(hostname) }] };
  }

  // Resolve hostname and check every address it points to
  let addresses: dns.LookupAddress[];
  try {
    addresses = await dns.promises.lookup(hostname, { all: true });
  } catch {
    throw new UnsafeUrlError('Could not resolve hostname');
  }

  if (addresses.length === 0) {
    throw new UnsafeUrlError('Could not resolve hostname');
  }

  for (const { address } of addresses) {
    if (isPrivateIp(address)) {
      throw new UnsafeUrlError('Requests to private IP addresses are not allowed');
    }
  }

  return { url, addresses };
}

/**
 * One signal that aborts as soon as any input does. `AbortSignal.any` only
 * exists from Node 20.3, while the deployed functions still run on Node 18
 * (see NODE_VERSION in netlify.toml), so the combination is done by hand.
 */
function anySignal(signals: AbortSignal[]): AbortSignal {
  const controller = new AbortController();
  const cleanups: Array<() => void> = [];
  const abort = (signal: AbortSignal) => {
    for (const cleanup of cleanups) cleanup();
    // Keep the original reason so a timeout still surfaces as a timeout
    controller.abort(signal.reason);
  };
  for (const signal of signals) {
    if (signal.aborted) {
      abort(signal);
      break;
    }
    const listener = () => abort(signal);
    signal.addEventListener('abort', listener, { once: true });
    cleanups.push(() => signal.removeEventListener('abort', listener));
  }
  return controller.signal;
}

/**
 * Fetch a user-supplied URL with SSRF protections:
 * - validates every hop (including redirects) against assertSafeUrl
 * - caps the downloaded body size regardless of Content-Length headers
 */
export async function safeFetch(
  rawUrl: string,
  maxBytes: number,
  init?: RequestInit,
  maxRedirects = 3
): Promise<{ response: Response; body: Uint8Array }> {
  let nextUrl = rawUrl;
  const timeout = AbortSignal.timeout(30_000);
  const signal = init?.signal ? anySignal([timeout, init.signal]) : timeout;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const { url, addresses } = await resolveSafeUrl(nextUrl);
    // Use only the checked DNS results while retaining the URL host for TLS.
    const dispatcher = new Agent({ connect: { lookup: pinnedLookup(addresses) } });
    try {
      const requestOptions = { ...init, signal, dispatcher, redirect: 'manual' as const };
      const response = await fetch(url, requestOptions);
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        if (!location) throw new UnsafeUrlError('Redirect without a Location header');
        if (hop === maxRedirects) throw new UnsafeUrlError('Too many redirects');
        nextUrl = new URL(location, url).toString();
        continue;
      }
      return { response, body: await readLimitedBody(response, maxBytes) };
    } finally {
      await dispatcher.destroy();
    }
  }
  throw new UnsafeUrlError('Too many redirects');
}

async function readLimitedBody(response: Response, maxBytes: number): Promise<Uint8Array> {
  // Consume the body with a hard cap (defeats chunked-encoding size bypass)
  const reader = response.body?.getReader();
  if (!reader) {
    const buf = new Uint8Array(await response.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      throw new UnsafeUrlError('File is too large');
    }
    return buf;
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new UnsafeUrlError('File is too large');
    }
    chunks.push(value);
  }

  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return body;
}
