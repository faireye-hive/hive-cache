import test from 'node:test';
import assert from 'node:assert/strict';
import { boundedInteger, CACHE_LIMITS, createCacheWritePolicy, resolveServerHost,
  securityHeaders, validateReputationUpdates } from '../serverSecurity.js';

const token = 'fixture-only-token-not-a-production-secret';

function request({
  host = 'localhost:5174', peer = '127.0.0.1', protocol = 'http', ...headers
} = {}) {
  return { headers: { host, ...headers }, socket: { remoteAddress: peer }, protocol };
}

test('regular installations listen locally and opt-in hosts/Render remain supported', () => {
  assert.equal(resolveServerHost({}), '127.0.0.1');
  assert.equal(resolveServerHost({ RENDER: 'true' }), '0.0.0.0');
  assert.equal(resolveServerHost({ RENDER: 'true', HIVE_CACHE_HOST: '::1' }), '::1');
});

test('write authorization recognizes same-origin local browser and loopback CLI', () => {
  const allowsWrite = createCacheWritePolicy({ bindHost: '127.0.0.1' });
  assert.equal(allowsWrite(request()), true);
  assert.equal(allowsWrite(request({
    'sec-fetch-site': 'same-origin', origin: 'http://localhost:5174',
  })), true);
  assert.equal(allowsWrite(request({
    host: '[::1]:3000', peer: '::1', origin: 'http://[::1]:3000',
  })), true);
  assert.equal(allowsWrite(request({ host: '127.0.0.1:3000', peer: '::ffff:127.0.0.1' })), true);
});

test('local-write mode is unavailable for public or forwarded connections', () => {
  const allowsWrite = createCacheWritePolicy({ bindHost: '127.0.0.1' });
  for (const context of [
    { peer: '192.0.2.10' },
    { host: 'dashboard.example' },
    { 'x-forwarded-for': '192.0.2.10' },
    { 'x-forwarded-proto': 'https' },
    { origin: 'https://other.example' },
    { 'sec-fetch-site': 'cross-site' },
  ]) assert.equal(allowsWrite(request(context)), false);
  assert.equal(createCacheWritePolicy({ bindHost: '0.0.0.0' })(request()), false);
});

test('configured admin token replaces implicit local authorization', () => {
  assert.throws(() => createCacheWritePolicy({ bindHost: '127.0.0.1', adminToken: 'short' }));
  const allowsWrite = createCacheWritePolicy({ bindHost: '0.0.0.0', adminToken: token });
  assert.equal(allowsWrite(request()), false);
  assert.equal(allowsWrite(request({ authorization: 'Bearer unrelated-token' })), false);
  assert.equal(allowsWrite(request({ authorization: `Bearer ${token}` })), true);
  assert.equal(allowsWrite(request({
    host: 'dashboard.example', peer: '192.0.2.10', authorization: `Bearer ${token}`,
  })), true);
});

test('both numeric query and JSON input obey the same integer limits', () => {
  assert.equal(boundedInteger('168', CACHE_LIMITS.hafsqlHours), 168);
  assert.equal(boundedInteger(20, CACHE_LIMITS.rpcPosts), 20);
  for (const input of [null, undefined, '0', 61, '-1', '2.5', '2 days', true, ['2'], {}]) {
    assert.equal(boundedInteger(input, CACHE_LIMITS.rpcPosts), null);
  }
});

test('only bounded valid account-score data may enter the shared reputation cache', () => {
  assert.equal(validateReputationUpdates({ 'sample.user': 72, moderator: -3 }), true);
  for (const input of [null, [], {}, { moderator: '72' }, { moderator: 72.5 },
    { moderator: 1001 }, { Moderator: 70 }, { 'sample.user': undefined }]) {
    assert.equal(validateReputationUpdates(input), false);
  }
});

test('production browser policy keeps active resources same-origin', () => {
  const csp = securityHeaders['Content-Security-Policy'].split('; ');
  for (const directive of ["script-src 'self'", "script-src-attr 'none'", "font-src 'self'",
    "object-src 'none'", "frame-ancestors 'none'", "base-uri 'none'"]) {
    assert.ok(csp.includes(directive), directive);
  }
  assert.equal(securityHeaders['X-Content-Type-Options'], 'nosniff');
});
