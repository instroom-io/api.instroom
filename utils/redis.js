// utils/redis.js
// One shared Redis connection for the cache and the RapidAPI limiter.
// Commands fail fast when Redis is down (no offline queue), and callers
// fall back to working without it.

const Redis = require('ioredis');

let client;

function getRedis() {
  if (!process.env.REDIS_HOST) return null;
  if (!client) {
    client = new Redis({
      host: process.env.REDIS_HOST,
      port: parseInt(process.env.REDIS_PORT, 10) || 6379,
      password: process.env.REDIS_PASSWORD || undefined,
      lazyConnect: true,
      enableOfflineQueue: false,
      connectTimeout: 5000,
      maxRetriesPerRequest: 1,
    });
    client.on('error', (err) => {
      console.error('[Redis] error:', err.message);
    });
  }
  return client;
}

/** Connected client, or null if Redis isn't configured or can't be reached. */
async function readyRedis() {
  const c = getRedis();
  if (!c) return null;
  if (c.status === 'ready') return c;
  try {
    if (c.status === 'wait' || c.status === 'end') await c.connect();
    else await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Redis connect timeout')), 2000);
      c.once('ready', () => { clearTimeout(t); resolve(); });
    });
    return c;
  } catch {
    return null;
  }
}

module.exports = { getRedis, readyRedis };
