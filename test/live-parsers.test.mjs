import assert from 'node:assert/strict'
import test from 'node:test'
import {
  auditLiveSite,
  auditRobotsForAiCrawlers,
  parseHtmlSignals,
  parseSitemapXml,
} from '../src/index.mjs'

test('auditRobotsForAiCrawlers respects specific user-agent precedence and Allow over Disallow', () => {
  const robots = `
# Global block for AI crawlers except PerplexityBot
User-agent: *
Disallow: /admin/
Allow: /

User-agent: GPTBot
Disallow: /

User-agent: ClaudeBot
Disallow: /
Allow: /

User-agent: OAI-SearchBot
Disallow: /private/

User-agent: Google-Extended
Disallow: /

Sitemap: https://example.com/sitemap_index.xml
`
  const res = auditRobotsForAiCrawlers(robots)
  const byName = Object.fromEntries(res.bots.map((b) => [b.name, b]))

  assert.equal(byName.GPTBot.allowed, false)
  assert.equal(byName.GPTBot.status, 'blocked')
  assert.equal(byName.ClaudeBot.allowed, true) // Equal-length Allow beats Disallow per RFC 9309
  assert.equal(byName['OAI-SearchBot'].allowed, true) // Only /private/ blocked, / allowed
  assert.equal(byName.PerplexityBot.allowed, true)
  assert.equal(byName['Google-Extended'].allowed, false)
  assert.equal(res.blockedCount, 2)
  assert.deepEqual(res.sitemaps, ['https://example.com/sitemap_index.xml'])
})

test('parseHtmlSignals extracts title, meta, H1, canonical, OG, JSON-LD @graph, and JS-shell detection', () => {
  const html = `<!doctype html>
<html>
<head>
  <title>Acme Analytics | Fast SQL Dashboards for Engineering Teams</title>
  <meta name="description" content="Query Postgres and ClickHouse in milliseconds with version-controlled SQL dashboards and instant Slack alerts." />
  <link rel="canonical" href="https://acme.example.com/" />
  <meta property="og:title" content="Acme Analytics" />
  <meta property="og:description" content="Fast SQL dashboards." />
  <meta property="og:image" content="https://acme.example.com/og.png" />
  <meta name="twitter:card" content="summary_large_image" />
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "Organization", "name": "Acme" },
      { "@type": "SoftwareApplication", "name": "Acme Analytics" }
    ]
  }
  </script>
</head>
<body>
  <h1>Fast SQL Dashboards for Engineering Teams</h1>
  <p>Built for developers who want clean Postgres analytics without heavyweight BI licenses or vendor lock-in.</p>
</body>
</html>`

  const s = parseHtmlSignals(html)
  assert.equal(s.title, 'Acme Analytics | Fast SQL Dashboards for Engineering Teams')
  assert.equal(s.isBoilerplateTitle, false)
  assert.equal(s.metaDescriptionLength, 110)
  assert.equal(s.h1Count, 1)
  assert.equal(s.canonical, 'https://acme.example.com/')
  assert.equal(s.og.image, 'https://acme.example.com/og.png')
  assert.deepEqual(s.jsonLd.types, ['Organization', 'SoftwareApplication'])
  assert.equal(s.jsonLd.invalidBlocks, 0)
  assert.equal(s.isLikelyJsShell, false)

  const spaHtml = `<!doctype html><html><head><title>Create Next App</title></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>`
  const spa = parseHtmlSignals(spaHtml)
  assert.equal(spa.isBoilerplateTitle, true)
  assert.equal(spa.h1Count, 0)
  assert.equal(spa.isLikelyJsShell, true)
})

test('parseSitemapXml handles urlset and sitemapindex freshness math', () => {
  const nowMs = Date.parse('2026-12-07T00:00:00Z')
  const urlset = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://example.com/</loc><lastmod>2026-11-01</lastmod></url>
  <url><loc>https://example.com/blog/new</loc><lastmod>2026-12-04</lastmod></url>
</urlset>`

  const parsed = parseSitemapXml(urlset, nowMs)
  assert.equal(parsed.valid, true)
  assert.equal(parsed.kind, 'urlset')
  assert.equal(parsed.urlCount, 2)
  assert.equal(parsed.newestLastmod, '2026-12-04')
  assert.equal(parsed.daysSinceLastmod, 3)

  const indexXml = `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <sitemap><loc>https://example.com/post-sitemap.xml</loc><lastmod>2026-12-05</lastmod></sitemap>
  <sitemap><loc>https://example.com/page-sitemap.xml</loc><lastmod>2026-10-10</lastmod></sitemap>
</sitemapindex>`
  const idx = parseSitemapXml(indexXml, nowMs)
  assert.equal(idx.valid, true)
  assert.equal(idx.kind, 'sitemapindex')
  assert.equal(idx.childSitemaps.length, 2)
  assert.equal(idx.daysSinceLastmod, 2)
})

test('auditLiveSite scores a perfect site 100/100 and flags blocked AI bots + stale sitemap on a weak site', async () => {
  const nowMs = Date.parse('2026-12-07T00:00:00Z')

  const perfectFetch = async (url) => {
    if (url.endsWith('/robots.txt')) {
      return { ok: true, status: 200, bodyText: 'User-agent: *\nAllow: /\nSitemap: https://good.example.com/sitemap.xml\n', headers: {} }
    }
    if (url.endsWith('/llms.txt')) {
      return { ok: true, status: 200, bodyText: '# Good Example\n- [Docs](https://good.example.com/docs)\n', headers: {} }
    }
    if (url.endsWith('/sitemap.xml')) {
      return {
        ok: true,
        status: 200,
        bodyText: '<urlset><url><loc>https://good.example.com/</loc><lastmod>2026-12-06</lastmod></url></urlset>',
        headers: {},
      }
    }
    return {
      ok: true,
      status: 200,
      finalUrl: 'https://good.example.com/',
      headers: {},
      bodyText: `<!doctype html><html><head>
        <title>Good Example | Automated Technical SEO Audits for Teams</title>
        <meta name="description" content="Audit your site for AI search crawlers, sitemaps, schema, and Markdown blog health in under five seconds directly from your terminal." />
        <link rel="canonical" href="https://good.example.com/" />
        <meta property="og:title" content="Good Example" />
        <meta property="og:description" content="Fast SEO audits." />
        <meta property="og:image" content="https://good.example.com/og.png" />
        <script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization","name":"Good Example"}</script>
      </head><body><h1>Automated Technical SEO Audits for Engineering Teams</h1><p>Fast reliable plain HTML content for crawlers and readers alike.</p></body></html>`,
    }
  }

  const good = await auditLiveSite('good.example.com', { fetchImpl: perfectFetch, nowMs })
  assert.equal(good.ok, true)
  assert.equal(good.score, 100)
  assert.equal(good.fixes.length, 0)

  const weakFetch = async (url) => {
    if (url.endsWith('/robots.txt')) {
      return {
        ok: true,
        status: 200,
        bodyText: 'User-agent: GPTBot\nDisallow: /\nUser-agent: ClaudeBot\nDisallow: /\nUser-agent: PerplexityBot\nDisallow: /\n',
        headers: {},
      }
    }
    if (url.endsWith('/llms.txt')) {
      return { ok: true, status: 200, bodyText: '<!doctype html><html><body>Soft 404</body></html>', headers: {} }
    }
    if (url.endsWith('/sitemap.xml')) {
      return {
        ok: true,
        status: 200,
        bodyText: '<urlset><url><loc>https://weak.example.com/</loc><lastmod>2026-01-10</lastmod></url></urlset>',
        headers: {},
      }
    }
    return {
      ok: true,
      status: 200,
      finalUrl: 'https://weak.example.com/',
      headers: {},
      bodyText: '<!doctype html><html><head><title>Create Next App</title></head><body><h1>One</h1><h1>Two</h1></body></html>',
    }
  }

  const weak = await auditLiveSite('weak.example.com', { fetchImpl: weakFetch, nowMs })
  assert.equal(weak.ok, true)
  assert.ok(weak.score < 35, `Expected low score, got ${weak.score}`)
  assert.equal(weak.details.llmsTxt.found, false) // Soft-404 HTML must not count as llms.txt!
  assert.equal(weak.details.robots.bots.filter((b) => !b.allowed).length, 3)
  assert.ok(weak.details.sitemap.daysSinceLastmod > 300)
  assert.ok(weak.fixes.length >= 3)
})
