import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { checkSite, type CheckOptions } from './check.ts';
import { clientReport, comparison, siteText } from './report.ts';

const url = z.string().min(3).max(300).describe('Website address, for example example.com');
const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
const reply = (text: string, structuredContent?: Record<string, unknown>) => ({ content: [{ type: 'text' as const, text }], ...(structuredContent ? { structuredContent } : {}) });
const attempt = async (work: () => Promise<ReturnType<typeof reply>>) => {
  try { return await work(); } catch (e) { return { ...reply(e instanceof Error ? e.message : 'The check failed'), isError: true }; }
};

export function createServer(options: CheckOptions = {}): McpServer {
  const server = new McpServer({ name: 'wordpress-care', version: '0.1.0' });
  server.registerTool('check_site', { title: 'Check a website', description: 'Check one public website: whether it loads, speed, certificate, HTTPS, WordPress version, and plugin or theme versions visible on the home page. Reads public pages only.', inputSchema: { url }, annotations: readOnly },
    ({ url }) => attempt(async () => { const r = await checkSite(url, options); return reply(siteText(r), { ...r }); }));
  server.registerTool('compare_sites', { title: 'Compare several websites', description: 'Check up to 10 public websites and return one table, so you can see which needs attention first.', inputSchema: { urls: z.array(url).min(1).max(10) }, annotations: readOnly },
    ({ urls }) => attempt(async () => { const sites = await Promise.all([...new Set(urls)].map(u => checkSite(u, options))); return reply(comparison(sites), { sites }); }));
  server.registerTool('write_client_report', { title: 'Write a client report', description: 'Check a website and write a plain-language report in Markdown that a business owner can read.', inputSchema: { url, client: z.string().max(120).optional().describe('Client or business name for the title') }, annotations: readOnly },
    ({ url, client }) => attempt(async () => reply(clientReport(await checkSite(url, options), client))));
  server.registerPrompt('monthly_care', { title: 'Monthly website care', description: 'Check a list of sites, then report on the ones that need work', argsSchema: { sites: z.string().describe('Website addresses, separated by commas') } },
    ({ sites }) => ({ messages: [{ role: 'user', content: { type: 'text', text: `Use compare_sites on these websites: ${sites}. Tell me which needs attention first and why. Then use write_client_report for each site that has something to fix. Don't change anything on the sites. List any decision I need to make.` } }] }));
  return server;
}
