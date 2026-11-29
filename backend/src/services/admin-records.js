'use strict';

const { DB } = require('../db');
const { initRidesSchema } = require('./rides-schema');
const { initMobilitySchema } = require('./mobility-schema');
const { initMarketplaceSchema } = require('./mobility-marketplace');

const DATE = /^\d{4}-\d{2}-\d{2}$/;
function bounds(query = {}) {
  const from = String(query.from || '').trim(), to = String(query.to || '').trim();
  if (from && (!DATE.test(from) || !Number.isFinite(Date.parse(from)))) throw Object.assign(new Error('Choose a valid start date.'), { status: 400 });
  if (to && (!DATE.test(to) || !Number.isFinite(Date.parse(to)))) throw Object.assign(new Error('Choose a valid end date.'), { status: 400 });
  if (from && to && from > to) throw Object.assign(new Error('The start date must be before the end date.'), { status: 400 });
  const start = from ? new Date(from + 'T00:00:00+03:00').toISOString() : '';
  const end = to ? new Date(Date.parse(to + 'T00:00:00+03:00') + 86400000).toISOString() : '';
  return { from, to, start, end };
}
function paging(query = {}) {
  const page = Math.max(1, Math.min(100000, Number.parseInt(query.page, 10) || 1));
  const pageSize = Math.max(10, Math.min(100, Number.parseInt(query.pageSize, 10) || 25));
  return { page, pageSize, offset: (page - 1) * pageSize };
}
function searchText(query) { return String(query.search || '').trim().slice(0, 120).toLowerCase(); }
function parseObject(value) { try { const data = JSON.parse(value || '{}'); return data && typeof data === 'object' ? data : {}; } catch (_) { return {}; } }
function like(search, fields) {
  if (!search) return { sql: '', args: [] };
  return { sql: ' AND (' + fields.map(field => `LOWER(COALESCE(${field},'')) LIKE ?`).join(' OR ') + ')', args: fields.map(() => '%' + search.replace(/[%_]/g, '') + '%') };
}

async function customerRows(query = {}, limit = null) {
  await initRidesSchema(DB);
  const dates = bounds(query), search = searchText(query);
  const tripDate = (alias, args) => {
    let sql = '';
    if (dates.start) { sql += ` AND ${alias}.created_at>=?`; args.push(dates.start); }
    if (dates.end) { sql += ` AND ${alias}.created_at<?`; args.push(dates.end); }
    return sql;
  };
  const regArgs = [];
  const joinDates = tripDate('r', regArgs);
  const guestArgs = [];
  let guestDates = '';
  if (dates.start) { guestDates += ' AND r.created_at>=?'; guestArgs.push(dates.start); }
  if (dates.end) { guestDates += ' AND r.created_at<?'; guestArgs.push(dates.end); }
  const base = `SELECT * FROM (
    SELECT u.id AS id,u.fullName AS full_name,u.phone AS phone,'REGISTERED' AS account_type,
      u.createdAt AS joined_at,COUNT(r.id) AS taxi_trips,MAX(r.created_at) AS last_trip_at
    FROM users u LEFT JOIN ride_jobs r ON r.passenger_id=u.id${joinDates}
    WHERE u.role='PASSENGER' AND COALESCE(u.companyId,'')=''
    GROUP BY u.id,u.fullName,u.phone,u.createdAt
    UNION ALL
    SELECT 'guest:'||r.street_passenger_phone AS id,'Street pickup guest' AS full_name,
      r.street_passenger_phone AS phone,'GUEST' AS account_type,MIN(r.created_at) AS joined_at,
      COUNT(r.id) AS taxi_trips,MAX(r.created_at) AS last_trip_at
    FROM ride_jobs r WHERE r.source='STREET' AND (r.passenger_id IS NULL OR r.passenger_id='')
      AND r.street_passenger_phone<>''${guestDates}
    GROUP BY r.street_passenger_phone
  ) customer_records WHERE 1=1`;
  const searchFilter = like(search, ['full_name', 'phone']);
  const dateFilter = [];
  const dateArgs = [];
  if (dates.start) { dateFilter.push('last_trip_at>=?'); dateArgs.push(dates.start); }
  if (dates.end) { dateFilter.push('last_trip_at<?'); dateArgs.push(dates.end); }
  let sql = base + searchFilter.sql + (dateFilter.length ? ' AND ' + dateFilter.join(' AND ') : '') +
    ' ORDER BY COALESCE(last_trip_at,joined_at) DESC';
  const args = [...regArgs, ...guestArgs, ...searchFilter.args, ...dateArgs];
  const count = Number((await DB.prepare('SELECT COUNT(*) AS count FROM (' + sql + ') counted').get(...args)).count || 0);
  const { page, pageSize, offset } = paging(query);
  if (limit == null) { sql += ' LIMIT ?'; args.push(Math.max(0, Math.min(20000, Number(query.limit) || 20000))); }
  else { sql += ' LIMIT ? OFFSET ?'; args.push(pageSize, offset); }
  const rows = await DB.prepare(sql).all(...args);
  return { rows, total: count, page, pageSize };
}

async function taxiRows(query = {}, limit = null) {
  await initRidesSchema(DB);
  const dates = bounds(query), search = searchText(query);
  const filtersFor = alias => {
    const clauses = [], args = [];
    if (dates.start) { clauses.push(`${alias}.created_at>=?`); args.push(dates.start); }
    if (dates.end) { clauses.push(`${alias}.created_at<?`); args.push(dates.end); }
    return { clauses, args };
  };
  const one = filtersFor('r');
  const s = like(search, ['u.fullName', 'u.phone', 'r.street_passenger_phone', 'd.fullName', 'd.phone', 'v.plateNumber', 'r.route_json']);
  one.clauses.push(...(s.sql ? [s.sql.replace(/^ AND /, '')] : [])); one.args.push(...s.args);
  const shared = filtersFor('t');
  const ss = like(search, ['p.fullName', 'p.phone', 'd.fullName', 'd.phone', 'v.plateNumber', 't.route_json']);
  shared.clauses.push(...(ss.sql ? [ss.sql.replace(/^ AND /, '')] : [])); shared.args.push(...ss.args);
  const union = `SELECT * FROM (
    SELECT r.id,'METER_TAXI' AS service,r.status,r.source AS origin_type,r.tier,
      r.created_at,r.started_at,r.completed_at,r.passenger_id,
      COALESCE(NULLIF(u.fullName,''),NULLIF(r.street_passenger_phone,''),'Guest passenger') AS passenger_name,
      COALESCE(NULLIF(u.phone,''),r.street_passenger_phone,'') AS passenger_phone,
      r.driver_id,d.fullName AS driver_name,d.phone AS driver_phone,r.vehicle_id,v.plateNumber AS vehicle_plate,
      r.route_json,r.estimate_json,r.tariff_json,r.distance_m,r.waiting_seconds,r.commission_cents,r.settlement,
      NULL AS fare_cents,1 AS seats
    FROM ride_jobs r LEFT JOIN users u ON u.id=r.passenger_id LEFT JOIN users d ON d.id=r.driver_id
      LEFT JOIN vehicles v ON v.id=r.vehicle_id ${one.clauses.length ? 'WHERE ' + one.clauses.join(' AND ') : ''}
    UNION ALL
    SELECT t.id,'SHARED_TAXI' AS service,t.status,t.initiator_role AS origin_type,'SHARED' AS tier,
      t.created_at,t.started_at,t.completed_at,t.passenger_id,
      COALESCE(p.fullName,'') AS passenger_name,COALESCE(p.phone,'') AS passenger_phone,
      t.driver_id,d.fullName AS driver_name,d.phone AS driver_phone,t.vehicle_id,v.plateNumber AS vehicle_plate,
      t.route_json,t.estimate_json,NULL AS tariff_json,0 AS distance_m,0 AS waiting_seconds,t.commission_cents,t.settlement,
      t.fare_cents,t.seats
    FROM ride_shared_trips t LEFT JOIN users p ON p.id=t.passenger_id LEFT JOIN users d ON d.id=t.driver_id
      LEFT JOIN vehicles v ON v.id=t.vehicle_id ${shared.clauses.length ? 'WHERE ' + shared.clauses.join(' AND ') : ''}
  ) taxi_records ORDER BY created_at DESC`;
  const args = [...one.args, ...shared.args];
  const count = Number((await DB.prepare('SELECT COUNT(*) AS count FROM (' + union + ') counted').get(...args)).count || 0);
  const { page, pageSize, offset } = paging(query);
  const sql = limit == null ? union + ' LIMIT ?' : union + ' LIMIT ? OFFSET ?';
  if (limit == null) args.push(Math.max(0, Math.min(20000, Number(query.limit) || 20000)));
  else args.push(pageSize, offset);
  const rows = await DB.prepare(sql).all(...args);
  return { rows: rows.map(row => {
    const route = parseObject(row.route_json), estimate = parseObject(row.estimate_json), tariff = parseObject(row.tariff_json);
    let fareEtb = null;
    if (row.service === 'METER_TAXI' && row.started_at) {
      fareEtb = Math.round(Math.max(Number(tariff.minimumFareEtb || 0),
        (Number(tariff.baseFareEtb || 0) + Number(row.distance_m || 0) / 1000 * Number(tariff.perKmEtb || 0) +
        Number(row.waiting_seconds || 0) / 60 * Number(tariff.waitingPerMinuteEtb || 0)) * Number(tariff.multiplier || 1)) * 100) / 100;
    } else if (row.fare_cents != null) fareEtb = Number(row.fare_cents) / 100;
    return { ...row, origin: route.origin || route.pickupAddress || route.pickup || '', destination: route.destination || route.destinationAddress || '',
      fareEtb, estimatedFareEtb: estimate.estimatedFareEtb ?? null, distanceKm: Number(row.distance_m || 0) / 1000 || estimate.distanceKm || null };
  }), total: count, page, pageSize };
}

async function mobilityRows(query = {}, kind = 'CARGO', limit = null) {
  await initMobilitySchema(DB); await initMarketplaceSchema(DB);
  const dates = bounds(query), search = searchText(query), selected = String(kind || 'CARGO').toUpperCase();
  if (!['CARGO', 'GROUP'].includes(selected)) throw Object.assign(new Error('Choose Cargo or Group travel.'), { status: 400 });
  const clauses = ['r.kind=?'], args = [selected];
  if (dates.start) { clauses.push('r.created_at>=?'); args.push(dates.start); }
  if (dates.end) { clauses.push('r.created_at<?'); args.push(dates.end); }
  const s = like(search, ['r.origin', 'r.destination', 'r.customer_name', 'r.customer_phone', 'd.fullName', 'v.plateNumber', 'r.details']);
  if (s.sql) { clauses.push(s.sql.replace(/^ AND /, '')); args.push(...s.args); }
  const requests = `SELECT r.id,r.kind AS service,r.status,r.created_at,r.travel_date,r.origin,r.destination,r.people,
      r.vehicle_type,r.customer_name,r.customer_phone,r.details,r.quote_etb,r.driver_id,d.fullName AS driver_name,
      d.phone AS driver_phone,r.vehicle_id,v.plateNumber AS vehicle_plate,v.model AS vehicle_model,
      m.estimated_weight_kg,m.route_distance_km,m.settlement,q.quote_count
    FROM mobility_requests r LEFT JOIN users d ON d.id=r.driver_id LEFT JOIN vehicles v ON v.id=r.vehicle_id
      LEFT JOIN mobility_request_market m ON m.request_id=r.id
      LEFT JOIN (SELECT request_id,COUNT(*) AS quote_count FROM mobility_quotes GROUP BY request_id) q ON q.request_id=r.id
    WHERE ${clauses.join(' AND ')} AND r.status<>'DRAFT'`;
  let sql = requests;
  let allArgs = [...args];
  if (selected === 'GROUP') {
    const tripClauses = [], tripArgs = [];
    if (dates.start) { tripClauses.push('t.created_at>=?'); tripArgs.push(dates.start); }
    if (dates.end) { tripClauses.push('t.created_at<?'); tripArgs.push(dates.end); }
    if (search) { tripClauses.push("(LOWER(t.origin) LIKE ? OR LOWER(t.destination) LIKE ? OR LOWER(d.fullName) LIKE ? OR LOWER(v.plateNumber) LIKE ?)"); tripArgs.push(...Array(4).fill('%' + search.replace(/[%_]/g, '') + '%')); }
    const proposals = `SELECT t.id,'GROUP_TRIP' AS service,t.status,t.created_at,t.departure_at AS travel_date,t.origin,t.destination,
      t.seats AS people,v.vehicleType AS vehicle_type,'' AS customer_name,'' AS customer_phone,'' AS details,t.fare_etb AS quote_etb,
      t.driver_id,d.fullName AS driver_name,d.phone AS driver_phone,t.vehicle_id,v.plateNumber AS vehicle_plate,v.model AS vehicle_model,
      NULL AS estimated_weight_kg,NULL AS route_distance_km,'NONE' AS settlement,0 AS quote_count
      FROM mobility_trips t LEFT JOIN users d ON d.id=t.driver_id LEFT JOIN vehicles v ON v.id=t.vehicle_id${tripClauses.length ? ' WHERE ' + tripClauses.join(' AND ') : ''}`;
    sql = `SELECT * FROM (${requests} UNION ALL ${proposals}) all_group_records ORDER BY created_at DESC`;
    allArgs = [...args, ...tripArgs];
  } else sql += ' ORDER BY r.created_at DESC';
  const count = Number((await DB.prepare('SELECT COUNT(*) AS count FROM (' + sql + ') counted').get(...allArgs)).count || 0);
  const { page, pageSize, offset } = paging(query);
  const paged = limit == null ? sql + ' LIMIT ?' : sql + ' LIMIT ? OFFSET ?';
  if (limit == null) allArgs.push(Math.max(0, Math.min(20000, Number(query.limit) || 20000)));
  else allArgs.push(pageSize, offset);
  return { rows: await DB.prepare(paged).all(...allArgs), total: count, page, pageSize };
}

async function list(kind, query = {}, limit = null) {
  if (kind === 'customers') return customerRows(query, limit);
  if (kind === 'taxi') return taxiRows(query, limit);
  if (kind === 'cargo') return mobilityRows(query, 'CARGO', limit);
  if (kind === 'group') return mobilityRows(query, 'GROUP', limit);
  throw Object.assign(new Error('Unknown record type.'), { status: 404 });
}

module.exports = { list, bounds };
