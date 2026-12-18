import { createHash, timingSafeEqual } from 'node:crypto';

const LOOPBACK_BINDINGS = new Set(['127.0.0.1', '::1']);
const LOOPBACK_PEERS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOOPBACK_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i;
const TOKEN = /^[A-Za-z0-9._~+\/-]{32,256}={0,2}$/;
const AUTHOR = /^(?=.{3,16}$)[a-z][a-z0-9-]+[a-z0-9](?:\.[a-z][a-z0-9-]+[a-z0-9])*$/;
const PROXY_HEADERS = /^(?:forwarded|x-forwarded(?:-|$)|x-real-ip$|cf-connecting-ip$|fly-client-ip$|true-client-ip$)/i;

export const CACHE_LIMITS = Object.freeze({
  hafsqlHours: 168,
  hafsqlPosts: 100_000,
  rpcPosts: 60,
  reputationSync: 200,
  reputationUpdates: 2_500,
});

export const securityHeaders = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self'",
    "script-src-attr 'none'",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self'",
    "img-src 'self' data: blob: https://wsrv.nl https://images.hive.blog",
    "connect-src 'self' https://api.hive.blog https://api.openhive.network https://api.deathwing.me https://hive-api.arcange.eu https://rpc.mahdiyari.info",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; '),
});

export function resolveServerHost(env = process.env) {
  return env.HIVE_CACHE_HOST || (env.RENDER === 'true' ? '0.0.0.0' : '127.0.0.1');
}

function sha256(value) {
  return createHash('sha256').update(value, 'utf8').digest();
}

function isSameBrowserOrigin(headers, protocol = 'http') {
  const fetchSite = headers['sec-fetch-site'];
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') return false;
  if (headers.origin === undefined) return true;
  try {
    const origin = new URL(headers.origin);
    return typeof headers.origin === 'string' && origin.origin === headers.origin
      && origin.origin === new URL(`${protocol}://${headers.host}`).origin;
  } catch {
    return false;
  }
}

export function createCacheWritePolicy({ bindHost, adminToken = '' }) {
  if (adminToken && !TOKEN.test(adminToken)) {
    throw new Error('HIVE_CACHE_ADMIN_TOKEN must be a long bearer token (at least 32 characters); generate a random token.');
  }
  const expected = adminToken ? sha256(adminToken) : null;
  return function cacheWritesAllowed(req) {
    const headers = req.headers;
    if (!isSameBrowserOrigin(headers, req.protocol)) return false;

    const auth = headers.authorization;
    if (auth !== undefined || expected) {
      const supplied = typeof auth === 'string' && /^Bearer (\S+)$/i.exec(auth)?.[1];
      return !!(expected && supplied && TOKEN.test(supplied)
        && timingSafeEqual(expected, sha256(supplied)));
    }

    // Trust a direct local connection only. Never infer it from a forwarding proxy.
    return LOOPBACK_BINDINGS.has(bindHost)
      && LOOPBACK_PEERS.has(req.socket?.remoteAddress)
      && typeof headers.host === 'string' && LOOPBACK_HOST.test(headers.host)
      && !Object.keys(headers).some((name) => PROXY_HEADERS.test(name));
  };
}

export function boundedInteger(value, max) {
  if (!(typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value)))) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 1 && number <= max ? number : null;
}

export function validateReputationUpdates(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  const entries = Object.entries(value);
  return entries.length > 0 && entries.length <= CACHE_LIMITS.reputationUpdates
    && entries.every(([author, score]) => AUTHOR.test(author)
      && Number.isSafeInteger(score) && score >= -1000 && score <= 1000);
}
