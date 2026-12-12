// utils/cache.js
// Two-level cache: a small in-memory copy (fast, per instance) in front of
// Redis (survives restarts and deploys, shared by every instance).
//
//   CACHE_TTL_MS        in-memory lifetime, default 5 minutes
//   CACHE_REDIS_TTL_S   Redis lifetime, default 24 hours
//
// Redis is optional: if it's slow or down, reads skip it after a short wait
// and writes are dropped, so a Redis problem never fails a request.

const { readyRedis } = require('./redis');

const store = new Map();
const TTL = parseInt(process.env.CACHE_TTL_MS, 10) || 5 * 60 * 1000;
const REDIS_TTL_S = parseInt(process.env.CACHE_REDIS_TTL_S, 10) || 24 * 60 * 60;
const REDIS_READ_TIMEOUT_MS = 500;
const PREFIX = 'cache:';

function memGet(key) {
  const entry = store.get(key);
  if (!entry) return null;
  if (Date.now() - entry.ts > entry.ttl) {
    store.delete(key);
    return null;
  }
  return entry.data;
}

function memSet(key, data, ttl = TTL) {
  store.set(key, { data, ts: Date.now(), ttl });
}

function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(null), ms).unref())]);
}

/** Cached value or null. Memory first, then Redis (which refills memory). */
async function get(key) {
  const hit = memGet(key);
  if (hit !== null) return hit;

  try {
    const raw = await withTimeout(
      readyRedis().then((r) => (r ? r.get(PREFIX + key) : null)),
      REDIS_READ_TIMEOUT_MS
    );
    if (!raw) return null;
    const data = JSON.parse(raw);
    memSet(key, data);
    return data;
  } catch {
    return null;
  }
}

/** Stores in memory now and in Redis in the background. */
function set(key, data, ttl = TTL) {
  memSet(key, data, ttl);
  readyRedis()
    .then((r) => r && r.set(PREFIX + key, JSON.stringify(data), 'EX', REDIS_TTL_S))
    .catch(() => {});
}

function del(key) {
  store.delete(key);
  readyRedis().then((r) => r && r.del(PREFIX + key)).catch(() => {});
}

function flush() {
  store.clear();
}

// Evict expired in-memory entries periodically to prevent memory growth.
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of store) {
    if (now - entry.ts > entry.ttl) store.delete(key);
  }
}, 10 * 60 * 1000).unref();

module.exports = { get, set, del, flush };
