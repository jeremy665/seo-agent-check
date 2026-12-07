// Local Git / Markdown repository SEO & content pipeline audit.
// Reuses Track B8's exact 6-framework detection logic (Next.js MDX, Astro, Hugo,
// Jekyll, Docusaurus, Generic Markdown).

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, extname, join, posix, relative, resolve } from 'node:path'
import {
  chooseContentDir,
  chooseExtension,
  chooseFilenamePattern,
  detectFrameworkFromPaths,
  extractFilenameDateAndSlug,
  FRAMEWORK_DEFAULTS,
  inferFrontmatterFromSamples,
  parseFrontmatter,
} from './frameworks.mjs'
import { auditRobotsForAiCrawlers } from './robots.mjs'

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.next',
  '.nuxt',
  '.astro',
  '.svelte-kit',
  '.vercel',
  '.turbo',
  '.cache',
  '.output',
  'dist',
  'build',
  'out',
  'coverage',
  'vendor',
  '_site',
  '__pycache__',
  '.venv',
])

const MAX_WALK_FILES = 6000
const MAX_POSTS_TO_AUDIT = 500
const THIN_POST_WORD_THRESHOLD = 600

function walkRepo(rootDir) {
  const filePaths = []
  const dirPaths = new Set()

  const stack = ['']
  while (stack.length > 0 && filePaths.length < MAX_WALK_FILES) {
    const relDir = stack.pop()
    const absDir = relDir ? join(rootDir, relDir) : rootDir
    let entries
    try {
      entries = readdirSync(absDir, { withFileTypes: true })
    } catch {
      continue
    }

    for (const entry of entries) {
      if (filePaths.length >= MAX_WALK_FILES) break
      const name = entry.name
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(name)) continue
        const nextRel = relDir ? `${relDir}/${name}` : name
        dirPaths.add(nextRel)
        stack.push(nextRel)
      } else if (entry.isFile()) {
        const nextRel = relDir ? `${relDir}/${name}` : name
        filePaths.push(nextRel)
      }
    }
  }

  return { filePaths, dirPaths }
}

/**
 * Strip fenced code blocks from markdown so heading/word/link parsers never
 * trigger false positives on code snippets.
 */
function stripFencedCode(markdown) {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n')
  const out = []
  let fenceChar = null
  let fenceLen = 0

  for (const line of lines) {
    const trimmed = line.trimStart()
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/)
    if (fenceMatch) {
      const marker = fenceMatch[1]
      if (!fenceChar) {
        fenceChar = marker[0]
        fenceLen = marker.length
        continue
      }
      if (marker[0] === fenceChar && marker.length >= fenceLen && trimmed.slice(marker.length).trim() === '') {
        fenceChar = null
        fenceLen = 0
        continue
      }
    }
    if (!fenceChar) out.push(line)
  }

  return out.join('\n')
}

function countProseWords(bodyNoFences) {
  const cleaned = bodyNoFences
    .replace(/`[^`]*`/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_~>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return 0
  return cleaned.split(' ').filter((w) => /[a-zA-Z0-9\u00C0-\u024F]/.test(w)).length
}

function extractH1Headings(bodyNoFences) {
  const h1s = []
  for (const line of bodyNoFences.split('\n')) {
    const m = line.match(/^#\s+(.+?)\s*#*\s*$/)
    if (m) h1s.push(m[1].trim())
  }
  return h1s
}

function extractInternalMarkdownLinks(bodyNoFences) {
  const links = []
  // Ignore inline code spans
  const noInlineCode = bodyNoFences.replace(/`[^`]*`/g, '')
  const linkRe = /(?<!!)\[[^\]]+\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g
  let m
  while ((m = linkRe.exec(noInlineCode)) !== null) {
    const rawHref = m[1].trim().replace(/^<|>$/g, '')
    if (!rawHref) continue
    if (
      rawHref.startsWith('#') ||
      rawHref.startsWith('mailto:') ||
      rawHref.startsWith('tel:') ||
      rawHref.startsWith('javascript:') ||
      /^https?:\/\//i.test(rawHref)
    ) {
      continue
    }
    links.push(rawHref)
  }
  return links
}

function parseDateMs(raw) {
  if (!raw) return null
  const cleaned = String(raw).trim().replace(/^['"]|['"]$/g, '')
  if (!cleaned) return null
  const ms = Date.parse(cleaned)
  return Number.isFinite(ms) ? ms : null
}

function deriveBlogUrlPrefixes(contentDir, framework) {
  const prefixes = new Set()
  const lower = contentDir.toLowerCase()
  const lastSeg = lower.split('/').pop() || 'blog'
  if (lastSeg === '_posts') {
    prefixes.add('/posts')
    prefixes.add('/blog')
  } else {
    prefixes.add(`/${lastSeg}`)
  }
  if (lower.includes('blog')) prefixes.add('/blog')
  if (lower.includes('posts')) prefixes.add('/posts')
  if (lower.includes('articles')) prefixes.add('/articles')
  if (framework === 'docusaurus') prefixes.add('/blog')
  return Array.from(prefixes)
}

function buildStaticAssetAndRouteSets(filePaths, contentDir, postSlugs) {
  const fileSet = new Set(filePaths)
  const staticAssets = new Set()
  for (const p of filePaths) {
    if (p.startsWith('public/')) staticAssets.add(`/${p.slice('public/'.length)}`)
    if (p.startsWith('static/')) staticAssets.add(`/${p.slice('static/'.length)}`)
    if (p.startsWith('assets/')) staticAssets.add(`/${p}`)
  }

  // Build valid blog paths for every discovered slug
  const validBlogTargets = new Set()
  for (const slug of postSlugs) {
    validBlogTargets.add(slug)
    validBlogTargets.add(slug.replace(/\/$/, ''))
  }

  return { fileSet, staticAssets, validBlogTargets, contentDir }
}

function isBrokenInternalLink({
  href,
  postPath,
  fileSet,
  staticAssets,
  validBlogSlugs,
  blogPrefixes,
  contentDir,
}) {
  const cleanHref = href.split('#')[0].split('?')[0].trim()
  if (!cleanHref) return false

  // 1. Root-relative link (`/blog/foo`, `/posts/bar`, `/images/x.png`)
  if (cleanHref.startsWith('/')) {
    const normalized = cleanHref.replace(/\/+$/, '') || '/'

    // Check static asset extensions explicitly
    if (/\.(png|jpe?g|webp|gif|svg|pdf|avif|ico)$/i.test(normalized)) {
      if (staticAssets.size > 0 && !staticAssets.has(normalized)) {
        return true
      }
      return false
    }

    // Check blog-prefix links (e.g. /blog/missing-post) against known blog slugs
    for (const prefix of blogPrefixes) {
      if (normalized === prefix) return false // blog index page
      if (normalized.startsWith(`${prefix}/`)) {
        const rest = normalized.slice(prefix.length + 1).toLowerCase()
        // Allow pagination/tag/category subpaths
        if (/^(tag|tags|category|categories|page|author|authors|archive)\b/.test(rest)) {
          return false
        }
        const slugCandidate = rest.replace(/\.(html|md|mdx)$/, '')
        const lastPart = slugCandidate.split('/').pop() || slugCandidate
        if (validBlogSlugs.has(slugCandidate) || validBlogSlugs.has(lastPart)) {
          return false
        }
        // Check direct file match inside contentDir
        const directMd = `${contentDir}/${slugCandidate}.md`
        const directMdx = `${contentDir}/${slugCandidate}.mdx`
        const directIdxMd = `${contentDir}/${slugCandidate}/index.md`
        const directIdxMdx = `${contentDir}/${slugCandidate}/index.mdx`
        if (
          fileSet.has(directMd) ||
          fileSet.has(directMdx) ||
          fileSet.has(directIdxMd) ||
          fileSet.has(directIdxMdx)
        ) {
          return false
        }
        return true
      }
    }

    // Non-blog root routes like /pricing or /login are app routes; never false-positive them.
    return false
  }

  // 2. Relative file link (`./other-post.md`, `../foo`, `bar.mdx`)
  const postDir = posix.dirname(postPath)
  const joined = posix.normalize(posix.join(postDir, cleanHref)).replace(/^\/+/, '')
  const candidates = [
    joined,
    `${joined}.md`,
    `${joined}.mdx`,
    `${joined}/index.md`,
    `${joined}/index.mdx`,
  ]
  if (candidates.some((c) => fileSet.has(c))) return false

  // Also check if relative link refers to a known sibling slug
  const cleanSlug = cleanHref.replace(/^\.\//, '').replace(/\.(md|mdx|html)$/, '').replace(/\/$/, '').toLowerCase()
  if (validBlogSlugs.has(cleanSlug)) return false

  return true
}

export function detectLocalRepoConfig(repoPath) {
  const absRoot = resolve(repoPath)
  const { filePaths, dirPaths } = walkRepo(absRoot)
  const pathSet = new Set(filePaths)
  for (const d of dirPaths) pathSet.add(`${d}/`)

  let pkgJson = null
  const pkgPath = join(absRoot, 'package.json')
  if (existsSync(pkgPath)) {
    try {
      pkgJson = JSON.parse(readFileSync(pkgPath, 'utf8'))
    } catch {
      pkgJson = null
    }
  }

  const { framework, strongSignal } = detectFrameworkFromPaths(pathSet, pkgJson)
  const dirChoice = chooseContentDir(framework, filePaths, dirPaths)
  const extension = chooseExtension(framework, dirChoice.matchingFiles)
  const filenamePattern = chooseFilenamePattern(framework, dirChoice.matchingFiles)

  const sampledFiles = dirChoice.matchingFiles.slice(-2)
  const sampleContents = []
  for (const rel of sampledFiles) {
    try {
      sampleContents.push(readFileSync(join(absRoot, rel), 'utf8'))
    } catch {
      // ignore unreadable sample
    }
  }

  const frontmatter = inferFrontmatterFromSamples(framework, sampleContents)
  const defaults = FRAMEWORK_DEFAULTS[framework]
  const confidence =
    strongSignal && dirChoice.matchedExisting && sampleContents.length > 0
      ? 'high'
      : strongSignal || dirChoice.matchedExisting
        ? 'medium'
        : 'fallback'

  return {
    absRoot,
    framework,
    frameworkLabel: defaults.label,
    contentDir: dirChoice.dir,
    contentDirExists: dirChoice.matchedExisting,
    matchingFiles: dirChoice.matchingFiles,
    extension,
    imageDir: defaults.imageDir,
    imagePublicPrefix: defaults.imagePublicPrefix,
    filenamePattern,
    frontmatter,
    sampledFiles,
    confidence,
    filePaths,
    dirPaths,
  }
}

function makeCheck(id, label, status, points, maxPoints, summary, detail = null) {
  return { id, label, status, points, maxPoints, summary, detail }
}

function makeFix(impact, pointsLost, area, title, action) {
  return { impact, pointsLost, area, title, action }
}

export async function auditLocalRepo(repoPath, options = {}) {
  const startedAt = Date.now()
  const nowMs = typeof options.nowMs === 'number' ? options.nowMs : Date.now()
  const absRoot = resolve(repoPath)

  if (!existsSync(absRoot)) {
    return {
      ok: false,
      error: 'path_not_found',
      detail: `Local path does not exist: ${repoPath}`,
      target: repoPath,
      elapsedMs: Date.now() - startedAt,
    }
  }
  const st = statSync(absRoot)
  if (!st.isDirectory()) {
    return {
      ok: false,
      error: 'not_a_directory',
      detail: `Expected a repository directory, got file: ${repoPath}`,
      target: repoPath,
      elapsedMs: Date.now() - startedAt,
    }
  }

  const detected = detectLocalRepoConfig(absRoot)
  const postPaths = detected.matchingFiles.slice(0, MAX_POSTS_TO_AUDIT)

  // First pass: parse frontmatter + slugs for every post so internal link checks know all slugs
  const parsedPosts = []
  const validBlogSlugs = new Set()

  for (const relPath of postPaths) {
    let raw = ''
    try {
      raw = readFileSync(join(absRoot, relPath), 'utf8')
    } catch {
      continue
    }
    const fm = parseFrontmatter(raw)
    const { date: fileDate, slug: fileSlug } = extractFilenameDateAndSlug(relPath)
    const fmSlug = (fm.values.slug || '').replace(/^\/+|\/+$/g, '').toLowerCase()
    const slug = fmSlug || fileSlug
    if (slug) validBlogSlugs.add(slug)
    if (fileSlug) validBlogSlugs.add(fileSlug)

    // Also allow nested relative slug under contentDir (e.g. guides/seo-basics)
    const relUnderDir = relPath
      .slice(detected.contentDir.length + 1)
      .replace(/\.(md|mdx)$/i, '')
      .replace(/\/index$/i, '')
      .toLowerCase()
    if (relUnderDir) validBlogSlugs.add(relUnderDir)

    parsedPosts.push({ relPath, fm, fileDate, slug })
  }

  const blogPrefixes = deriveBlogUrlPrefixes(detected.contentDir, detected.framework)
  const { fileSet, staticAssets } = buildStaticAssetAndRouteSets(
    detected.filePaths,
    detected.contentDir,
    validBlogSlugs,
  )

  const missingFrontmatter = []
  const duplicateH1s = []
  const brokenInternalLinks = []
  const thinPosts = []
  const publishedDatesMs = []
  let draftCount = 0

  for (const post of parsedPosts) {
    const { relPath, fm, fileDate } = post
    const v = fm.values
    const isDraft = /^(true|yes|1)$/i.test(v.draft || '')
    if (isDraft) draftCount++

    const title = v.title || ''
    const description =
      v.description || v.summary || v.excerpt || v.metaDescription || ''
    const dateVal =
      v.date || v.pubDate || v.publishedAt || v.publishDate || v.createdAt || fileDate || ''

    const missingFields = []
    if (!title) missingFields.push('title')
    if (!description) missingFields.push('description')
    if (!dateVal) missingFields.push('date')

    if (!fm.hasFrontmatter || missingFields.length > 0) {
      missingFrontmatter.push({
        file: relPath,
        hasFrontmatter: fm.hasFrontmatter,
        missing: missingFields,
      })
    }

    const bodyNoFences = stripFencedCode(fm.body)

    // Duplicate H1 check: either >1 `# ` in body OR leading `# ` when frontmatter title already renders H1
    const h1s = extractH1Headings(bodyNoFences)
    if (h1s.length > 1) {
      duplicateH1s.push({
        file: relPath,
        reason: 'multiple_body_h1',
        h1Count: h1s.length,
        headings: h1s.slice(0, 3),
      })
    } else if (h1s.length === 1 && title) {
      duplicateH1s.push({
        file: relPath,
        reason: 'body_h1_duplicates_frontmatter_title',
        h1Count: 2,
        headings: [title, h1s[0]],
      })
    }

    // Broken internal links
    const internalLinks = extractInternalMarkdownLinks(bodyNoFences)
    for (const href of internalLinks) {
      if (
        isBrokenInternalLink({
          href,
          postPath: relPath,
          fileSet,
          staticAssets,
          validBlogSlugs,
          blogPrefixes,
          contentDir: detected.contentDir,
        })
      ) {
        brokenInternalLinks.push({ file: relPath, href })
      }
    }

    // Thin posts (< 600 words, non-draft)
    const words = countProseWords(bodyNoFences)
    if (!isDraft && words < THIN_POST_WORD_THRESHOLD) {
      thinPosts.push({ file: relPath, words })
    }

    // Cadence date tracking (non-draft)
    if (!isDraft) {
      const ms = parseDateMs(dateVal)
      if (ms !== null && ms <= nowMs + 86_400_000) {
        publishedDatesMs.push({ file: relPath, ms, date: new Date(ms).toISOString().slice(0, 10) })
      }
    }
  }

  // Cadence calculations
  publishedDatesMs.sort((a, b) => a.ms - b.ms)
  let daysSinceLatestPost = null
  let latestPostDate = null
  let maxGapDays = 0
  let maxGapRange = null
  if (publishedDatesMs.length > 0) {
    const latest = publishedDatesMs[publishedDatesMs.length - 1]
    latestPostDate = latest.date
    daysSinceLatestPost = Math.max(0, Math.floor((nowMs - latest.ms) / 86_400_000))
    for (let i = 1; i < publishedDatesMs.length; i++) {
      const gapDays = Math.floor((publishedDatesMs[i].ms - publishedDatesMs[i - 1].ms) / 86_400_000)
      if (gapDays > maxGapDays) {
        maxGapDays = gapDays
        maxGapRange = `${publishedDatesMs[i - 1].date} -> ${publishedDatesMs[i].date}`
      }
    }
  }

  // Bonus check: local static/public robots.txt & llms.txt if present
  const localRobotsCandidates = ['public/robots.txt', 'static/robots.txt', 'robots.txt']
  const localRobotsPath = localRobotsCandidates.find((p) => fileSet.has(p)) ?? null
  let localRobotsAudit = null
  if (localRobotsPath) {
    try {
      const text = readFileSync(join(absRoot, localRobotsPath), 'utf8')
      localRobotsAudit = { path: localRobotsPath, ...auditRobotsForAiCrawlers(text) }
    } catch {
      localRobotsAudit = null
    }
  }
  const localLlmsCandidates = ['public/llms.txt', 'static/llms.txt', 'llms.txt']
  const localLlmsPath = localLlmsCandidates.find((p) => fileSet.has(p)) ?? null

  // Scoring (100 points total across 6 checks)
  const checks = []
  const fixes = []
  const postCount = parsedPosts.length
  const publishedCount = Math.max(0, postCount - draftCount)

  // 1. Framework & content folder detection (15 pts)
  const detectPts = postCount > 0 ? 15 : detected.contentDirExists ? 6 : 0
  const detectStatus = postCount > 0 ? 'pass' : detected.contentDirExists ? 'warn' : 'fail'
  checks.push(
    makeCheck(
      'framework_detect',
      'Framework & blog dir',
      detectStatus,
      detectPts,
      15,
      `${detected.frameworkLabel} (${detected.contentDir}/, ${postCount} post${postCount === 1 ? '' : 's'}, ${detected.extension})`,
      {
        framework: detected.framework,
        contentDir: detected.contentDir,
        extension: detected.extension,
        filenamePattern: detected.filenamePattern,
        postCount,
        draftCount,
        confidence: detected.confidence,
      },
    ),
  )
  if (postCount === 0) {
    fixes.push(
      makeFix(
        'high',
        15 - detectPts,
        'Content Setup',
        `No markdown blog posts found in ${detected.contentDir}/`,
        `Create ${detected.contentDir}/ and publish search-intent ${detected.extension} posts with title, description, and ${detected.frontmatter.dateField} frontmatter.`,
      ),
    )
  }

  // 2. Frontmatter completeness (25 pts)
  if (postCount === 0) {
    checks.push(makeCheck('frontmatter', 'Frontmatter (title/desc/date)', 'fail', 0, 25, '0 posts to audit'))
  } else {
    const cleanCount = postCount - missingFrontmatter.length
    const pts = Math.round((cleanCount / postCount) * 25)
    const status = missingFrontmatter.length === 0 ? 'pass' : pts >= 15 ? 'warn' : 'fail'
    const summary =
      missingFrontmatter.length === 0
        ? `${postCount}/${postCount} posts have title, description, and date`
        : `${missingFrontmatter.length}/${postCount} posts missing frontmatter fields`
    checks.push(
      makeCheck('frontmatter', 'Frontmatter (title/desc/date)', status, pts, 25, summary, {
        issues: missingFrontmatter.slice(0, 15),
      }),
    )
    if (missingFrontmatter.length > 0) {
      const sample = missingFrontmatter[0]
      fixes.push(
        makeFix(
          'high',
          25 - pts,
          'Frontmatter',
          `Fix missing frontmatter in ${missingFrontmatter.length} post(s)`,
          `Add ${sample.missing.join(', ')} to ${sample.file}${missingFrontmatter.length > 1 ? ` (+${missingFrontmatter.length - 1} more)` : ''}.`,
        ),
      )
    }
  }

  // 3. Duplicate H1 headings (15 pts)
  if (postCount === 0) {
    checks.push(makeCheck('duplicate_h1', 'Heading hierarchy (H1)', 'skip', 0, 15, '0 posts to audit'))
  } else {
    const cleanH1 = postCount - duplicateH1s.length
    const pts = Math.round((cleanH1 / postCount) * 15)
    const status = duplicateH1s.length === 0 ? 'pass' : pts >= 10 ? 'warn' : 'fail'
    const summary =
      duplicateH1s.length === 0
        ? `${postCount}/${postCount} posts clean (no duplicate H1s)`
        : `${duplicateH1s.length}/${postCount} post(s) have duplicate H1s`
    checks.push(
      makeCheck('duplicate_h1', 'Heading hierarchy (H1)', status, pts, 15, summary, {
        issues: duplicateH1s.slice(0, 15),
      }),
    )
    if (duplicateH1s.length > 0) {
      const sample = duplicateH1s[0]
      fixes.push(
        makeFix(
          'medium',
          15 - pts,
          'Headings',
          `Remove duplicate H1 in ${duplicateH1s.length} post(s)`,
          `Strip body "# " H1 in ${sample.file} (frontmatter title already renders <h1>; use ## for sections).`,
        ),
      )
    }
  }

  // 4. Broken internal links (15 pts)
  if (postCount === 0) {
    checks.push(makeCheck('internal_links', 'Internal links', 'skip', 0, 15, '0 posts to audit'))
  } else {
    const pts = Math.max(0, 15 - brokenInternalLinks.length * 5)
    const status = brokenInternalLinks.length === 0 ? 'pass' : brokenInternalLinks.length <= 2 ? 'warn' : 'fail'
    const summary =
      brokenInternalLinks.length === 0
        ? '0 broken internal links found'
        : `${brokenInternalLinks.length} broken internal link(s) found`
    checks.push(
      makeCheck('internal_links', 'Internal links', status, pts, 15, summary, {
        issues: brokenInternalLinks.slice(0, 15),
      }),
    )
    if (brokenInternalLinks.length > 0) {
      const sample = brokenInternalLinks[0]
      fixes.push(
        makeFix(
          'high',
          15 - pts,
          'Internal Links',
          `Fix ${brokenInternalLinks.length} broken internal link(s)`,
          `Broken link "${sample.href}" in ${sample.file}${brokenInternalLinks.length > 1 ? ` (+${brokenInternalLinks.length - 1} more)` : ''}.`,
        ),
      )
    }
  }

  // 5. Thin posts < 600 words (15 pts)
  if (publishedCount === 0) {
    checks.push(makeCheck('thin_posts', 'Content depth (>=600w)', 'skip', 0, 15, '0 published posts'))
  } else {
    const deepCount = publishedCount - thinPosts.length
    const pts = Math.round((deepCount / publishedCount) * 15)
    const status = thinPosts.length === 0 ? 'pass' : pts >= 10 ? 'warn' : 'fail'
    const summary =
      thinPosts.length === 0
        ? `${publishedCount}/${publishedCount} published posts >= 600 words`
        : `${thinPosts.length}/${publishedCount} thin post(s) under 600 words`
    checks.push(
      makeCheck('thin_posts', 'Content depth (>=600w)', status, pts, 15, summary, {
        threshold: THIN_POST_WORD_THRESHOLD,
        issues: thinPosts.slice(0, 15),
      }),
    )
    if (thinPosts.length > 0) {
      const worst = [...thinPosts].sort((a, b) => a.words - b.words)[0]
      fixes.push(
        makeFix(
          'medium',
          15 - pts,
          'Content Depth',
          `Expand ${thinPosts.length} thin post(s) under 600 words`,
          `${worst.file} has only ${worst.words} words; expand with concrete examples, FAQs, and internal links.`,
        ),
      )
    }
  }

  // 6. Publishing cadence gaps (15 pts: 10 recency + 5 consistency)
  if (publishedDatesMs.length === 0) {
    checks.push(
      makeCheck('cadence', 'Publishing cadence', 'fail', 0, 15, 'No dated posts found'),
    )
    if (postCount > 0) {
      fixes.push(
        makeFix(
          'medium',
          15,
          'Cadence',
          'Add publish dates to track blog cadence',
          `Set ${detected.frontmatter.dateField} in each post frontmatter so search engines and sitemaps see fresh updates.`,
        ),
      )
    }
  } else {
    let pts = 0
    if (daysSinceLatestPost <= 30) pts += 10
    else if (daysSinceLatestPost <= 60) pts += 5
    if (publishedDatesMs.length >= 2) {
      if (maxGapDays <= 45) pts += 5
      else if (maxGapDays <= 90) pts += 2
    } else {
      pts += daysSinceLatestPost <= 30 ? 3 : 0
    }
    const status = pts >= 13 ? 'pass' : pts >= 7 ? 'warn' : 'fail'
    const gapPart = publishedDatesMs.length >= 2 ? `, max gap ${maxGapDays}d` : ''
    const summary = `Latest post ${daysSinceLatestPost}d ago (${latestPostDate}${gapPart})`
    checks.push(
      makeCheck('cadence', 'Publishing cadence', status, pts, 15, summary, {
        datedPosts: publishedDatesMs.length,
        latestPostDate,
        daysSinceLatestPost,
        maxGapDays,
        maxGapRange,
      }),
    )
    if (pts < 13) {
      const title =
        daysSinceLatestPost > 30
          ? `Blog has been silent for ${daysSinceLatestPost} days`
          : `Large ${maxGapDays}-day publishing gap detected`
      fixes.push(
        makeFix(
          daysSinceLatestPost > 60 ? 'high' : 'medium',
          15 - pts,
          'Cadence',
          title,
          `Publish consistently into ${detected.contentDir}/ (at least weekly) to maintain crawl freshness and topical authority.`,
        ),
      )
    }
  }

  // Optional local robots.txt warning if AI bots are explicitly blocked in repo
  if (localRobotsAudit && localRobotsAudit.blockedCount > 0) {
    const blockedNames = localRobotsAudit.bots.filter((b) => !b.allowed).map((b) => b.name)
    fixes.push(
      makeFix(
        'high',
        12,
        'AI Search',
        `Local ${localRobotsAudit.path} blocks ${blockedNames.join(', ')}`,
        `Allow AI search crawlers in ${localRobotsAudit.path} before your next deploy.`,
      ),
    )
  }

  const totalPoints = checks.reduce((s, c) => s + c.points, 0)
  const maxPoints = checks.reduce((s, c) => s + c.maxPoints, 0)
  const score = maxPoints > 0 ? Math.round((totalPoints / maxPoints) * 100) : 0

  const impactRank = { high: 3, medium: 2, low: 1 }
  fixes.sort((a, b) => b.pointsLost - a.pointsLost || (impactRank[b.impact] ?? 0) - (impactRank[a.impact] ?? 0))

  return {
    ok: true,
    mode: 'local',
    target: relative(process.cwd(), absRoot) || '.',
    absPath: absRoot,
    elapsedMs: Date.now() - startedAt,
    score,
    detected: {
      framework: detected.framework,
      frameworkLabel: detected.frameworkLabel,
      contentDir: detected.contentDir,
      extension: detected.extension,
      filenamePattern: detected.filenamePattern,
      frontmatter: detected.frontmatter,
      confidence: detected.confidence,
      postsAudited: postCount,
      draftsSkipped: draftCount,
      localRobotsPath,
      localLlmsPath,
    },
    checks,
    fixes,
    details: {
      missingFrontmatter,
      duplicateH1s,
      brokenInternalLinks,
      thinPosts,
      cadence: {
        datedPosts: publishedDatesMs.length,
        latestPostDate,
        daysSinceLatestPost,
        maxGapDays,
        maxGapRange,
      },
      localRobotsAudit,
      localLlmsFound: Boolean(localLlmsPath),
    },
  }
}
