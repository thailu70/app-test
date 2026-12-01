(() => {
  'use strict';
  const review = window.PassoCompanyEnvironment?.review === true;
  let leafletLoading = null;
  function leaflet() {
    if (window.L) return Promise.resolve(window.L);
    if (leafletLoading) return leafletLoading;
    leafletLoading = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = '/shared/vendor/leaflet/leaflet.js';
      const timeout = setTimeout(() => { script.remove(); leafletLoading = null; reject(Error('Map library timed out. Driver coordinates are available below.')); }, 10000);
      script.onload = () => { clearTimeout(timeout); resolve(window.L); };
      script.onerror = () => { clearTimeout(timeout); script.remove(); leafletLoading = null; reject(Error('Map library is unavailable. Driver coordinates are available below.')); };
      document.head.append(script);
    });
    return leafletLoading;
  }
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);
  const ethiopianDateTime = value => window.PassoEthiopianDateTime?.formatTimestamp(value) || String(value || '—');
  const ethiopianClock = value => window.PassoEthiopianDateTime?.formatClock(value) || String(value || '—');
  const label = status => ({ LIVE:'Live', STALE:'Stale GPS', OFFLINE:'Offline', NO_GPS:'No GPS yet' })[status] || 'No GPS yet';
  const serviceName = value => ({DAILY_COMMUTE:'Daily commute',INTERCITY:'Intercity',METER_TAXI:'Meter taxi',SHARED_TAXI:'Shared taxi',GROUP_TRAVEL:'Group travel',GROUP_REQUEST:'Group request',CARGO:'Cargo',UNASSIGNED:'Unassigned'})[value] || String(value || 'Unassigned');
  const badge = status => '<span class="fleet-badge ' + esc(status.toLowerCase()) + '">' + label(status) + '</span>';
  function age(seconds) {
    if (seconds == null) return 'No GPS report';
    if (seconds < 60) return seconds + ' sec ago';
    if (seconds < 3600) return Math.floor(seconds / 60) + ' min ago';
    if (seconds < 86400) return Math.floor(seconds / 3600) + ' hr ago';
    return Math.floor(seconds / 86400) + ' day(s) ago';
  }
  function mount({ container, apiUrl = '/api/fleet/tracking', token, compact = false, onSummary }) {
    if (!container) return () => {};
    container.innerHTML = '<section class="fleet-tracking">' +
      '<div class="fleet-toolbar"><div><h3>Driver GPS</h3><p>' + (review ? 'Synthetic fleet only. No production tracking.' : 'Live and last-known vehicle positions across every service. Refreshes every 15 seconds.') + '</p></div><div class="fleet-actions"><button type="button" data-fleet-fit>Fit fleet</button><button type="button" data-fleet-refresh>Refresh GPS</button></div></div>' +
      '<div class="fleet-stats" data-fleet-stats></div><p class="fleet-message" data-fleet-message role="status">Loading fleet GPS…</p>' +
      '<div class="fleet-layout"><div><div class="fleet-map" data-fleet-map aria-label="Map of real driver GPS locations"></div><p class="fleet-map-note" data-fleet-map-note>Road map: OpenStreetMap. No marker is shown without a real GPS report.</p></div>' +
      '<aside class="fleet-explainer"><h4>Reading the map</h4><p>' + badge('LIVE') + '<br>Active route and a GPS report within 2 minutes.</p><p>' + badge('STALE') + '<br>Active route; last report is over 2 minutes old.</p><p>' + badge('OFFLINE') + '<br>No active confirmed route. The marker is the last known position.</p><p>' + badge('NO_GPS') + '<br>No valid GPS report yet. No marker is placed.</p></aside></div>' +
      '<div class="fleet-filter"><input type="search" data-fleet-search aria-label="Find driver, vehicle or route" placeholder="Search driver, vehicle or route"><label>Service <select data-fleet-service aria-label="Filter by service"><option value="ALL">All services</option><option value="DAILY_COMMUTE">Daily commute</option><option value="INTERCITY">Intercity</option><option value="METER_TAXI">Meter taxi</option><option value="SHARED_TAXI">Shared taxi</option><option value="GROUP_TRAVEL">Group travel</option><option value="GROUP_REQUEST">Group request</option><option value="CARGO">Cargo</option><option value="UNASSIGNED">Unassigned</option></select></label><label>Status <select data-fleet-status aria-label="Filter by GPS status"><option value="ALL">All statuses</option><option value="LIVE">Live</option><option value="STALE">Stale GPS</option><option value="OFFLINE">Offline</option><option value="NO_GPS">No GPS yet</option></select></label></div>' +
      '<div class="fleet-table-wrap"><table class="fleet-table"><thead><tr><th><button type="button" data-fleet-sort="driver">Driver / vehicle ↕</button></th><th><button type="button" data-fleet-sort="route">Service / route ↕</button></th><th><button type="button" data-fleet-sort="status">GPS status ↕</button></th><th><button type="button" data-fleet-sort="time">Last GPS report ↕</button></th><th>Coordinates</th><th>Map</th></tr></thead><tbody data-fleet-rows></tbody></table></div>' +
      '<p class="fleet-footnote">Drivers must allow precise location, confirm arrival for their assigned route, and keep the driver screen open to send GPS. Old coordinates stay labelled with their last report time; they are never shown as live.</p></section>';
    if (compact) container.querySelector('.fleet-tracking')?.classList.add('overview-compact');
    const $ = selector => container.querySelector(selector);
    let rows = [], map = null, markers = null, mounted = true, busy = false, controller = null, fitInitially = true, mapStarting = false;
    let search = '', status = 'ALL', serviceFilter = 'ALL', sortKey = 'driver', sortDirection = 1;
    function fixes() {
      return rows.map(row => {
        const loc = { ...row.location };
        if (loc.lastGpsAt && loc.hasGpsLocation) {
          loc.ageSeconds = Math.max(0, Math.floor((Date.now() - Date.parse(loc.lastGpsAt)) / 1000));
          if (loc.status === 'LIVE' && loc.ageSeconds > 120) loc.status = 'STALE';
        }
        return { ...row, location: loc };
      });
    }
    function visibleRows() {
      return fixes().filter(row => (status === 'ALL' || row.location.status === status) &&
        (serviceFilter === 'ALL' || (row.service || row.trip?.service || 'UNASSIGNED') === serviceFilter) &&
        [row.driver?.name, row.driver?.phone, row.plateNumber, row.model, row.route?.name, serviceName(row.service || row.trip?.service)].join(' ').toLowerCase().includes(search))
        .sort((a,b)=>{const values={driver:r=>r.driver?.name||'',route:r=>serviceName(r.service||r.trip?.service)+' '+(r.route?.name||''),status:r=>r.location.status,time:r=>r.location.lastGpsAt||''};const av=String(values[sortKey](a)).toLowerCase(),bv=String(values[sortKey](b)).toLowerCase();return(av<bv?-1:av>bv?1:0)*sortDirection;});
    }
    function fit() {
      if (!map || !markers) return;
      map.invalidateSize();
      if (markers.getLayers().length) map.fitBounds(markers.getBounds(), { padding: [40, 40], maxZoom: 15 });
      else map.fitWorld();
    }
    async function drawMap() {
      if (!mounted || mapStarting) return;
      if (review) {
        $('[data-fleet-map]').classList.add('review-map-grid');
        $('[data-fleet-map]').textContent = 'Synthetic fleet location workspace';
        $('[data-fleet-map-note]').textContent = 'Demo: no external map, real driver or live location is contacted. Synthetic coordinates remain in the fleet table.';
        return;
      }
      try {
        if (!map) {
          mapStarting = true;
          const L = await leaflet();
          if (!mounted) return;
          map = L.map($('[data-fleet-map]'), { scrollWheelZoom: false }).fitWorld();
          const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, referrerPolicy: 'origin', attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' }).addTo(map);
          tiles.on('tileerror', () => { if (mounted) $('[data-fleet-map-note]').textContent = 'Road map tiles could not load. Driver markers and coordinates below remain available. Check your connection.'; });
          markers = L.featureGroup().addTo(map);
        }
        markers.clearLayers();
        for (const row of visibleRows()) {
          const loc = row.location;
          if (!loc.hasGpsLocation || !Number.isFinite(loc.latitude) || !Number.isFinite(loc.longitude)) continue;
          window.L.marker([loc.latitude, loc.longitude], { icon: window.L.divIcon({ className: 'fleet-pin ' + loc.status.toLowerCase(), iconSize: [22, 22], iconAnchor: [11, 11] }), title: (row.driver?.name || 'Unassigned driver') + ' · ' + row.plateNumber + ' · ' + label(loc.status) })
            .bindPopup('<div class="fleet-popup"><strong>' + esc(row.plateNumber || 'No vehicle') + '</strong><br>' + esc(row.driver?.name || 'No assigned driver') + '<br>' + esc(serviceName(row.service || row.trip?.service)) + '<br>' + esc(row.route?.name || 'No route assigned') + '<br>' + label(loc.status) + ' · ' + age(loc.ageSeconds) + '<br>' + esc(ethiopianDateTime(loc.lastGpsAt)) + '</div>').addTo(markers);
        }
        if (fitInitially && markers.getLayers().length) { fit(); fitInitially = false; }
      } catch (error) { if (mounted) $('[data-fleet-map-note]').textContent = error.message; }
      finally { mapStarting = false; }
    }
    function render() {
      if (!mounted) return;
      const all = fixes();
      $('[data-fleet-stats]').innerHTML = ['LIVE', 'STALE', 'OFFLINE', 'NO_GPS'].map(s => '<div class="fleet-stat"><strong>' + all.filter(r => r.location.status === s).length + '</strong><span>' + label(s) + '</span></div>').join('');
      if (typeof onSummary === 'function') onSummary({
        total: all.length,
        activeTrips: all.filter(row => Boolean(row.trip)).length,
        live: all.filter(row => row.location.status === 'LIVE').length,
        stale: all.filter(row => row.location.status === 'STALE').length,
        offline: all.filter(row => row.location.status === 'OFFLINE').length,
        noGps: all.filter(row => row.location.status === 'NO_GPS').length
      });
      const visible = visibleRows();
      $('[data-fleet-rows]').innerHTML = visible.length ? visible.map(row => {
        const loc = row.location, has = loc.hasGpsLocation;
        const service=row.service||row.trip?.service||(row.trip?.type==='INTERCITY'?'INTERCITY':'DAILY_COMMUTE');
        return '<tr><td><strong>' + esc(row.driver?.name || 'No assigned driver') + '</strong><small>' + esc([row.plateNumber,row.model].filter(Boolean).join(' · ') || 'No vehicle') + '</small><small>' + esc(row.driver?.phone || '') + '</small></td><td><strong>' + esc(serviceName(service)) + '</strong><small>' + esc(row.route?.name || 'No active trip') + '</small></td><td>' + badge(loc.status) + '</td><td>' + age(loc.ageSeconds) + '<small>' + esc(loc.lastGpsAt ? ethiopianDateTime(loc.lastGpsAt) : 'Waiting for driver phone') + '</small></td><td>' + (has ? Number(loc.latitude).toFixed(5) + ', ' + Number(loc.longitude).toFixed(5) : '—') + '</td><td>' + (has ? '<button type="button" data-fleet-focus="' + esc(row.id) + '">Locate</button>' : '—') + '</td></tr>';
      }).join('') : '<tr><td colspan="6" class="fleet-empty">' + (rows.length ? 'No vehicles match your filters.' : 'No fleet vehicles are registered yet. Add a vehicle and assign its driver and route to get started.') + '</td></tr>';
      drawMap();
    }
    async function refresh() {
      if (!mounted || busy || document.hidden) return;
      busy = true;
      const refreshButton = $('[data-fleet-refresh]');
      refreshButton.disabled = true;
      controller = new AbortController();
      const timeout = setTimeout(() => controller?.abort(), 10000);
      try {
        const response = await fetch(apiUrl, { headers: { Authorization: 'Bearer ' + (typeof token === 'function' ? token() : token), Accept: 'application/json' }, credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
        const body = await response.json();
        if (!response.ok || body.success !== true) {
          if (response.status === 401 || response.status === 403) rows = [];
          throw Error(body.error || 'Could not load fleet GPS (' + response.status + ').');
        }
        if (!mounted) return;
        rows = Array.isArray(body.vehicles) ? body.vehicles : [];
        $('[data-fleet-message]').classList.remove('error');
        $('[data-fleet-message]').textContent = 'Last refreshed ' + ethiopianClock(Date.now()) + ' · ' + rows.length + ' vehicle(s). ' + (rows.some(r => r.location?.hasGpsLocation) ? 'Only real GPS reports are plotted.' : 'Waiting for a driver to send GPS.');
      } catch (error) {
        if (!mounted) return;
        $('[data-fleet-message]').classList.add('error');
        $('[data-fleet-message]').textContent = (error.name === 'AbortError' ? 'GPS refresh timed out.' : error.message) + ' ' + (rows.length ? 'Showing the last loaded reports with their actual age. ' : '') + 'Use Refresh GPS to retry.';
      } finally {
        clearTimeout(timeout);
        busy = false;
        if (mounted) { refreshButton.disabled = false; render(); }
      }
    }
    const onClick = event => {
      const button = event.target.closest('button');
      if (!button) return;
      if (button.hasAttribute('data-fleet-refresh')) refresh();
      if (button.hasAttribute('data-fleet-fit')) { fitInitially = true; fit(); }
      const sort=button.getAttribute('data-fleet-sort');if(sort){if(sortKey===sort)sortDirection*=-1;else{sortKey=sort;sortDirection=1;}render();return;}
      const id = button.getAttribute('data-fleet-focus');
      if (id && map) {
        const row = rows.find(r => r.id === id);
        if (row?.location.hasGpsLocation) { map.invalidateSize(); map.setView([row.location.latitude, row.location.longitude], 16); }
      }
    };
    const onInput = () => { search = $('[data-fleet-search]').value.trim().toLowerCase(); status = $('[data-fleet-status]').value; serviceFilter = $('[data-fleet-service]').value; render(); };
    const onVisible = () => { if (!document.hidden) { map?.invalidateSize(); refresh(); } };
    container.addEventListener('click', onClick);
    $('[data-fleet-search]').addEventListener('input', onInput);
    $('[data-fleet-status]').addEventListener('change', onInput);
    $('[data-fleet-service]').addEventListener('change', onInput);
    document.addEventListener('visibilitychange', onVisible);
    const interval = setInterval(refresh, 15000);
    render();
    refresh();
    return () => { mounted = false; clearInterval(interval); controller?.abort(); document.removeEventListener('visibilitychange', onVisible); container.removeEventListener('click', onClick); $('[data-fleet-search]')?.removeEventListener('input',onInput); $('[data-fleet-status]')?.removeEventListener('change',onInput); $('[data-fleet-service]')?.removeEventListener('change',onInput); map?.remove(); container.innerHTML = ''; };
  }
  window.RoutepassFleetMap = { mount };
})();
