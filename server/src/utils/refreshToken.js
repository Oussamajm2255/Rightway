const crypto = require('crypto');
const pool = require('../db/pool');

const REFRESH_TOKEN_BYTES = 48; // 48 random bytes = 96 hex chars
const REFRESH_TOKEN_DAYS = 7; // "Rester connecté": a week, renewed on every use

// On a weak mobile network the answer to a refresh can be lost, leaving the phone
// with the previous token. It stays usable for this long after being replaced.
const REUSE_GRACE_MS = 60 * 60 * 1000;

// ── Token generation ─────────────────────────────────────────────

function generateRefreshToken() {
  const rawToken = crypto.randomBytes(REFRESH_TOKEN_BYTES).toString('hex');
  const hashedToken = crypto.createHash('sha256').update(rawToken).digest('hex');
  return { rawToken, hashedToken };
}

// ── Persistence ───────────────────────────────────────────────────

async function storeRefreshToken(userId, hashedToken, deviceName, deviceId) {
  const expiresAt = new Date(Date.now() + REFRESH_TOKEN_DAYS * 24 * 60 * 60 * 1000);
  await pool.query(
    `INSERT INTO refresh_tokens (user_id, token_hash, device_name, device_id, expires_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [userId, hashedToken, deviceName || null, deviceId || null, expiresAt]
  );
}

async function findAndValidateRefreshToken(hashedToken) {
  const { rows } = await pool.query(
    `SELECT rt.*, u.is_active AS user_active, u.email, u.role
     FROM refresh_tokens rt
     JOIN users u ON u.id = rt.user_id
     WHERE rt.token_hash = $1`,
    [hashedToken]
  );
  if (rows.length === 0) return null;

  const token = rows[0];

  // Check if this token was already rotated (replaced by a newer one).
  // This is a potential token-theft signal — the legitimate client would
  // have discarded the old token after rotation.
  if (token.revoked && token.replaced_by) {
    if (token.user_active && await isInGracePeriod(token)) return token;
    return { ...token, error: 'TOKEN_REUSED' };
  }
  if (token.revoked) return { ...token, error: 'TOKEN_REVOKED' };
  if (!token.user_active) return { ...token, error: 'USER_INACTIVE' };
  if (new Date(token.expires_at) < new Date()) return { ...token, error: 'TOKEN_EXPIRED' };

  return token;
}

// Replaced moments ago by a token that nobody has used or signed out yet
async function isInGracePeriod(token) {
  if (Date.now() - new Date(token.last_used_at).getTime() > REUSE_GRACE_MS) return false;
  const { rows } = await pool.query(
    'SELECT 1 FROM refresh_tokens WHERE token_hash = $1 AND NOT revoked AND expires_at > NOW()',
    [token.replaced_by]
  );
  return rows.length > 0;
}

// ── Rotation ──────────────────────────────────────────────────────

// Only the first rotation is recorded, so reusing a token never extends its grace period
async function rotateRefreshToken(oldHashed, newHashed) {
  await pool.query(
    `UPDATE refresh_tokens SET revoked = TRUE, replaced_by = $1, last_used_at = NOW()
     WHERE token_hash = $2 AND replaced_by IS NULL`,
    [newHashed, oldHashed]
  );
}

// ── Revocation ────────────────────────────────────────────────────

async function revokeAllUserTokens(userId) {
  await pool.query(
    `UPDATE refresh_tokens SET revoked = TRUE WHERE user_id = $1 AND revoked = FALSE`,
    [userId]
  );
}

// Signs the device out: the token, and any other one issued to the same device
async function revokeTokenByHash(hashedToken) {
  await pool.query(
    `UPDATE refresh_tokens SET revoked = TRUE
     WHERE token_hash = $1
        OR (user_id, device_id) IN (SELECT user_id, device_id FROM refresh_tokens WHERE token_hash = $1)`,
    [hashedToken]
  );
}

// ── Housekeeping ──────────────────────────────────────────────────

async function cleanupExpiredTokens() {
  await pool.query(
    `DELETE FROM refresh_tokens WHERE expires_at < NOW() - INTERVAL '7 days'`
  );
}

module.exports = {
  generateRefreshToken,
  storeRefreshToken,
  findAndValidateRefreshToken,
  rotateRefreshToken,
  revokeAllUserTokens,
  revokeTokenByHash,
  cleanupExpiredTokens,
  REFRESH_TOKEN_DAYS,
};
