// RFC 9309 robots.txt parser focused on AI search crawler access.

export const AI_CRAWLERS = [
  { name: 'GPTBot', owner: 'OpenAI', role: 'ChatGPT & OpenAI web crawl' },
  { name: 'OAI-SearchBot', owner: 'OpenAI', role: 'ChatGPT Search indexing' },
  { name: 'PerplexityBot', owner: 'Perplexity', role: 'Perplexity AI Search' },
  { name: 'ClaudeBot', owner: 'Anthropic', role: 'Claude search & citations' },
  { name: 'Google-Extended', owner: 'Google', role: 'Gemini & AI grounding' },
]

/**
 * Parse robots.txt into rule groups and sitemap URLs.
 */
export function parseRobotsTxt(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n')
  const groups = []
  const sitemaps = []

  let currentGroup = null
  let lastDirectiveWasAgent = false

  for (const rawLine of lines) {
    const noComment = rawLine.replace(/#.*$/, '').trim()
    if (!noComment) {
      lastDirectiveWasAgent = false
      continue
    }

    const colonIdx = noComment.indexOf(':')
    if (colonIdx === -1) continue

    const field = noComment.slice(0, colonIdx).trim().toLowerCase()
    const value = noComment.slice(colonIdx + 1).trim()

    if (field === 'sitemap') {
      if (value && /^https?:\/\//i.test(value) && !sitemaps.includes(value)) {
        sitemaps.push(value)
      }
      continue
    }

    if (field === 'user-agent') {
      const agent = value.toLowerCase()
      if (!agent) continue
      if (!currentGroup || !lastDirectiveWasAgent) {
        currentGroup = { agents: [agent], rules: [] }
        groups.push(currentGroup)
      } else {
        currentGroup.agents.push(agent)
      }
      lastDirectiveWasAgent = true
      continue
    }

    if (field === 'allow' || field === 'disallow') {
      if (!currentGroup) continue
      lastDirectiveWasAgent = false
      // Empty Disallow means allow everything; skip empty rule per RFC 9309.
      if (!value) continue
      currentGroup.rules.push({
        type: field,
        pattern: value,
      })
    } else {
      lastDirectiveWasAgent = false
    }
  }

  return { groups, sitemaps }
}

function matchesRobotsPattern(pattern, targetPath) {
  if (!pattern) return false
  const hasEndAnchor = pattern.endsWith('$')
  const cleanPattern = hasEndAnchor ? pattern.slice(0, -1) : pattern
  const escaped = cleanPattern
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
  const regex = new RegExp(`^${escaped}${hasEndAnchor ? '$' : ''}`)
  return regex.test(targetPath)
}

/**
 * Evaluate whether a crawler is allowed to fetch targetPath (default '/').
 * Implements RFC 9309: exact user-agent group(s) take precedence over '*',
 * longest matching rule wins, and Allow beats Disallow on equal match length.
 */
export function evaluateBotAccess(parsed, botName, targetPath = '/') {
  const lower = botName.toLowerCase()
  const exactGroups = parsed.groups.filter((g) => g.agents.includes(lower))
  const wildcardGroups = parsed.groups.filter((g) => g.agents.includes('*'))

  const activeGroups = exactGroups.length > 0 ? exactGroups : wildcardGroups
  const matchedBy = exactGroups.length > 0 ? 'specific' : wildcardGroups.length > 0 ? 'wildcard' : 'default'

  let bestRule = null
  for (const group of activeGroups) {
    for (const rule of group.rules) {
      if (!matchesRobotsPattern(rule.pattern, targetPath)) continue
      const len = rule.pattern.length
      if (!bestRule || len > bestRule.len || (len === bestRule.len && rule.type === 'allow')) {
        bestRule = { type: rule.type, pattern: rule.pattern, len }
      }
    }
  }

  const allowed = bestRule ? bestRule.type === 'allow' : true
  return {
    bot: botName,
    allowed,
    status: allowed
      ? 'allowed'
      : matchedBy === 'specific'
        ? 'blocked'
        : 'blocked_by_wildcard',
    matchedBy,
    rule: bestRule ? `${bestRule.type === 'allow' ? 'Allow' : 'Disallow'}: ${bestRule.pattern}` : null,
  }
}

export function auditRobotsForAiCrawlers(robotsText) {
  const parsed = parseRobotsTxt(robotsText)
  const bots = AI_CRAWLERS.map((crawler) => ({
    ...crawler,
    ...evaluateBotAccess(parsed, crawler.name, '/'),
  }))
  const googlebot = evaluateBotAccess(parsed, 'Googlebot', '/')
  const blockedBots = bots.filter((b) => !b.allowed)

  return {
    bots,
    googlebot,
    blockedCount: blockedBots.length,
    allowedCount: bots.length - blockedBots.length,
    sitemaps: parsed.sitemaps,
  }
}
