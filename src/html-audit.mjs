// Zero-dependency HTML SEO & AI-search metadata extractor.

function decodeEntities(str) {
  return String(str || '')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#(\d+);/g, (_m, n) => {
      const code = Number(n)
      return Number.isFinite(code) && code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = parseInt(hex, 16)
      return Number.isFinite(code) && code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : ''
    })
}

function cleanText(raw) {
  return decodeEntities(String(raw || '').replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
}

function parseAttributes(tagStr) {
  const attrs = {}
  const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
  let m
  // Skip opening tag name
  const body = tagStr.replace(/^<\s*[a-zA-Z0-9:-]+/, '').replace(/\/?\s*>$/, '')
  while ((m = attrRe.exec(body)) !== null) {
    const key = m[1].toLowerCase()
    const val = m[2] ?? m[3] ?? m[4] ?? ''
    attrs[key] = decodeEntities(val).trim()
  }
  return attrs
}

function collectJsonLdTypes(node, typesSet) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const item of node) collectJsonLdTypes(item, typesSet)
    return
  }
  const t = node['@type']
  if (typeof t === 'string' && t.trim()) {
    typesSet.add(t.trim())
  } else if (Array.isArray(t)) {
    for (const item of t) {
      if (typeof item === 'string' && item.trim()) typesSet.add(item.trim())
    }
  }
  if (Array.isArray(node['@graph'])) {
    collectJsonLdTypes(node['@graph'], typesSet)
  }
  for (const val of Object.values(node)) {
    if (val && typeof val === 'object') {
      collectJsonLdTypes(val, typesSet)
    }
  }
}

export function looksLikeHtml(body) {
  const head = String(body || '').slice(0, 600).trimStart().toLowerCase()
  return (
    head.startsWith('<!doctype html') ||
    head.startsWith('<html') ||
    head.startsWith('<head') ||
    head.startsWith('<body') ||
    /<html[\s>]/i.test(head)
  )
}

const BOILERPLATE_TITLES = [
  'create next app',
  'react app',
  'vite app',
  'vite + react',
  'vite + vue',
  'welcome to astro',
  'document',
  'untitled',
  'welcome to nginx',
]

export function parseHtmlSignals(html) {
  const source = String(html || '')

  // Extract JSON-LD before stripping <script> tags
  const jsonLdTypes = new Set()
  let jsonLdBlocks = 0
  let jsonLdInvalid = 0
  const ldRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi
  let m
  while ((m = ldRe.exec(source)) !== null) {
    const attrs = parseAttributes(`<script ${m[1]}>`)
    const type = (attrs.type || '').toLowerCase()
    if (!type.includes('ld+json')) continue
    jsonLdBlocks++
    const rawJson = m[2].trim()
    if (!rawJson) {
      jsonLdInvalid++
      continue
    }
    try {
      const parsed = JSON.parse(rawJson)
      collectJsonLdTypes(parsed, jsonLdTypes)
    } catch {
      jsonLdInvalid++
    }
  }

  // Strip comments, scripts, styles, templates for clean tag/text extraction
  const stripped = source
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<template\b[^>]*>[\s\S]*?<\/template>/gi, ' ')

  // <title>
  const titleMatch = stripped.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)
  const title = titleMatch ? cleanText(titleMatch[1]) : null

  // <meta> tags
  let metaDescription = null
  let metaRobots = null
  const og = {
    title: null,
    description: null,
    image: null,
    type: null,
  }
  let twitterCard = null

  const metaRe = /<meta\b[^>]*>/gi
  while ((m = metaRe.exec(stripped)) !== null) {
    const attrs = parseAttributes(m[0])
    const name = (attrs.name || '').toLowerCase()
    const prop = (attrs.property || '').toLowerCase()
    const content = attrs.content || ''
    if (!content) continue

    if (name === 'description' && !metaDescription) metaDescription = content
    if (name === 'robots' && !metaRobots) metaRobots = content
    if (name === 'twitter:card' && !twitterCard) twitterCard = content
    if (prop === 'og:title' && !og.title) og.title = content
    if (prop === 'og:description' && !og.description) og.description = content
    if (prop === 'og:image' && !og.image) og.image = content
    if (prop === 'og:type' && !og.type) og.type = content
  }

  // <link rel="canonical">
  let canonical = null
  const linkRe = /<link\b[^>]*>/gi
  while ((m = linkRe.exec(stripped)) !== null) {
    const attrs = parseAttributes(m[0])
    const rels = (attrs.rel || '').toLowerCase().split(/\s+/)
    if (rels.includes('canonical') && attrs.href && !canonical) {
      canonical = attrs.href
    }
  }

  // <h1> tags
  const h1s = []
  const h1Re = /<h1\b[^>]*>([\s\S]*?)<\/h1>/gi
  while ((m = h1Re.exec(stripped)) !== null) {
    const text = cleanText(m[1])
    if (text) h1s.push(text)
  }

  // Visible text word count (detect empty JS SPA shells that AI crawlers cannot read)
  const bodyMatch = stripped.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i)
  const bodyText = cleanText(bodyMatch ? bodyMatch[1] : stripped)
  const visibleWords = bodyText ? bodyText.split(/\s+/).filter(Boolean).length : 0
  const hasSpaMount = /<div\b[^>]*id=["'](?:root|app|__next|__nuxt)["'][^>]*>\s*<\/div>/i.test(source)
  const isLikelyJsShell = visibleWords < 25 && (hasSpaMount || /<script\b[^>]*src=/i.test(source))

  const titleLower = (title || '').toLowerCase().trim()
  const isBoilerplateTitle = titleLower ? BOILERPLATE_TITLES.includes(titleLower) : false
  const hasNoindex = Boolean(metaRobots && /\bnoindex\b/i.test(metaRobots))

  return {
    title,
    titleLength: title ? title.length : 0,
    isBoilerplateTitle,
    metaDescription,
    metaDescriptionLength: metaDescription ? metaDescription.length : 0,
    metaRobots,
    hasNoindex,
    canonical,
    h1s,
    h1Count: h1s.length,
    og,
    twitterCard,
    jsonLd: {
      blocks: jsonLdBlocks,
      invalidBlocks: jsonLdInvalid,
      types: Array.from(jsonLdTypes).sort(),
    },
    visibleWords,
    isLikelyJsShell,
  }
}
