'use strict';

const { DB } = require('../db');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const normalizePhone = require('./onboarding').normalizePhone;

const ROLE_KEYS = Object.freeze([
  'SUPER_ADMIN', 'OPERATIONS_ADMIN', 'DISPATCHER', 'CUSTOMER_SUPPORT',
  'FINANCE_ADMIN', 'READ_ONLY_AUDITOR'
]);

const ROLE_LABELS = Object.freeze({
  SUPER_ADMIN: 'Super Admin',
  OPERATIONS_ADMIN: 'Operations Admin',
  DISPATCHER: 'Dispatcher',
  CUSTOMER_SUPPORT: 'Customer Support',
  FINANCE_ADMIN: 'Finance Admin',
  READ_ONLY_AUDITOR: 'Read-only Auditor',
  LEGACY_ADMIN: 'Unassigned · access disabled'
});

const ROLE_PERMISSIONS = Object.freeze({
  SUPER_ADMIN: ['*'],
  // Unassigned legacy accounts are blocked until a Super Admin assigns a role.
  LEGACY_ADMIN: [],
  OPERATIONS_ADMIN: [
    'dashboard.read', 'drivers.read', 'drivers.manage', 'applications.read', 'applications.manage',
    'routes.read', 'routes.manage', 'vehicles.read', 'vehicles.manage',
    'subscriptions.read', 'subscriptions.manage', 'checkins.read',
    'complaints.read', 'complaints.manage', 'mobility.read', 'mobility.manage',
    'rides.read', 'rides.manage', 'gps.live', 'companies.manage', 'reports.read', 'customers.read',
    'trips.read', 'cargo.read', 'settings.read'
  ],
  DISPATCHER: [
    'dashboard.read', 'drivers.read', 'routes.read', 'vehicles.read', 'mobility.read',
    'mobility.manage', 'rides.read', 'rides.manage', 'gps.live', 'checkins.read'
  ],
  CUSTOMER_SUPPORT: [
    'dashboard.read', 'customers.read', 'trips.read', 'mobility.read', 'cargo.read',
    'rides.read', 'complaints.read', 'complaints.manage'
  ],
  FINANCE_ADMIN: [
    'dashboard.read', 'payments.read', 'reports.read', 'customers.read', 'trips.read', 'cargo.read',
    'payments.export', 'trips.export', 'cargo.export', 'customers.export'
  ],
  READ_ONLY_AUDITOR: [
    'dashboard.read', 'reports.read', 'audit.read', 'trips.read', 'mobility.read', 'rides.read', 'customers.read', 'cargo.read'
  ]
});

let schemaReady;
async function initAdminAccessSchema(db = DB) {
  if (!schemaReady) {
    schemaReady = Promise.resolve().then(() => db.exec(`
      CREATE TABLE IF NOT EXISTS admin_access_roles (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        role_key TEXT NOT NULL,
        assigned_by TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS admin_access_role_key ON admin_access_roles(role_key);
    `)).catch(error => { schemaReady = null; throw error; });
  }
  await schemaReady;
}

async function roleFor(user, db = DB) {
  if (!user || String(user.role || '').toUpperCase() !== 'ADMIN') return null;
  await initAdminAccessSchema(db);
  let assigned = await db.prepare('SELECT role_key FROM admin_access_roles WHERE user_id=?').get(user.id);
  if (!assigned || !(await db.prepare("SELECT 1 AS present FROM admin_access_roles WHERE role_key='SUPER_ADMIN' LIMIT 1").get())) {
    // Bootstrap is tied to the oldest administrator created through the
    // secret-gated first-admin flow, not whichever legacy account logs in first.
    await db.transaction(async tx => {
      if (tx.isPostgres) await tx.prepare("SELECT pg_advisory_xact_lock(hashtext('routepass-initial-super-admin'))").get();
      const existing = await tx.prepare('SELECT role_key FROM admin_access_roles WHERE user_id=?').get(user.id);
      const count = Number((await tx.prepare("SELECT COUNT(*) AS count FROM admin_access_roles WHERE role_key='SUPER_ADMIN'").get()).count || 0);
      if (count === 0) {
        const owner = await tx.prepare("SELECT id FROM users WHERE role='ADMIN' ORDER BY createdAt ASC,id ASC LIMIT 1").get();
        if (String(owner?.id || '') === String(user.id)) {
          await tx.prepare(`INSERT INTO admin_access_roles(user_id,role_key,assigned_by)
            VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET role_key=excluded.role_key,assigned_by=excluded.assigned_by,updated_at=CURRENT_TIMESTAMP`)
            .run(user.id, 'SUPER_ADMIN', user.id);
          if (existing?.role_key !== 'SUPER_ADMIN') await tx.prepare('INSERT INTO audit_logs(action,userId,role,details) VALUES(?,?,?,?)')
            .run('ADMIN_SUPER_ADMIN_BOOTSTRAPPED', user.id, 'ADMIN', JSON.stringify({ accountId: user.id, previousRole: existing?.role_key || 'LEGACY_ADMIN' }));
        }
      }
      assigned = await tx.prepare('SELECT role_key FROM admin_access_roles WHERE user_id=?').get(user.id);
    });
  }
  return assigned?.role_key || 'LEGACY_ADMIN';
}

function roleHas(role, permission) {
  const permissions = ROLE_PERMISSIONS[role] || [];
  return permissions.includes('*') || permissions.includes(permission);
}

function requirePermission(permission) {
  return async (req, res, next) => {
    try {
      const role = await roleFor(req.user);
      req.adminRole = role;
      if (!roleHas(role, permission)) return res.status(403).json({ success: false, code: 'ADMIN_PERMISSION_REQUIRED', error: 'Your administrator role cannot access this action.' });
      next();
    } catch (error) { next(error); }
  };
}

const normalizeRoute = value => String(value || '').replace(/\\/g, '/');
function permissionForApi(area, method, path) {
  const verb = String(method || 'GET').toUpperCase();
  const route = normalizeRoute(path);
  const areaRoute = route.replace(/^\/admin(?=\/|$)/, '') || '/';
  const read = verb === 'GET' || verb === 'HEAD';
  if (area === 'admin') {
    if (route.startsWith('/roles') || route.startsWith('/users')) return 'roles.manage';
    if (route === '/stats') return 'dashboard.read';
    if (route.startsWith('/exports/customers')) return 'customers.export';
    if (route.startsWith('/exports/cargo')) return 'cargo.export';
    if (route.startsWith('/exports/group')) return 'trips.export';
    if (route.startsWith('/exports')) return 'trips.export';
    if (route.startsWith('/customers') || route.startsWith('/records/customers')) return 'customers.read';
    if (route.startsWith('/records/taxi')) return 'trips.read';
    if (route.startsWith('/records/cargo')) return 'cargo.read';
    if (route.startsWith('/records/group')) return 'mobility.read';
    if (route.startsWith('/applications')) return read ? 'applications.read' : 'applications.manage';
    if (route.startsWith('/drivers') && route.includes('/approval')) return read ? 'applications.read' : 'applications.manage';
    if (route.startsWith('/integrations') || route.startsWith('/system') || route.startsWith('/features') || route.startsWith('/master-data') || route.startsWith('/vehicle-types') || route.startsWith('/gps-settings')) return read ? 'settings.read' : 'settings.manage';
    if (route.startsWith('/tracking')) return 'gps.live';
    if (route.startsWith('/drivers')) return read ? 'drivers.read' : 'drivers.manage';
    if (route.startsWith('/routes')) return read ? 'routes.read' : 'routes.manage';
    if (route.startsWith('/vehicles')) return read ? 'vehicles.read' : 'vehicles.manage';
    if (route.startsWith('/subscriptions')) return read ? 'subscriptions.read' : 'subscriptions.manage';
    if (route.startsWith('/payments')) return read ? 'payments.read' : 'payments.manage';
    if (route.startsWith('/checkins')) return 'checkins.read';
    if (route.startsWith('/complaints')) return read ? 'complaints.read' : 'complaints.manage';
    if (route.startsWith('/audit-logs')) return 'audit.read';
    if (route.startsWith('/reports')) return 'reports.read';
    if (route.startsWith('/companies')) return read ? 'companies.read' : 'companies.manage';
    // New admin endpoints must be explicitly classified before lower roles can use them.
    return 'admin.unmapped';
  }
  if (area === 'rides') {
    if (areaRoute.includes('/settings')) return read ? 'rides.read' : 'settings.manage';
    if (areaRoute.includes('/eligibility')) return read ? 'drivers.read' : 'drivers.manage';
    return read ? 'rides.read' : 'rides.manage';
  }
  if (area === 'routes') return read ? 'routes.read' : 'routes.manage';
  if (area === 'vehicles') return read ? 'vehicles.read' : 'vehicles.manage';
  if (area === 'subscriptions') return read ? 'subscriptions.read' : 'subscriptions.manage';
  if (area === 'checkins') return 'checkins.read';
  if (area === 'notifications') return read ? 'notifications.read' : 'notifications.manage';
  if (area === 'mobility') {
    if (areaRoute.includes('/marketplace/requests/') && areaRoute.endsWith('/resolve')) return 'mobility.resolve';
    if (areaRoute.startsWith('/marketplace')) return read ? 'mobility.read' : 'mobility.manage';
    if (areaRoute.startsWith('/trips') || areaRoute.startsWith('/requests') || areaRoute.startsWith('/options')) return read ? 'mobility.read' : 'mobility.manage';
    return 'mobility.read';
  }
  return 'dashboard.read';
}

function authorizeArea(area) {
  return async (req, res, next) => {
    try {
      const role = await roleFor(req.user);
      req.adminRole = role;
      const permission = permissionForApi(area, req.method, req.path);
      if (!roleHas(role, permission)) return res.status(403).json({ success: false, code: 'ADMIN_PERMISSION_REQUIRED', error: 'Your administrator role cannot access this action.' });
      next();
    } catch (error) { next(error); }
  };
}

async function adminUsers(db = DB) {
  await initAdminAccessSchema(db);
  const users = await db.prepare(`SELECT u.id,u.fullName,u.phone,u.email,u.status,u.createdAt,r.role_key AS admin_role
    FROM users u LEFT JOIN admin_access_roles r ON r.user_id=u.id
    WHERE u.role='ADMIN' ORDER BY u.createdAt ASC,u.fullName ASC`).all();
  return users.map(user => {
    const adminRole = user.admin_role || 'LEGACY_ADMIN';
    return { ...user, adminRole, roleLabel: ROLE_LABELS[adminRole] };
  });
}

async function createAdmin(actorId, input = {}, db = DB) {
  const fullName = String(input.fullName || '').trim();
  const rawPhone = String(input.phone || '').trim();
  const phone = normalizePhone(rawPhone);
  const email = String(input.email || '').trim().toLowerCase();
  const password = input.password;
  const role = String(input.role || '').trim().toUpperCase();
  if (fullName.length < 2 || fullName.length > 120 || /[\u0000-\u001f]/.test(fullName))
    throw Object.assign(new Error('Enter the administrator’s full name.'), { status: 400 });
  if (!phone) throw Object.assign(new Error('Enter a valid Ethiopian mobile number.'), { status: 400 });
  if (email && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)))
    throw Object.assign(new Error('Enter a valid email address or leave it blank.'), { status: 400 });
  if (!ROLE_KEYS.includes(role) || role === 'SUPER_ADMIN')
    throw Object.assign(new Error('Choose a lower administrator role. Super Admin access must be assigned separately.'), { status: 400 });
  if (typeof password !== 'string' || password.length < 12 || Buffer.byteLength(password, 'utf8') > 72)
    throw Object.assign(new Error('Use an initial password with at least 12 characters and no more than 72 bytes.'), { status: 400 });

  const passwordHash = await bcrypt.hash(password, 12);
  const id = 'usr_adm_' + crypto.randomUUID().replace(/-/g, '').slice(0, 20);
  const national = phone.slice(4), variants = [phone, phone.slice(1), '0' + national, national];
  const cleanPhone = "REPLACE(REPLACE(REPLACE(REPLACE(phone,' ',''),'-',''),'(',''),')','')";
  await require('./onboarding').initOnboardingSchema(db);
  await initAdminAccessSchema(db);
  return db.transaction(async tx => {
    if (tx.isPostgres) await tx.prepare("SELECT pg_advisory_xact_lock(hashtext('routepass-admin-account:' || ?))").get(phone);
    const duplicate = await tx.prepare(`SELECT id FROM users WHERE ${cleanPhone} IN (?,?,?,?) LIMIT 1`).get(...variants);
    if (duplicate) throw Object.assign(new Error('An account already uses this phone number.'), { status: 409 });
    const companyDuplicate = await tx.prepare(`SELECT id FROM transport_companies WHERE ${cleanPhone} IN (?,?,?,?) LIMIT 1`).get(...variants);
    if (companyDuplicate) throw Object.assign(new Error('This phone number is already used by a company account.'), { status: 409 });
    if (email) {
      const emailDuplicate = await tx.prepare("SELECT id FROM users WHERE LOWER(COALESCE(email,''))=? LIMIT 1").get(email);
      if (emailDuplicate) throw Object.assign(new Error('An account already uses this email address.'), { status: 409 });
    }
    await tx.prepare(`INSERT INTO users (id,role,fullName,phone,email,passwordHash,status,licenseNumber,companyName,assignedVehiclePlate,appliedRouteId,appliedRouteName,companyId)
      VALUES(?,'ADMIN',?,?,?,?, 'ACTIVE','','','','','',NULL)`)
      .run(id, fullName, phone, email || null, passwordHash);
    await tx.prepare('INSERT INTO admin_access_roles(user_id,role_key,assigned_by) VALUES(?,?,?)').run(id, role, actorId);
    await tx.prepare('INSERT INTO audit_logs(action,userId,role,details) VALUES(?,?,?,?)')
      .run('ADMIN_ACCOUNT_CREATED', actorId, 'ADMIN', JSON.stringify({ targetAdminId: id, role }));
    return { id, fullName, phone, email: email || null, status: 'ACTIVE', adminRole: role, roleLabel: ROLE_LABELS[role] };
  });
}

async function changeRole(actorId, targetId, role, db = DB) {
  const key = String(role || '').trim().toUpperCase();
  if (!ROLE_KEYS.includes(key)) throw Object.assign(new Error('Choose a supported administrator role.'), { status: 400 });
  return db.transaction(async tx => {
    const target = await tx.prepare("SELECT id,fullName,phone,status FROM users WHERE id=? AND role='ADMIN'").get(targetId);
    if (!target) throw Object.assign(new Error('Administrator account not found.'), { status: 404 });
    const current = await tx.prepare('SELECT role_key FROM admin_access_roles WHERE user_id=?').get(targetId);
    if (current?.role_key === 'SUPER_ADMIN' && key !== 'SUPER_ADMIN') {
      const activeCount = Number((await tx.prepare(`SELECT COUNT(*) AS count FROM users u
        JOIN admin_access_roles r ON r.user_id=u.id
        WHERE u.role='ADMIN' AND u.status='ACTIVE' AND r.role_key='SUPER_ADMIN'`).get()).count || 0);
      if (target.status === 'ACTIVE' && activeCount <= 1)
        throw Object.assign(new Error('The last active Super Admin cannot be downgraded. Assign another active Super Admin first.'), { status: 409 });
    }
    if (String(actorId) === String(targetId) && current?.role_key !== key) {
      const otherActiveSuperAdmins = Number((await tx.prepare(`SELECT COUNT(*) AS count FROM users u
        JOIN admin_access_roles r ON r.user_id=u.id
        WHERE u.role='ADMIN' AND u.status='ACTIVE' AND r.role_key='SUPER_ADMIN' AND u.id<>?`).get(targetId)).count || 0);
      if (otherActiveSuperAdmins < 1)
        throw Object.assign(new Error('Keep another active Super Admin before changing your own role.'), { status: 409 });
    }
    await tx.prepare(`INSERT INTO admin_access_roles(user_id,role_key,assigned_by,updated_at)
      VALUES(?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(user_id) DO UPDATE SET role_key=excluded.role_key,assigned_by=excluded.assigned_by,updated_at=CURRENT_TIMESTAMP`)
      .run(targetId, key, actorId);
    await tx.prepare('INSERT INTO audit_logs(action,userId,role,details) VALUES(?,?,?,?)')
      .run('ADMIN_ROLE_CHANGED', actorId, 'ADMIN', JSON.stringify({ targetAdminId: targetId, previousRole: current?.role_key || 'LEGACY_ADMIN', role: key }));
    return { id: target.id, fullName: target.fullName, phone: target.phone, status: target.status, adminRole: key, roleLabel: ROLE_LABELS[key] };
  });
}

async function setAdminStatus(actorId, targetId, status, db = DB) {
  const nextStatus = String(status || '').trim().toUpperCase();
  if (!['ACTIVE', 'SUSPENDED'].includes(nextStatus))
    throw Object.assign(new Error('Choose Active or Suspended.'), { status: 400 });
  const { initAccountSessionSchema, revokeAccountSessions } = require('./account-sessions');
  await initAccountSessionSchema(db);
  return db.transaction(async tx => {
    const target = await tx.prepare("SELECT id,fullName,phone,status FROM users WHERE id=? AND role='ADMIN'").get(targetId);
    if (!target) throw Object.assign(new Error('Administrator account not found.'), { status: 404 });
    if (String(actorId) === String(targetId) && nextStatus !== target.status)
      throw Object.assign(new Error('You cannot suspend your own administrator account.'), { status: 409 });
    if (target.status === nextStatus)
      return { id: target.id, fullName: target.fullName, phone: target.phone, status: target.status };

    const role = await tx.prepare('SELECT role_key FROM admin_access_roles WHERE user_id=?').get(targetId);
    if (nextStatus === 'SUSPENDED' && role?.role_key === 'SUPER_ADMIN') {
      const activeCount = Number((await tx.prepare(`SELECT COUNT(*) AS count FROM users u
        JOIN admin_access_roles r ON r.user_id=u.id
        WHERE u.role='ADMIN' AND u.status='ACTIVE' AND r.role_key='SUPER_ADMIN'`).get()).count || 0);
      if (activeCount <= 1) throw Object.assign(new Error('The last active Super Admin cannot be suspended.'), { status: 409 });
    }

    await tx.prepare("UPDATE users SET status=? WHERE id=? AND role='ADMIN'").run(nextStatus, targetId);
    await revokeAccountSessions(targetId, 'ADMIN', tx);
    await tx.prepare('INSERT INTO audit_logs(action,userId,role,details) VALUES(?,?,?,?)')
      .run(nextStatus === 'SUSPENDED' ? 'ADMIN_ACCOUNT_SUSPENDED' : 'ADMIN_ACCOUNT_REACTIVATED', actorId, 'ADMIN',
        JSON.stringify({ targetAdminId: targetId, previousStatus: target.status, status: nextStatus }));
    return { id: target.id, fullName: target.fullName, phone: target.phone, status: nextStatus };
  });
}

module.exports = {
  ROLE_KEYS, ROLE_LABELS, ROLE_PERMISSIONS, initAdminAccessSchema, roleFor,
  roleHas, permissionForApi, requirePermission, authorizeArea, adminUsers, createAdmin, changeRole, setAdminStatus
};
