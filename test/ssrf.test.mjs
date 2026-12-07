import assert from 'node:assert/strict'
import test from 'node:test'
import {
  auditLiveSite,
  isBlockedHostname,
  isPrivateIp,
  normalizeTargetUrl,
  resolvePublicAddress,
  safeFetch,
} from '../src/index.mjs'

test('isPrivateIp blocks IPv4 loopback, RFC 1918, metadata, CGNAT, multicast, reserved', () => {
  const blocked = [
    '0.0.0.0',
    '10.0.0.1',
    '10.255.255.254',
    '100.64.0.1',
    '100.127.255.254',
    '127.0.0.1',
    '127.0.0.53',
    '127.1',
    '0177.0.0.1',
    '0x7f000001',
    '2130706433',
    '169.254.169.254',
    '172.16.0.1',
    '172.31.255.254',
    '192.168.0.1',
    '192.168.1.42',
    '192.0.2.1',
    '198.18.0.1',
    '224.0.0.1',
    '240.0.0.1',
    '255.255.255.255',
  ]
  for (const ip of blocked) {
    assert.equal(isPrivateIp(ip), true, `Expected ${ip} to be blocked as private`)
  }
})

test('isPrivateIp blocks IPv6 loopback, ULA, link-local, IPv4-mapped, NAT64, 6to4, Teredo', () => {
  const blocked = [
    '::',
    '::1',
    '[::1]',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    'fe80::1%eth0',
    'ff02::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:169.254.169.254',
    '::ffff:10.0.0.1',
    '64:ff9b::127.0.0.1',
    '64:ff9b::169.254.169.254',
    '2002:7f00:0001::1',
    '2001:db8::1',
    '2001:0000::1',
    'not-an-ip',
    '',
  ]
  for (const ip of blocked) {
    assert.equal(isPrivateIp(ip), true, `Expected IPv6 ${ip} to be blocked`)
  }
})

test('isPrivateIp allows genuinely public IPv4 and IPv6 addresses', () => {
  const allowed = [
    '1.1.1.1',
    '8.8.8.8',
    '93.184.216.34',
    '104.21.48.10',
    '172.15.0.1',
    '172.32.0.1',
    '100.63.255.254',
    '100.128.0.1',
    '2606:4700:4700::1111',
    '2001:4860:4860::8888',
  ]
  for (const ip of allowed) {
    assert.equal(isPrivateIp(ip), false, `Expected public IP ${ip} to be allowed`)
  }
})

test('isBlockedHostname rejects localhost, metadata, and local suffixes', () => {
  for (const host of [
    'localhost',
    'LOCALHOST',
    'sub.localhost',
    'printer.local',
    'db.internal',
    'metadata.google.internal',
    'router.home.arpa',
  ]) {
    assert.equal(isBlockedHostname(host), true, `Expected ${host} blocked`)
  }
  assert.equal(isBlockedHostname('example.com'), false)
  assert.equal(isBlockedHostname('theseoagent.ai'), false)
})

test('normalizeTargetUrl rejects unsupported schemes and embedded credentials', () => {
  assert.equal(normalizeTargetUrl('file:///etc/passwd').ok, false)
  assert.equal(normalizeTargetUrl('ftp://example.com').ok, false)
  assert.equal(normalizeTargetUrl('gopher://127.0.0.1:70').ok, false)
  assert.equal(normalizeTargetUrl('https://user:pass@example.com').ok, false)

  const bare = normalizeTargetUrl('example.com')
  assert.equal(bare.ok, true)
  assert.equal(bare.url.toString(), 'https://example.com/')
})

test('resolvePublicAddress rejects DNS responses containing any private IP (DNS rebinding protection)', async () => {
  const mixedDns = async () => [
    { address: '93.184.216.34', family: 4 },
    { address: '10.0.0.5', family: 4 },
  ]
  const res = await resolvePublicAddress('rebind.example.com', mixedDns)
  assert.equal(res.ok, false)
  assert.equal(res.reason, 'private_ip')

  const publicDns = async () => [{ address: '93.184.216.34', family: 4 }]
  const ok = await resolvePublicAddress('public.example.com', publicDns)
  assert.equal(ok.ok, true)
  assert.equal(ok.pinned.address, '93.184.216.34')
})

test('auditLiveSite rejects private IPs, metadata IP, localhost, and file:// fail-closed', async () => {
  const targets = [
    'http://127.0.0.1:8080',
    'http://169.254.169.254/latest/meta-data/',
    'http://[::1]/',
    'http://localhost:3000',
    'http://0x7f000001/',
    'http://10.0.0.1/',
    'file:///etc/passwd',
  ]
  for (const t of targets) {
    const res = await auditLiveSite(t)
    assert.equal(res.ok, false, `Expected ${t} to be rejected`)
    assert.ok(
      ['private_ip', 'unsupported_protocol', 'invalid_url'].includes(res.error),
      `Unexpected error code ${res.error} for ${t}`,
    )
  }
})

test('safeFetch rejects private literal even when custom fetchImpl is provided', async () => {
  let called = false
  const res = await safeFetch('http://127.0.0.1/admin', {
    fetchImpl: async () => {
      called = true
      return { ok: true, status: 200, bodyText: 'secret', headers: {} }
    },
  })
  assert.equal(res.ok, false)
  assert.equal(res.reason, 'private_ip')
  assert.equal(called, false)
})
