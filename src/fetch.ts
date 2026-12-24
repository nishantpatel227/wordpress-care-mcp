import { lookup as dnsLookup } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import type { TLSSocket } from 'node:tls';

export interface FetchOptions { allowPrivate?: boolean; timeoutMs?: number; maxBytes?: number }
export interface Page { url: string; status: number; headers: http.IncomingHttpHeaders; body: string; truncated: boolean; ms: number; certExpires?: Date; hops: string[] }

// An assistant can be talked into opening any address, so internal networks are off limits.
const internal = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) internal.addSubnet(net, bits, 'ipv4');

export function isInternal(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return internal.check(address, 'ipv4');
  // Only global unicast IPv6 (2000::/3) is public. This also rejects ::1, fc00::/7, fe80::/10 and IPv4-mapped forms.
  if (family === 6) return !/^[23][0-9a-f]{3}:/i.test(address) || /^2002:/i.test(address);
  return true;
}

// Checked on the address actually connected to, so a name that changes its answer can't slip through.
const guardedLookup: LookupFunction = (host, options, done) => {
  dnsLookup(host, { ...options, all: true }, (error, found) => {
    if (error) return done(error, '', 4);
    if (!found.length || found.some(a => isInternal(a.address))) return done(new Error(`${host} points to a private network address`), '', 4);
    if (options.all) return done(null, found);
    done(null, found[0]!.address, found[0]!.family);
  });
};

export function parseUrl(input: string): URL {
  const text = input.trim();
  const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Only http and https addresses can be checked');
  if (url.username || url.password) throw new Error('Remove the username and password from the address');
  url.hash = '';
  return url;
}

function once(url: URL, o: FetchOptions): Promise<Omit<Page, 'hops'>> {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!o.allowPrivate && isIP(host) && isInternal(host)) return Promise.reject(new Error(`${host} is a private network address`));
  const max = o.maxBytes ?? 2_000_000, started = performance.now();
  return new Promise((resolve, reject) => {
    const request = (url.protocol === 'https:' ? https : http).get(url, {
      signal: AbortSignal.timeout(o.timeoutMs ?? 12_000),
      ...(o.allowPrivate ? {} : { lookup: guardedLookup }),
      headers: { 'user-agent': 'wordpress-care-mcp/0.1', accept: 'text/html,application/json,application/xml;q=0.9,*/*;q=0.8', 'accept-encoding': 'identity' },
    }, response => {
      const socket = response.socket as TLSSocket, until = url.protocol === 'https:' ? socket.getPeerCertificate?.().valid_to : undefined;
      const chunks: Buffer[] = []; let size = 0, finished = false;
      const finish = (truncated: boolean) => {
        if (finished) return; finished = true;
        resolve({ url: url.href, status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks).toString('utf8'), truncated, ms: Math.round(performance.now() - started), ...(until ? { certExpires: new Date(until) } : {}) });
      };
      response.on('data', (chunk: Buffer) => {
        if (finished) return;
        chunks.push(chunk.subarray(0, max - size)); size += chunk.length;
        if (size > max) { finish(true); response.destroy(); }
      });
      response.on('end', () => finish(false)); response.on('error', reject);
    });
    request.on('error', e => reject(e.name === 'AbortError' || e.name === 'TimeoutError' ? new Error('The site took too long to answer') : e));
  });
}

export async function get(start: URL, o: FetchOptions = {}): Promise<Page> {
  let url = start; const hops: string[] = [];
  for (let i = 0; i <= 5; i++) {
    const page = await once(url, o), next = page.headers.location;
    if (page.status < 300 || page.status > 399 || !next) return { ...page, hops };
    hops.push(url.href); url = parseUrl(new URL(next, url).href);
  }
  throw new Error('The site redirects too many times');
}
