# WordPress care MCP server

An [MCP](https://modelcontextprotocol.io) server that lets an AI assistant check WordPress sites and write a report a business owner can read. It only reads public pages, and it needs no password or plugin.

Ask your assistant: *"Compare these five sites and tell me which needs attention first."*

## Tools

| Tool | What it does |
|---|---|
| `check_site` | Checks one site: does it load, speed, certificate, HTTPS, WordPress version, visible plugin and theme versions |
| `compare_sites` | Checks up to 10 sites and returns one table |
| `write_client_report` | Writes a plain-language Markdown report |

There is also a `monthly_care` prompt that runs the whole routine for a list of sites.

## Run it

Needs Node 22.18 or newer.

```sh
npm install
npm run build
npm test
```

Add it to Claude Code:

```sh
claude mcp add wordpress-care -- node /full/path/to/wordpress-care-mcp/dist/index.js
```

Or to the Claude desktop app's config file:

```json
{ "mcpServers": { "wordpress-care": { "command": "node", "args": ["/full/path/to/wordpress-care-mcp/dist/index.js"] } } }
```

## Decisions worth knowing

- **It can't be used to reach private networks.** An assistant can be talked into opening any address, so internal IPs are refused. The check runs on the address actually connected to, and again after every redirect.
- **It says "not known" instead of guessing.** If a site hides its version, or WordPress.org doesn't answer, the report says so.
- **Plugin versions are read with care.** Plugins bundle libraries that have version numbers of their own. The first live test read Elementor as 8.4.5, which was a bundled slider. It now uses the version most of the plugin's files share, and rejects any number newer than the latest release.
- **Limits:** 12 seconds and 2 MB per page, 5 redirects, 10 sites per call.

## What it doesn't do

It changes nothing on a site. It only sees plugins that load files on the home page, and it is not a security scan. Confirm versions in the WordPress dashboard before you act.

## License

MIT
