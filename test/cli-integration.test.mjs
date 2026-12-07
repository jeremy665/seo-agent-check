import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { GITHUB_CTA_LINE } from '../src/index.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const CLI_BIN = resolve(__dirname, '..', 'bin', 'seo-agent-check.mjs')
const FIXTURES_DIR = resolve(__dirname, '..', 'fixtures')

function runCli(args) {
  try {
    const stdout = execFileSync(process.execPath, [CLI_BIN, ...args], {
      encoding: 'utf8',
      timeout: 15000,
    })
    return { status: 0, stdout, stderr: '' }
  } catch (err) {
    return {
      status: err.status ?? 1,
      stdout: String(err.stdout ?? ''),
      stderr: String(err.stderr ?? ''),
    }
  }
}

test('CLI outputs clean terminal report with CTA, zero em dashes, and valid --json for local fixture', () => {
  const nextFixture = join(FIXTURES_DIR, 'nextjs-saas-blog')

  const plain = runCli([nextFixture, '--no-color'])
  assert.equal(plain.status, 0)
  assert.ok(plain.stdout.includes('seo-agent-check'))
  assert.ok(plain.stdout.includes('Top 3 Fixes'))
  assert.ok(plain.stdout.includes(GITHUB_CTA_LINE))
  assert.equal(plain.stdout.includes('\u2014'), false, 'Output must contain zero em dashes')
  assert.equal(plain.stdout.includes('\u2013'), false, 'Output must contain zero en dashes')

  const jsonRes = runCli([nextFixture, '--json'])
  assert.equal(jsonRes.status, 0)
  const parsed = JSON.parse(jsonRes.stdout)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.schemaVersion, '1.0')
  assert.equal(parsed.mode, 'local')
  assert.equal(parsed.local.detected.framework, 'nextjs-mdx')
  assert.equal(parsed.topFixes.length, 3)
  assert.equal(parsed.cta.url, 'https://www.theseoagent.ai/integrations/new/github')
})

test('CLI --fail-under exits 1 when below threshold and 0 when meeting threshold', () => {
  const nextFixture = join(FIXTURES_DIR, 'nextjs-saas-blog')
  const astroFixture = join(FIXTURES_DIR, 'astro-healthy-docs')

  const failRun = runCli([nextFixture, '--fail-under', '90', '--no-color'])
  assert.equal(failRun.status, 1)

  const passRun = runCli([astroFixture, '--fail-under', '90', '--no-color'])
  assert.equal(passRun.status, 0)
})

test('CLI rejects SSRF private IPs with non-zero exit and structured --json error', () => {
  for (const target of ['127.0.0.1', 'http://169.254.169.254/latest/meta-data/', 'http://[::1]']) {
    const res = runCli([target, '--json'])
    assert.equal(res.status, 2, `Expected exit 2 for ${target}`)
    const parsed = JSON.parse(res.stdout)
    assert.equal(parsed.ok, false)
    assert.equal(parsed.error, 'private_ip')
  }
})

test('CLI runs live against real public domains under 5 seconds with zero crashes', () => {
  const domains = ['theseoagent.ai', 'astro.build', 'example.com']
  for (const domain of domains) {
    const start = Date.now()
    const res = runCli([domain, '--json'])
    const wallMs = Date.now() - start
    assert.equal(res.status, 0, `Expected exit 0 for ${domain}, stderr: ${res.stderr}`)
    const parsed = JSON.parse(res.stdout)
    assert.equal(parsed.ok, true, `Expected ok:true for ${domain}`)
    assert.equal(parsed.mode, 'live')
    assert.ok(parsed.score >= 0 && parsed.score <= 100)
    assert.ok(parsed.elapsedMs < 5000, `Expected <5000ms for ${domain}, got ${parsed.elapsedMs}ms`)
    assert.ok(wallMs < 5500, `Expected wall <5500ms for ${domain}, got ${wallMs}ms`)
    assert.equal(parsed.live.checks.length >= 4, true)
  }
})
