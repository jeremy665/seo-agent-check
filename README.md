# seo-agent-check

Zero-signup, zero-dependency CLI that audits live sites and local Markdown/MDX repos for technical SEO and AI-search readiness in under 5 seconds.

No API keys, no accounts, no bloated `node_modules`. Works in your terminal, CI pipelines, and AI coding agents (`--json`).

```bash
npx seo-agent-check example.com
npx seo-agent-check .
npx seo-agent-check . https://example.com
```

## What It Checks

### Live Site Audit (SSRF-safe, public HTTP/HTTPS only)
- **AI Search Crawlers (`robots.txt`)**: RFC 9309 check for `GPTBot`, `OAI-SearchBot`, `PerplexityBot`, `ClaudeBot`, and `Google-Extended`. Flags explicit and wildcard blocks.
- **`/llms.txt` Manifest**: Confirms a real plain-text/Markdown file (rejects soft-404 HTML shells) and counts size and links.
- **`/sitemap.xml` & Freshness**: Supports `<urlset>`, `<sitemapindex>`, `robots.txt` `Sitemap:` discovery, and `.xml.gz`. Computes days since the newest `<lastmod>` date.
- **Homepage HTML & Schema**: Checks `<title>` (including starter boilerplate like `"Create Next App"`), `<meta name="description">`, single `<h1>`, empty JS SPA shells, valid `application/ld+json` (`@type` / `@graph`), canonical link, and Open Graph tags.
- **SSRF Protection Built In**: Rejects loopback, RFC 1918, link-local, cloud metadata (`169.254.169.254`), CGNAT, IPv6 private/mapped ranges, alternative IPv4 encodings (`0x7f000001`, `0177.0.0.1`), and cross-hop redirects to private IPs using DNS IP socket pinning. Safe to expose to local AI coding agents.

### Local Repository Audit (6 Frameworks Auto-Detected)
Auto-detects **Next.js MDX**, **Astro**, **Hugo** (YAML and TOML `+++`), **Jekyll**, **Docusaurus**, and **Generic Markdown** along with the blog folder and frontmatter schema (`pubDate`, `description`, `date`, `YYYY-MM-DD-slug`).
- **Missing Frontmatter**: Flags posts missing `title`, `description` (`summary`/`excerpt`), or `date` (`pubDate`/`publishedAt`).
- **Duplicate H1 Headings**: Flags multiple body `#` headings and leading body `#` headings that duplicate frontmatter `title` (ignoring `#` comments inside fenced code blocks).
- **Broken Internal Links**: Checks relative file links, blog-prefix route links (`/blog/<slug>`, `/posts/<slug>`), and local static assets without false-positiving app routes like `/pricing`.
- **Thin Posts**: Flags published posts under 600 prose words (excluding frontmatter and code fences; skips `draft: true`).
- **Publishing Cadence Gaps**: Reports days since the latest post and the longest silent gap between posts.
- **Local `robots.txt` Check**: Warns if `public/robots.txt` or `static/robots.txt` blocks AI crawlers before you deploy.

## Usage & Flags

```bash
# Audit a live domain
npx seo-agent-check astro.build

# Audit the current repo
npx seo-agent-check .

# Audit both local repo and live production domain together
npx seo-agent-check . https://example.com

# Machine-readable JSON for Claude Code, Cursor, OpenCode, or scripts
npx seo-agent-check . --json

# Fail CI if score drops below 80
npx seo-agent-check . --fail-under 80
```

| Flag | Description |
| --- | --- |
| `--json` | Emit structured JSON (`schemaVersion: "1.0"`, score, checks, `topFixes`) |
| `--fail-under <0-100>` | Exit with code `1` if score is below threshold |
| `--timeout <ms>` | Per-request HTTP timeout in ms (default `3200`, max `10000`) |
| `--color` / `--no-color` | Force ANSI colors on or off (auto-respects `NO_COLOR` and non-TTY pipes) |
| `-v, --version` | Print version |
| `-h, --help` | Print help |

## Using With Claude Code / Cursor / GitHub Actions

Run `--json` so an agent can inspect `topFixes` and patch files directly:

```bash
npx seo-agent-check . --json
```

Add a 3-second pre-merge check in `.github/workflows/seo-check.yml`:

```yaml
name: SEO Check
on: [pull_request]
jobs:
  audit:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npx seo-agent-check . --fail-under 80
```

## Programmatic API

```js
import { runAudit } from 'seo-agent-check'

const report = await runAudit(['.', 'https://example.com'])
console.log(report.score, report.topFixes)
```

## Requirements

- Node.js `>= 18.17.0`
- Zero runtime npm dependencies

## License

MIT. Built by [The SEO Agent](https://www.theseoagent.ai/integrations/new/github).
