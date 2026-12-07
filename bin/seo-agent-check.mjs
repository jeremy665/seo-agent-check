#!/usr/bin/env node

import { renderTerminalReport, runAudit, VERSION } from '../src/index.mjs'

function printHelp() {
  process.stdout.write(`
seo-agent-check v${VERSION}
Zero-signup SEO & AI-search readiness audit for live websites and local repos.

Usage:
  npx seo-agent-check <domain-or-local-repo> [options]
  npx seo-agent-check . https://example.com [options]

Examples:
  npx seo-agent-check example.com
  npx seo-agent-check .
  npx seo-agent-check ./my-astro-site --json
  npx seo-agent-check example.com --fail-under 80

Options:
  --json               Output machine-readable JSON (for Claude Code / Cursor / CI)
  --fail-under <n>     Exit with code 1 if score is below <n> (0-100)
  --timeout <ms>       Per-request HTTP timeout in ms (default: 3200, max: 10000)
  --color              Force ANSI color output
  --no-color           Disable ANSI color output
  -v, --version        Show CLI version
  -h, --help           Show this help message
`)
}

function parseCliArgs(argv) {
  const positionals = []
  let json = false
  let failUnder = null
  let timeoutMs = null
  let colorPref = null
  let showHelp = false
  let showVersion = false

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '-h' || arg === '--help') {
      showHelp = true
    } else if (arg === '-v' || arg === '--version') {
      showVersion = true
    } else if (arg === '--json') {
      json = true
    } else if (arg === '--color') {
      colorPref = true
    } else if (arg === '--no-color') {
      colorPref = false
    } else if (arg === '--fail-under') {
      const next = argv[++i]
      const n = Number(next)
      if (!Number.isFinite(n) || n < 0 || n > 100) {
        return { error: `Invalid --fail-under value: ${next ?? '(missing)'} (expected 0-100)` }
      }
      failUnder = n
    } else if (arg.startsWith('--fail-under=')) {
      const n = Number(arg.slice('--fail-under='.length))
      if (!Number.isFinite(n) || n < 0 || n > 100) {
        return { error: `Invalid --fail-under value (expected 0-100)` }
      }
      failUnder = n
    } else if (arg === '--timeout') {
      const next = argv[++i]
      const n = Number(next)
      if (!Number.isFinite(n) || n < 500 || n > 10000) {
        return { error: `Invalid --timeout value: ${next ?? '(missing)'} (expected 500-10000)` }
      }
      timeoutMs = n
    } else if (arg.startsWith('--timeout=')) {
      const n = Number(arg.slice('--timeout='.length))
      if (!Number.isFinite(n) || n < 500 || n > 10000) {
        return { error: `Invalid --timeout value (expected 500-10000)` }
      }
      timeoutMs = n
    } else if (arg.startsWith('-')) {
      return { error: `Unknown flag: ${arg}. Run with --help for usage.` }
    } else {
      positionals.push(arg)
    }
  }

  return {
    positionals,
    json,
    failUnder,
    timeoutMs,
    colorPref,
    showHelp,
    showVersion,
  }
}

async function main() {
  const parsed = parseCliArgs(process.argv.slice(2))
  if (parsed.error) {
    process.stderr.write(`Error: ${parsed.error}\n`)
    process.exit(2)
  }
  if (parsed.showHelp) {
    printHelp()
    process.exit(0)
  }
  if (parsed.showVersion) {
    process.stdout.write(`${VERSION}\n`)
    process.exit(0)
  }

  const targets = parsed.positionals.length > 0 ? parsed.positionals.slice(0, 2) : ['.']
  const report = await runAudit(targets, {
    timeoutMs: parsed.timeoutMs ?? undefined,
  })

  if (parsed.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
    if (!report.ok) process.exit(2)
    if (parsed.failUnder !== null && report.score < parsed.failUnder) process.exit(1)
    process.exit(0)
  }

  if (!report.ok) {
    process.stderr.write(`\nError [${report.error}]: ${report.detail || 'Audit failed'}\n\n`)
    process.exit(2)
  }

  const envNoColor = Boolean(process.env.NO_COLOR)
  const useColor =
    parsed.colorPref !== null ? parsed.colorPref : Boolean(process.stdout.isTTY && !envNoColor)

  process.stdout.write(renderTerminalReport(report, { color: useColor }))

  if (parsed.failUnder !== null && report.score < parsed.failUnder) {
    process.exit(1)
  }
  process.exit(0)
}

main().catch((err) => {
  process.stderr.write(`Fatal error: ${err instanceof Error ? err.message : String(err)}\n`)
  process.exit(2)
})
