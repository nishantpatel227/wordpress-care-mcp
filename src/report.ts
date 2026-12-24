import type { Level, SiteCheck } from './check.ts';
const label: Record<Level, string> = { good: 'Good', watch: 'Watch', fix: 'Fix', unknown: 'Not known' };
const rank: Record<Level, number> = { fix: 0, watch: 1, unknown: 2, good: 3 };
// Text from outside must not be able to change the layout of the report
const cell = (s: string) => s.replace(/[\r\n]+/g, ' ').replace(/([\\|<>\[\]*_`])/g, '\\$1');
const count = (r: SiteCheck, l: Level) => r.findings.filter(f => f.level === l).length;

export function summary(r: SiteCheck): string {
  if (!r.reachable) return `${r.url} could not be checked. ${r.findings[0]?.detail ?? ''}`.trim();
  const fix = count(r, 'fix'), watch = count(r, 'watch');
  return `${r.url}: ${fix ? `${fix} to fix` : 'nothing urgent'}${watch ? `, ${watch} to watch` : ''}.`;
}
export function siteText(r: SiteCheck): string {
  return [summary(r), ...[...r.findings].sort((a, b) => rank[a.level] - rank[b.level]).map(f => `- [${label[f.level]}] ${f.area}: ${f.detail}`)].join('\n');
}
export function comparison(all: SiteCheck[]): string {
  return ['| Site | WordPress | Certificate | Speed | To fix | To watch |', '|---|---|---|---|---|---|',
    ...all.map(r => `| ${cell(new URL(r.url).host)} | ${r.reachable ? r.wordpress.seen ?? 'Not known' : 'Not reachable'} | ${r.certificateDaysLeft === null ? 'Not known' : `${r.certificateDaysLeft} days`} | ${r.responseMs === null ? 'Not known' : `${(r.responseMs / 1000).toFixed(1)} s`} | ${count(r, 'fix')} | ${count(r, 'watch')} |`)].join('\n');
}
export function clientReport(r: SiteCheck, client?: string): string {
  const todo = r.findings.filter(f => f.level === 'fix' || f.level === 'watch').sort((a, b) => rank[a.level] - rank[b.level]);
  const date = new Date(r.checkedAt).toLocaleDateString('en-CA', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
  return [`# Website check for ${cell(client?.trim() || new URL(r.url).host)}`, '', `${r.url}, checked on ${date}`, '',
    !r.reachable ? 'The website could not be opened, so this needs attention first.' : count(r, 'fix') ? 'The website is online, and some things need fixing.' : todo.length ? 'The website is online with nothing urgent. A few things are worth watching.' : 'The website is online and everything checked looks good.',
    '', '## What was checked', '', '| Area | Result | Status |', '|---|---|---|', ...r.findings.map(f => `| ${cell(f.area)} | ${cell(f.detail)} | ${label[f.level]} |`),
    '', '## What to do next', '', ...(todo.length ? todo.map((f, i) => `${i + 1}. **${cell(f.area)}.** ${cell(f.detail)}`) : ['Nothing for now.']),
    '', 'This check only reads public pages. It changes nothing on the site, and it does not replace a full security scan.'].join('\n');
}
