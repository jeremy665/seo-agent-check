// Exact 6-framework detection & frontmatter inference logic reused from Track B8
// (GitHubPRPublisher: Next.js MDX, Astro, Hugo, Jekyll, Docusaurus, Generic Markdown).

export const FRAMEWORK_DEFAULTS = {
  'nextjs-mdx': {
    label: 'Next.js MDX',
    contentDirs: ['content/blog', 'content/posts', 'src/content/blog', 'posts', 'blog'],
    extension: '.mdx',
    imageDir: 'public/images/blog',
    imagePublicPrefix: '/images/blog',
    filenamePattern: 'slug',
    frontmatter: {
      titleField: 'title',
      descriptionField: 'description',
      dateField: 'date',
      imageField: 'image',
      tagsField: 'tags',
      slugField: 'slug',
      dateFormat: 'iso-date',
    },
  },
  astro: {
    label: 'Astro',
    contentDirs: ['src/content/blog', 'src/content/posts', 'src/pages/blog'],
    extension: '.md',
    imageDir: 'public/images/blog',
    imagePublicPrefix: '/images/blog',
    filenamePattern: 'slug',
    frontmatter: {
      titleField: 'title',
      descriptionField: 'description',
      dateField: 'pubDate',
      imageField: 'heroImage',
      tagsField: 'tags',
      draftField: 'draft',
      includeDraftFalse: true,
      dateFormat: 'iso-date',
    },
  },
  hugo: {
    label: 'Hugo',
    contentDirs: ['content/posts', 'content/blog', 'content/articles'],
    extension: '.md',
    imageDir: 'static/images/blog',
    imagePublicPrefix: '/images/blog',
    filenamePattern: 'slug',
    frontmatter: {
      titleField: 'title',
      descriptionField: 'description',
      dateField: 'date',
      imageField: 'image',
      tagsField: 'tags',
      slugField: 'slug',
      draftField: 'draft',
      includeDraftFalse: true,
      dateFormat: 'iso-datetime',
    },
  },
  jekyll: {
    label: 'Jekyll',
    contentDirs: ['_posts'],
    extension: '.md',
    imageDir: 'assets/images/blog',
    imagePublicPrefix: '/assets/images/blog',
    filenamePattern: 'date-slug',
    frontmatter: {
      titleField: 'title',
      descriptionField: 'description',
      dateField: 'date',
      imageField: 'image',
      tagsField: 'tags',
      dateFormat: 'iso-date',
    },
  },
  docusaurus: {
    label: 'Docusaurus',
    contentDirs: ['blog'],
    extension: '.md',
    imageDir: 'static/images/blog',
    imagePublicPrefix: '/images/blog',
    filenamePattern: 'date-slug',
    frontmatter: {
      titleField: 'title',
      descriptionField: 'description',
      dateField: 'date',
      imageField: 'image',
      tagsField: 'tags',
      slugField: 'slug',
      dateFormat: 'iso-date',
    },
  },
  'generic-markdown': {
    label: 'Markdown',
    contentDirs: ['content/blog', 'content/posts', 'posts', 'blog', 'docs/blog'],
    extension: '.md',
    imageDir: 'public/images/blog',
    imagePublicPrefix: '/images/blog',
    filenamePattern: 'slug',
    frontmatter: {
      titleField: 'title',
      descriptionField: 'description',
      dateField: 'date',
      imageField: 'image',
      tagsField: 'tags',
      slugField: 'slug',
      dateFormat: 'iso-date',
    },
  },
}

const DATE_PREFIX_FILE_RE = /^(\d{4}-\d{2}-\d{2})-(.+)\.(md|mdx)$/i

export function detectFrameworkFromPaths(paths, pkgJson) {
  const deps = {
    ...(pkgJson?.dependencies ?? {}),
    ...(pkgJson?.devDependencies ?? {}),
  }

  const hasAny = (prefixes) =>
    prefixes.some((p) => {
      if (paths.has(p)) return true
      for (const item of paths) {
        if (item.startsWith(p)) return true
      }
      return false
    })

  // 1. Astro
  if (
    'astro' in deps ||
    hasAny(['astro.config.mjs', 'astro.config.ts', 'astro.config.js', 'astro.config.cjs'])
  ) {
    return { framework: 'astro', strongSignal: true }
  }

  // 2. Docusaurus
  if (
    '@docusaurus/core' in deps ||
    hasAny(['docusaurus.config.ts', 'docusaurus.config.js', 'docusaurus.config.mjs'])
  ) {
    return { framework: 'docusaurus', strongSignal: true }
  }

  // 3. Next.js MDX
  if (
    'next' in deps ||
    hasAny(['next.config.mjs', 'next.config.ts', 'next.config.js', 'next.config.cjs'])
  ) {
    return { framework: 'nextjs-mdx', strongSignal: true }
  }

  // 4. Hugo
  if (hasAny(['hugo.toml', 'hugo.yaml', 'hugo.yml', 'hugo.json', 'config.toml', 'archetypes/'])) {
    return { framework: 'hugo', strongSignal: true }
  }

  // 5. Jekyll
  if (hasAny(['_config.yml', '_config.yaml', '_posts/'])) {
    return { framework: 'jekyll', strongSignal: true }
  }

  return { framework: 'generic-markdown', strongSignal: false }
}

export function chooseContentDir(framework, filePaths, dirPaths = new Set()) {
  const candidates = Array.from(
    new Set([
      ...FRAMEWORK_DEFAULTS[framework].contentDirs,
      'content/blog',
      'src/content/blog',
      'content/posts',
      'posts',
      'blog',
      '_posts',
    ]),
  )

  const mdFiles = filePaths.filter(
    (p) =>
      /\.(md|mdx)$/i.test(p) &&
      !p.toLowerCase().endsWith('readme.md') &&
      !p.toLowerCase().endsWith('contributing.md') &&
      !p.toLowerCase().endsWith('changelog.md') &&
      !p.toLowerCase().endsWith('license.md') &&
      !p.startsWith('.github/') &&
      !p.startsWith('node_modules/'),
  )

  // First check known content dirs in priority order
  for (const dir of candidates) {
    const prefix = `${dir}/`
    const hits = mdFiles.filter((p) => p.startsWith(prefix)).sort()
    if (hits.length > 0) {
      return { dir, matchingFiles: hits, matchedExisting: true }
    }
  }

  // Check if any known content dir exists even if currently empty
  for (const dir of candidates) {
    if (dirPaths.has(dir) || filePaths.some((p) => p.startsWith(`${dir}/`))) {
      return { dir, matchingFiles: [], matchedExisting: true }
    }
  }

  // Fallback: pick folder holding the most markdown files if clearly a blog/content folder
  const dirCounts = new Map()
  for (const p of mdFiles) {
    const idx = p.lastIndexOf('/')
    if (idx === -1) continue
    const dir = p.slice(0, idx)
    if (/(blog|post|article|content|writing|journal)/i.test(dir)) {
      const list = dirCounts.get(dir) ?? []
      list.push(p)
      dirCounts.set(dir, list)
    }
  }
  let bestDir = null
  let bestFiles = []
  for (const [dir, files] of dirCounts.entries()) {
    if (files.length > bestFiles.length) {
      bestDir = dir
      bestFiles = files.sort()
    }
  }
  if (bestDir) {
    return { dir: bestDir, matchingFiles: bestFiles, matchedExisting: true }
  }

  return {
    dir: FRAMEWORK_DEFAULTS[framework].contentDirs[0],
    matchingFiles: [],
    matchedExisting: false,
  }
}

export function chooseExtension(framework, matchingFiles) {
  if (matchingFiles.length === 0) return FRAMEWORK_DEFAULTS[framework].extension
  const mdxCount = matchingFiles.filter((f) => f.toLowerCase().endsWith('.mdx')).length
  const mdCount = matchingFiles.length - mdxCount
  return mdxCount >= mdCount && mdxCount > 0 ? '.mdx' : '.md'
}

export function chooseFilenamePattern(framework, matchingFiles) {
  if (framework === 'jekyll') return 'date-slug'
  if (matchingFiles.length === 0) return FRAMEWORK_DEFAULTS[framework].filenamePattern
  const dated = matchingFiles.filter((f) => DATE_PREFIX_FILE_RE.test(f.split('/').pop() ?? '')).length
  return dated * 2 >= matchingFiles.length ? 'date-slug' : 'slug'
}

/**
 * Parse YAML (`--- ... ---`) or Hugo TOML (`+++ ... +++`) frontmatter cleanly.
 */
export function parseFrontmatter(markdown) {
  const src = String(markdown || '').replace(/^\uFEFF/, '')
  const yamlMatch = src.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)
  if (yamlMatch) {
    const keys = []
    const values = {}
    for (const line of yamlMatch[1].split(/\r?\n/)) {
      const kv = line.match(/^([A-Za-z_][A-Za-z0-9_-]*):\s*(.*)$/)
      if (kv) {
        const key = kv[1]
        const rawVal = kv[2].trim().replace(/^['"]|['"]$/g, '').trim()
        keys.push(key)
        values[key] = rawVal
      }
    }
    return {
      hasFrontmatter: true,
      format: 'yaml',
      keys,
      values,
      body: src.slice(yamlMatch[0].length),
    }
  }

  const tomlMatch = src.match(/^\+\+\+\r?\n([\s\S]*?)\r?\n\+\+\+(?:\r?\n|$)/)
  if (tomlMatch) {
    const keys = []
    const values = {}
    for (const line of tomlMatch[1].split(/\r?\n/)) {
      const kv = line.match(/^([A-Za-z_][A-Za-z0-9_-]*)\s*=\s*(.*)$/)
      if (kv) {
        const key = kv[1]
        const rawVal = kv[2].trim().replace(/^['"]|['"]$/g, '').trim()
        keys.push(key)
        values[key] = rawVal
      }
    }
    return {
      hasFrontmatter: true,
      format: 'toml',
      keys,
      values,
      body: src.slice(tomlMatch[0].length),
    }
  }

  return {
    hasFrontmatter: false,
    format: null,
    keys: [],
    values: {},
    body: src,
  }
}

export function inferFrontmatterFromSamples(framework, sampleContents) {
  const base = { ...FRAMEWORK_DEFAULTS[framework].frontmatter }
  const seenKeys = new Set()
  const sampleValues = {}

  for (const content of sampleContents) {
    const parsed = parseFrontmatter(content)
    for (const k of parsed.keys) {
      seenKeys.add(k)
      if (!(k in sampleValues)) sampleValues[k] = parsed.values[k] ?? ''
    }
  }

  if (seenKeys.size === 0) return base

  for (const candidate of ['pubDate', 'publishedAt', 'publishDate', 'date', 'createdAt']) {
    if (seenKeys.has(candidate)) {
      base.dateField = candidate
      const val = sampleValues[candidate] ?? ''
      base.dateFormat = val.includes('T') ? 'iso-datetime' : 'iso-date'
      break
    }
  }
  for (const candidate of ['description', 'summary', 'excerpt', 'metaDescription']) {
    if (seenKeys.has(candidate)) {
      base.descriptionField = candidate
      break
    }
  }
  for (const candidate of ['heroImage', 'coverImage', 'featuredImage', 'ogImage', 'image']) {
    if (seenKeys.has(candidate)) {
      base.imageField = candidate
      break
    }
  }
  for (const candidate of ['tags', 'categories', 'keywords']) {
    if (seenKeys.has(candidate)) {
      base.tagsField = candidate
      break
    }
  }
  if (seenKeys.has('author')) base.authorField = 'author'
  if (seenKeys.has('draft')) {
    base.draftField = 'draft'
    base.includeDraftFalse = true
  }
  if (seenKeys.has('slug')) base.slugField = 'slug'

  return base
}

export function extractFilenameDateAndSlug(filePath) {
  const base = filePath.split('/').pop() ?? ''
  const dated = base.match(DATE_PREFIX_FILE_RE)
  if (dated) {
    return { date: dated[1], slug: dated[2].toLowerCase() }
  }
  const stem = base.replace(/\.(md|mdx)$/i, '')
  if (stem.toLowerCase() === 'index') {
    const parts = filePath.split('/')
    const parent = parts.length >= 2 ? parts[parts.length - 2] : stem
    const parentDated = parent.match(/^(\d{4}-\d{2}-\d{2})-(.+)$/)
    if (parentDated) {
      return { date: parentDated[1], slug: parentDated[2].toLowerCase() }
    }
    return { date: null, slug: parent.toLowerCase() }
  }
  return { date: null, slug: stem.toLowerCase() }
}
