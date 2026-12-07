// Live public website SEO & AI-Search readiness audit (<5s, zero API keys, SSRF-safe).

import { looksLikeHtml, parseHtmlSignals } from './html-audit.mjs'
import { auditRobotsForAiCrawlers } from './robots.mjs'
import { parseSitemapXml, selectPriorityChildSitemaps } from './sitemap.mjs'
import { normalizeTargetUrl, resolvePublicAddress, safeFetch } from './ssrf.mjs'

function makeCheck(id, label, status, points, maxPoints, summary, detail = null) {
  return { id, label, status, points, maxPoints, summary, detail }
}

function makeFix(impact, pointsLost, area, title, action) {
  return { impact, pointsLost, area, title, action }
}

export async function auditLiveSite(target, options = {}) {
  const startedAt = Date.now()
  const timeoutMs = Math.min(Math.max(Number(options.timeoutMs) || 3200, 1000), 10000)
  const nowMs = typeof options.nowMs === 'number' ? options.nowMs : Date.now()

  const norm = normalizeTargetUrl(target)
  if (!norm.ok) {
    return {
      ok: false,
      error: norm.reason,
      detail: norm.detail,
      target,
      elapsedMs: Date.now() - startedAt,
    }
  }

  // Fast pre-flight SSRF & DNS check before fanning out parallel fetches.
  if (typeof options.fetchImpl !== 'function') {
    const resolved = await resolvePublicAddress(norm.url.hostname, options.lookupImpl)
    if (!resolved.ok) {
      return {
        ok: false,
        error: resolved.reason,
        detail: resolved.detail,
        target: norm.url.toString(),
        elapsedMs: Date.now() - startedAt,
      }
    }
  } else {
    // Still enforce blocked hostnames & private IP literals when fetchImpl is injected in tests.
    const probe = await safeFetch(norm.url.toString(), {
      fetchImpl: async () => ({ ok: true, status: 200, bodyText: '', headers: {} }),
    })
    if (!probe.ok) {
      return {
        ok: false,
        error: probe.reason,
        detail: probe.detail,
        target: norm.url.toString(),
        elapsedMs: Date.now() - startedAt,
      }
    }
  }

  const origin = norm.url.origin
  const homeUrl = norm.url.toString()
  const robotsUrl = `${origin}/robots.txt`
  const llmsUrl = `${origin}/llms.txt`
  const sitemapUrl = `${origin}/sitemap.xml`

  const fetchOpts = {
    timeoutMs,
    fetchImpl: options.fetchImpl,
    lookupImpl: options.lookupImpl,
  }

  const [homeRes, robotsRes, llmsRes, sitemapRes] = await Promise.all([
    safeFetch(homeUrl, { ...fetchOpts, maxBytes: 768 * 1024 }),
    safeFetch(robotsUrl, { ...fetchOpts, maxBytes: 256 * 1024, accept: 'text/plain,*/*;q=0.8' }),
    safeFetch(llmsUrl, { ...fetchOpts, maxBytes: 256 * 1024, accept: 'text/plain,text/markdown,*/*;q=0.8' }),
    safeFetch(sitemapUrl, { ...fetchOpts, maxBytes: 768 * 1024, accept: 'application/xml,text/xml,*/*;q=0.8' }),
  ])

  // If homepage itself failed with SSRF/redirect_blocked, fail closed immediately.
  if (!homeRes.ok && (homeRes.reason === 'private_ip' || homeRes.reason === 'redirect_blocked')) {
    return {
      ok: false,
      error: homeRes.reason,
      detail: homeRes.detail,
      target: homeUrl,
      elapsedMs: Date.now() - startedAt,
    }
  }

  // Parse robots.txt
  const robotsPresent =
    robotsRes.ok &&
    robotsRes.status === 200 &&
    !robotsRes.challenged &&
    !looksLikeHtml(robotsRes.bodyText) &&
    robotsRes.bodyText.trim().length > 0
  const robotsChallenged = Boolean(robotsRes.ok && robotsRes.challenged)
  const robotsAudit = robotsPresent
    ? auditRobotsForAiCrawlers(robotsRes.bodyText)
    : auditRobotsForAiCrawlers('')

  // Parse sitemap (fallback to robots.txt Sitemap: directive if /sitemap.xml 404s or returns HTML)
  let activeSitemapUrl = sitemapUrl
  let activeSitemapRes = sitemapRes
  let parsedSitemap =
    sitemapRes.ok && sitemapRes.status === 200 && !sitemapRes.challenged
      ? parseSitemapXml(sitemapRes.bodyText, nowMs)
      : { valid: false, kind: 'unknown', urlCount: 0, childSitemaps: [], newestLastmod: null, daysSinceLastmod: null }

  const remainingBudget = () => Math.max(0, 4400 - (Date.now() - startedAt))

  if (!parsedSitemap.valid && robotsAudit.sitemaps.length > 0 && remainingBudget() > 600) {
    const candidate = robotsAudit.sitemaps[0]
    if (candidate !== sitemapUrl) {
      const altRes = await safeFetch(candidate, {
        ...fetchOpts,
        timeoutMs: Math.min(timeoutMs, remainingBudget()),
        maxBytes: 768 * 1024,
        accept: 'application/xml,text/xml,*/*;q=0.8',
      })
      if (altRes.ok && altRes.status === 200 && !altRes.challenged) {
        const altParsed = parseSitemapXml(altRes.bodyText, nowMs)
        if (altParsed.valid) {
          activeSitemapUrl = candidate
          activeSitemapRes = altRes
          parsedSitemap = altParsed
        }
      }
    }
  }

  // If sitemap is a <sitemapindex>, inspect up to 2 priority child sitemaps within time budget
  let childUrlCount = 0
  let childNewestMs = parsedSitemap.newestLastmod ? Date.parse(parsedSitemap.newestLastmod) : null
  let childSitemapsChecked = 0
  if (
    parsedSitemap.valid &&
    parsedSitemap.kind === 'sitemapindex' &&
    parsedSitemap.childSitemaps.length > 0 &&
    remainingBudget() > 600
  ) {
    const children = selectPriorityChildSitemaps(parsedSitemap.childSitemaps, 2)
    const childBudget = Math.min(1400, remainingBudget())
    const childResults = await Promise.all(
      children.map((c) =>
        safeFetch(c.loc, {
          ...fetchOpts,
          timeoutMs: childBudget,
          maxBytes: 768 * 1024,
          accept: 'application/xml,text/xml,*/*;q=0.8',
        }),
      ),
    )
    for (const cr of childResults) {
      if (!cr.ok || cr.status !== 200 || cr.challenged) continue
      const cp = parseSitemapXml(cr.bodyText, nowMs)
      if (!cp.valid) continue
      childSitemapsChecked++
      childUrlCount += cp.urlCount
      if (cp.newestLastmod) {
        const ms = Date.parse(cp.newestLastmod)
        if (Number.isFinite(ms) && (childNewestMs === null || ms > childNewestMs)) {
          childNewestMs = ms
        }
      }
    }
  }

  const effectiveUrlCount =
    parsedSitemap.kind === 'sitemapindex' ? childUrlCount : parsedSitemap.urlCount
  const effectiveNewestLastmod =
    childNewestMs !== null ? new Date(childNewestMs).toISOString().slice(0, 10) : parsedSitemap.newestLastmod
  const effectiveDaysSinceLastmod =
    childNewestMs !== null
      ? Math.max(0, Math.floor((nowMs - childNewestMs) / 86_400_000))
      : parsedSitemap.daysSinceLastmod

  // Parse /llms.txt
  const llmsChallenged = Boolean(llmsRes.ok && llmsRes.challenged)
  const llmsPresent =
    llmsRes.ok &&
    llmsRes.status === 200 &&
    !llmsChallenged &&
    llmsRes.bodyText.trim().length > 0 &&
    !looksLikeHtml(llmsRes.bodyText)
  const llmsBytes = llmsPresent ? Buffer.byteLength(llmsRes.bodyText, 'utf8') : null
  const llmsLinks = llmsPresent ? (llmsRes.bodyText.match(/\[[^\]]+\]\(https?:\/\/[^)]+\)/g) || []).length : 0

  // Parse homepage HTML
  const homeChallenged = Boolean(homeRes.ok && homeRes.challenged)
  const homeOk = homeRes.ok && homeRes.status >= 200 && homeRes.status < 400 && !homeChallenged
  const htmlSignals = homeOk ? parseHtmlSignals(homeRes.bodyText) : null
  const finalUrl = (homeRes.ok && homeRes.finalUrl) || homeUrl

  // Score & build checks (100 points total across 8 focused checks)
  const checks = []
  const fixes = []

  // 1. AI Search Crawlers in robots.txt (25 pts: 5 pts each for 5 AI bots)
  if (robotsChallenged) {
    checks.push(
      makeCheck(
        'robots_ai_bots',
        'AI crawlers (robots.txt)',
        'skip',
        15,
        25,
        'WAF challenge on /robots.txt (unable to inspect)',
        { challenged: true },
      ),
    )
  } else {
    const pts = robotsAudit.allowedCount * 5
    const blockedNames = robotsAudit.bots.filter((b) => !b.allowed).map((b) => b.name)
    const status =
      blockedNames.length === 0 ? 'pass' : blockedNames.length <= 2 ? 'warn' : 'fail'
    const summary =
      blockedNames.length === 0
        ? robotsPresent
          ? '5/5 AI crawlers allowed in /robots.txt'
          : '5/5 allowed by default (no /robots.txt found)'
        : blockedNames.length === 5
          ? '5/5 AI crawlers blocked in /robots.txt'
          : `${blockedNames.length}/5 blocked: ${blockedNames.join(', ')}`
    checks.push(
      makeCheck('robots_ai_bots', 'AI crawlers (robots.txt)', status, pts, 25, summary, {
        present: robotsPresent,
        bots: robotsAudit.bots,
      }),
    )
    if (blockedNames.length > 0) {
      fixes.push(
        makeFix(
          'high',
          25 - pts,
          'AI Search',
          `Unblock ${blockedNames.join(', ')} in /robots.txt`,
          `Allow AI search crawlers in robots.txt (e.g. User-agent: ${blockedNames[0]} / Allow: /) so ChatGPT, Perplexity, and Claude can index and cite your pages.`,
        ),
      )
    }
  }

  // 2. /llms.txt manifest (10 pts)
  if (llmsChallenged) {
    checks.push(makeCheck('llms_txt', '/llms.txt manifest', 'skip', 5, 10, 'WAF challenge on /llms.txt'))
  } else if (llmsPresent) {
    const kb = (llmsBytes / 1024).toFixed(1)
    checks.push(
      makeCheck(
        'llms_txt',
        '/llms.txt manifest',
        'pass',
        10,
        10,
        `Present (${kb} KB${llmsLinks > 0 ? `, ${llmsLinks} links` : ''})`,
        { found: true, bytes: llmsBytes, links: llmsLinks },
      ),
    )
  } else {
    checks.push(
      makeCheck('llms_txt', '/llms.txt manifest', 'fail', 0, 10, 'Missing at /llms.txt', {
        found: false,
        status: llmsRes.ok ? llmsRes.status : llmsRes.reason,
      }),
    )
    fixes.push(
      makeFix(
        'medium',
        10,
        'AI Search',
        'Add /llms.txt at your site root',
        'Publish a concise Markdown /llms.txt listing your product summary, docs, pricing, and top evergreen guides so LLMs ingest canonical links cleanly.',
      ),
    )
  }

  // 3. /sitemap.xml presence & freshness (15 pts: 8 presence + 7 freshness)
  if (activeSitemapRes.ok && activeSitemapRes.challenged) {
    checks.push(makeCheck('sitemap_freshness', 'Sitemap & freshness', 'skip', 8, 15, 'WAF challenge on sitemap'))
  } else if (!parsedSitemap.valid) {
    checks.push(
      makeCheck('sitemap_freshness', 'Sitemap & freshness', 'fail', 0, 15, 'Missing or invalid /sitemap.xml', {
        found: false,
        url: activeSitemapUrl,
      }),
    )
    fixes.push(
      makeFix(
        'high',
        15,
        'Crawl & Freshness',
        'Publish a valid XML sitemap at /sitemap.xml',
        'Generate /sitemap.xml with <lastmod> ISO timestamps and reference Sitemap: in /robots.txt.',
      ),
    )
  } else {
    let pts = 8
    let freshLabel = 'no <lastmod> dates'
    let status = 'warn'
    if (effectiveDaysSinceLastmod !== null) {
      if (effectiveDaysSinceLastmod <= 30) {
        pts += 7
        freshLabel = `last fresh page ${effectiveDaysSinceLastmod}d ago (${effectiveNewestLastmod})`
        status = 'pass'
      } else if (effectiveDaysSinceLastmod <= 90) {
        pts += 4
        freshLabel = `last fresh page ${effectiveDaysSinceLastmod}d ago (${effectiveNewestLastmod}, aging)`
        status = 'warn'
      } else {
        freshLabel = `stale: last fresh page ${effectiveDaysSinceLastmod}d ago (${effectiveNewestLastmod})`
        status = 'fail'
      }
    }
    const childCount = parsedSitemap.childSitemaps.length
    const urlLabel =
      parsedSitemap.kind === 'sitemapindex'
        ? `${childCount} child sitemap${childCount === 1 ? '' : 's'} (${effectiveUrlCount} URLs sampled)`
        : `${effectiveUrlCount} URLs`
    checks.push(
      makeCheck('sitemap_freshness', 'Sitemap & freshness', status, pts, 15, `${urlLabel}, ${freshLabel}`, {
        found: true,
        url: activeSitemapUrl,
        kind: parsedSitemap.kind,
        urlCount: effectiveUrlCount,
        childSitemapCount: parsedSitemap.childSitemaps.length,
        childSitemapsChecked,
        newestLastmod: effectiveNewestLastmod,
        daysSinceLastmod: effectiveDaysSinceLastmod,
      }),
    )
    if (pts < 15) {
      const reason =
        effectiveDaysSinceLastmod === null
          ? 'Add <lastmod> timestamps to /sitemap.xml'
          : `Sitemap has gone silent (${effectiveDaysSinceLastmod}d since last fresh page)`
      fixes.push(
        makeFix(
          effectiveDaysSinceLastmod !== null && effectiveDaysSinceLastmod > 90 ? 'high' : 'medium',
          15 - pts,
          'Freshness',
          reason,
          'Ship fresh, search-intent articles regularly and emit accurate <lastmod> timestamps in /sitemap.xml.',
        ),
      )
    }
  }

  // Homepage HTML checks (50 pts total)
  if (!homeOk || !htmlSignals) {
    const errSummary = homeChallenged
      ? 'Homepage blocked by bot/WAF challenge'
      : homeRes.ok
        ? `Homepage returned HTTP ${homeRes.status}`
        : `Homepage fetch failed (${homeRes.reason})`
    checks.push(makeCheck('homepage_html', 'Homepage HTML', 'fail', 0, 50, errSummary))
    fixes.push(
      makeFix(
        'high',
        50,
        'Crawlability',
        `Make ${homeUrl} reachable with HTTP 200 plain HTML`,
        `Server returned ${errSummary}. Ensure crawlers receive a fast HTTP 200 HTML response without JS-only gates.`,
      ),
    )
  } else {
    // 4. <title> tag (8 pts)
    let titlePts = 0
    let titleStatus = 'fail'
    let titleSummary = 'Missing <title>'
    if (htmlSignals.title) {
      if (htmlSignals.isBoilerplateTitle) {
        titlePts = 2
        titleStatus = 'fail'
        titleSummary = `Default boilerplate title: "${htmlSignals.title}"`
      } else if (htmlSignals.titleLength >= 25 && htmlSignals.titleLength <= 70) {
        titlePts = 8
        titleStatus = 'pass'
        titleSummary = `${htmlSignals.titleLength} chars ("${htmlSignals.title.slice(0, 52)}${htmlSignals.title.length > 52 ? '...' : ''}")`
      } else {
        titlePts = 5
        titleStatus = 'warn'
        titleSummary = `${htmlSignals.titleLength} chars (aim for 30-65 chars)`
      }
    }
    checks.push(
      makeCheck('html_title', 'Homepage <title>', titleStatus, titlePts, 8, titleSummary, {
        title: htmlSignals.title,
        length: htmlSignals.titleLength,
      }),
    )
    if (titlePts < 8) {
      fixes.push(
        makeFix(
          titlePts <= 2 ? 'high' : 'low',
          8 - titlePts,
          'On-Page SEO',
          titlePts === 0
            ? 'Add a unique <title> tag to the homepage'
            : htmlSignals.isBoilerplateTitle
              ? `Replace default starter <title> ("${htmlSignals.title}")`
              : `Tighten homepage <title> length (${htmlSignals.titleLength} chars)`,
          'Write a clear 35-60 char <title> naming your product and primary search keyword.',
        ),
      )
    }

    // 5. <meta name="description"> (7 pts)
    let descPts = 0
    let descStatus = 'fail'
    let descSummary = 'Missing <meta name="description">'
    if (htmlSignals.metaDescription) {
      if (htmlSignals.metaDescriptionLength >= 60 && htmlSignals.metaDescriptionLength <= 170) {
        descPts = 7
        descStatus = 'pass'
        descSummary = `${htmlSignals.metaDescriptionLength} chars`
      } else {
        descPts = 4
        descStatus = 'warn'
        descSummary = `${htmlSignals.metaDescriptionLength} chars (aim for 70-160 chars)`
      }
    }
    checks.push(
      makeCheck('meta_description', 'Meta description', descStatus, descPts, 7, descSummary, {
        description: htmlSignals.metaDescription,
        length: htmlSignals.metaDescriptionLength,
      }),
    )
    if (descPts < 7) {
      fixes.push(
        makeFix(
          descPts === 0 ? 'medium' : 'low',
          7 - descPts,
          'On-Page SEO',
          descPts === 0
            ? 'Add <meta name="description"> to homepage'
            : `Adjust meta description length (${htmlSignals.metaDescriptionLength} chars)`,
          'Add a specific 110-155 char <meta name="description"> summarizing what your product does and who it is for.',
        ),
      )
    }

    // 6. Single <h1> (10 pts)
    let h1Pts = 0
    let h1Status = 'fail'
    let h1Summary = '0 <h1> tags found in server HTML'
    if (htmlSignals.h1Count === 1) {
      h1Pts = 10
      h1Status = 'pass'
      const sample = htmlSignals.h1s[0]
      h1Summary = `1 <h1> ("${sample.slice(0, 48)}${sample.length > 48 ? '...' : ''}")`
    } else if (htmlSignals.h1Count > 1) {
      h1Pts = 4
      h1Status = 'warn'
      h1Summary = `${htmlSignals.h1Count} <h1> tags (expected exactly 1)`
    } else if (htmlSignals.isLikelyJsShell) {
      h1Summary = '0 <h1> tags (empty JS SPA shell; AI bots do not run JS)'
    }
    checks.push(
      makeCheck('single_h1', 'Single <h1> heading', h1Status, h1Pts, 10, h1Summary, {
        count: htmlSignals.h1Count,
        h1s: htmlSignals.h1s.slice(0, 5),
        isLikelyJsShell: htmlSignals.isLikelyJsShell,
      }),
    )
    if (h1Pts < 10) {
      fixes.push(
        makeFix(
          h1Pts === 0 ? 'high' : 'medium',
          10 - h1Pts,
          'Structure',
          htmlSignals.h1Count === 0
            ? htmlSignals.isLikelyJsShell
              ? 'Server-render your homepage HTML and primary <h1>'
              : 'Add a single <h1> headline to your homepage'
            : `Consolidate ${htmlSignals.h1Count} homepage <h1> tags into one`,
          htmlSignals.h1Count === 0
            ? 'Ensure server HTML contains exactly one descriptive <h1> so Google and non-JS AI crawlers read your core topic.'
            : 'Keep one <h1> for the primary hero headline and change secondary headings to <h2>.',
        ),
      )
    }

    // 7. JSON-LD structured schema (10 pts)
    let ldPts = 0
    let ldStatus = 'fail'
    let ldSummary = 'No JSON-LD <script type="application/ld+json"> found'
    if (htmlSignals.jsonLd.types.length > 0 && htmlSignals.jsonLd.invalidBlocks === 0) {
      ldPts = 10
      ldStatus = 'pass'
      ldSummary = `Valid JSON-LD (${htmlSignals.jsonLd.types.slice(0, 5).join(', ')})`
    } else if (htmlSignals.jsonLd.types.length > 0 && htmlSignals.jsonLd.invalidBlocks > 0) {
      ldPts = 6
      ldStatus = 'warn'
      ldSummary = `${htmlSignals.jsonLd.types.join(', ')} (${htmlSignals.jsonLd.invalidBlocks} invalid block)`
    } else if (htmlSignals.jsonLd.blocks > 0) {
      ldPts = 2
      ldStatus = 'fail'
      ldSummary = `${htmlSignals.jsonLd.blocks} JSON-LD block(s) failed JSON.parse`
    }
    checks.push(
      makeCheck('json_ld', 'JSON-LD schema', ldStatus, ldPts, 10, ldSummary, htmlSignals.jsonLd),
    )
    if (ldPts < 10) {
      fixes.push(
        makeFix(
          'medium',
          10 - ldPts,
          'Structured Data',
          ldPts === 0 ? 'Add Organization / WebSite JSON-LD schema' : 'Fix invalid JSON-LD block syntax',
          'Embed a valid <script type="application/ld+json"> with Organization and SoftwareApplication/WebSite @type fields.',
        ),
      )
    }

    // 8. Canonical + Open Graph tags (15 pts: 6 canonical + 3 og:title + 3 og:description + 3 og:image)
    let metaPts = 0
    const missingSocial = []
    if (htmlSignals.canonical) metaPts += 6
    else missingSocial.push('canonical')
    if (htmlSignals.og.title) metaPts += 3
    else missingSocial.push('og:title')
    if (htmlSignals.og.description) metaPts += 3
    else missingSocial.push('og:description')
    if (htmlSignals.og.image) metaPts += 3
    else missingSocial.push('og:image')

    const metaStatus = metaPts === 15 ? 'pass' : metaPts >= 9 ? 'warn' : 'fail'
    const metaSummary =
      missingSocial.length === 0
        ? 'canonical + og:title + og:description + og:image present'
        : `Missing: ${missingSocial.join(', ')}`
    checks.push(
      makeCheck('canonical_og', 'Canonical & Open Graph', metaStatus, metaPts, 15, metaSummary, {
        canonical: htmlSignals.canonical,
        og: htmlSignals.og,
        twitterCard: htmlSignals.twitterCard,
      }),
    )
    if (missingSocial.length > 0) {
      fixes.push(
        makeFix(
          !htmlSignals.canonical ? 'medium' : 'low',
          15 - metaPts,
          'Canonical & Social',
          `Add missing ${missingSocial.join(', ')} tag(s)`,
          'Set <link rel="canonical"> to your preferred HTTPS URL plus og:title, og:description, and og:image.',
        ),
      )
    }

    // Hard warning if homepage has noindex
    if (htmlSignals.hasNoindex) {
      fixes.unshift(
        makeFix(
          'high',
          50,
          'Indexing',
          'Remove noindex from homepage <meta name="robots">',
          `Homepage declares "${htmlSignals.metaRobots}", which tells search engines not to index your site.`,
        ),
      )
    }
  }

  let totalPoints = checks.reduce((s, c) => s + c.points, 0)
  const maxPoints = checks.reduce((s, c) => s + c.maxPoints, 0)
  if (htmlSignals?.hasNoindex) {
    totalPoints = Math.min(totalPoints, 25)
  }
  const score = maxPoints > 0 ? Math.round((totalPoints / maxPoints) * 100) : 0

  const impactRank = { high: 3, medium: 2, low: 1 }
  fixes.sort((a, b) => b.pointsLost - a.pointsLost || (impactRank[b.impact] ?? 0) - (impactRank[a.impact] ?? 0))

  return {
    ok: true,
    mode: 'live',
    target: norm.url.hostname,
    url: finalUrl,
    statusCode: homeRes.ok ? homeRes.status : null,
    elapsedMs: Date.now() - startedAt,
    score,
    checks,
    fixes,
    details: {
      robots: {
        present: robotsPresent,
        challenged: robotsChallenged,
        bots: robotsAudit.bots,
        googlebot: robotsAudit.googlebot,
        sitemaps: robotsAudit.sitemaps,
      },
      llmsTxt: {
        found: llmsPresent,
        challenged: llmsChallenged,
        bytes: llmsBytes,
        links: llmsLinks,
      },
      sitemap: {
        found: parsedSitemap.valid,
        url: activeSitemapUrl,
        kind: parsedSitemap.kind,
        urlCount: effectiveUrlCount,
        childSitemapCount: parsedSitemap.childSitemaps.length,
        newestLastmod: effectiveNewestLastmod,
        daysSinceLastmod: effectiveDaysSinceLastmod,
      },
      html: htmlSignals,
    },
  }
}
