// Zero-dependency SSRF-safe HTTP(S) client with DNS-rebinding-proof IP pinning.
// Blocks RFC 1918, loopback, link-local, cloud metadata, CGNAT, multicast,
// reserved IPv4/IPv6 ranges, IPv4-mapped/NAT64/6to4/Teredo IPv6 embeddings,
// alternative IPv4 spellings (octal/hex/decimal/short), and cross-hop private redirects.

import { lookup } from 'node:dns/promises'
import http from 'node:http'
import https from 'node:https'
import { isIP } from 'node:net'
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib'

const DEFAULT_TIMEOUT_MS = 3500
const DEFAULT_MAX_REDIRECTS = 5
const DEFAULT_MAX_BYTES = 768 * 1024
const USER_AGENT = 'seo-agent-check/0.1.0 (+https://github.com/jeremy665/seo-agent-check)'

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata',
  'instance-data',
])

export function isBlockedHostname(hostname) {
  const h = String(hostname || '').trim().toLowerCase().replace(/\.$/, '')
  if (!h) return true
  if (BLOCKED_HOSTNAMES.has(h)) return true
  if (
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h.endsWith('.home.arpa') ||
    h.endsWith('.localdomain')
  ) {
    return true
  }
  return false
}

function canonicalizeIp(addr) {
  const trimmed = String(addr || '').trim()
  if (!trimmed) return null
  const unbracketed =
    trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1) : trimmed
  const direct = isIP(unbracketed)
  if (direct === 4) return { address: unbracketed, family: 4 }
  if (direct === 6) return { address: unbracketed, family: 6 }

  // Normalize alternative IPv4 encodings (octal 0177.0.0.1, hex 0x7f000001,
  // decimal 2130706433, short 127.1) via WHATWG URL host parser.
  let hostname
  try {
    hostname = new URL(`http://${unbracketed}`).hostname
  } catch {
    return null
  }
  const inner =
    hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname
  const family = isIP(inner)
  if (family === 4) return { address: inner, family: 4 }
  if (family === 6) return { address: inner, family: 6 }
  return null
}

function isPrivateIpv4(addr) {
  const parts = addr.split('.').map(Number)
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) {
    return true
  }
  const [a, b, c] = parts
  if (a === 0) return true // 0.0.0.0/8 unspecified
  if (a === 10) return true // 10.0.0.0/8 RFC 1918
  if (a === 100 && b >= 64 && b <= 127) return true // 100.64.0.0/10 CGNAT
  if (a === 127) return true // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true // 172.16.0.0/12 RFC 1918
  if (a === 192 && b === 0 && c === 0) return true // 192.0.0.0/24 IETF protocol
  if (a === 192 && b === 0 && c === 2) return true // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 168) return true // 192.168.0.0/16 RFC 1918
  if (a === 198 && (b === 18 || b === 19)) return true // 198.18.0.0/15 benchmarking
  if (a === 198 && b === 51 && c === 100) return true // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true // multicast + reserved
  return false
}

function hextetsToIpv4(hi, lo) {
  return [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff].join('.')
}

function expandIpv6(addr) {
  const stripped = (addr.split('%')[0] ?? addr).toLowerCase()
  const parts = stripped.split('::')
  if (parts.length > 2) return null

  const toGroups = (segment) => {
    if (!segment) return []
    const groups = segment.split(':')
    if (groups.some((g) => g === '')) return null
    return groups
  }

  const left = toGroups(parts[0])
  const right = parts.length === 2 ? toGroups(parts[1]) : []
  if (!left || !right) return null

  const all = [...left, ...right]
  const hextets = []
  const push = (groups) => {
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i]
      if (g.includes('.')) {
        if (i !== groups.length - 1 || isIP(g) !== 4) return false
        const octets = g.split('.').map(Number)
        hextets.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3])
        continue
      }
      if (!/^[0-9a-f]{1,4}$/.test(g)) return false
      hextets.push(parseInt(g, 16))
    }
    return true
  }

  const consumed = all.reduce((n, g) => n + (g.includes('.') ? 2 : 1), 0)
  if (parts.length === 1) {
    if (consumed !== 8) return null
    return push(left) ? hextets : null
  }
  const fill = 8 - consumed
  if (fill < 0) return null
  if (!push(left)) return null
  for (let i = 0; i < fill; i++) hextets.push(0)
  if (!push(right)) return null
  return hextets.length === 8 ? hextets : null
}

function isPrivateIpv6(addr) {
  const hextets = expandIpv6(addr)
  if (!hextets) return true
  const [h0, h1, h2, h3, h4, h5, h6, h7] = hextets
  const firstFiveZero = h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0

  if (firstFiveZero && h5 === 0xffff) return isPrivateIpv4(hextetsToIpv4(h6, h7))
  if (firstFiveZero && h5 === 0) return isPrivateIpv4(hextetsToIpv4(h6, h7))
  if (h0 === 0x64 && h1 === 0xff9b && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
    return isPrivateIpv4(hextetsToIpv4(h6, h7))
  }
  if (h0 === 0x64 && h1 === 0xff9b && h2 === 0x0001) return true
  if (h0 === 0x2002) return isPrivateIpv4(hextetsToIpv4(h1, h2))
  if ((h0 & 0xfe00) === 0xfc00) return true // fc00::/7 unique local
  if ((h0 & 0xffc0) === 0xfe80) return true // fe80::/10 link-local
  if ((h0 & 0xff00) === 0xff00) return true // ff00::/8 multicast
  if (h0 === 0x2001 && h1 === 0x0db8) return true // documentation
  if (h0 === 0x2001 && h1 === 0x0000) return true // Teredo
  if (h0 === 0x0100 && h1 === 0 && h2 === 0 && h3 === 0) return true // discard-only
  return false
}

/**
 * Returns true if the IP literal is private, loopback, link-local, CGNAT,
 * cloud metadata, multicast, reserved, or unparseable.
 */
export function isPrivateIp(addr) {
  const canonical = canonicalizeIp(addr)
  if (!canonical) return true
  if (canonical.family === 4) return isPrivateIpv4(canonical.address)
  return isPrivateIpv6(canonical.address)
}

/**
 * Normalize a user-supplied domain or URL string into a validated public URL.
 * Bare domains default to https://. Rejects non-http(s) protocols and credentials.
 */
export function normalizeTargetUrl(raw) {
  const trimmed = String(raw || '').trim()
  if (!trimmed) return { ok: false, reason: 'invalid_url', detail: 'Empty URL' }
  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)
    ? trimmed
    : `https://${trimmed}`

  let parsed
  try {
    parsed = new URL(withScheme)
  } catch {
    return { ok: false, reason: 'invalid_url', detail: `Cannot parse URL: ${trimmed}` }
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return {
      ok: false,
      reason: 'unsupported_protocol',
      detail: `Only http:// and https:// URLs are allowed (got ${parsed.protocol})`,
    }
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'invalid_url', detail: 'URLs with embedded credentials are rejected' }
  }
  if (!parsed.hostname) {
    return { ok: false, reason: 'invalid_url', detail: 'Missing hostname' }
  }
  return { ok: true, url: parsed }
}

/**
 * Validate a hostname via direct IP check + DNS resolution.
 * Rejects if hostname is local/internal or if ANY resolved address is private.
 */
export async function resolvePublicAddress(hostname, lookupImpl = lookup) {
  if (isBlockedHostname(hostname)) {
    return { ok: false, reason: 'private_ip', detail: `Blocked local/internal host: ${hostname}` }
  }

  // Catch IP literals (including alternative IPv4 spellings like 0x7f000001 or 2130706433)
  const literal = canonicalizeIp(hostname)
  if (literal) {
    if (isPrivateIp(literal.address)) {
      return {
        ok: false,
        reason: 'private_ip',
        detail: `Private or reserved IP blocked: ${hostname} (${literal.address})`,
      }
    }
    return { ok: true, pinned: literal }
  }

  let resolved
  try {
    resolved = await lookupImpl(hostname, { all: true })
  } catch (err) {
    return {
      ok: false,
      reason: 'dns_lookup_failed',
      detail: err instanceof Error ? err.message : String(err),
    }
  }

  if (!Array.isArray(resolved) || resolved.length === 0) {
    return { ok: false, reason: 'dns_lookup_failed', detail: `No DNS records for ${hostname}` }
  }

  for (const record of resolved) {
    if (isPrivateIp(record.address)) {
      return {
        ok: false,
        reason: 'private_ip',
        detail: `Private IP blocked: ${hostname} resolved to ${record.address}`,
      }
    }
  }

  // Prefer IPv4 first when available for broader host compatibility on IPv4-only VMs.
  const preferred = resolved.find((r) => r.family === 4) ?? resolved[0]
  return { ok: true, pinned: { address: preferred.address, family: preferred.family } }
}

function decompressBody(buffer, contentEncoding, isGzipPath = false) {
  if (!buffer || buffer.length === 0) return buffer
  const enc = String(contentEncoding || '').toLowerCase().trim()
  try {
    if (enc.includes('br')) return brotliDecompressSync(buffer)
    if (enc.includes('gzip') || (isGzipPath && buffer[0] === 0x1f && buffer[1] === 0x8b)) {
      return gunzipSync(buffer)
    }
    if (enc.includes('deflate')) return inflateSync(buffer)
  } catch {
    // Return raw buffer if decompression fails on truncated/mislabeled response
  }
  return buffer
}

export function detectChallengePage({ status, body, headers }) {
  const h = headers || {}
  if (h['cf-mitigated'] && String(h['cf-mitigated']).toLowerCase().includes('challenge')) {
    return true
  }
  const head = String(body || '').slice(0, 4096).toLowerCase()
  if (
    (status === 403 || status === 503 || status === 429) &&
    (head.includes('just a moment...') ||
      head.includes('attention required! | cloudflare') ||
      head.includes('cf-browser-verification') ||
      head.includes('ddos-guard') ||
      head.includes('verify you are human'))
  ) {
    return true
  }
  return false
}

function requestWithPinnedIp(parsedUrl, pinned, options) {
  return new Promise((resolve) => {
    const isHttps = parsedUrl.protocol === 'https:'
    const mod = isHttps ? https : http
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES
    const startMs = Date.now()
    let settled = false

    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }

    const reqHeaders = {
      'User-Agent': USER_AGENT,
      Accept: options.accept || 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Encoding': 'gzip, deflate, br',
      'Accept-Language': 'en-US,en;q=0.9',
      ...(options.headers || {}),
    }

    const reqOptions = {
      protocol: parsedUrl.protocol,
      hostname: parsedUrl.hostname,
      port: parsedUrl.port ? Number(parsedUrl.port) : isHttps ? 443 : 80,
      path: `${parsedUrl.pathname}${parsedUrl.search}`,
      method: 'GET',
      headers: reqHeaders,
      servername: isHttps && !isIP(parsedUrl.hostname) ? parsedUrl.hostname : undefined,
      lookup: (_host, opts, cb) => {
        if (typeof opts === 'function') {
          opts(null, pinned.address, pinned.family)
          return
        }
        if (opts && opts.all) {
          cb(null, [{ address: pinned.address, family: pinned.family }])
          return
        }
        cb(null, pinned.address, pinned.family)
      },
    }

    const req = mod.request(reqOptions, (res) => {
      const status = res.statusCode ?? 0
      const headers = {}
      for (const [k, v] of Object.entries(res.headers)) {
        if (typeof v === 'string') headers[k.toLowerCase()] = v
        else if (Array.isArray(v)) headers[k.toLowerCase()] = v.join(', ')
      }

      if (status >= 300 && status < 400 && headers.location) {
        res.resume()
        finish({
          ok: true,
          redirect: true,
          status,
          location: headers.location,
          headers,
          elapsedMs: Date.now() - startMs,
        })
        return
      }

      const chunks = []
      let total = 0
      let truncated = false

      res.on('data', (chunk) => {
        const remaining = maxBytes - total
        if (remaining <= 0) {
          truncated = true
          res.destroy()
          return
        }
        const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk
        chunks.push(slice)
        total += slice.length
        if (chunk.length > remaining) {
          truncated = true
          res.destroy()
        }
      })

      const doneBody = () => {
        const rawBuf = Buffer.concat(chunks, total)
        const isGzipPath = parsedUrl.pathname.toLowerCase().endsWith('.gz')
        const decoded = decompressBody(rawBuf, headers['content-encoding'], isGzipPath)
        const bodyText = decoded.toString('utf8')
        finish({
          ok: true,
          redirect: false,
          status,
          headers,
          bodyText,
          bytes: decoded.length,
          truncated,
          finalUrl: parsedUrl.toString(),
          challenged: detectChallengePage({ status, body: bodyText, headers }),
          elapsedMs: Date.now() - startMs,
        })
      }

      res.on('end', doneBody)
      res.on('close', () => {
        if (truncated) doneBody()
      })
      res.on('error', (err) => {
        if (truncated) {
          doneBody()
          return
        }
        finish({
          ok: false,
          reason: 'connection_failed',
          detail: err instanceof Error ? err.message : String(err),
          elapsedMs: Date.now() - startMs,
        })
      })
    })

    const timer = setTimeout(() => {
      req.destroy()
      finish({
        ok: false,
        reason: 'timeout',
        detail: `Request timed out after ${timeoutMs}ms`,
        elapsedMs: Date.now() - startMs,
      })
    }, timeoutMs)

    req.on('error', (err) => {
      finish({
        ok: false,
        reason: 'connection_failed',
        detail: err instanceof Error ? err.message : String(err),
        elapsedMs: Date.now() - startMs,
      })
    })

    req.end()
  })
}

/**
 * SSRF-safe GET fetch with DNS IP pinning and per-hop redirect validation.
 * Supports dependency injection via options.fetchImpl / options.lookupImpl for tests.
 */
export async function safeFetch(rawUrl, options = {}) {
  if (typeof options.fetchImpl === 'function') {
    // Even in unit tests, enforce URL + IP literal checks unless explicitly bypassed.
    const norm = normalizeTargetUrl(rawUrl)
    if (!norm.ok) return norm
    if (isBlockedHostname(norm.url.hostname)) {
      return { ok: false, reason: 'private_ip', detail: `Blocked local/internal host: ${norm.url.hostname}` }
    }
    const lit = canonicalizeIp(norm.url.hostname)
    if (lit && isPrivateIp(lit.address)) {
      return { ok: false, reason: 'private_ip', detail: `Private IP blocked: ${norm.url.hostname}` }
    }
    return options.fetchImpl(norm.url.toString(), options)
  }

  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS
  let currentUrl = rawUrl
  let hops = 0
  const startedAt = Date.now()
  const totalBudgetMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS

  while (true) {
    const norm = normalizeTargetUrl(currentUrl)
    if (!norm.ok) return norm

    const resolved = await resolvePublicAddress(norm.url.hostname, options.lookupImpl)
    if (!resolved.ok) {
      return hops > 0 && resolved.reason === 'private_ip'
        ? { ok: false, reason: 'redirect_blocked', detail: `Redirect to private target blocked: ${norm.url.toString()}` }
        : resolved
    }

    const remainingMs = Math.max(400, totalBudgetMs - (Date.now() - startedAt))
    const res = await requestWithPinnedIp(norm.url, resolved.pinned, {
      ...options,
      timeoutMs: remainingMs,
    })

    if (!res.ok) return res
    if (!res.redirect) return res

    if (hops >= maxRedirects) {
      return { ok: false, reason: 'too_many_redirects', detail: `Exceeded ${maxRedirects} redirects` }
    }

    let nextUrl
    try {
      nextUrl = new URL(res.location, norm.url).toString()
    } catch {
      return { ok: false, reason: 'redirect_blocked', detail: `Invalid redirect location: ${res.location}` }
    }

    currentUrl = nextUrl
    hops++
  }
}
