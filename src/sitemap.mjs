// Zero-dependency XML sitemap & sitemapindex parser with freshness calculation.

function stripCdata(val) {
  return String(val || '')
    .replace(/^<!\[CDATA\[/, '')
    .replace(/\]\]>$/, '')
    .trim()
}

function parseIsoTimestamp(raw) {
  const s = stripCdata(raw)
  if (!s) return null
  const ms = Date.parse(s)
  if (!Number.isFinite(ms)) return null
  return ms
}

/**
 * Parse a sitemap XML string (either <urlset> or <sitemapindex>).
 */
export function parseSitemapXml(xml, nowMs = Date.now()) {
  const src = String(xml || '').trim()
  if (!src) {
    return { valid: false, kind: 'unknown', urlCount: 0, childSitemaps: [], newestLastmod: null, daysSinceLastmod: null }
  }

  const isIndex = /<\s*(?:[a-z0-9_-]+:)?sitemapindex\b/i.test(src)
  const isUrlset = /<\s*(?:[a-z0-9_-]+:)?urlset\b/i.test(src)
  if (!isIndex && !isUrlset) {
    return { valid: false, kind: 'unknown', urlCount: 0, childSitemaps: [], newestLastmod: null, daysSinceLastmod: null }
  }

  if (isIndex) {
    const childSitemaps = []
    let newestMs = null
    const blockRe = /<\s*(?:[a-z0-9_-]+:)?sitemap\b[^>]*>([\s\S]*?)<\/\s*(?:[a-z0-9_-]+:)?sitemap\s*>/gi
    let m
    while ((m = blockRe.exec(src)) !== null) {
      const block = m[1]
      const locMatch = block.match(/<\s*(?:[a-z0-9_-]+:)?loc\b[^>]*>([\s\S]*?)<\/\s*(?:[a-z0-9_-]+:)?loc\s*>/i)
      const modMatch = block.match(/<\s*(?:[a-z0-9_-]+:)?lastmod\b[^>]*>([\s\S]*?)<\/\s*(?:[a-z0-9_-]+:)?lastmod\s*>/i)
      const loc = locMatch ? stripCdata(locMatch[1]) : null
      const modMs = modMatch ? parseIsoTimestamp(modMatch[1]) : null
      if (loc) childSitemaps.push({ loc, lastmod: modMs ? new Date(modMs).toISOString().slice(0, 10) : null })
      if (modMs !== null && modMs <= nowMs + 86_400_000) {
        if (newestMs === null || modMs > newestMs) newestMs = modMs
      }
    }
    const daysSinceLastmod = newestMs !== null ? Math.max(0, Math.floor((nowMs - newestMs) / 86_400_000)) : null
    return {
      valid: true,
      kind: 'sitemapindex',
      urlCount: 0,
      childSitemaps,
      newestLastmod: newestMs !== null ? new Date(newestMs).toISOString().slice(0, 10) : null,
      daysSinceLastmod,
    }
  }

  // Standard <urlset>
  let urlCount = 0
  let newestMs = null
  let withLastmod = 0
  const urlRe = /<\s*(?:[a-z0-9_-]+:)?url\b[^>]*>([\s\S]*?)<\/\s*(?:[a-z0-9_-]+:)?url\s*>/gi
  let m
  while ((m = urlRe.exec(src)) !== null) {
    urlCount++
    const modMatch = m[1].match(/<\s*(?:[a-z0-9_-]+:)?lastmod\b[^>]*>([\s\S]*?)<\/\s*(?:[a-z0-9_-]+:)?lastmod\s*>/i)
    if (modMatch) {
      const modMs = parseIsoTimestamp(modMatch[1])
      if (modMs !== null && modMs <= nowMs + 86_400_000) {
        withLastmod++
        if (newestMs === null || modMs > newestMs) newestMs = modMs
      }
    }
  }

  const daysSinceLastmod = newestMs !== null ? Math.max(0, Math.floor((nowMs - newestMs) / 86_400_000)) : null
  return {
    valid: true,
    kind: 'urlset',
    urlCount,
    withLastmod,
    childSitemaps: [],
    newestLastmod: newestMs !== null ? new Date(newestMs).toISOString().slice(0, 10) : null,
    daysSinceLastmod,
  }
}

/**
 * Pick up to `limit` child sitemaps from a sitemapindex, preferring post/blog/page sitemaps.
 */
export function selectPriorityChildSitemaps(childSitemaps, limit = 2) {
  const scored = childSitemaps.map((s) => {
    const lower = s.loc.toLowerCase()
    let priority = 0
    if (/(post|blog|article|news)/.test(lower)) priority += 3
    else if (/(page|main|site)/.test(lower)) priority += 2
    if (s.lastmod) priority += 1
    return { ...s, priority }
  })
  scored.sort((a, b) => b.priority - a.priority || (b.lastmod || '').localeCompare(a.lastmod || ''))
  return scored.slice(0, limit)
}
