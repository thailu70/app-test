'use strict';

const { DB } = require('../db');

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
  LEGACY_ADMIN: 'Unassigned (legacy access)'
});

const ROLE_PERMISSIONS = Object.freeze({
  SUPER_ADMIN: ['*'],
  // Temporary compatibility role. Existing admin accounts keep their current
  // access until the Super Admin explicitly assigns each account a role.
  LEGACY_ADMIN: ['*'],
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
    schemaReady = db.exec(`
      CREATE TABLE IF NOT EXISTS admin_access_roles (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        role_key TEXT NOT NULL,
        assigned_by TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS admin_access_role_key ON admin_access_roles(role_key);
    `).catch(error => { schemaReady = null; throw error; });
  }
  await schemaReady;
}

async function roleFor(user, db = DB) {
  if (!user || String(user.role || '').toUpperCase() !== 'ADMIN') return null;
  await initAdminAccessSchema(db);
  let assigned = await db.prepare('SELECT role_key FROM admin_access_roles WHERE user_id=?').get(user.id);
  if (!assigned) {
    // The authenticated administrator who first opens the updated console is
    // the explicitly confirmed owner account. Serialize the one-time claim so
    // concurrent console loads cannot create multiple initial Super Admins.
    await db.transaction(async tx => {
      if (tx.isPostgres) await tx.prepare("SELECT pg_advisory_xact_lock(hashtext('routepass-initial-super-admin'))").get();
      const existing = await tx.prepare('SELECT role_key FROM admin_access_roles WHERE user_id=?').get(user.id);
      if (existing) { assigned = existing; return; }
      const count = Number((await tx.prepare("SELECT COUNT(*) AS count FROM admin_access_roles WHERE role_key='SUPER_ADMIN'").get()).count || 0);
      if (count === 0) {
        await tx.prepare(`INSERT INTO admin_access_roles(user_id,role_key,assigned_by)
          VALUES(?,?,?) ON CONFLICT(user_id) DO NOTHING`).run(user.id, 'SUPER_ADMIN', user.id);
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
    if (route.startsWith('/roles') || route.startsWith('/users')) return route.includes('/role') || route === '/roles' || route === '/users' ? 'roles.manage' : 'roles.manage';
    if (route.startsWith('/exports/customers')) return 'customers.export';
    if (route.startsWith('/exports/cargo')) return 'cargo.export';
    if (route.startsWith('/exports/group')) return 'trips.export';
    if (route.startsWith('/exports')) return 'trips.export';
    if (route.startsWith('/customers') || route.startsWith('/records/customers')) return 'customers.read';
    if (route.startsWith('/records/taxi')) return 'trips.read';
    if (route.startsWith('/records/cargo')) return 'cargo.read';
    if (route.startsWith('/records/group')) return 'mobility.read';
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
    return 'dashboard.read';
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
  if (area === 'notifications') return 'settings.manage';
  if (area === 'mobility') {
    if (areaRoute.includes('/marketplace/settings') || areaRoute.includes('/marketplace/credits') || areaRoute.includes('/marketplace/reviews'))
      return read ? 'mobility.read' : 'mobility.manage';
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
  const users = await db.prepare(`SELECT u.id,u.fullName,u.phone,u.email,u.status,u.createdAt,r.role_key AS adminRole
    FROM users u LEFT JOIN admin_access_roles r ON r.user_id=u.id
    WHERE u.role='ADMIN' ORDER BY u.createdAt ASC,u.fullName ASC`).all();
  return users.map(user => ({ ...user, adminRole: user.adminRole || 'LEGACY_ADMIN', roleLabel: ROLE_LABELS[user.adminRole || 'LEGACY_ADMIN'] }));
}

async function changeRole(actorId, targetId, role, db = DB) {
  const key = String(role || '').trim().toUpperCase();
  if (!ROLE_KEYS.includes(key)) throw Object.assign(new Error('Choose a supported administrator role.'), { status: 400 });
  return db.transaction(async tx => {
    const target = await tx.prepare("SELECT id,fullName,phone,status FROM users WHERE id=? AND role='ADMIN'").get(targetId);
    if (!target) throw Object.assign(new Error('Administrator account not found.'), { status: 404 });
    const current = await tx.prepare('SELECT role_key FROM admin_access_roles WHERE user_id=?').get(targetId);
    if (String(actorId) === String(targetId) && current?.role_key !== key)
      throw Object.assign(new Error('Assign another Super Admin before changing your own role.'), { status: 409 });
    if (current?.role_key === 'SUPER_ADMIN' && key !== 'SUPER_ADMIN') {
      const count = Number((await tx.prepare("SELECT COUNT(*) AS count FROM admin_access_roles WHERE role_key='SUPER_ADMIN'").get()).count || 0);
      if (count <= 1) throw Object.assign(new Error('The last Super Admin cannot be downgraded. Assign another Super Admin first.'), { status: 409 });
    }
    await tx.prepare(`INSERT INTO admin_access_roles(user_id,role_key,assigned_by,updated_at)
      VALUES(?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(user_id) DO UPDATE SET role_key=excluded.role_key,assigned_by=excluded.assigned_by,updated_at=CURRENT_TIMESTAMP`)
      .run(targetId, key, actorId);
    await tx.prepare('INSERT INTO audit_logs(action,userId,role,details) VALUES(?,?,?,?)')
      .run('ADMIN_ROLE_CHANGED', actorId, 'ADMIN', JSON.stringify({ targetAdminId: targetId, previousRole: current?.role_key || 'LEGACY_ADMIN', role: key }));
    return { id: target.id, fullName: target.fullName, phone: target.phone, status: target.status, adminRole: key, roleLabel: ROLE_LABELS[key] };
  });
}

module.exports = {
  ROLE_KEYS, ROLE_LABELS, ROLE_PERMISSIONS, initAdminAccessSchema, roleFor,
  roleHas, requirePermission, authorizeArea, adminUsers, changeRole
};
