// utils/accessGate.js
// Who may call the profile lookup routes.
//
//   INSTROOM_API_KEY      shared with the Instroom app's server, which counts
//                         extension credits before calling here
//   LOOKUP_REQUIRE_KEY    "true" = refuse callers without the key, except
//                         browsers on LOOKUP_ALLOWED_ORIGINS
//   LOOKUP_ALLOWED_ORIGINS  the Instroom web app's own origins (comma-separated);
//                         its influencer list still calls this API directly
//
// Leave LOOKUP_REQUIRE_KEY off until users have the extension version that goes
// through the app (1.5+): older versions call this API directly.
// An Origin header can be faked outside a browser, so this stops the old
// extension and casual use, not a determined scraper.

const crypto = require('crypto');

const DEFAULT_ORIGINS = 'https://instroom.io,https://www.instroom.io,https://staging-instroom.vercel.app';

const digest = (value) => crypto.createHash('sha256').update(value).digest();

/** True when the request carries the shared key. */
function hasValidKey(req) {
  const expected = process.env.INSTROOM_API_KEY;
  const given = req.get('x-instroom-key');
  if (!expected || !given) return false;
  return crypto.timingSafeEqual(digest(given), digest(expected));
}

function isAllowedOrigin(req) {
  const allowed = (process.env.LOOKUP_ALLOWED_ORIGINS || DEFAULT_ORIGINS).split(',').map((o) => o.trim());
  return allowed.includes(req.get('origin'));
}

function requireLookupAccess(req, res, next) {
  if (process.env.LOOKUP_REQUIRE_KEY !== 'true' || hasValidKey(req) || isAllowedOrigin(req)) return next();
  res.status(403).json({ message: 'Please update the Instroom extension to keep checking profiles.' });
}

module.exports = { hasValidKey, requireLookupAccess };
