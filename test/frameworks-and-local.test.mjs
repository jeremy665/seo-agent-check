import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { auditLocalRepo, detectLocalRepoConfig } from '../src/index.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const FIXTURES_DIR = resolve(__dirname, '..', 'fixtures')

function makeLongBody(extra = '') {
  const paragraph =
    'Engineering teams shipping search-driven documentation need clean frontmatter, accurate canonical links, fast plain HTML responses, and structured cross-linking between related technical guides so crawlers and readers discover every solution reliably. '
  return `${paragraph.repeat(26)}\n\n${extra}\n`
}

function createTempRepo(files) {
  const root = mkdtempSync(join(tmpdir(), 'seo-agent-check-test-'))
  for (const [relPath, content] of Object.entries(files)) {
    const abs = join(root, relPath)
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, content, 'utf8')
  }
  return root
}

test('detects all 6 Track B8 frameworks accurately (Next.js MDX, Astro, Hugo, Jekyll, Docusaurus, Generic Markdown)', async () => {
  const nowMs = Date.parse('2026-12-07T00:00:00Z')
  const cases = [
    {
      name: 'nextjs-mdx',
      expectedDir: 'content/blog',
      expectedExt: '.mdx',
      files: {
        'package.json': JSON.stringify({ dependencies: { next: '15.0.0' } }),
        'next.config.mjs': 'export default {}',
        'content/blog/hello.mdx': `---\ntitle: "Hello Next"\ndescription: "Next MDX guide"\ndate: "2026-12-01"\n---\n\n${makeLongBody()}`,
      },
    },
    {
      name: 'astro',
      expectedDir: 'src/content/blog',
      expectedExt: '.md',
      files: {
        'package.json': JSON.stringify({ dependencies: { astro: '5.0.0' } }),
        'astro.config.mjs': 'export default {}',
        'src/content/blog/hello.md': `---\ntitle: "Hello Astro"\ndescription: "Astro guide"\npubDate: "2026-12-02"\n---\n\n${makeLongBody()}`,
      },
    },
    {
      name: 'hugo',
      expectedDir: 'content/posts',
      expectedExt: '.md',
      files: {
        'hugo.toml': 'baseURL = "https://example.com/"',
        'content/posts/hello.md': `+++\ntitle = "Hello Hugo"\ndescription = "Hugo TOML guide"\ndate = "2026-12-03T10:00:00Z"\n+++\n\n${makeLongBody()}`,
      },
    },
    {
      name: 'jekyll',
      expectedDir: '_posts',
      expectedExt: '.md',
      files: {
        '_config.yml': 'title: My Jekyll Site',
        '_posts/2026-12-04-hello-jekyll.md': `---\nlayout: post\ntitle: "Hello Jekyll"\ndescription: "Jekyll date-prefixed post"\n---\n\n${makeLongBody()}`,
      },
    },
    {
      name: 'docusaurus',
      expectedDir: 'blog',
      expectedExt: '.md',
      files: {
        'package.json': JSON.stringify({ dependencies: { '@docusaurus/core': '3.6.0' } }),
        'docusaurus.config.ts': 'export default {}',
        'blog/2026-12-05-release.md': `---\ntitle: "Release Notes"\ndescription: "Docusaurus release guide"\nslug: "release"\n---\n\n${makeLongBody()}`,
      },
    },
    {
      name: 'generic-markdown',
      expectedDir: 'posts',
      expectedExt: '.md',
      files: {
        'posts/plain-guide.md': `---\ntitle: "Plain Markdown"\ndescription: "Generic markdown repo"\ndate: "2026-12-06"\n---\n\n${makeLongBody()}`,
      },
    },
  ]

  for (const tc of cases) {
    const dir = createTempRepo(tc.files)
    try {
      const cfg = detectLocalRepoConfig(dir)
      assert.equal(cfg.framework, tc.name, `Wrong framework for ${tc.name}`)
      assert.equal(cfg.contentDir, tc.expectedDir, `Wrong contentDir for ${tc.name}`)
      assert.equal(cfg.extension, tc.expectedExt, `Wrong extension for ${tc.name}`)

      const audit = await auditLocalRepo(dir, { nowMs })
      assert.equal(audit.ok, true)
      assert.equal(audit.detected.framework, tc.name)
      assert.equal(audit.details.missingFrontmatter.length, 0, `${tc.name} should have complete frontmatter`)
      assert.equal(audit.details.duplicateH1s.length, 0)
      assert.equal(audit.details.brokenInternalLinks.length, 0)
      assert.equal(audit.details.thinPosts.length, 0)
      assert.ok(audit.score >= 95, `Expected healthy score for ${tc.name}, got ${audit.score}`)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

test('local audit catches missing frontmatter, duplicate H1s, broken internal links, thin posts, and cadence gaps without false positives on fenced code or app routes', async () => {
  const nowMs = Date.parse('2026-12-07T00:00:00Z')
  const audit = await auditLocalRepo(join(FIXTURES_DIR, 'nextjs-saas-blog'), { nowMs })

  assert.equal(audit.ok, true)
  assert.equal(audit.detected.framework, 'nextjs-mdx')
  assert.equal(audit.detected.contentDir, 'content/blog')
  assert.equal(audit.detected.postsAudited, 2)

  // Missing description in shipping-faster-edge-caching.mdx
  assert.equal(audit.details.missingFrontmatter.length, 1)
  assert.deepEqual(audit.details.missingFrontmatter[0].missing, ['description'])

  // Duplicate H1: body `# Shipping Faster...` duplicates frontmatter title, while `#` inside ```bash fence is ignored
  assert.equal(audit.details.duplicateH1s.length, 1)
  assert.equal(audit.details.duplicateH1s[0].file, 'content/blog/shipping-faster-edge-caching.mdx')

  // Broken internal link: /blog/old-pricing-guide is flagged; valid /blog/postgres-indexing-guide and app route /pricing are NOT flagged
  assert.equal(audit.details.brokenInternalLinks.length, 1)
  assert.equal(audit.details.brokenInternalLinks[0].href, '/blog/old-pricing-guide')

  // Thin post: shipping-faster-edge-caching.mdx is under 600 words
  assert.equal(audit.details.thinPosts.length, 1)
  assert.ok(audit.details.thinPosts[0].words < 600)

  // Cadence gap: latest post 2026-09-12 -> 86 days silent, max gap 99 days
  assert.equal(audit.details.cadence.daysSinceLatestPost, 86)
  assert.equal(audit.details.cadence.maxGapDays, 99)

  // Local public/robots.txt blocks PerplexityBot & ClaudeBot
  assert.equal(audit.details.localRobotsAudit.blockedCount, 2)
})

test('healthy Astro fixture repo scores 100/100 with zero issues', async () => {
  const nowMs = Date.parse('2026-12-07T00:00:00Z')
  const audit = await auditLocalRepo(join(FIXTURES_DIR, 'astro-healthy-docs'), { nowMs })

  assert.equal(audit.ok, true)
  assert.equal(audit.detected.framework, 'astro')
  assert.equal(audit.detected.contentDir, 'src/content/blog')
  assert.equal(audit.score, 100)
  assert.equal(audit.fixes.length, 0)
  assert.equal(audit.details.localLlmsFound, true)
})
