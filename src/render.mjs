// Crisp, scannable ANSI terminal renderer (zero bloat, NO_COLOR aware, zero em dashes).

export const GITHUB_CTA_URL = 'https://www.theseoagent.ai/integrations/new/github'
export const GITHUB_CTA_LINE = `Auto-fix & open daily SEO PRs into this repo: ${GITHUB_CTA_URL}`

function createStyler(useColor) {
  const wrap = (code) => (s) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : String(s))
  return {
    bold: wrap('1'),
    dim: wrap('2'),
    cyan: wrap('36'),
    blue: wrap('34'),
    brightBlue: wrap('94'),
    green: wrap('32'),
    yellow: wrap('33'),
    red: wrap('31'),
    white: wrap('97'),
    gray: wrap('90'),
  }
}

export function gradeForScore(score) {
  if (score >= 90) return 'A'
  if (score >= 80) return 'B'
  if (score >= 65) return 'C'
  if (score >= 50) return 'D'
  return 'F'
}

function renderScoreBar(score, c) {
  const width = 20
  const filled = Math.round((Math.max(0, Math.min(100, score)) / 100) * width)
  const empty = width - filled
  const barChar = '█'
  const emptyChar = '░'
  const colorFn = score >= 80 ? c.green : score >= 60 ? c.yellow : c.red
  return `${colorFn(barChar.repeat(filled))}${c.gray(emptyChar.repeat(empty))}`
}

function formatBadge(status, c) {
  switch (status) {
    case 'pass':
      return c.green('PASS')
    case 'warn':
      return c.yellow('WARN')
    case 'fail':
      return c.red('FAIL')
    default:
      return c.gray('SKIP')
  }
}

function wrapText(str, maxWidth) {
  const words = String(str || '').split(/\s+/).filter(Boolean)
  const out = []
  let line = ''
  for (const w of words) {
    if (!line) {
      line = w
    } else if (line.length + 1 + w.length <= maxWidth) {
      line += ` ${w}`
    } else {
      out.push(line)
      line = w
    }
  }
  if (line) out.push(line)
  return out
}

function padRight(str, len) {
  const s = String(str)
  return s.length >= len ? s : s + ' '.repeat(len - s.length)
}

function renderSectionChecks(title, section, c) {
  const lines = []
  lines.push(`  ${c.bold(title)} ${c.dim(`(${section.score}/100)`)}`)
  for (const check of section.checks) {
    const badge = formatBadge(check.status, c)
    const label = padRight(check.label, 30)
    const pts = c.dim(`${String(check.points).padStart(2)}/${String(check.maxPoints).padEnd(2)}`)
    lines.push(`    ${badge}  ${c.white(label)} ${pts}  ${check.summary}`)
  }

  // Compact AI bot matrix for live audits when robots.txt was inspected
  if (section.mode === 'live' && section.details?.robots && !section.details.robots.challenged) {
    const botChips = section.details.robots.bots.map((b) =>
      b.allowed ? c.green(`+${b.name}`) : c.red(`x${b.name}`),
    )
    lines.push(`    ${c.dim('Bots:')} ${botChips.join('  ')}`)
  }

  return lines
}

export function renderTerminalReport(report, options = {}) {
  const useColor = Boolean(options.color)
  const c = createStyler(useColor)
  const rule = c.gray('─'.repeat(76))
  const lines = []

  const scoreColor = report.score >= 80 ? c.green : report.score >= 60 ? c.yellow : c.red
  const grade = gradeForScore(report.score)
  const modeTag =
    report.mode === 'combined'
      ? 'LIVE + LOCAL'
      : report.mode === 'live'
        ? 'LIVE SITE'
        : 'LOCAL REPO'

  lines.push('')
  lines.push(
    `  ${c.bold(c.brightBlue('seo-agent-check'))} ${c.dim(`v${report.version}`)}  ${c.gray('|')}  ${c.bold(report.target)}  ${c.dim(`[${modeTag} · ${report.elapsedMs}ms]`)}`,
  )
  lines.push(`  ${rule}`)
  lines.push(
    `  ${c.bold('SEO & AI-Search Score:')}  ${scoreColor(c.bold(`${report.score}/100`))} ${c.dim(`(${grade})`)}   ${renderScoreBar(report.score, c)}`,
  )
  lines.push('')

  if (report.live) {
    lines.push(...renderSectionChecks(`Live Site (${report.live.url})`, report.live, c))
    lines.push('')
  }

  if (report.local) {
    const d = report.local.detected
    lines.push(
      ...renderSectionChecks(
        `Local Repo (${d.frameworkLabel} · ${d.contentDir}/ · ${d.postsAudited} posts)`,
        report.local,
        c,
      ),
    )
    lines.push('')
  }

  lines.push(`  ${c.bold('Top 3 Fixes')}`)
  if (report.topFixes.length === 0) {
    lines.push(`    ${c.green('No critical issues detected. Your SEO & AI-search baseline looks solid.')}`)
  } else {
    report.topFixes.forEach((fix, idx) => {
      const tag =
        fix.impact === 'high'
          ? c.red('HIGH')
          : fix.impact === 'medium'
            ? c.yellow('MED ')
            : c.cyan('LOW ')
      lines.push(`    ${c.bold(`${idx + 1}.`)} [${tag}] ${c.bold(fix.title)}`)
      for (const wrapped of wrapText(fix.action, 76)) {
        lines.push(`       ${c.dim(wrapped)}`)
      }
    })
  }

  lines.push('')
  lines.push(`  ${rule}`)
  lines.push(`  ${c.dim(GITHUB_CTA_LINE)}`)
  lines.push('')

  return lines.join('\n')
}
