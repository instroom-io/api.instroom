// utils/rapidApiLimiter.js
// Tracks monthly RapidAPI call count in Redis.
// Refuses calls that would go past the hard cap:
//   RAPIDAPI_MONTHLY_CAP   included in the plan, default 30,000
//   RAPIDAPI_OVERAGE_CAP   paid extra calls allowed on top, default 6,000 (0 = none)

const { getRedis, readyRedis } = require('./redis');

function envInt(name, fallback) {
  const value = parseInt(process.env[name], 10);
  return value >= 0 ? value : fallback;
}

const MONTHLY_CAP = envInt('RAPIDAPI_MONTHLY_CAP', 30000);
const OVERAGE_CAP = envInt('RAPIDAPI_OVERAGE_CAP', 6000);
const HARD_CAP = MONTHLY_CAP + OVERAGE_CAP;
const BILLING_CYCLE_DAY = parseInt(process.env.RAPIDAPI_BILLING_DAY, 10) || 16;

/**
 * Returns the start date of the current billing cycle based on BILLING_CYCLE_DAY.
 * e.g. if BILLING_CYCLE_DAY=16 and today is Apr 20 → Apr 16
 *      if BILLING_CYCLE_DAY=16 and today is Apr 10 → Mar 16
 */
function billingCycleStart() {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const d = now.getUTCDate();

  if (d >= BILLING_CYCLE_DAY) {
    return new Date(Date.UTC(y, m, BILLING_CYCLE_DAY));
  }
  return new Date(Date.UTC(y, m - 1, BILLING_CYCLE_DAY));
}

/**
 * Returns the Redis key for the current billing cycle, e.g. "rapidapi:calls:2026-03-16"
 */
function monthlyKey() {
  const start = billingCycleStart();
  const y = start.getUTCFullYear();
  const m = String(start.getUTCMonth() + 1).padStart(2, '0');
  const d = String(start.getUTCDate()).padStart(2, '0');
  return `rapidapi:calls:${y}-${m}-${d}`;
}

/**
 * Returns seconds until the next billing cycle reset date (used as Redis TTL).
 */
function secondsUntilEndOfCycle() {
  const now = new Date();
  const start = billingCycleStart();
  const nextReset = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, BILLING_CYCLE_DAY));
  return Math.ceil((nextReset - now) / 1000);
}

// Checks the hard cap and adds to every counter in one atomic step, so
// simultaneous requests (or several instances) can't slip past the cap together.
// KEYS[1] is the cycle total; the rest are breakdown counters.
const RESERVE_SCRIPT = `
local used = tonumber(redis.call('GET', KEYS[1]) or '0')
if used + tonumber(ARGV[1]) > tonumber(ARGV[2]) then return 0 end
for _, key in ipairs(KEYS) do
  redis.call('INCRBY', key, ARGV[1])
  redis.call('EXPIRE', key, ARGV[3])
end
return 1
`;

function limitError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

/**
 * Reserves `amount` RapidAPI calls. Call this before every RapidAPI request.
 * Throws a 429 error if they would take the cycle past HARD_CAP, and a 503 if
 * the count can't be checked: an uncounted call could be billed past the cap.
 * @param {string} [tag] - Optional tag for per-endpoint tracking (e.g. 'instroomApp', 'instroomExtension')
 * @param {number} [amount=1] - Number of calls to reserve
 * @param {string} [subtag] - Optional subtag for granular breakdown within a tag (e.g. 'users', 'hashtags')
 */
async function checkAndIncrement(tag, amount = 1, subtag) {
  const key = monthlyKey();
  const keys = [key];
  if (tag) keys.push(`${key}:${tag}`);
  if (tag && subtag) keys.push(`${key}:${tag}:${subtag}`);

  let reserved;
  try {
    const client = await readyRedis();
    if (!client) throw new Error('Redis is not configured or not reachable');
    reserved = await client.eval(RESERVE_SCRIPT, keys.length, ...keys, amount, HARD_CAP, secondsUntilEndOfCycle());
  } catch (err) {
    console.error('[RapidAPI Limiter] Cannot check usage, refusing the call:', err.message);
    throw limitError(503, 'Lookups are temporarily unavailable. Please try again shortly.');
  }

  if (!reserved) {
    const nextReset = billingCycleStart();
    nextReset.setUTCMonth(nextReset.getUTCMonth() + 1);
    throw limitError(429, `Monthly RapidAPI limit of ${HARD_CAP} calls reached. Resets on ${nextReset.toISOString().split('T')[0]}.`);
  }
}

/**
 * Returns the current month's call count, remaining quota, and per-endpoint breakdown.
 */
async function getStats() {
  const client = getRedis();
  const key = monthlyKey();

  try {
    if (!client) throw new Error('Redis not configured');
    if (client.status === 'wait') await client.connect().catch(() => {});

    // Fetch all counters in a single pipeline
    const pipe = client.pipeline();
    pipe.get(key);
    pipe.get(`${key}:instroomApp`);
    pipe.get(`${key}:instroomExtension`);
    pipe.get(`${key}:instroomApp:users`);
    pipe.get(`${key}:instroomApp:similar`);
    pipe.get(`${key}:instroomApp:hashtags`);
    pipe.get(`${key}:instroomApp:locations`);
    pipe.get(`${key}:instroomApp:posts`);
    const results = await pipe.exec();

    const parse = (i) => parseInt(results[i][1], 10) || 0;
    const used = parse(0);
    const overageUsed = Math.max(0, used - MONTHLY_CAP);
    const baseUsed = Math.min(used, MONTHLY_CAP);

    const start = billingCycleStart();
    const nextReset = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, BILLING_CYCLE_DAY));

    return {
      used,
      cap: MONTHLY_CAP,
      remaining: Math.max(0, MONTHLY_CAP - baseUsed),
      hardCap: HARD_CAP,
      totalRemaining: Math.max(0, HARD_CAP - used),
      overage: {
        cap: OVERAGE_CAP,
        used: overageUsed,
        remaining: Math.max(0, OVERAGE_CAP - overageUsed),
      },
      cycleStart: start.toISOString().split('T')[0],
      cycleEnd: nextReset.toISOString().split('T')[0],
      breakdown: {
        instroomApp: {
          total: parse(1),
          users: parse(3),
          similar: parse(4),
          hashtags: parse(5),
          locations: parse(6),
          posts: parse(7),
        },
        instroomExtension: parse(2),
      }
    };
  } catch {
    return { used: null, cap: MONTHLY_CAP, remaining: null, hardCap: HARD_CAP, overage: { cap: OVERAGE_CAP, used: null, remaining: null }, breakdown: null, error: 'Redis unavailable' };
  }
}

module.exports = { checkAndIncrement, getStats };
