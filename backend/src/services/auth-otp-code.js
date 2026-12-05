'use strict';

const crypto = require('crypto');
const { JWT_SECRET } = require('../middleware/auth');
const { getTestLoginOtpConfig, isTestOtpRecordHash, testOtpCodeMatches } = require('./test-login-otp');

function otpCodeDigest(phone, purpose, code) {
  return crypto.createHmac('sha256', JWT_SECRET)
    .update(['passo-auth-otp:v1', phone, purpose, String(code)].join(':')).digest('hex');
}

function matchesAuthOtp(storedHash, phone, purpose, code) {
  if (isTestOtpRecordHash(storedHash)) {
    return testOtpCodeMatches(getTestLoginOtpConfig(), storedHash, code, phone, purpose);
  }
  if (typeof storedHash !== 'string' || !/^[a-f0-9]{64}$/.test(storedHash)) return false;
  return crypto.timingSafeEqual(Buffer.from(storedHash, 'hex'), Buffer.from(otpCodeDigest(phone, purpose, code), 'hex'));
}

module.exports = { otpCodeDigest, matchesAuthOtp };
