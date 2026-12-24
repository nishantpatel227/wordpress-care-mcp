import { get, parseUrl, type FetchOptions, type Page } from './fetch.ts';

export interface CheckOptions extends FetchOptions { wordpressApi?: string; now?: Date }
export type Level = 'good' | 'watch' | 'fix' | 'unknown';
export interface Finding { area: string; level: Level; detail: string }
export interface Component { slug: string; kind: 'plugin' | 'theme'; seen: string | null; latest: string | null }
export interface SiteCheck {
  url: string; checkedAt: string; reachable: boolean; isWordPress: boolean;
  wordpress: { seen: string | null; latest: string | null };
  responseMs: number | null; pageKb: number | null; certificateDaysLeft: number | null;
  components: Component[]; findings: Finding[];
}

export function compareVersions(a: string, b: string): number {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] ?? 0) - (y[i] ?? 0); if (d) return Math.sign(d); }
  return 0;
}

export function readWordPressVersion(html: string, feed = ''): string | null {
  const meta = html.match(/<meta[^>]+name=["']generator["'][^>]+content=["']WordPress (\d+(?:\.\d+)+)/i);
  return meta?.[1] ?? feed.match(/<generator>https?:\/\/wordpress\.org\/\?v=(\d+(?:\.\d+)+)/i)?.[1] ?? null;
}

// Two traps: WordPress adds its own version to files that don't state one, and plugins bundle libraries with
// versions of their own. So skip the core version and take the one used by most of the plugin's files.
export function readComponents(html: string, coreVersion: string | null): Omit<Component, 'latest'>[] {
  const found = new Map<string, { slug: string; kind: Component['kind']; votes: Map<string, number> }>();
  for (const m of html.matchAll(/\/wp-content\/(plugins|themes)\/([a-z0-9][a-z0-9_-]*)\/[^"'\s)<>]*/gi)) {
    const kind = m[1]!.toLowerCase() === 'plugins' ? 'plugin' : 'theme', slug = m[2]!.toLowerCase(), key = `${kind}/${slug}`;
    const entry = found.get(key) ?? { slug, kind, votes: new Map<string, number>() }; found.set(key, entry);
    const ver = m[0].match(/[?&](?:amp;|#0?38;)?ver=(\d+(?:\.\d+)+)(?=$|&)/)?.[1];
    if (ver && ver !== coreVersion) entry.votes.set(ver, (entry.votes.get(ver) ?? 0) + 1);
  }
  return [...found.values()].map(({ slug, kind, votes }) => ({ slug, kind, seen: [...votes].sort((a, b) => b[1] - a[1] || compareVersions(a[0], b[0]))[0]?.[0] ?? null }));
}

async function json(url: string, o: CheckOptions): Promise<any> {
  try { const p = await get(new URL(url), { ...o, maxBytes: 8_000_000 }); return p.status === 200 ? JSON.parse(p.body) : null; } catch { return null; }
}
const version = (v: unknown) => typeof v === 'string' && /^\d+(\.\d+)*$/.test(v) ? v : null;
const latestCore = async (api: string, o: CheckOptions) => version((await json(`${api}/core/version-check/1.7/`, o))?.offers?.[0]?.current);
async function latestComponent(api: string, c: Omit<Component, 'latest'>, o: CheckOptions) {
  const q = new URLSearchParams({ action: `${c.kind}_information`, 'request[slug]': c.slug });
  return version((await json(`${api}/${c.kind}s/info/1.2/?${q}`, o))?.version);
}

const message = (e: unknown) => {
  const code = (e as NodeJS.ErrnoException).code ?? '';
  if (code === 'ENOTFOUND') return 'The address was not found. Check the spelling.';
  if (code === 'ECONNREFUSED') return 'The server refused the connection.';
  if (/CERT|SELF_SIGNED|UNABLE_TO/.test(code)) return `The security certificate is not valid (${code}).`;
  return e instanceof Error ? e.message : 'Unknown problem';
};

export async function checkSite(input: string, o: CheckOptions = {}): Promise<SiteCheck> {
  const start = parseUrl(input), now = o.now ?? new Date(), api = o.wordpressApi ?? 'https://api.wordpress.org', findings: Finding[] = [];
  const add = (area: string, level: Level, detail: string) => findings.push({ area, level, detail });
  const result: SiteCheck = { url: start.href, checkedAt: now.toISOString(), reachable: false, isWordPress: false, wordpress: { seen: null, latest: null }, responseMs: null, pageKb: null, certificateDaysLeft: null, components: [], findings };
  let page: Page;
  try { page = await get(start, o); } catch (e) { add('Site', 'fix', message(e)); return result; }

  result.url = page.url; result.reachable = page.status < 400; result.responseMs = page.ms; result.pageKb = Math.round(Buffer.byteLength(page.body) / 1024);
  if (!result.reachable) { add('Site', page.status === 401 || page.status === 403 ? 'unknown' : 'fix', `The home page answered with error ${page.status}.`); return result; }
  add('Site', 'good', 'The home page loads.');
  add('Speed', page.ms < 1000 ? 'good' : page.ms < 3000 ? 'watch' : 'fix', `The page arrived in ${(page.ms / 1000).toFixed(1)} seconds.`);

  if (page.url.startsWith('https:')) {
    if (page.certExpires) {
      const days = Math.floor((page.certExpires.getTime() - now.getTime()) / 86_400_000); result.certificateDaysLeft = days;
      add('Security certificate', days < 7 ? 'fix' : days < 21 ? 'watch' : 'good', `Valid for ${days} more days.`);
    }
    try {
      const plain = new URL(page.url); plain.protocol = 'http:'; plain.port = '';
      const forced = (await get(plain, o)).url.startsWith('https:');
      add('HTTPS', forced ? 'good' : 'fix', forced ? 'Visitors are always sent to the secure address.' : 'The site also opens without HTTPS. Redirect visitors to the secure address.');
    } catch { add('HTTPS', 'unknown', 'The plain http address could not be tested.'); }
  } else add('HTTPS', 'fix', 'The site opens without a secure connection.');

  const missing = [['strict-transport-security', 'HSTS'], ['x-content-type-options', 'X-Content-Type-Options']].filter(([h]) => !page.headers[h!]).map(([, n]) => n);
  add('Browser protection', missing.length ? 'watch' : 'good', missing.length ? `Recommended browser protection not switched on: ${missing.join(' and ')}.` : 'Basic browser protections are on.');

  result.isWordPress = /\/wp-(content|includes)\//.test(page.body) || !!readWordPressVersion(page.body) || /rel=["']https:\/\/api\.w\.org\/["']/.test(page.body);
  if (!result.isWordPress) { add('WordPress', 'unknown', 'No sign of WordPress on the home page.'); return result; }

  let seen = readWordPressVersion(page.body);
  if (!seen) { try { seen = readWordPressVersion('', (await get(new URL('/feed/', page.url), o)).body); } catch { /* the feed is optional */ } }
  const parts = readComponents(page.body, seen).slice(0, 30);
  const [latest, ...latests] = await Promise.all([latestCore(api, o), ...parts.map(c => latestComponent(api, c, o))]);
  result.wordpress = { seen, latest: latest ?? null }; result.components = parts.map((c, i) => {
    const newest = latests[i] ?? null;
    // A version newer than the newest release can't belong to the plugin itself
    return { ...c, seen: c.seen && newest && compareVersions(c.seen, newest) > 0 ? null : c.seen, latest: newest };
  });

  if (!seen) add('WordPress', 'unknown', 'The site hides its WordPress version. Check it in the dashboard.');
  else if (!latest) add('WordPress', 'unknown', `Running ${seen}. The latest version could not be looked up.`);
  else if (compareVersions(seen, latest) < 0) add('WordPress', 'fix', `Running ${seen}. The latest is ${latest}.`);
  else add('WordPress', 'good', `Running ${seen}, the latest version.`);
  for (const c of result.components) if (c.seen && c.latest && compareVersions(c.seen, c.latest) < 0) add(`${c.kind === 'plugin' ? 'Plugin' : 'Theme'}: ${c.slug}`, 'watch', `Looks like ${c.seen}. The latest is ${c.latest}. Confirm in the dashboard.`);
  return result;
}
