const express = require('express');
const router = express.Router();
const rateLimit = require('express-rate-limit');
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: process.env.NODE_ENV === 'test' ? 100 : 10, standardHeaders: true, legacyHeaders: false });
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { DB } = require('../db');
const { signToken, authenticate, JWT_SECRET } = require('../middleware/auth');
const { sendOtpSms } = require('../services/afro-sms');
const { accountPhonePolicy } = require('../services/account-phone-policy');
const { createOnboardingService, OnboardingError, isOperationallyEligible, getDriverServiceType, normalizePhone: normalizeAccountPhone } = require('../services/onboarding');
const { getTestLoginOtpConfig, testOtpRoleForPhone, storedTestOtpHash,
  isTestOtpRecordHash, isConfiguredTestOtpRecord, testOtpCodeMatches } = require('../services/test-login-otp');
const phoneSmsGateway = require('../services/phone-sms-gateway');
const { loadCredentialSnapshot } = require('../services/account-sessions');
const { ensureOtpSendLimitSchema, reserveOtpSendInTransaction } = require('../services/otp-send-limits');
const { resolveCommuteFare, saveSubscriptionTerms } = require('../services/commute-pricing');
const sha256 = value => crypto.createHash('sha256').update(String(value)).digest('hex');
const otpCodeDigest = (phone, purpose, code) => crypto.createHmac('sha256', JWT_SECRET)
  .update(['passo-auth-otp:v1', phone, purpose, String(code)].join(':')).digest('hex');
const safeHexEqual = (a, b) => typeof a === 'string' && typeof b === 'string' && /^[a-f0-9]{64}$/.test(a) && /^[a-f0-9]{64}$/.test(b) &&
  crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
const normalizePhone = value => String(value || '').trim();

function resolveAdminSecret() {
  const configured = process.env.ADMIN_REGISTRATION_SECRET;
  if (typeof configured === 'string' && configured.trim().length > 0) return configured.trim();
  if (process.env.NODE_ENV !== 'production') return crypto.randomBytes(32).toString('hex');
  throw new Error('ADMIN_REGISTRATION_SECRET must be configured before the server starts.');
}

const ADMIN_REGISTRATION_SECRET = resolveAdminSecret();

router.post('/request-otp', authLimiter, async (req, res) => {
  const submittedPhone = normalizePhone(req.body.phone), purpose = String(req.body.purpose || 'REGISTRATION').toUpperCase();
  const phone = normalizeAccountPhone(submittedPhone);
  if (!phone || !['REGISTRATION', 'LOGIN', 'CARGO_REQUEST', 'GROUP_REQUEST'].includes(purpose)) return res.status(400).json({ success: false, error: 'Phone number and OTP purpose are required.' });
  const testConfig = purpose === 'LOGIN' ? getTestLoginOtpConfig() : null;
  const testRole = testOtpRoleForPhone(testConfig, phone);
  const testMode = Boolean(testRole);
  const code = testMode ? testConfig.code : String(crypto.randomInt(100000, 1000000));
  const codeHash = testMode ? storedTestOtpHash(testConfig.codeHash) : otpCodeDigest(phone, purpose, code);
  const testDelivery = await phoneSmsGateway.getDeliveryMode();
  const phoneGatewayMode = testDelivery === 'PHONE_GATEWAY';
  if (phoneGatewayMode) await phoneSmsGateway.initPhoneSmsGatewaySchema(DB);
  const id = 'otp_' + crypto.randomUUID().replace(/-/g, '').slice(0, 20);
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  let delivery = null;
  const label = purpose === 'CARGO_REQUEST' ? 'cargo request' : purpose === 'GROUP_REQUEST' ? 'group travel request' : purpose === 'REGISTRATION' ? 'registration' : 'sign-in';
  const message = `PASSO ${label} verification code: ${code}. It expires in 10 minutes. Do not share it.`;
  await ensureOtpSendLimitSchema(DB);
  const reservation = await DB.transaction(async tx => {
    if (tx.isPostgres) await tx.prepare('SELECT pg_advisory_xact_lock(hashtext(?))').get(crypto.createHmac('sha256', JWT_SECRET).update('otp-send:' + phone).digest('hex'));
    if (phoneGatewayMode && testMode) {
      const existing = await tx.prepare("SELECT id FROM auth_otps WHERE phone=? AND purpose='LOGIN' AND code_hash=? AND verified_at IS NULL AND expires_at>? ORDER BY created_at DESC LIMIT 1")
        .get(phone, codeHash, new Date().toISOString());
      if (existing) return { alreadySent: true };
    }
    const limit = await reserveOtpSendInTransaction(tx, phone);
    if (!limit.allowed) return { retryAfterSeconds: limit.retryAfterSeconds };
    await tx.prepare('UPDATE auth_otps SET expires_at=CURRENT_TIMESTAMP,verification_token_hash=NULL WHERE phone=? AND purpose=?').run(phone, purpose);
    await tx.prepare('INSERT INTO auth_otps(id,phone,purpose,code_hash,expires_at) VALUES(?,?,?,?,?)').run(id, phone, purpose, codeHash, expiresAt);
    return { created: true };
  });
  if (reservation.alreadySent) return res.json({
    success: true, message: 'A sign-in code is already being sent or was sent. Check your SMS messages.',
    delivery: 'SENT', testMode: true, alreadySent: true
  });
  if (reservation.retryAfterSeconds) return res.set('Retry-After', String(reservation.retryAfterSeconds))
    .status(429).json({ success: false, error: 'Please wait before requesting another verification code.' });
  try { delivery = await sendOtpSms({ otpId: id, phone, code, message }); } catch (_) { delivery = null; }
  if (delivery?.sent && delivery.phoneGateway) delivery.testMode = testMode || undefined;
  if (!delivery?.sent) {
    await DB.prepare('DELETE FROM auth_otps WHERE id=? AND verified_at IS NULL').run(id);
    return res.status(503).json({ success: false, error: 'The SMS could not be sent. Please try again later.', delivery: 'FAILED' });
  }
  res.json({ success: true, message: testMode && delivery.phoneGateway ? 'Test sign-in code sent to your phone.' : testMode ? 'Test sign-in code is active for this account.' : 'Verification code sent by SMS.',
    delivery: 'SENT', testMode: testMode || undefined, testCode: process.env.NODE_ENV === 'test' && !testMode ? code : undefined });
});

router.post('/verify-otp', authLimiter, async (req, res) => {
  const submittedPhone = normalizePhone(req.body.phone), purpose = String(req.body.purpose || 'REGISTRATION').toUpperCase(), code = String(req.body.code || '').trim();
  const phone = normalizeAccountPhone(submittedPhone);
  if (!phone) return res.status(400).json({ success: false, error: 'Enter a valid mobile number.' });
  const otp = await DB.prepare('SELECT * FROM auth_otps WHERE phone IN (?,?) AND purpose=? AND verified_at IS NULL ORDER BY created_at DESC LIMIT 1')
    .get(phone, submittedPhone, purpose);
  if (!otp || Date.parse(otp.expires_at) < Date.now() || otp.attempts >= 5) return res.status(400).json({ success: false, error: 'This verification code is expired. Request a new code.' });
  const isTestRecord = isTestOtpRecordHash(otp.code_hash);
  const testConfig = isTestRecord && purpose === 'LOGIN' ? getTestLoginOtpConfig() : null;
  if (isTestRecord && !testOtpRoleForPhone(testConfig, phone)) return res.status(400).json({ success: false, error: 'This verification code is expired. Request a new code.' });
  const attempt = await DB.prepare("UPDATE auth_otps SET attempts=attempts+1 WHERE id=? AND attempts<5 AND verified_at IS NULL AND expires_at>CURRENT_TIMESTAMP").run(otp.id);
  if (attempt.changes !== 1) return res.status(400).json({ success: false, error: 'This verification code is expired. Request a new code.' });
  const validCode = isTestRecord
    ? testOtpCodeMatches(testConfig, otp.code_hash, code, phone, purpose)
    : safeHexEqual(otpCodeDigest(phone, purpose, code), otp.code_hash);
  if (!validCode) return res.status(400).json({ success: false, error: 'Incorrect verification code.' });
  const token = crypto.randomBytes(32).toString('hex');
  await DB.prepare('UPDATE auth_otps SET verified_at=CURRENT_TIMESTAMP, verification_token_hash=?,attempts=0 WHERE id=?').run(sha256(token), otp.id);
  res.json({ success: true, verificationToken: token });
});

/**
 * POST /api/auth/register
 * Register a new user (PASSENGER, DRIVER, or ADMIN).
 * Note: Admin cannot freely register - requires adminSecret.
 * Registration does NOT activate a subscription. Subscriptions start as PENDING.
 */
router.post('/register', authLimiter, async (req, res) => {
  try {
    const {
      fullName,
      phone,
      email,
      password,
      role,
      adminSecret = '',
      licenseNumber = '',
      companyName = '',
      assignedVehiclePlate = '',
      vehicleModel = '',
      vehicleType = 'MINIBUS_14',
      appliedRouteId = '',
      appliedRouteName = ''
      ,otpVerificationToken = ''
    } = req.body || {};

    if (typeof fullName !== 'string' || !fullName.trim() || typeof phone !== 'string' || !phone.trim() || !password || typeof role !== 'string' || !role.trim()) {
      return res.status(400).json({
        success: false,
        error: 'Missing required fields: fullName, phone, password, role are mandatory.'
      });
    }

    if (typeof password !== 'string' || password.length < 10) {
      return res.status(400).json({ success: false, error: 'Password must contain at least 10 characters.' });
    }

    if (Buffer.byteLength(password, 'utf8') > 72) return res.status(400).json({ success: false, error: 'Password must be at most 72 UTF-8 bytes.' });

    const normalizedRole = role.trim().toUpperCase();
    if (!['PASSENGER', 'DRIVER', 'ADMIN'].includes(normalizedRole)) {
      return res.status(400).json({
        success: false,
        error: "Invalid role. Must be 'PASSENGER', 'DRIVER', or 'ADMIN'."
      });
    }

    const normalizedPhone = require('../services/onboarding').normalizePhone(phone);
    if (!normalizedPhone) {
      return res.status(400).json({ success: false, error: 'Enter a valid Ethiopian mobile phone number.' });
    }

    // Account ownership verification is temporarily optional for passengers and
    // drivers. This policy never marks a number verified and does not apply to
    // password recovery, payment ownership proofs or provider confirmations.
    if (['PASSENGER', 'DRIVER'].includes(normalizedRole) && accountPhonePolicy({ role: normalizedRole }).phoneVerificationRequiredForRegistration) {
      const otp = await DB.prepare('SELECT id FROM auth_otps WHERE phone=? AND purpose=? AND verification_token_hash=? AND verified_at IS NOT NULL AND expires_at>CURRENT_TIMESTAMP ORDER BY created_at DESC LIMIT 1').get(phone.trim(), 'REGISTRATION', sha256(otpVerificationToken));
      if (!otp) return res.status(428).json({ success: false, error: 'Verify your phone number by SMS before completing registration.' });
      await DB.prepare('UPDATE auth_otps SET verification_token_hash=NULL WHERE id=?').run(otp.id);
    }

    // Older APKs also enter the shared application workflow. They never receive
    // an operational token or an untracked driver account from this endpoint.
    if (normalizedRole === 'DRIVER') {
      await require('../services/onboarding').initOnboardingSchema();
      let companyId = String(req.body.companyId || '').trim();
      if (!companyId && String(companyName || '').trim()) {
        const company = await DB.prepare("SELECT id FROM transport_companies WHERE LOWER(name)=LOWER(?) AND status='ACTIVE'").get(String(companyName).trim());
        if (!company) return res.status(400).json({ success: false, error: 'Choose an active transport company.' });
        companyId = company.id;
      }
      const result = await createOnboardingService().register({ ...req.body, role: 'DRIVER',
        serviceType: companyId ? 'INTERCITY' : req.body.serviceType || 'DAILY_COMMUTE', companyId,
        routeChoice: req.body.routeChoice || (appliedRouteId ? 'EXISTING' : '') });
      return res.status(201).json({ success: true, token: null, user: result.account,
        onboarding: result.onboarding, subscription: null, applicationPath: '/join/?view=login',
        message: 'Driver application received. Sign in to upload your documents and submit the application for review. Phone verification is optional for now.' });
    }

    // Allow secret-gated bootstrap only while no administrator exists.
    if (normalizedRole === 'ADMIN') {
      const existingAdmin = await DB.prepare("SELECT id FROM users WHERE role = 'ADMIN' LIMIT 1").get();
      if (existingAdmin) {
        return res.status(403).json({ success: false, error: 'An administrator already exists. Additional admin access must be provisioned offline.' });
      }
    }

    // Security: Admin accounts cannot freely register!
    if (normalizedRole === 'ADMIN') {
      if (!adminSecret || adminSecret !== ADMIN_REGISTRATION_SECRET) {
        return res.status(403).json({
          success: false,
          error: 'Unauthorized: Admin registration is restricted. A valid Admin Authorization Secret is required.',
          errorAm: 'የአስተዳዳሪ ምዝገባ የተከለከለ ነው። ትክክለኛ የአስተዳዳሪ ሚስጥራዊ ቁልፍ ያስፈልጋል።'
        });
      }
    }

    // Check if phone is already registered
    let initialFare = null;
    if (normalizedRole === 'PASSENGER' && appliedRouteId) {
      const commuteRoute = await DB.prepare("SELECT * FROM routes WHERE id=? AND active=TRUE AND COALESCE(companyId,'')='' AND COALESCE(routeType,'DAILY_COMMUTE')='DAILY_COMMUTE'").get(appliedRouteId);
      if (!commuteRoute) return res.status(400).json({success:false,error:'Choose an active daily commute route. Intercity tickets do not require registration.'});
      try {
        initialFare = await resolveCommuteFare({ route: commuteRoute, serviceClass: req.body.serviceClass });
      } catch (error) {
        if (error.status !== 409 || req.body.serviceClass) throw error;
        // An unpriced route may still receive registrations, with no charge or active pass.
      }
    }
    const existing = await DB.prepare('SELECT id FROM users WHERE phone = ?').get(phone.trim());
    const phoneAvailable = !normalizedPhone || await require('../services/onboarding').phoneAvailable(normalizedPhone, null);
    if (existing || !phoneAvailable) {
      return res.status(409).json({
        success: false,
        error: `User with phone number ${phone} is already registered.`
      });
    }

    const passwordHash = await bcrypt.hash(password, 12);

    const userId = `usr_${normalizedRole.toLowerCase().slice(0, 3)}_${crypto.randomUUID().slice(0, 8)}`;
    const finalEmail = email?.trim() || `${normalizedPhone}@transport.et`;

    const registration = await DB.transaction(async (tx) => {
      if (normalizedRole === 'ADMIN') {
        // A table has no row to lock while the first admin is absent. A transaction lock
        // serializes concurrent bootstrap attempts on PostgreSQL; SQLite's IMMEDIATE
        // transaction already serializes writers.
        if (tx.isPostgres) await tx.prepare("SELECT pg_advisory_xact_lock(hashtext('routepass-first-admin-bootstrap'))").get();
        const existingAdmin = await tx.prepare("SELECT id FROM users WHERE role = 'ADMIN' LIMIT 1").get();
        if (existingAdmin) return { status: 'ADMIN_EXISTS' };
      }

      await tx.prepare(`
        INSERT INTO users (id, role, fullName, phone, email, passwordHash, status, licenseNumber, companyName, assignedVehiclePlate, appliedRouteId, appliedRouteName, companyId)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        userId,
        normalizedRole,
        fullName.trim(),
        normalizedPhone,
        finalEmail,
        passwordHash,
        'ACTIVE',
        normalizedRole === 'ADMIN' ? String(licenseNumber).trim() : '',
        normalizedRole === 'ADMIN' ? String(companyName || '').trim() : '',
        '',
        normalizedRole === 'PASSENGER' ? String(appliedRouteId || '').trim() : '',
        normalizedRole === 'PASSENGER' ? String(appliedRouteName || '').trim() : '',
        null
      );

      if (normalizedRole === 'ADMIN' && String(companyName || '').trim().length >= 2) {
        const companyId = 'company_' + crypto.randomUUID().replace(/-/g, '').slice(0, 16);
        await tx.prepare("INSERT INTO transport_companies (id, name, status) VALUES (?, ?, 'ACTIVE')").run(companyId, String(companyName).trim());
      }

      return { status: 'CREATED' };
    });
    if (registration.status === 'ADMIN_EXISTS') {
      return res.status(403).json({ success: false, error: 'An administrator already exists. Additional admin access must be provisioned offline.' });
    }

    // CRITICAL: Registration does NOT activate a subscription!
    // If passenger selected a route during signup, create a PENDING unpaid subscription.
    let initialSub = null;
    if (normalizedRole === 'PASSENGER' && appliedRouteId) {
      const route = await DB.prepare("SELECT * FROM routes WHERE id = ? AND COALESCE(companyId,'')='' AND COALESCE(routeType,'DAILY_COMMUTE')='DAILY_COMMUTE'").get(appliedRouteId);
      const subId = `sub_${userId}_${Date.now().toString(36)}`;

      await DB.prepare(`
        INSERT INTO subscriptions (id, passengerId, routeId, pickupStopId, destinationStopId, morningSchedule, eveningSchedule, startDate, endDate, priceEtb, paymentStatus, subscriptionStatus, vehicleId, qrToken, daysRemaining)
        VALUES (?, ?, ?, NULL, NULL, ?, ?, '', '', ?, 'UNPAID', 'PENDING', '', NULL, 0)
      `).run(
        subId,
        userId,
        appliedRouteId,
        route?.morningDeparture || '06:30',
        route?.eveningDeparture || '17:30',
        initialFare?.monthlyFareEtb || 0
      );
      if (initialFare) await saveSubscriptionTerms(DB, subId, initialFare, appliedRouteId);

      initialSub = {
        id: subId,
        routeId: appliedRouteId,
        serviceClass: initialFare?.serviceClass || 'ECONOMY',
        priceEtb: initialFare?.monthlyFareEtb || 0,
        status: 'PENDING',
        paymentStatus: 'UNPAID',
        daysRemaining: 0,
        qrToken: null
      };
    }

    const token = signToken({
      id: userId,
      role: normalizedRole,
      fullName: fullName.trim(),
      phone: normalizedPhone,
      sessionVersion: 0
    });

    res.status(201).json({
      success: true,
      token,
      user: {
        id: userId,
        role: normalizedRole,
        fullName: fullName.trim(),
        phone: normalizedPhone,
        email: finalEmail,
        status: normalizedRole === 'DRIVER' ? 'PENDING' : 'ACTIVE',
        assignedVehiclePlate: '',
        appliedRouteId: normalizedRole === 'PASSENGER' ? String(appliedRouteId || '').trim() : '',
        appliedRouteName: normalizedRole === 'PASSENGER' ? String(appliedRouteName || '').trim() : ''
      },
      subscription: initialSub,
      message: normalizedRole === 'PASSENGER' && appliedRouteId
        ? 'Account created. Your subscription remains pending until payment is confirmed.'
        : 'Registration successful.'
    });
  } catch (err) {
    if (err instanceof OnboardingError || (Number.isInteger(err.status) && err.status >= 400 && err.status < 500)) return res.status(err.status).json({ success: false, error: err.message });
    if (err.code === '23505' || err.code === 'SQLITE_CONSTRAINT_UNIQUE') return res.status(409).json({ success: false, error: 'That phone number or vehicle is already registered.' });
    console.error('[RoutePass] registration failed:', err.code || err.name || 'Error');
    res.status(500).json({ success: false, error: 'Registration is temporarily unavailable.' });
  }
});

/**
 * POST /api/auth/login
 * Role-isolated login using phone and password
 */
router.post('/login', authLimiter, async (req, res) => {
  try {
    const { phone, password, role } = req.body || {};

    if (typeof phone !== 'string' || typeof password !== 'string' || !phone.trim() || !password) {
      return res.status(400).json({
        success: false,
        error: 'Phone number and password are required.'
      });
    }

    if (role !== undefined && (typeof role !== 'string' || !['ADMIN', 'DRIVER', 'PASSENGER'].includes(role.trim().toUpperCase()))) return res.status(400).json({ success: false, error: 'Choose a valid account role.' });
    const reviewRuntime = require('../review/isolation').getReviewRuntime();
    if (!reviewRuntime) return res.status(410).json({ success: false, code: 'OTP_REQUIRED', error: 'Verify your phone with an SMS code to sign in.' });
    const cleanPhone = phone.trim();
    const canonicalPhone = require('../services/onboarding').normalizePhone(cleanPhone);
    let user;
    if (canonicalPhone) {
      const national = canonicalPhone.slice(4);
      const matches = await DB.prepare("SELECT * FROM users WHERE REPLACE(REPLACE(REPLACE(REPLACE(phone,' ',''),'-',''),'(',''),')','') IN (?,?,?,?)")
        .all(canonicalPhone, canonicalPhone.slice(1), '0' + national, national);
      // Ambiguous historical spellings require support; never select another account.
      user = matches.length === 1 ? matches[0] : null;
    } else user = await DB.prepare('SELECT * FROM users WHERE phone=?').get(cleanPhone);

    if (!user) {
      return res.status(401).json({
        success: false,
        error: 'Invalid mobile number or credentials.'
      });
    }

    user = await loadCredentialSnapshot(user.id, user.role);
    if (!user) return res.status(401).json({ success: false, error: 'Invalid mobile number or credentials.' });

    if (role && user.role !== role.trim().toUpperCase()) {
      return res.status(401).json({ success: false, error: 'Invalid mobile number or credentials.' });
    }

    // Production passenger and driver accounts use OTP only. The isolated
    // Google Play reviewer runtime has its own synthetic database, fixtures,
    // and generated demo password, so it may use password login without
    // enabling this path in the live service.
    const isMatch = await bcrypt.compare(password, user.passwordHash);
    if (!isMatch) {
      return res.status(401).json({
        success: false,
        error: 'Invalid password. Please check your credentials.'
      });
    }

    if (user.status && user.status !== 'ACTIVE') {
      const error = user.status === 'PENDING'
        ? 'Sign in to your driver application to complete your details, upload documents and submit for administrator review. Your dashboard opens after final approval.'
        : (user.status === 'REJECTED'
          ? 'Your driver registration was not approved. Please contact RoutePass administration.'
          : 'This account is inactive. Contact your transport administrator.');
      return res.status(403).json({ success: false, error, code: user.status, applicationPath: user.role === 'DRIVER' && user.status === 'PENDING' ? '/join/?view=login' : undefined });
    }
    if (user.role === 'DRIVER' && !(await isOperationallyEligible(user.id, 'DRIVER'))) {
      return res.status(403).json({ success: false, code: 'ONBOARDING_REQUIRED', error: 'Complete your driver application and final approval before opening the driver portal.', applicationPath: '/join/?view=login' });
    }

    const token = signToken({
      id: user.id,
      role: user.role,
      fullName: user.fullName,
      phone: user.phone,
      sessionVersion: Number(user.credential_session_version)
    }, { expiresIn: user.role === 'ADMIN' ? '8h' : undefined });

    res.json({
      success: true,
      token,
      user: {
        id: user.id,
        role: user.role,
        fullName: user.fullName,
        phone: user.phone,
        email: user.email,
        status: user.status,
        licenseNumber: user.licenseNumber,
        companyName: user.companyName,
        assignedVehiclePlate: user.assignedVehiclePlate,
        appliedRouteId: user.appliedRouteId,
        appliedRouteName: user.appliedRouteName,
        driverServiceType: user.role==='DRIVER' ? await getDriverServiceType(user.id) : null
      }
    });
  } catch (err) {
    console.error('[RoutePass] request failed:', err);
    res.status(500).json({ success: false, error: 'Internal server error.' });
  }
});

/** Phone-code sign in for passenger and approved driver accounts. */
router.post('/login-otp', authLimiter, async (req, res) => {
  try {
    const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
    const role = String(req.body?.role || '').trim().toUpperCase();
    const verificationToken = typeof req.body?.verificationToken === 'string' ? req.body.verificationToken : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!phone || !verificationToken || !['PASSENGER', 'DRIVER', 'ADMIN'].includes(role) ||
        (role === 'ADMIN' && (!password || Buffer.byteLength(password, 'utf8') > 72)))
      return res.status(400).json({ success: false, error: 'Enter your phone number and sign-in code.' });
    const canonical = require('../services/onboarding').normalizePhone(phone);
    if (!canonical) return res.status(400).json({ success: false, error: 'Enter a valid mobile number.' });
    const national = canonical.slice(4);
    // A phone may belong to both a passenger and a driver account. Scope the
    // lookup to the selected portal before checking for an ambiguous match.
    const matches = await DB.prepare("SELECT * FROM users WHERE role=? AND REPLACE(REPLACE(REPLACE(REPLACE(phone,' ',''),'-',''),'(',''),')','') IN (?,?,?,?)")
      .all(role, canonical, canonical.slice(1), '0' + national, national);
    let user = matches.length === 1 ? matches[0] : null;
    const otp = await DB.prepare("SELECT id,code_hash FROM auth_otps WHERE phone IN (?,?) AND purpose='LOGIN' AND verification_token_hash=? AND verified_at IS NOT NULL AND expires_at>CURRENT_TIMESTAMP ORDER BY created_at DESC LIMIT 1")
      .get(canonical, phone, sha256(verificationToken));
    if (!otp) return res.status(401).json({ success: false, error: 'That sign-in code expired. Request a new one.' });
    if (isTestOtpRecordHash(otp.code_hash)) {
      const testConfig = getTestLoginOtpConfig();
      if (!isConfiguredTestOtpRecord(testConfig, otp.code_hash, canonical, 'LOGIN', role))
        return res.status(401).json({ success: false, error: 'That sign-in code expired. Request a new one.' });
    }
    if (!user && role === 'PASSENGER') return res.status(404).json({ success: false, code: 'NEW_PASSENGER', error: 'Create your passenger account to continue.' });
    if (!user) return res.status(401).json({ success: false, error: 'Unable to sign in. Check your number and code.' });
    user = await loadCredentialSnapshot(user.id, user.role);
    if (!user || user.role !== role) return res.status(401).json({ success: false, error: 'Unable to sign in. Check your number and code.' });
    if (role === 'ADMIN' && !(await bcrypt.compare(password, user.passwordHash || ''))) {
      await DB.prepare("UPDATE auth_otps SET attempts=attempts+1,verification_token_hash=CASE WHEN attempts>=4 THEN NULL ELSE verification_token_hash END WHERE id=? AND verification_token_hash=? AND attempts<5")
        .run(otp.id, sha256(verificationToken));
      return res.status(401).json({ success: false, error: 'Unable to sign in. Check your number, password and code.' });
    }
    if (user.role === 'DRIVER' && (user.status === 'PENDING' || !(await isOperationallyEligible(user.id, 'DRIVER'))))
      return res.status(403).json({ success: false, code: 'ONBOARDING_REQUIRED', error: 'Continue your driver application.' });
    if (user.status !== 'ACTIVE') return res.status(403).json({ success: false, code: user.status, error: 'This account is not active.' });

    const consumed = await DB.prepare("UPDATE auth_otps SET verification_token_hash=NULL WHERE id=? AND verification_token_hash=? AND verified_at IS NOT NULL").run(otp.id, sha256(verificationToken));
    if (consumed.changes !== 1) return res.status(401).json({ success: false, error: 'That sign-in code was already used. Request a new one.' });

    const token = signToken({ id: user.id, role: user.role, fullName: user.fullName, phone: user.phone,
      sessionVersion: Number(user.credential_session_version) }, { expiresIn: user.role === 'ADMIN' ? '8h' : undefined });
    res.json({ success: true, token, user: { id: user.id, role: user.role, fullName: user.fullName,
      phone: user.phone, email: user.email, status: user.status, licenseNumber: user.licenseNumber,
      companyName: user.companyName, assignedVehiclePlate: user.assignedVehiclePlate,
      appliedRouteId: user.appliedRouteId, appliedRouteName: user.appliedRouteName,
      driverServiceType: user.role === 'DRIVER' ? await getDriverServiceType(user.id) : null } });
  } catch (err) {
    console.error('[RoutePass] OTP sign-in failed:', err.code || err.name || 'Error');
    res.status(500).json({ success: false, error: 'Sign-in is temporarily unavailable. Please try again.' });
  }
});

/** Create the first passenger account only after a verified sign-in phone code. */
router.post('/register-passenger-otp', authLimiter, async (req, res) => {
  try {
    const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
    const fullName = typeof req.body?.fullName === 'string' ? req.body.fullName.trim() : '';
    const verificationToken = typeof req.body?.verificationToken === 'string' ? req.body.verificationToken : '';
    const canonical = require('../services/onboarding').normalizePhone(phone);
    if (!canonical || fullName.length < 2 || fullName.length > 100 || /[\u0000-\u001f]/.test(fullName) || !verificationToken)
      return res.status(400).json({ success: false, error: 'Enter your name and a valid mobile number.' });

    const otp = await DB.prepare("SELECT id,code_hash FROM auth_otps WHERE phone IN (?,?) AND purpose='LOGIN' AND verification_token_hash=? AND verified_at IS NOT NULL AND expires_at>CURRENT_TIMESTAMP ORDER BY created_at DESC LIMIT 1")
      .get(canonical, phone, sha256(verificationToken));
    if (!otp) return res.status(401).json({ success: false, error: 'That sign-in code expired. Request a new one.' });
    if (isTestOtpRecordHash(otp.code_hash)) return res.status(403).json({ success: false, error: 'Test sign-in codes can only be used with the existing test account.' });

    const national = canonical.slice(4);
    const matchingUsers = await DB.prepare("SELECT id FROM users WHERE REPLACE(REPLACE(REPLACE(REPLACE(phone,' ',''),'-',''),'(',''),')','') IN (?,?,?,?)")
      .all(canonical, canonical.slice(1), '0' + national, national);
    if (matchingUsers.length) return res.status(409).json({ success: false, code: 'ACCOUNT_EXISTS', error: 'This phone is already registered. Sign in instead.' });
    const phoneAvailable = await require('../services/onboarding').phoneAvailable(canonical, null);
    if (!phoneAvailable) return res.status(409).json({ success: false, code: 'ACCOUNT_EXISTS', error: 'This phone is already registered. Sign in instead.' });

    const userId = `usr_pas_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const passwordHash = await bcrypt.hash(crypto.randomBytes(48).toString('base64url'), 12);
    const created = await DB.transaction(async tx => {
      const duplicate = await tx.prepare("SELECT id FROM users WHERE REPLACE(REPLACE(REPLACE(REPLACE(phone,' ',''),'-',''),'(',''),')','') IN (?,?,?,?)")
        .get(canonical, canonical.slice(1), '0' + national, national);
      if (duplicate) return false;
      const consumed = await tx.prepare("UPDATE auth_otps SET verification_token_hash=NULL WHERE id=? AND verification_token_hash=? AND verified_at IS NOT NULL")
        .run(otp.id, sha256(verificationToken));
      if (consumed.changes !== 1) return false;
      await tx.prepare("INSERT INTO users (id, role, fullName, phone, email, passwordHash, status, licenseNumber, companyName, assignedVehiclePlate, appliedRouteId, appliedRouteName, companyId) VALUES (?, 'PASSENGER', ?, ?, ?, ?, 'ACTIVE', '', '', '', '', '', NULL)")
        .run(userId, fullName, canonical, `${userId}@accounts.passo.live`, passwordHash);
      return true;
    });
    if (!created) return res.status(409).json({ success: false, code: 'ACCOUNT_EXISTS', error: 'This phone is already registered. Sign in instead.' });

    const user = await loadCredentialSnapshot(userId, 'PASSENGER');
    if (!user) throw new Error('New passenger account could not be loaded.');
    const token = signToken({ id: user.id, role: user.role, fullName: user.fullName, phone: user.phone,
      sessionVersion: Number(user.credential_session_version) });
    res.status(201).json({ success: true, token, user: { id: user.id, role: user.role, fullName: user.fullName,
      phone: user.phone, email: user.email, status: user.status, licenseNumber: user.licenseNumber,
      companyName: user.companyName, assignedVehiclePlate: user.assignedVehiclePlate,
      appliedRouteId: user.appliedRouteId, appliedRouteName: user.appliedRouteName } });
  } catch (err) {
    console.error('[RoutePass] OTP passenger registration failed:', err.code || err.name || 'Error');
    res.status(500).json({ success: false, error: 'Account creation is temporarily unavailable. Please try again.' });
  }
});

/**
 * GET /api/auth/me
 * Retrieve authenticated user profile
 */
router.get('/me', authenticate, async (req, res) => {
  try {
    const user = await DB.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, error: 'User not found.' });
    }

    const adminAccess = user.role === 'ADMIN' ? require('../services/admin-access') : null;
    const adminRole = adminAccess ? await adminAccess.roleFor(req.user, DB) : null;
    res.json({
      success: true,
      user: {
        id: user.id,
        role: user.role,
        fullName: user.fullName,
        phone: user.phone,
        email: user.email,
        status: user.status,
        adminRole,
        adminRoleLabel: adminRole ? adminAccess.ROLE_LABELS[adminRole] : null,
        adminPermissions: adminRole ? (adminAccess.ROLE_PERMISSIONS[adminRole] || []) : [],
        licenseNumber: user.licenseNumber,
        companyName: user.companyName,
        assignedVehiclePlate: user.assignedVehiclePlate,
        appliedRouteId: user.appliedRouteId,
        appliedRouteName: user.appliedRouteName,
        driverServiceType: user.role==='DRIVER' ? await getDriverServiceType(user.id) : null
      }
    });
  } catch (err) {
    console.error('[RoutePass] request failed:', err);
    res.status(500).json({ success: false, error: 'Internal server error.' });
  }
});

module.exports = router;
