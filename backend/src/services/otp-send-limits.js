'use strict';

const crypto = require('crypto');
const { DB } = require('../db');
const { JWT_SECRET } = require('../middleware/auth');

const WINDOW_MS = 15 * 60 * 1000;
const COOLDOWN_MS = 60 * 1000;
const MAX_SENDS = 3;
const schemaPromises = new WeakMap();
let reservationCount = 0;

async function ensureOtpSendLimitSchema(db = DB) {
  if (!schemaPromises.has(db)) {
    const pending = db.prepare(`CREATE TABLE IF NOT EXISTS auth_otp_send_limits (
      phone_key VARCHAR(64) PRIMARY KEY, window_started_ms BIGINT NOT NULL,
      send_count INTEGER NOT NULL, last_sent_ms BIGINT NOT NULL
    )`).run().then(() => db.prepare('CREATE INDEX IF NOT EXISTS idx_auth_otp_send_limits_last_sent ON auth_otp_send_limits(last_sent_ms)').run())
      .catch(error => { schemaPromises.delete(db); throw error; });
    schemaPromises.set(db, pending);
  }
  await schemaPromises.get(db);
}

/** Call inside the same transaction that creates the OTP challenge. */
async function reserveOtpSendInTransaction(tx, phone, now = Date.now()) {
  reservationCount++;
  if (reservationCount % 100 === 0) {
    await tx.prepare('DELETE FROM auth_otp_send_limits WHERE last_sent_ms<?').run(now - 30 * 24 * 60 * 60 * 1000);
  }
  const key = crypto.createHmac('sha256', JWT_SECRET).update('otp-send:' + phone).digest('hex');
  if (tx.isPostgres) await tx.prepare('SELECT pg_advisory_xact_lock(hashtext(?))').get(key);
  const suffix = tx.isPostgres ? ' FOR UPDATE' : '';
  const current = await tx.prepare('SELECT window_started_ms,send_count,last_sent_ms FROM auth_otp_send_limits WHERE phone_key=?' + suffix).get(key);
  let started = Number(current?.window_started_ms || 0);
  let count = Number(current?.send_count || 0);
  let last = Number(current?.last_sent_ms || 0);
  if (!current || now < started || now - started >= WINDOW_MS) { started = now; count = 0; last = 0; }
  if (last && now - last < COOLDOWN_MS) return { allowed: false, retryAfterSeconds: Math.ceil((COOLDOWN_MS - (now - last)) / 1000) };
  if (count >= MAX_SENDS) return { allowed: false, retryAfterSeconds: Math.ceil((started + WINDOW_MS - now) / 1000) };
  if (current) {
    await tx.prepare('UPDATE auth_otp_send_limits SET window_started_ms=?,send_count=?,last_sent_ms=? WHERE phone_key=?')
      .run(started, count + 1, now, key);
  } else {
    await tx.prepare('INSERT INTO auth_otp_send_limits(phone_key,window_started_ms,send_count,last_sent_ms) VALUES(?,?,?,?)')
      .run(key, started, count + 1, now);
  }
  return { allowed: true };
}

module.exports = { ensureOtpSendLimitSchema, reserveOtpSendInTransaction };
