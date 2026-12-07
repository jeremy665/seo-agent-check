// Public programmatic API & target router for seo-agent-check.

import { existsSync } from 'node:fs'
import { auditLiveSite } from './live-audit.mjs'
import { auditLocalRepo, detectLocalRepoConfig } from './local-audit.mjs'
import { GITHUB_CTA_LINE, GITHUB_CTA_URL, gradeForScore, renderTerminalReport } from './render.mjs'

export const VERSION = '0.1.0'

export { auditLiveSite } from './live-audit.mjs'
export { auditLocalRepo, detectLocalRepoConfig } from './local-audit.mjs'
export { detectFrameworkFromPaths, FRAMEWORK_DEFAULTS, parseFrontmatter } from './frameworks.mjs'
export { parseHtmlSignals } from './html-audit.mjs'
export { AI_CRAWLERS, auditRobotsForAiCrawlers, evaluateBotAccess, parseRobotsTxt } from './robots.mjs'
export { parseSitemapXml } from './sitemap.mjs'
export { isBlockedHostname, isPrivateIp, normalizeTargetUrl, resolvePublicAddress, safeFetch } from './ssrf.mjs'
export { GITHUB_CTA_LINE, GITHUB_CTA_URL, gradeForScore, renderTerminalReport } from './render.mjs'

export function classifyTarget(raw) {
  const val = String(raw || '').trim()
  if (!val) return 'local'
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(val)) return 'live'
  if (val.startsWith('.') || val.startsWith('/') || val.startsWith('~') || val.includes('\\')) {
    return 'local'
  }
  if (existsSync(val)) return 'local'
  return 'live'
}

/**
 * Run a live site audit, local repo audit, or combined audit.
 * @param {string | string[]} targets - Single target (domain or local path) or [path, domain] pair.
 * @param {object} options
 */
export async function runAudit(targets, options = {}) {
  const startedAt = Date.now()
  const list = Array.isArray(targets)
    ? targets.filter(Boolean)
    : targets
      ? [targets]
      : ['.']

  let liveTarget = options.liveUrl || null
  let localTarget = options.localPath || null

  for (const item of list) {
    const kind = classifyTarget(item)
    if (kind === 'live' && !liveTarget) liveTarget = item
    else if (kind === 'local' && !localTarget) localTarget = item
  }

  if (!liveTarget && !localTarget) {
    localTarget = '.'
  }

  const [liveResult, localResult] = await Promise.all([
    liveTarget ? auditLiveSite(liveTarget, options) : Promise.resolve(null),
    localTarget ? auditLocalRepo(localTarget, options) : Promise.resolve(null),
  ])

  if (liveResult && !liveResult.ok) {
    return {
      ok: false,
      schemaVersion: '1.0',
      version: VERSION,
      mode: localResult ? 'combined' : 'live',
      target: liveTarget,
      error: liveResult.error,
      detail: liveResult.detail,
      elapsedMs: Date.now() - startedAt,
    }
  }

  if (localResult && !localResult.ok) {
    return {
      ok: false,
      schemaVersion: '1.0',
      version: VERSION,
      mode: liveResult ? 'combined' : 'local',
      target: localTarget,
      error: localResult.error,
      detail: localResult.detail,
      elapsedMs: Date.now() - startedAt,
    }
  }

  const mode = liveResult && localResult ? 'combined' : liveResult ? 'live' : 'local'
  const score =
    mode === 'combined'
      ? Math.round((liveResult.score + localResult.score) / 2)
      : liveResult
        ? liveResult.score
        : localResult.score

  const impactRank = { high: 3, medium: 2, low: 1 }
  const allFixes = [
    ...(liveResult?.fixes ?? []),
    ...(localResult?.fixes ?? []),
  ].sort((a, b) => b.pointsLost - a.pointsLost || (impactRank[b.impact] ?? 0) - (impactRank[a.impact] ?? 0))

  const topFixes = allFixes.slice(0, 3)

  const displayTarget =
    mode === 'combined'
      ? `${localResult.target} + ${liveResult.target}`
      : liveResult
        ? liveResult.target
        : localResult.target

  return {
    ok: true,
    schemaVersion: '1.0',
    version: VERSION,
    mode,
    target: displayTarget,
    elapsedMs: Date.now() - startedAt,
    score,
    grade: gradeForScore(score),
    live: liveResult,
    local: localResult,
    topFixes,
    cta: {
      message: GITHUB_CTA_LINE,
      url: GITHUB_CTA_URL,
    },
  }
}
