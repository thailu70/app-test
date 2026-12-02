const jwt = require('jsonwebtoken');
const { DB } = require('../db');

function resolveJwtSecret() {
  if (process.env.JWT_SECRET && process.env.JWT_SECRET.trim().length > 0) {
    return process.env.JWT_SECRET.trim();
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('[FATAL SECURITY ERROR] JWT_SECRET environment variable is missing in production environment. A secure key must be provided.');
  }
  return 'transport_navigator_ethiopia_secret_key_vps_2026';
}

const JWT_SECRET = resolveJwtSecret();
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '30d';

function signToken(payload, options = {}) {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: options.expiresIn || JWT_EXPIRES_IN });
}

function verifyToken(token) {
  if (!token) return null;
  try {
    return jwt.verify(token, JWT_SECRET);
  } catch (err) {
    return null;
  }
}

/**
 * Authentication Middleware: Extracts and validates Bearer token
 */
async function resolveActivePrincipal(token) {
  const decoded = verifyToken(token);
  if (!decoded || typeof decoded.id !== 'string' || !decoded.id) return null;
  // Privileged browser sessions are intentionally shorter than passenger/driver sessions.
  if (String(decoded.role || '').toUpperCase() === 'ADMIN' &&
      (!Number.isFinite(Number(decoded.iat)) || Date.now() / 1000 - Number(decoded.iat) > 8 * 60 * 60)) return null;
  // Recruitment credentials can only be used by the dedicated onboarding router.
  if (decoded.scope !== undefined || decoded.aud === 'routepass-onboarding') return null;
  if (!await require('../services/account-sessions').sessionIsCurrent(decoded)) return null;
  // A retained deletion receipt permanently revokes credentials, even if an
  // operator later changes the tombstone's status by mistake.
  if (await require('../services/account-deletion').isAccountClosed(decoded.id, String(decoded.role || '').toUpperCase())) return null;

  if (String(decoded.role || '').toUpperCase() === 'COMPANY') {
    const company = await DB.prepare("SELECT id, name, phone, representative_name, status FROM transport_companies WHERE id = ? AND status = 'ACTIVE'").get(decoded.id);
    if (!company) return null;
    if (!(await require('../services/onboarding').isOperationallyEligible(company.id, 'COMPANY'))) return null;
    return {
      ...decoded,
      id: company.id,
      role: 'COMPANY',
      companyId: company.id,
      companyName: company.name,
      fullName: company.representative_name || company.name,
      phone: company.phone || ''
    };
  }

  const user = await DB.prepare("SELECT id, role, fullName, phone, status, companyId FROM users WHERE id = ? AND status = 'ACTIVE'").get(decoded.id);
  if (!user || !['ADMIN', 'DRIVER', 'PASSENGER'].includes(String(user.role || '').toUpperCase())) return null;
  if (String(decoded.role || '').toUpperCase() !== String(user.role).toUpperCase()) return null;
  if (user.role === 'DRIVER' && !(await require('../services/onboarding').isOperationallyEligible(user.id, 'DRIVER'))) return null;
  return { ...decoded, ...user, role: String(user.role).toUpperCase() };
}

async function authenticate(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({
      success: false,
      error: 'Authentication required. Please provide a valid Bearer token.'
    });
  }

  const token = authHeader.split(' ')[1];
  try {
    const principal = await resolveActivePrincipal(token);
    if (!principal) {
      return res.status(401).json({
        success: false,
        error: 'Invalid, expired, or inactive account.'
      });
    }
    req.user = principal;
    return next();
  } catch (err) {
    console.error('[Auth] active-account check failed:', err);
    return res.status(503).json({
      success: false,
      error: 'Authentication is temporarily unavailable.'
    });
  }
}

/**
 * Role Isolation Guard: Ensures the authenticated user has one of the allowed roles
 */
function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user || !req.user.role) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required.'
      });
    }

    const userRole = req.user.role.toUpperCase();
    const normalizedAllowed = allowedRoles.map(r => r.toUpperCase());

    if (!normalizedAllowed.includes(userRole)) {
      return res.status(403).json({
        success: false,
        error: `Forbidden: Access restricted. Required role: [${allowedRoles.join(', ')}], current role: ${req.user.role}`
      });
    }

    next();
  };
}

module.exports = {
  JWT_SECRET,
  signToken,
  verifyToken,
  resolveActivePrincipal,
  authenticate,
  requireRole
};
