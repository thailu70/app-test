'use strict';

const { DB } = require('../db');
const { initRidesSchema } = require('./rides-schema');
const { initIntercitySchema } = require('./intercity-schema');
const { initMobilitySchema } = require('./mobility-schema');
const { initMarketplaceSchema } = require('./mobility-marketplace');

const STALE_SECONDS = 120;
let intercitySchemaReady;
async function ensureIntercitySchema() {
  if (!intercitySchemaReady) intercitySchemaReady = initIntercitySchema().catch(error => { intercitySchemaReady = null; throw error; });
  await intercitySchemaReady;
}
function parseRoute(raw) { try { const result = JSON.parse(raw || '{}'); return result && typeof result === 'object' ? result : {}; } catch (_) { return {}; } }
function toMillis(raw) {
  if (raw instanceof Date) return raw.getTime();
  if (typeof raw !== 'string' || !raw.trim()) return NaN;
  const text = raw.trim();
  return Date.parse(/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d+)?$/.test(text) ? text.replace(' ', 'T') + 'Z' : text);
}
function location(latitude, longitude, recordedAt, active, now, accuracy) {
  const lat = latitude == null ? NaN : Number(latitude), lng = longitude == null ? NaN : Number(longitude);
  const stamp = toMillis(recordedAt);
  const valid = Number.isFinite(lat) && Math.abs(lat) <= 90 && Number.isFinite(lng) && Math.abs(lng) <= 180 && Number.isFinite(stamp) && stamp <= now;
  const ageSeconds = valid ? Math.max(0, Math.floor((now - stamp) / 1000)) : null;
  return { latitude: valid ? lat : null, longitude: valid ? lng : null,
    lastGpsAt: Number.isFinite(stamp) ? new Date(stamp).toISOString() : null, ageSeconds,
    accuracyMeters: accuracy == null || !Number.isFinite(Number(accuracy)) ? null : Number(accuracy),
    hasGpsLocation: valid, status: !valid ? 'NO_GPS' : !active ? 'OFFLINE' : ageSeconds > STALE_SECONDS ? 'STALE' : 'LIVE' };
}
function createTrip(vehicleId, service, trip, routeName, point) {
  return { vehicleId: String(vehicleId), service, id: trip.id, status: trip.status,
    route: { id: trip.routeId || '', name: routeName || [trip.origin, trip.destination].filter(Boolean).join(' → ') || 'Route not specified' }, point };
}

async function allTracking() {
  await initRidesSchema(DB); await ensureIntercitySchema(); await initMobilitySchema(DB); await initMarketplaceSchema(DB);
  const vehicles = await DB.prepare(`SELECT v.id,v.plateNumber,v.model,v.vehicleType,v.status,v.driverId,v.companyId,
      u.fullName AS driverName,u.phone AS driverPhone,u.status AS driverStatus,r.id AS routeId,r.name AS routeName,r.routeType,
      l.latitude AS baseLatitude,l.longitude AS baseLongitude,l.speed AS baseSpeed,l.updated_at AS baseGpsAt
    FROM vehicles v LEFT JOIN users u ON u.id=v.driverId AND u.role='DRIVER'
      LEFT JOIN routes r ON r.id=v.assignedRouteId AND COALESCE(r.companyId,'')=COALESCE(v.companyId,'')
      LEFT JOIN vehicle_live_locations l ON l.vehicle_id=v.id
    ORDER BY v.plateNumber ASC`).all();
  const active = new Map();
  const add = row => { if (!row?.vehicleId) return; const old=active.get(row.vehicleId); if (!old || toMillis(row.point?.lastGpsAt)>toMillis(old.point?.lastGpsAt)) active.set(row.vehicleId,row); };

  const daily = await DB.prepare(`SELECT t.id,t.status,t.vehicleId,t.driverId,t.routeId,t.startTime AS startedAt,r.name AS routeName,
      l.latitude,l.longitude,l.updated_at AS lastGpsAt
    FROM trips t JOIN vehicles v ON v.id=t.vehicleId AND v.driverId=t.driverId AND v.assignedRouteId=t.routeId
    JOIN routes r ON r.id=t.routeId AND COALESCE(r.companyId,'')='' AND COALESCE(r.routeType,'DAILY_COMMUTE')='DAILY_COMMUTE'
    LEFT JOIN vehicle_live_locations l ON l.vehicle_id=v.id WHERE t.status='IN_PROGRESS'`).all();
  for (const row of daily) add(createTrip(row.vehicleId,'DAILY_COMMUTE',row,row.routeName,{latitude:row.latitude,longitude:row.longitude,lastGpsAt:row.lastGpsAt}));

  const intercity = await DB.prepare(`SELECT d.id,d.status,d.vehicle_id AS vehicleId,d.driver_id AS driverId,d.route_id AS routeId,
      d.origin,d.destination,d.departure_at AS startedAt,l.latitude,l.longitude,l.updated_at AS lastGpsAt
    FROM intercity_departures d JOIN vehicles v ON v.id=d.vehicle_id AND v.driverId=d.driver_id AND v.assignedRouteId=d.route_id AND v.companyId=d.company_id
    LEFT JOIN vehicle_live_locations l ON l.vehicle_id=v.id WHERE d.status IN ('BOARDING','IN_TRANSIT')`).all();
  for (const row of intercity) add(createTrip(row.vehicleId,'INTERCITY',row,null,{latitude:row.latitude,longitude:row.longitude,lastGpsAt:row.lastGpsAt}));

  const taxi = await DB.prepare(`SELECT r.id,r.status,r.vehicle_id AS vehicleId,r.driver_id AS driverId,r.route_json AS routeJson,
      r.last_latitude AS latitude,r.last_longitude AS longitude,r.last_point_at AS lastGpsAt,r.last_accuracy AS accuracyMeters
    FROM ride_jobs r WHERE r.status IN ('ACCEPTED','AT_PICKUP','IN_PROGRESS') AND r.vehicle_id IS NOT NULL`).all();
  for (const row of taxi) { const route=parseRoute(row.routeJson); add(createTrip(row.vehicleId,'METER_TAXI',row,[route.origin,route.destination].filter(Boolean).join(' → '),{latitude:row.latitude,longitude:row.longitude,lastGpsAt:row.lastGpsAt,accuracyMeters:row.accuracyMeters})); }

  const shared = await DB.prepare(`SELECT t.id,t.status,t.vehicle_id AS vehicleId,t.driver_id AS driverId,t.route_json AS routeJson,
      l.latitude,l.longitude,l.recorded_at AS lastGpsAt,l.accuracy_meters AS accuracyMeters
    FROM ride_shared_trips t LEFT JOIN ride_shared_locations l ON l.trip_id=t.id
    WHERE t.status IN ('BOARDING','IN_PROGRESS') AND t.vehicle_id IS NOT NULL`).all();
  for (const row of shared) { const route=parseRoute(row.routeJson); add(createTrip(row.vehicleId,'SHARED_TAXI',row,[route.origin,route.destination].filter(Boolean).join(' → '),{latitude:row.latitude,longitude:row.longitude,lastGpsAt:row.lastGpsAt,accuracyMeters:row.accuracyMeters})); }

  const group = await DB.prepare(`SELECT t.id,t.status,t.vehicle_id AS vehicleId,t.driver_id AS driverId,t.origin,t.destination,
      v.latitude,v.longitude,v.updated_at AS lastGpsAt
    FROM mobility_trips t LEFT JOIN vehicle_live_locations v ON v.vehicle_id=t.vehicle_id
    WHERE t.status IN ('BOARDING','IN_PROGRESS')`).all();
  for (const row of group) add(createTrip(row.vehicleId,'GROUP_TRAVEL',row,null,{latitude:row.latitude,longitude:row.longitude,lastGpsAt:row.lastGpsAt}));

  const privateJobs = await DB.prepare(`SELECT r.id,r.kind,r.status,r.vehicle_id AS vehicleId,r.driver_id AS driverId,r.origin,r.destination,
      l.latitude,l.longitude,l.recorded_at AS lastGpsAt,l.accuracy_meters AS accuracyMeters
    FROM mobility_requests r LEFT JOIN mobility_job_locations l ON l.request_id=r.id AND l.driver_id=r.driver_id
    WHERE r.status IN ('ASSIGNED','AT_PICKUP','LOADED','IN_TRANSIT','AT_DESTINATION') AND r.vehicle_id IS NOT NULL`).all();
  for (const row of privateJobs) add(createTrip(row.vehicleId,row.kind==='CARGO'?'CARGO':'GROUP_REQUEST',row,null,{latitude:row.latitude,longitude:row.longitude,lastGpsAt:row.lastGpsAt,accuracyMeters:row.accuracyMeters}));

  const now=Date.now();
  const result=vehicles.map(row=>{
    const trip=active.get(String(row.id));
    const point=trip?.point;
    const loc=location(point?.latitude??row.baseLatitude,point?.longitude??row.baseLongitude,point?.lastGpsAt??row.baseGpsAt,Boolean(trip),now,point?.accuracyMeters);
    const service=trip?.service || (String(row.companyId||'')?'INTERCITY':String(row.routeType||'DAILY_COMMUTE'));
    return { id:String(row.id),plateNumber:row.plateNumber||'',model:row.model||'',vehicleType:row.vehicleType||'',status:row.status||'',
      driver:row.driverId?{id:String(row.driverId),name:row.driverName||'',phone:row.driverPhone||'',status:row.driverStatus||''}:null,
      route:trip?.route || (row.routeId?{id:String(row.routeId),name:row.routeName||''}:null),
      trip:trip?{id:trip.id,status:trip.status,type:trip.service,service:trip.service}:null,service,location:loc };
  });
  const noVehicleDrivers=await DB.prepare(`SELECT u.id,u.fullName,u.phone,u.status FROM users u WHERE u.role='DRIVER' AND NOT EXISTS (SELECT 1 FROM vehicles v WHERE v.driverId=u.id) ORDER BY u.fullName`).all();
  for(const driver of noVehicleDrivers)result.push({id:'driver:'+driver.id,plateNumber:'',model:'',vehicleType:'',status:'NO_VEHICLE',driver:{id:String(driver.id),name:driver.fullName||'',phone:driver.phone||'',status:driver.status||''},route:null,trip:null,service:'UNASSIGNED',location:location(null,null,null,false,now)});
  return { generatedAt:new Date(now).toISOString(),staleAfterSeconds:STALE_SECONDS,vehicles:result };
}

module.exports={allTracking};
