// utils/accessGate.js
// Only the Instroom app's server may call this API. It counts credits and the
// budget before calling here.
//
//   INSTROOM_API_KEY      shared with the app's server, which sends it as x-instroom-key
//   LOOKUP_REQUIRE_KEY    "true" = refuse everyone without the key
//
// Turn LOOKUP_REQUIRE_KEY on once INSTROOM_API_KEY is the same here and in the
// app. Extension versions before 1.5 call this API directly and stop working.
// Web origins get no exception: anyone can send an Origin header.

const crypto = require('crypto');

const digest = (value) => crypto.createHash('sha256').update(value).digest();

/** True when the request carries the shared key. */
function hasValidKey(req) {
  const expected = process.env.INSTROOM_API_KEY;
  const given = req.get('x-instroom-key');
  if (!expected || !given) return false;
  return crypto.timingSafeEqual(digest(given), digest(expected));
}

// Totals only, no profiles and nothing paid. The app reads it without the key.
const OPEN_PATHS = ['/api/usage'];

function requireAccess(req, res, next) {
  if (process.env.LOOKUP_REQUIRE_KEY !== 'true' || OPEN_PATHS.includes(req.path) || hasValidKey(req)) return next();
  res.status(403).json({ message: 'Please update the Instroom extension to keep checking profiles.' });
}

module.exports = { hasValidKey, requireAccess };
