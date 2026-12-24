import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { checkSite, compareVersions, readComponents, readWordPressVersion } from '../src/check.ts';
import { get, isInternal, parseUrl } from '../src/fetch.ts';
import { clientReport } from '../src/report.ts';
import { createServer } from '../src/server.ts';

const home = `<html><head><meta name="generator" content="WordPress 7.0.9" />
<link href="/wp-content/plugins/elementor/a.css?ver=4.4.1"><script src="/wp-content/plugins/fresh/x.js?ver=2.0.0"></script>
<script src="/wp-content/plugins/quiet/x.js?ver=7.0.9"></script><link href='/wp-content/themes/hello-elementor/style.css?x=1&#038;ver=3.5.2'></head></html>`;
const latest: Record<string, string> = { elementor: '4.4.3', fresh: '2.0.0', quiet: '9.0', 'hello-elementor': '3.5.2' };
let server: http.Server, base = '', options = {};
before(async () => {
  server = http.createServer((q, s) => {
    const u = new URL(q.url!, 'http://x');
    if (u.pathname === '/core/version-check/1.7/') return s.end(JSON.stringify({ offers: [{ current: '7.2' }] }));
    if (/info\/1\.2/.test(u.pathname)) return s.end(JSON.stringify({ version: latest[u.searchParams.get('request[slug]')!] }));
    if (u.pathname === '/moved') { s.writeHead(301, { location: '/' }); return s.end(); }
    if (u.pathname === '/loop') { s.writeHead(302, { location: '/loop' }); return s.end(); }
    if (u.pathname === '/file') { s.writeHead(302, { location: 'file:///etc/passwd' }); return s.end(); }
    if (u.pathname === '/broken') { s.writeHead(500); return s.end('no'); }
    if (u.pathname === '/plain') return s.end('<h1>Hello</h1>');
    if (u.pathname === '/big') return s.end('x'.repeat(50_000));
    if (u.pathname === '/slow') return;
    s.end(home);
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`; options = { allowPrivate: true, wordpressApi: base, now: new Date('2026-12-24T12:00:00Z') };
});
after(() => { server.closeAllConnections(); server.close(); });

test('compares versions by number, not by text', () => {
  assert.equal(compareVersions('7.10', '7.9'), 1); assert.equal(compareVersions('7.2', '7.2.0'), 0); assert.equal(compareVersions('7.0.9', '7.2'), -1);
});
test('reads the WordPress version from the page or the feed', () => {
  assert.equal(readWordPressVersion(home), '7.0.9'); assert.equal(readWordPressVersion('', '<generator>https://wordpress.org/?v=7.2</generator>'), '7.2'); assert.equal(readWordPressVersion('<p>WordPress 5.0</p>'), null);
});
test('does not mistake the WordPress version for a plugin version', () => {
  const c = readComponents(home, '7.0.9'); assert.equal(c.find(x => x.slug === 'quiet')?.seen, null); assert.equal(c.find(x => x.slug === 'hello-elementor')?.seen, '3.5.2');
});
test('does not mistake a bundled library for the plugin version', () => {
  const f = (p: string, v: string) => `<link href="/wp-content/plugins/elementor/${p}?ver=${v}">`;
  assert.equal(readComponents(f('a.css', '4.4.3') + f('lib/swiper.css', '8.4.5') + f('b.css', '4.4.3'), '7.2')[0]?.seen, '4.4.3');
});
test('finds old WordPress and old plugins, and leaves current ones alone', async () => {
  const r = await checkSite(`${base}/moved`, options), areas = r.findings.map(f => `${f.area}:${f.level}`);
  assert.equal(r.reachable, true); assert.ok(areas.includes('WordPress:fix')); assert.ok(areas.includes('Plugin: elementor:watch')); assert.ok(areas.includes('HTTPS:fix')); assert.ok(!areas.some(a => /fresh|quiet|hello/.test(a)));
});
test('says so when a site is not WordPress, is broken or is down', async () => {
  assert.equal((await checkSite(`${base}/plain`, options)).isWordPress, false);
  assert.match((await checkSite(`${base}/broken`, options)).findings[0]!.detail, /500/);
  assert.equal((await checkSite('http://127.0.0.1:1', options)).findings[0]!.detail, 'The server refused the connection.');
});
test('does not guess when WordPress.org cannot be reached', async () => {
  const r = await checkSite(base, { ...options, wordpressApi: 'http://127.0.0.1:1' }); assert.equal(r.findings.find(f => f.area === 'WordPress')?.level, 'unknown');
});
test('refuses private networks, however the address is written', async () => {
  for (const a of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '2002:7f00:1::']) assert.equal(isInternal(a), true, a);
  for (const a of ['8.8.8.8', '172.32.0.1', '2606:4700::1111']) assert.equal(isInternal(a), false, a);
  for (const a of [base, 'http://localhost', 'http://2130706433', 'http://0x7f.1', 'http://[::1]', 'http://[::ffff:127.0.0.1]']) await assert.rejects(get(parseUrl(a)), /private network/, a);
});
test('refuses other protocols, passwords and redirect tricks', async () => {
  assert.throws(() => parseUrl('file:///etc/passwd'), /http and https/); assert.throws(() => parseUrl('https://me:secret@example.com'), /password/);
  await assert.rejects(get(new URL(`${base}/file`), options), /http and https/); await assert.rejects(get(new URL(`${base}/loop`), options), /too many/);
});
test('stops at the size and time limits', async () => {
  const p = await get(new URL(`${base}/big`), { allowPrivate: true, maxBytes: 1000 }); assert.equal(p.truncated, true); assert.equal(p.body.length, 1000);
  await assert.rejects(get(new URL(`${base}/slow`), { allowPrivate: true, timeoutMs: 150 }), /too long/);
});
test('report keeps outside text from breaking the layout', async () => {
  const text = clientReport(await checkSite(base, options), 'Bad | Name\n# Fake [x](y)');
  assert.match(text, /^# Website check for Bad \\\| Name # Fake \\\[x\\\]\(y\)\n/); assert.match(text, /December 24, 2026/); assert.match(text, /1\. \*\*HTTPS/);
});
test('works through a real MCP client', async () => {
  const [a, b] = InMemoryTransport.createLinkedPair(), client = new Client({ name: 'test', version: '1' });
  await createServer(options).connect(a); await client.connect(b);
  const tools = (await client.listTools()).tools; assert.deepEqual(tools.map(t => t.name), ['check_site', 'compare_sites', 'write_client_report']); assert.ok(tools.every(t => t.annotations?.readOnlyHint));
  const text = async (name: string, args: Record<string, unknown>) => { const r = await client.callTool({ name, arguments: args }) as any; return [r.content[0].text, !!r.isError]; };
  assert.match((await text('check_site', { url: base }))[0], /\[Fix\] WordPress: Running 7\.0\.9\. The latest is 7\.2/);
  assert.match((await text('compare_sites', { urls: [base, `${base}/plain`] }))[0], /7\.0\.9/);
  assert.deepEqual(await text('check_site', { url: 'ftp://example.com' }), ['Only http and https addresses can be checked', true]);
  assert.match(JSON.stringify(await client.getPrompt({ name: 'monthly_care', arguments: { sites: 'a.com' } })), /a\.com/);
  await client.close();
});
