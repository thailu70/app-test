(() => {
  "use strict";
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const TOKEN_KEY = "routepass_admin_token";
  const state = { token: sessionStorage.getItem(TOKEN_KEY) || "", user: null, view: "overview", cache: {} };
  let adminOtpSentFor = "";
  let adminVerificationToken = "";
  let adminResendTimer = null;
  let fleetMapCleanup = null;
  let resourcePanelCleanup = null;
  let masterDataCleanup = null;
  let applicationsCleanup = null;
  let mobilityCleanup = null;
  let ridesCleanup = null;
  let recordsCleanup = null;
  let routeEditor = null;
  let departureAreaController = null;
  let routeEditRequest = 0;
  let renderRevision = 0;
  const labels = {
    overview: ["Overview", "A live snapshot of RoutePass service operations."],
    reports: ["Performance reports", "Daily commute performance in Addis Ababa time."],
    drivers: ["Drivers & routes", "Review driver-owned vehicles and assign approved operating routes."],
    applications: ["Applications", "Review new driver and company applications from the public registration portal."],
    mobility: ["Group travel & cargo", "Review proposed group trips and assign drivers to private travel and cargo requests."],
    rides: ["Taxi & shared rides", "Configure taxi fares, approve drivers and vehicles, and support shared seat journeys."],
    records: ["Customers & service records", "Search customers and expand meter taxi, group travel and cargo records. Export filtered records for Excel."],
    "admin-access": ["Admin access", "Assign role-based access to trusted administrators. Every change is recorded."],
    gps: ["Driver GPS", "Live and last-known positions across every RoutePass transport service."],
    companies: ["Company access", "Invite transport companies and issue one-time registration codes."],
    routes: ["Manage routes", "Create, edit, activate and deactivate RoutePass transit routes."],
    vehicles: ["Vehicles", "Fleet availability and current assignments."],
    subscriptions: ["Subscriptions", "Passenger subscription records and payment state."],
    payments: ["Payments", "Transaction history for operational review."],
    checkins: ["Check-ins", "Recent passenger boarding records."],
    complaints: ["Complaints", "Review passenger reports and update case status."],
    "audit-logs": ["Audit log", "Recent administrative and operational changes."],
    settings: ["Settings", "Monitor server capacity and configure RoutePass integrations."],
    "master-data": ["Master Data", "Manage vehicle types and GPS settings for daily commute and intercity travel."]
  };

  function esc(value) {
    return String(value ?? "—").replace(/[&<>"']/g, (char) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[char]);
  }
  function value(row, ...keys) {
    for (const key of keys) if (row && row[key] !== undefined && row[key] !== null && row[key] !== "") return row[key];
    return "—";
  }
  function asArray(response, key) { return Array.isArray(response?.[key]) ? response[key] : []; }
  function money(number) {
    const parsed = Number(number);
    return Number.isFinite(parsed) ? "ETB " + parsed.toLocaleString("en-ET", { maximumFractionDigits: 2 }) : "ETB 0";
  }
  function dateText(v) {
    if (!v || v === "—") return "—";
    if (window.PassoEthiopianDateTime) return window.PassoEthiopianDateTime.formatTimestamp(v);
    const raw = String(v);
    const isDateOnly = /^\d{4}-\d{2}-\d{2}$/.test(raw);
    const d = isDateOnly
      ? (() => { const [year, month, day] = raw.split("-").map(Number); return new Date(Date.UTC(year, month - 1, day, 12)); })()
      : new Date(raw);
    if (Number.isNaN(d.getTime())) return raw;
    if (isDateOnly) return new Intl.DateTimeFormat("en-ET-u-ca-ethiopic", { timeZone: "Africa/Addis_Ababa", dateStyle: "medium" }).format(d);
    const eatHour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Addis_Ababa", hour: "2-digit", hourCycle: "h23" }).format(d));
    const minute = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Addis_Ababa", minute: "2-digit" }).format(d);
    const etHour = (eatHour + 18) % 24;
    const hour12 = etHour % 12 || 12;
    const part = etHour <= 11 ? "Day" : etHour <= 17 ? "Evening" : "Night";
    const shifted = new Date(d.getTime() - 6 * 60 * 60 * 1000);
    const date = new Intl.DateTimeFormat("en-ET-u-ca-ethiopic", { timeZone: "Africa/Addis_Ababa", dateStyle: "medium" }).format(shifted);
    return date + " · " + String(hour12).padStart(2, "0") + ":" + String(minute).padStart(2, "0") + " · " + part;
  }
  function eatToEthiopianClock(value) {
    const match = /^(\d{1,2}):(\d{2})$/.exec(String(value || ""));
    const eatHour = match ? Number(match[1]) : 6;
    const minute = match ? Number(match[2]) : 0;
    const etHour = ((eatHour - 6) % 24 + 24) % 24;
    return { hour: etHour % 12 || 12, minute, period: etHour < 12 ? "D" : etHour < 18 ? "E" : "N" };
  }
  function ethiopianToEat(hour, minute, period) {
    const value = Number(hour);
    const normalized = period === "N" ? (value >= 6 && value <= 11 ? value : 6)
      : period === "E" ? (value === 12 || (value >= 1 && value <= 5) ? value : 12)
      : value;
    const etHour = period === "D" ? normalized % 12 : period === "E" ? 12 + normalized % 12 : 12 + normalized;
    return String((etHour + 6) % 24).padStart(2, "0") + ":" + String(minute).padStart(2, "0");
  }
  function ethiopianPeriodLabel(hour, period) {
    if (period === "D") return "ቀን · Day";
    if (period === "E") return "ማታ · Evening";
    return "ሌሊት · Night";
  }
  function bindEthiopianTimePicker(form, fieldName) {
    const hidden = form.elements.namedItem(fieldName);
    const host = form.querySelector('[data-ethiopian-time-picker="' + fieldName + '"]');
    if (!hidden || !host) return;
    const hours = Array.from({ length: 12 }, (_, i) => i + 1).map(hour => '<option value="' + hour + '">' + String(hour).padStart(2, "0") + '</option>').join("");
    const minutes = Array.from({ length: 60 }, (_, i) => '<option value="' + i + '">' + String(i).padStart(2, "0") + '</option>').join("");
    host.innerHTML = '<div class="ethiopian-time-controls"><label>Hour · ሰዓት<select data-clock-hour aria-label="Ethiopian clock hour">' + hours + '</select></label>' +
      '<label>Minute · ደቂቃ<select data-clock-minute aria-label="Minute">' + minutes + '</select></label>' +
      '<label>Period<select data-clock-period aria-label="Ethiopian day period"><option value="D">ቀን · Day</option><option value="E">ማታ · Evening</option><option value="N">ሌሊት · Night</option></select></label></div><span class="ethiopian-time-preview" data-clock-preview></span>';
    const hourInput = host.querySelector('[data-clock-hour]'), minuteInput = host.querySelector('[data-clock-minute]'), periodInput = host.querySelector('[data-clock-period]');
    const sync = () => {
      const normalizedHour = periodInput.value === "N" ? (Number(hourInput.value) >= 6 && Number(hourInput.value) <= 11 ? hourInput.value : "6")
        : periodInput.value === "E" ? (hourInput.value === "12" || (Number(hourInput.value) >= 1 && Number(hourInput.value) <= 5) ? hourInput.value : "12")
        : hourInput.value;
      hourInput.value = normalizedHour;
      hidden.value = ethiopianToEat(hourInput.value, minuteInput.value, periodInput.value);
      host.querySelector('[data-clock-preview]').textContent = String(hourInput.value).padStart(2, "0") + ":" + String(minuteInput.value).padStart(2, "0") + " · " + ethiopianPeriodLabel(hourInput.value, periodInput.value);
    };
    const load = () => {
      const parts = eatToEthiopianClock(hidden.value);
      hourInput.value = String(parts.hour); minuteInput.value = String(parts.minute); periodInput.value = parts.period; sync();
    };
    [hourInput, minuteInput, periodInput].forEach(input => input.addEventListener("change", sync));
    form.addEventListener("reset", () => setTimeout(load, 0));
    load();
  }
  function refreshEthiopianTimePicker(form, fieldName) {
    const hidden = form.elements.namedItem(fieldName), host = form.querySelector('[data-ethiopian-time-picker="' + fieldName + '"]');
    if (!hidden || !host) return;
    const parts = eatToEthiopianClock(hidden.value);
    const hour = host.querySelector('[data-clock-hour]'), minute = host.querySelector('[data-clock-minute]'), period = host.querySelector('[data-clock-period]');
    hour.value = String(parts.hour); minute.value = String(parts.minute); period.value = parts.period;
    if (period.value === "N" && (Number(hour.value) < 6 || Number(hour.value) > 11)) hour.value = "6";
    if (period.value === "E" && Number(hour.value) !== 12 && (Number(hour.value) < 1 || Number(hour.value) > 5)) hour.value = "12";
    host.querySelector('[data-clock-preview]').textContent = String(hour.value).padStart(2, "0") + ":" + String(minute.value).padStart(2, "0") + " · " + ethiopianPeriodLabel(hour.value, period.value);
  }
  function ethiopianTimeText(value) {
    const parts = eatToEthiopianClock(value);
    if (!/^\d{1,2}:\d{2}$/.test(String(value || ""))) return String(value || "—");
    return String(parts.hour).padStart(2, "0") + ":" + String(parts.minute).padStart(2, "0") + " · " + ethiopianPeriodLabel(String(parts.hour), parts.period);
  }
  function pill(status) {
    const text = String(status ?? "UNKNOWN");
    const cls = text.toLowerCase().replace(/[^a-z0-9_-]/g, "_");
    return '<span class="pill ' + esc(cls) + '">' + esc(text.replace(/_/g, " ")) + "</span>";
  }
  async function api(path, options = {}) {
    const headers = { Accept: "application/json", ...(options.headers || {}) };
    if (state.token) headers.Authorization = "Bearer " + state.token;
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    const response = await fetch(path, { ...options, headers, credentials: "same-origin", cache: "no-store" });
    let body = {};
    try { body = await response.json(); } catch (_) {}
    if (!response.ok) {
      if (response.status === 401 && state.token) logout(false);
      throw new Error(body.error || body.message || ("Request failed (" + response.status + ")"));
    }
    return body;
  }
  function showLogin(error = "") {
    $("#login-view").hidden = false;
    $("#app-view").hidden = true;
    $("#login-error").hidden = !error;
    $("#login-error").textContent = error;
  }
  function showApp() {
    $("#login-view").hidden = true;
    $("#app-view").hidden = false;
    $("#admin-name").textContent = state.user?.fullName || state.user?.phone || "Administrator";
    $("#avatar").textContent = (state.user?.fullName || "A").slice(0, 1).toUpperCase();
    $("#admin-role").textContent = state.user?.adminRoleLabel || state.user?.adminRole || "Administrator";
    const permissions = state.user?.adminPermissions || [];
    $$("[data-permission]").forEach(button => {
      button.hidden = !permissions.includes("*") && !permissions.includes(button.dataset.permission);
    });
  }
  function toast(message, isError = false) {
    const el = $("#toast");
    el.textContent = message;
    el.classList.toggle("error", isError);
    el.hidden = false;
    window.clearTimeout(toast.timer);
    toast.timer = window.setTimeout(() => { el.hidden = true; }, 4500);
  }
  function logout(show = true) {
    clearRouteControls();
    fleetMapCleanup?.();
    fleetMapCleanup = null;
    resourcePanelCleanup?.();
    resourcePanelCleanup = null;
    masterDataCleanup?.();
    masterDataCleanup = null;
    applicationsCleanup?.();
    applicationsCleanup = null;
    mobilityCleanup?.();
    mobilityCleanup = null;
    ridesCleanup?.();
    ridesCleanup = null;
    recordsCleanup?.();
    recordsCleanup = null;
    renderRevision++;
    sessionStorage.removeItem(TOKEN_KEY);
    state.token = "";
    state.user = null;
    state.cache = {};
    if (show) showLogin();
    else showLogin("Your session expired. Sign in again.");
  }
  function table(headers, rows, empty = "No records found.") {
    const head = "<thead><tr>" + headers.map(h => "<th>" + esc(h.label) + "</th>").join("") + "</tr></thead>";
    const body = rows.length
      ? "<tbody>" + rows.map(row => "<tr>" + headers.map(h => "<td>" + (h.render ? h.render(row) : esc(value(row, ...(h.keys || [h.key])))) + "</td>").join("") + "</tr>").join("") + "</tbody>"
      : '<tbody><tr><td class="empty-cell" colspan="' + headers.length + '">' + esc(empty) + "</td></tr></tbody>";
    return '<div class="table-wrap"><table>' + head + body + "</table></div>";
  }
  function section(title, description, body, action = "") {
    return '<section class="card section-card"><div class="section-title"><div><h3>' + esc(title) + '</h3><p>' + esc(description) + "</p></div>" + action + "</div>" + body + "</section>";
  }
  function pageHeader(title, description, action = "") {
    return '<div class="page-header"><div><h2>' + esc(title) + '</h2><p>' + esc(description) + "</p></div>" + action + "</div>";
  }
  function statCard(title, number, sub) {
    return '<div class="card stat-card"><div class="stat-label">' + esc(title) + '</div><div class="stat-value">' + esc(number) + '</div><div class="stat-foot">' + esc(sub) + "</div></div>";
  }
  function dashboardHealthCard(title, status, detail, stateName, target) {
    const content = '<span class="dashboard-health-title">' + esc(title) + '</span><strong>' + esc(status) + '</strong><small>' + esc(detail) + '</small>';
    return target
      ? '<button type="button" class="dashboard-health-card ' + esc(stateName || '') + '" data-go="' + esc(target) + '">' + content + '</button>'
      : '<div class="dashboard-health-card ' + esc(stateName || '') + '">' + content + '</div>';
  }
  function dashboardQueueItem(title, count, detail, view) {
    return '<button type="button" class="dashboard-queue-item" data-go="' + esc(view) + '"><span><strong>' + esc(title) + '</strong><small>' + esc(detail) + '</small></span><b>' + esc(count) + '<span aria-hidden="true">›</span></b></button>';
  }
  async function loadLookups() {
    const [routeResult, vehicleResult] = await Promise.all([api("/api/admin/routes"), api("/api/vehicles")]);
    state.cache.routes = asArray(routeResult, "routes");
    state.cache.vehicles = asArray(vehicleResult, "vehicles");
  }
  async function renderOverview() {
    const permissions = state.user?.adminPermissions || [];
    const can = permission => permissions.includes("*") || permissions.includes(permission);
    const optional = (permission, path) => can(permission) ? api(path).catch(() => null) : Promise.resolve(null);
    const [result, resourcesResult, smsConfig, smsGateway, pushStatus, auditResult] = await Promise.all([
      api("/api/admin/stats"),
      optional("settings.read", "/api/admin/system/resources"),
      optional("settings.read", "/api/admin/integrations/afro-sms"),
      optional("settings.read", "/api/admin/integrations/phone-sms-gateway"),
      optional("mobility.read", "/api/mobility/admin/marketplace/push-status"),
      optional("audit.read", "/api/admin/audit-logs")
    ]);
    const s = result.stats || {};
    const number = key => Number(s[key] || 0);
    const pendingTotal = number("pendingApplications") + number("proposedGroupTrips") + number("pendingGroupRequests") +
      number("pendingCargoRequests") + number("pendingTaxiCalls") + number("openComplaints");
    const resources = resourcesResult?.resources || {};
    const cpu = typeof resources.cpuPercent === "number" && Number.isFinite(resources.cpuPercent) ? resources.cpuPercent : null;
    const ram = typeof resources.memoryPercent === "number" && Number.isFinite(resources.memoryPercent) ? resources.memoryPercent : null;
    const capacityStatus = resources.busy ? "Requests paused" : cpu !== null && ram !== null ? "Operating normally" : "Waiting for readings";
    const capacityDetail = cpu !== null && ram !== null
      ? 'CPU ' + cpu.toFixed(1) + '% · RAM ' + ram.toFixed(1) + '% · limit ' + Number(resources.limitPercent || 90) + '%'
      : "Live capacity sample is unavailable";
    const gateway = smsGateway || {};
    const smsSelected = gateway.deliveryMode || "AFRO_SMS";
    const afroConfigured = Boolean(smsConfig?.configured?.AFRO_SMS_API_TOKEN);
    let smsState = "needs-attention", smsStatus = "SMS needs setup", smsDetail = "No active provider is confirmed.";
    if (smsSelected === "PHONE_GATEWAY" && gateway.enabled) {
      const onlinePhones = asArray(gateway.devices).filter(device => device.online).length;
      smsStatus = onlinePhones ? "Phone gateway ready" : "Phone gateway offline";
      smsDetail = onlinePhones + " paired phone(s) online · " + Number(gateway.deliveryCounts?.failed || 0) + " failed sends";
      smsState = onlinePhones ? "healthy" : "needs-attention";
    } else if (smsSelected === "AFRO_SMS" && afroConfigured) {
      smsStatus = "Afro SMS configured";
      smsDetail = "Provider credentials are configured; live delivery checks are available in Settings.";
      smsState = "healthy";
    }
    const pushEnabled = Boolean(pushStatus?.enabled);
    const pushStatusText = pushEnabled ? "FCM configured" : pushStatus?.reason === "NOT_CONFIGURED" ? "FCM not configured" : "FCM unavailable";
    const pushDetail = pushStatus?.lastDelivery?.status
      ? "Last send " + String(pushStatus.lastDelivery.status).toLowerCase() + (pushStatus.lastDelivery.at ? " · " + dateText(pushStatus.lastDelivery.at) : "")
      : pushEnabled ? "No successful device delivery recorded yet" : "Push delivery is not ready";
    const pushHealth = pushEnabled && pushStatus?.lastDelivery?.status === "SENT" ? "healthy" : "needs-attention";
    const logs = asArray(auditResult, "logs").slice(0, 5);
    const auditBody = can("audit.read")
      ? table([
        { label: "When", render: row => esc(dateText(value(row, "timestamp", "createdAt", "created_at"))) },
        { label: "Activity", keys: ["action"] },
        { label: "Role", keys: ["role"] }
      ], logs, "No recent administrator activity.")
      : '<p class="dashboard-muted">Audit activity is restricted for this role.</p>';
    const queue = [
      dashboardQueueItem("Applications", number("pendingApplications"), "Submitted and waiting for review", "applications"),
      dashboardQueueItem("Proposed group trips", number("proposedGroupTrips"), "Waiting for admin approval", "mobility"),
      dashboardQueueItem("Group travel requests", number("pendingGroupRequests"), "Waiting for a driver assignment", "mobility"),
      dashboardQueueItem("Cargo requests", number("pendingCargoRequests"), "Waiting for a driver assignment", "mobility"),
      dashboardQueueItem("Taxi calls", number("pendingTaxiCalls"), "Waiting for a driver", "rides"),
      dashboardQueueItem("Open complaints", number("openComplaints"), "Passenger cases needing review", "complaints")
    ].join("");
    const overviewMap = can("gps.live")
      ? '<div id="admin-overview-fleet-map"></div><a class="overview-map-link" href="#" data-go="gps">Open fleet GPS details <span aria-hidden="true">→</span></a>'
      : '<div class="overview-map-empty"><strong>Fleet GPS is permission restricted</strong><span>This administrator role does not have live-location access.</span></div>';
    const title = state.user?.adminRole === "SUPER_ADMIN" ? "Super Admin command center" : "Operations command center";
    const headerActions = '<div class="overview-header-actions"><span class="overview-updated">Updated ' + esc(dateText(new Date().toISOString())) + '</span><button class="btn btn-secondary" data-go="overview">Refresh</button>' +
      (can("gps.live") ? '<button class="btn btn-primary" data-go="gps">Live fleet</button>' : '') + '</div>';
    return pageHeader(title, "Live service health, work queues and fleet activity.", headerActions) +
      '<section class="dashboard-health" aria-label="System health">' +
      dashboardHealthCard("API & data", "Operational", "Dashboard and database queries succeeded", "healthy") +
      dashboardHealthCard("CPU & RAM", capacityStatus, capacityDetail, resources.busy ? "needs-attention" : cpu !== null && ram !== null ? "healthy" : "unknown", can("settings.read") ? "settings" : null) +
      dashboardHealthCard("SMS delivery", smsStatus, smsDetail, smsState, can("settings.read") ? "settings" : null) +
      dashboardHealthCard("Push notifications", pushStatusText, pushDetail, pushHealth, can("settings.read") ? "settings" : null) +
      '</section>' +
      '<section class="dashboard-kpis" aria-label="Live operations summary">' +
      '<article class="card dashboard-kpi"><span>Active trips</span><strong data-overview-active-trips>—</strong><small>Across all transport services</small></article>' +
      '<article class="card dashboard-kpi"><span>Live GPS</span><strong data-overview-live-gps>—</strong><small data-overview-live-gps-detail>Waiting for live fleet readings</small></article>' +
      '<article class="card dashboard-kpi"><span>Needs attention</span><strong>' + esc(pendingTotal) + '</strong><small>Applications, requests and complaints</small></article>' +
      '<article class="card dashboard-kpi"><span>Open complaints</span><strong>' + esc(number("openComplaints")) + '</strong><small>Passenger cases awaiting review</small></article>' +
      '</section>' +
      '<div class="dashboard-main-grid"><div>' +
      '<section class="card section-card dashboard-queue"><div class="section-title"><div><h3>Needs attention</h3><p>Open the relevant queue to take action.</p></div><span class="dashboard-queue-total">' + esc(pendingTotal) + ' open</span></div>' +
      (pendingTotal ? queue : '<p class="dashboard-clear">All review and service queues are clear.</p>') + '</section>' +
      '<section class="card section-card"><div class="section-title"><div><h3>Service totals</h3><p>Current registered service capacity.</p></div></div><div class="stats-grid overview-business">' +
      statCard("Passengers", value(s, "totalPassengers"), "Registered passenger accounts") +
      statCard("Drivers", value(s, "totalDrivers"), "Registered driver accounts") +
      statCard("Active routes", value(s, "activeRoutes"), "Routes available for daily commute") +
      statCard("Available vehicles", value(s, "activeVehicles"), "Vehicles not marked for maintenance") +
      statCard("Active subscriptions", value(s, "activeSubscriptions"), "Current commuter passes") +
      statCard("Recorded revenue", money(s.totalRevenueEtb), "Verified transactions; test payments excluded") +
      '</div></section></div><div>' +
      section("Recent admin activity", "Latest role and operational changes.", auditBody) +
      section("Boarding activity", "Passenger check-ins recorded by the system.", '<div class="dashboard-checkin"><strong>' + esc(value(s, "todayCheckins")) + '</strong><span>boardings recorded</span></div>') +
      '</div></div>' +
      section("Live fleet map", "Current positions are shown only when a real GPS report is available.", overviewMap);
  }
  async function renderSettings() {
    const result = await api("/api/admin/integrations/afro-sms").catch(error => ({ settingsError: error.message }));
    const configured = result.configured || {};
    const gateway = await api("/api/admin/integrations/phone-sms-gateway").catch(error => ({ gatewayError: error.message, devices: [] }));
    const gatewayDevices = asArray(gateway.devices).map(device =>
      '<div class="inline-actions" style="justify-content:space-between;padding:10px 0;border-top:1px solid var(--border)"><span><strong>' +
      esc(device.device_name || "Android phone") + '</strong> · ' + (device.online ? "Online" : "Offline") +
      (device.last_seen_at ? ' · Last seen ' + esc(device.last_seen_at) : '') +
      '</span><button class="btn btn-secondary" type="button" data-phone-gateway-revoke="' + esc(device.id) + '">Disconnect</button></div>'
    ).join("");
    const smsCounts = gateway.deliveryCounts || {};
    const smsFailureLabels = {
      sms_carrier_rejected_or_timeout: "The mobile network rejected the SMS or did not confirm it.",
      sms_send_timeout: "The phone network did not respond in time.",
      sms_subscription_not_selected: "Select a SIM for SMS in the phone settings.",
      sms_not_supported: "The paired phone cannot send SMS.",
      sms_parts_limit: "The message exceeds the paired phone’s SMS segment limit.",
      sms_android_blocked_submit: "Android blocked the send request. Check the gateway’s SMS permission and selected SIM.",
      sms_android_blocked_callback: "Android blocked SMS confirmation setup. Check the gateway’s app permissions.",
      sms_android_blocked_manager: "Android blocked access to the SIM SMS service.",
      sms_android_blocked_subscription_lookup: "Android blocked access to the default SMS SIM.",
      sms_android_blocked_manager_lookup: "Android could not open the phone SMS service.",
      sms_android_blocked_subscription_manager: "Android blocked access to the selected SIM SMS service.",
      sms_android_blocked_message_split: "Android could not prepare the message for this SIM.",
      sms_permission_denied: "Allow SMS permission for the Passo gateway app.",
      sms_arguments_invalid: "The phone could not accept the SMS request.",
      sms_radio_off: "The phone SIM radio is off.",
      sms_no_service: "The phone has no mobile network service.",
      sms_limit_exceeded: "The SIM or carrier SMS sending limit was reached.",
      sms_fdn_check_failure: "The SIM fixed-number restriction blocked this SMS.",
      sms_null_pdu: "The phone could not prepare this SMS.",
      sms_manager_IllegalArgumentException: "The phone rejected the recipient or SMS request.",
      sms_manager_SecurityException: "Android blocked the SMS service operation.",
      message_policy_rejected: "This message did not match Passo’s SMS sending rules.",
      recipient_invalid: "The recipient phone number is invalid.",
      sms_generic_failure: "The phone or mobile network rejected this SMS.",
      gateway_ack_timeout: "The gateway phone did not confirm the send.",
      gateway_job_expired: "The phone did not process this message before it expired."
    };
    const latestSmsFailure = gateway.latestFailure;
    const smsDeliverySummary = '<p class="hint">Phone queue: ' +
      Number(smsCounts.pending || 0) + Number(smsCounts.sending || 0) + ' waiting · ' +
      Number(smsCounts.sent || 0) + ' phone-confirmed · ' + Number(smsCounts.failed || 0) + ' failed.</p>' +
      (latestSmsFailure ? '<p class="form-message error" role="status">Latest send issue: ' +
        esc(smsFailureLabels[latestSmsFailure.failureCode] || 'The phone could not send this message (' + latestSmsFailure.failureCode + ').') +
        (latestSmsFailure.occurredAt ? ' · ' + esc(latestSmsFailure.occurredAt) : '') + '</p>' : '') +
      '<p class="hint">“Phone-confirmed” means Android accepted the SMS for sending. Delivery to the recipient still depends on the SIM and mobile network.</p>';
    const pilotPhoneText = asArray(gateway.additionalPilotNumbers).join("\n");
    const pilotSmsSection = section("SMS delivery", "Choose the preferred provider. If it rejects a number or message, the connected phone SIM automatically tries as backup for any valid Ethiopian number.",
      '<form id="pilot-sms-form" class="form-card" style="padding:0;border:0;box-shadow:none">' +
      '<fieldset style="border:0;padding:0;margin:0"><legend class="field-label">SMS provider</legend>' +
      '<div class="inline-actions" style="gap:18px;margin:10px 0 18px">' +
      '<label style="display:flex;gap:8px;align-items:center"><input type="radio" name="deliveryMode" value="AFRO_SMS"' + (gateway.deliveryMode === "AFRO_SMS" ? ' checked' : '') + '> Afro SMS</label>' +
      '<label style="display:flex;gap:8px;align-items:center"><input type="radio" name="deliveryMode" value="PHONE_GATEWAY"' + (gateway.deliveryMode === "PHONE_GATEWAY" ? ' checked' : '') + (gateway.enabled ? '' : ' disabled') + '> Paired phone SIM first (all numbers)</label>' +
      '</div></fieldset>' +
      '<input type="hidden" id="pilot-sms-numbers" value="' + esc(pilotPhoneText) + '">' +
      '<p class="hint">Login codes, cargo/group verification codes, and trip updates can go to any valid number. The paired phone sends only encrypted, Passo-generated messages.</p>' +
      (!gateway.enabled ? '<p class="hint">The phone gateway is not enabled on the server yet. Afro SMS remains available.</p>' : '') +
      '<div class="form-actions"><button class="btn btn-primary" type="submit">Save SMS settings</button></div><p id="pilot-sms-message" class="form-message" hidden role="status"></p></form>');
    return pageHeader("Settings", "Monitor server capacity and manage passenger SMS notifications.") +
      (window.RoutepassResources ? window.RoutepassResources.markup() : "") +
      pilotSmsSection +
      (result.settingsError ? section("Afro SMS", "SMS settings could not be loaded.", '<div class="empty-note">' + esc(result.settingsError) + '</div>') :
      section("Afro SMS", "Enter the AfroMessage token and Identifier ID. The token is stored securely and is never displayed after saving.",
        '<form id="afro-sms-form" class="form-card" style="padding:0;border:0;box-shadow:none">' +
        '<div class="driver-form-grid">' +
        '<div class="field"><label for="afro-sms-token">API token</label><input id="afro-sms-token" name="apiToken" type="password" autocomplete="new-password" placeholder="Paste Afro SMS API token" required><span class="hint">' + (configured.AFRO_SMS_API_TOKEN ? 'A token is already saved. Enter a new token only when rotating it.' : 'Required before RoutePass can send SMS notifications.') + '</span></div>' +
        '<div class="field"><label for="afro-sms-identifier">Identifier ID (from, optional)</label><input id="afro-sms-identifier" name="identifier" maxlength="120" placeholder="Leave blank to use your default identifier"><span class="hint">Use an Identifier ID only when your AfroMessage account has multiple short codes. Otherwise leave it blank.</span></div>' +
        '<div class="field"><label for="afro-sms-sender">Approved sender name</label><input id="afro-sms-sender" name="sender" maxlength="40" value="WHALE" placeholder="Approved AfroMessage sender"><span class="hint">For the WHALE identifier, use the approved sender name from AfroMessage. The default is WHALE.</span></div>' +
        '<div class="field"><label for="afro-sms-url">API URL</label><input id="afro-sms-url" name="url" type="url" value="https://api.afromessage.com/api/send"><span class="hint">Leave the default Afro SMS endpoint unless your account uses another URL.</span></div>' +
        '</div><div class="form-actions"><button class="btn btn-primary" type="submit">Save Afro SMS settings</button></div><div class="driver-form-grid" style="margin-top:16px"><div class="field"><label for="afro-sms-test-phone">Test phone number</label><input id="afro-sms-test-phone" type="tel" placeholder="09XXXXXXXX"></div><div class="field"><label for="afro-sms-test-message">Test message</label><input id="afro-sms-test-message" maxlength="320" value="RoutePass test SMS: Afro SMS is connected."></div></div><div class="form-actions"><button class="btn btn-secondary" type="button" id="afro-sms-test">Send test message</button></div><p id="afro-sms-message" class="form-message" hidden></p></form>')) +
      section("Paired phone SMS gateway", gateway.gatewayError
        ? "Gateway status could not be loaded."
        : gateway.enabled && gateway.deliveryMode === "PHONE_GATEWAY"
          ? "All valid Ethiopian numbers use the paired phone for SMS while this provider is selected. Keep the phone powered, connected, and allowed to send SMS."
          : "The phone gateway is off or Afro SMS is selected. Choose Paired phone SIM above when the server gateway is enabled.",
        smsDeliverySummary +
        (gateway.gatewayError ? '<p class="form-message error">' + esc(gateway.gatewayError) + '</p>' : '') +
        '<div class="form-actions"><button class="btn btn-secondary" type="button" id="phone-gateway-pair"' + (gateway.enabled && gateway.deliveryMode === "PHONE_GATEWAY" ? '' : ' disabled') + '>Create 10-minute pairing code</button></div>' +
        '<p id="phone-gateway-pair-code" class="form-message" hidden></p>' +
        (gatewayDevices || '<div class="empty-note">No phone is paired.</div>'));
  }
  async function saveAfroSms(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    const message = $("#afro-sms-message");
    button.disabled = true;
    message.hidden = true;
    try {
      const data = Object.fromEntries(new FormData(form).entries());
      await api("/api/admin/integrations/afro-sms", { method: "PUT", body: JSON.stringify(data) });
      form.reset();
      $("#afro-sms-sender").value = "WHALE";
      $("#afro-sms-url").value = "https://api.afromessage.com/api/send";
      message.textContent = "Afro SMS settings saved securely.";
      message.className = "form-message";
      message.hidden = false;
      toast("Afro SMS settings saved.");
    } catch (error) {
      message.textContent = error.message;
      message.className = "form-message error";
      message.hidden = false;
    } finally { button.disabled = false; }
  }
  async function savePilotSmsSettings(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    const message = $("#pilot-sms-message");
    const selected = form.querySelector('input[name="deliveryMode"]:checked');
    const pilotNumbers = $("#pilot-sms-numbers").value.split(/[\n,;]+/).map(value => value.trim()).filter(Boolean);
    if (!selected) { message.textContent = "Choose an SMS provider."; message.className = "form-message error"; message.hidden = false; return; }
    button.disabled = true; message.hidden = true;
    try {
      await api("/api/admin/integrations/phone-sms-gateway/settings", {
        method: "PUT", body: JSON.stringify({ deliveryMode: selected.value, pilotNumbers })
      });
      toast("SMS settings saved.");
      await renderView();
    } catch (error) {
      message.textContent = error.message; message.className = "form-message error"; message.hidden = false;
    } finally { button.disabled = false; }
  }
  async function renderDrivers() {
    await loadLookups();
    const data = asArray(await api("/api/admin/drivers"), "drivers");
    state.cache.drivers = data;
    const routes = (state.cache.routes || []).filter(r => r.active !== false && r.active !== 0);
    return pageHeader("Driver approval & routes", "Approve eligible drivers, then assign their route, service class and monthly fare per passenger. Drivers retain ownership of their vehicles.",
      '<button class="btn btn-secondary" data-go="routes">Manage routes</button>') +
      section("Registered drivers", data.length + " account(s)",
        table([
          { label: "Driver", render: r => "<strong>" + esc(value(r, "fullName", "full_name")) + "</strong>" },
          { label: "Phone / username", keys: ["phone"] },
          { label: "Company", keys: ["companyName", "company_name"] },
          { label: "Licence", keys: ["licenseNumber", "license_number"] },
          { label: "Owner vehicle", keys: ["assignedVehiclePlate", "assigned_vehicle_plate"] },
          { label: "Approval", render: r => {
            const id = esc(value(r, "id"));
            const status = String(r.status || "").toUpperCase();
            if (status === "PENDING") return '<div class="inline-actions">' + pill(status) + '<button class="btn btn-primary" data-go="applications">Review application</button></div>';
            if (status === "SUSPENDED") return pill(status);
            return pill(status);
          }},
          { label: "Current assignment", render: r => {
            const serviceClass = { ECONOMY: 'Economy', DELUXE: 'Deluxe', VIP: 'VIP' }[r.assignmentServiceClass];
            const fare = Number(r.assignmentMonthlyFareEtb);
            return '<strong>' + esc(value(r, "appliedRouteName", "applied_route_name")) + '</strong>' +
              (serviceClass && Number.isFinite(fare) && fare > 0
                ? '<div class="assignment-summary">' + esc(serviceClass) + '<br>' + esc(money(fare)) + '<br><span class="muted">per passenger / month</span></div>'
                : '<div class="muted">Fare and service class not set</div>');
          }},
          { label: "Route action", render: r => {
            const id = esc(value(r, "id"));
            if (String(r.status || "").toUpperCase() !== "ACTIVE") return '<span class="muted">Approve driver first</span>';
            const selected = value(r, "appliedRouteId", "applied_route_id");
            const options = '<option value="">Choose route…</option>' + routes.map(route =>
              '<option value="' + esc(route.id) + '" ' + (route.id === selected ? "selected" : "") + '>' + esc(value(route, "name")) + '</option>'
            ).join("");
            const classes = '<option value="">Choose service class…</option>' + [['ECONOMY', 'Economy'], ['DELUXE', 'Deluxe'], ['VIP', 'VIP']].map(([key, text]) =>
              '<option value="' + key + '" ' + (r.assignmentServiceClass === key ? 'selected' : '') + '>' + text + '</option>').join('');
            const fare = Number(r.assignmentMonthlyFareEtb);
            const monthlyFare = Number.isFinite(fare) && fare > 0 ? String(fare) : '';
            return '<div class="driver-route-assignment">' +
              '<label for="driver-route-' + id + '">Route</label><select id="driver-route-' + id + '" data-route-for="' + id + '">' + options + '</select>' +
              '<label for="driver-class-' + id + '">Service class</label><select id="driver-class-' + id + '" data-service-class-for="' + id + '">' + classes + '</select>' +
              '<label for="driver-fare-' + id + '">Monthly fare per passenger (ETB)</label><input id="driver-fare-' + id + '" data-monthly-fare-for="' + id + '" type="number" min="0.01" max="1000000" step="0.01" inputmode="decimal" value="' + esc(monthlyFare) + '" placeholder="Enter monthly fare">' +
              '<button class="btn btn-primary" data-assign-route="' + id + '">Save assignment</button></div>';
          }},
          { label: "Account actions", render: r => {
            const id = esc(value(r, "id")), status = String(r.status || "").toUpperCase();
            if (status === "DELETED") return pill(status);
            if (status === "PENDING") return '<div class="inline-actions"><button class="btn btn-secondary" data-go="applications">Review application</button><button class="btn btn-danger" data-delete-driver="' + id + '">Delete</button></div>';
            return '<div class="inline-actions"><button class="btn btn-secondary" data-toggle-driver="' + id + '" data-driver-status="' + (status === "ACTIVE" ? "SUSPENDED" : "ACTIVE") + '">' + (status === "ACTIVE" ? "Deactivate" : "Reactivate") + '</button><button class="btn btn-danger" data-delete-driver="' + id + '">Delete</button></div>';
          }}
        ], data));
  }

  async function renderRoutes() {
    const result = await api("/api/admin/routes");
    const routes = asArray(result, "routes");
    state.cache.routes = routes;
    return pageHeader("Manage routes", "Create a route, update its locations and timetable, or deactivate it without deleting history.") +
      section("Create or edit a route", "Set locations and schedules here. Set the fare and service class when assigning a driver to the route.",
        '<form id="create-route-form" class="form-card"><div class="driver-form-grid">' +
        '<div class="field"><label for="route-name">Route name (English) *</label><input id="route-name" name="name" required maxlength="120" placeholder="Bole - Merkato Express"></div>' +
        '<div class="field"><label for="route-name-am">Route name (Amharic) *</label><input id="route-name-am" name="nameAm" required maxlength="120" placeholder="ቦሌ - መርካቶ"></div>' +
        '<div class="field"><label for="route-description">Description</label><input id="route-description" name="description" maxlength="400"></div>' +
        '<div class="field"><label for="route-distance">Distance (km)</label><input id="route-distance" name="distanceKm" type="number" min="0.1" step="0.1" value="10"></div>' +
        '<div class="field"><label for="route-morning">Morning departure · Ethiopian time</label><input id="route-morning" name="morningDeparture" type="hidden" value="06:30"><div data-ethiopian-time-picker="morningDeparture"></div></div>' +
        '<div class="field"><label for="route-evening">Evening departure · Ethiopian time</label><input id="route-evening" name="eveningDeparture" type="hidden" value="17:30"><div data-ethiopian-time-picker="eveningDeparture"></div></div>' +
        '</div><div class="field" style="margin-top:14px"><strong>Route locations</strong><span class="hint">Search saved locations or choose a point on the map. Add any stops in travel order.</span><div id="route-location-editor"></div></div>' +
        '<input name="routeId" type="hidden"><div class="form-actions"><button class="btn btn-primary" type="submit">Create route</button><button class="btn btn-secondary" id="route-cancel" type="button" hidden>Cancel edit</button></div><p id="route-form-message" class="form-message" hidden role="status"></p></form>') +
      section("Existing routes", routes.length + " route(s)",
        table([
          { label: "Route", render: r => "<strong>" + esc(value(r, "name")) + "</strong><br><span class=\"muted\">" + esc(value(r, "nameAm", "name_am")) + "</span>" },
          { label: "Morning · Ethiopia time", render: r => esc(ethiopianTimeText(value(r, "morningDeparture", "morning_departure"))) },
          { label: "Evening · Ethiopia time", render: r => esc(ethiopianTimeText(value(r, "eveningDeparture", "evening_departure"))) },
          { label: "Distance", render: r => esc(value(r, "distanceKm", "distance_km")) + " km" },
          { label: "Status", render: r => pill(value(r, "active") === false || value(r, "active") === 0 ? "INACTIVE" : "ACTIVE") },
          { label: "Actions", render: r => '<div class="inline-actions"><button class="btn btn-secondary" data-edit-route="' + esc(r.id) + '">Edit</button><button class="btn btn-secondary" data-geofence-route="' + esc(r.id) + '">Departure area</button><button class="btn btn-secondary" data-toggle-route="' + esc(r.id) + '">' + (r.active === false || r.active === 0 ? "Activate" : "Deactivate") + '</button></div>' }
        ], routes));
  }

  async function renderVehicles() {
    const data = asArray(await api("/api/vehicles"), "vehicles");
    return pageHeader("Fleet", "Vehicle capacity, route and driver assignment information.") +
      section("Vehicle register", data.length + " vehicle(s)",
        table([
          { label: "Plate", render: r => "<strong>" + esc(value(r, "plateNumber", "plate_number")) + "</strong>" },
          { label: "Model", keys: ["model"] },
          { label: "Type", keys: ["vehicleType", "vehicle_type"] },
          { label: "Capacity", keys: ["capacityLimit", "capacity_limit"] },
          { label: "Occupancy", render: r => esc(value(r, "currentOccupancy", "current_occupancy")) + " / " + esc(value(r, "capacityLimit", "capacity_limit")) },
          { label: "Driver", keys: ["driverName", "driver_name"] },
          { label: "Route", keys: ["routeName", "route_name"] },
          { label: "Status", render: r => pill(value(r, "status")) }
        ], data));
  }
  async function renderSubscriptions() {
    await loadLookups();
    const [subscriptions, features] = await Promise.all([api("/api/admin/subscriptions"), api("/api/admin/features")]);
    const data = asArray(subscriptions, "subscriptions");
    const testRechargeEnabled = features.manualTestRechargeEnabled === true;
    const adminActivationEnabled = features.adminPassActivationEnabled === true;
    const eligibleVehicles = state.cache.vehicles || [];
    return pageHeader("Subscriptions & passenger assignments", adminActivationEnabled
      ? "Temporary admin activation is enabled. Activate a passenger pass for 30 days with a reason. No payment is collected or added to revenue."
      : testRechargeEnabled
      ? "Assign a driver-owned vehicle on the same route. Test recharges are available only in the isolated test environment and are not real payments."
      : "Assign a driver-owned vehicle on the same route. Payment activation is unavailable until the payment provider integration is enabled.") +
      section("Passenger subscriptions", data.length + " record(s)",
        table([
          { label: "Passenger", render: r => "<strong>" + esc(value(r, "passengerName", "passenger_name")) + "</strong>" },
          { label: "Phone", keys: ["passengerPhone", "passenger_phone"] },
          { label: "Route", keys: ["routeName", "route_name"] },
          { label: "Owner vehicle / driver", render: r => esc(value(r, "vehiclePlate", "vehicle_plate")) + "<br><span class=\"muted\">" + esc(value(r, "driverName", "driver_name")) + "</span>" },
          { label: "Assign vehicle", render: r => {
            const subId = esc(value(r, "id"));
            const routeId = value(r, "routeId", "route_id");
            const currentVehicle = value(r, "vehicleId", "vehicle_id");
            const choices = eligibleVehicles.filter(v =>
              value(v, "assignedRouteId", "assigned_route_id") === routeId &&
              value(v, "driverId", "driver_id") !== "—" &&
              value(v, "driverId", "driver_id") !== ""
            );
            return '<div class="inline-actions"><select data-vehicle-for="' + subId + '" aria-label="Passenger vehicle assignment" style="min-width:175px;padding:7px;border:1px solid #d5deea;border-radius:8px"><option value="">Not assigned</option>' +
              choices.map(v => '<option value="' + esc(v.id) + '" ' + (v.id === currentVehicle ? "selected" : "") + '>' + esc(value(v, "plateNumber", "plate_number")) + ' · ' + esc(value(v, "driverName", "driver_name")) + '</option>').join("") +
              '</select><button class="btn btn-secondary" data-assign-vehicle="' + subId + '">Save</button></div>';
          }},
          { label: "Price", render: r => esc(money(value(r, "priceEtb", "price_etb"))) },
          { label: "Payment", render: r => pill(value(r, "paymentStatus", "payment_status")) },
          { label: "Subscription", render: r => pill(value(r, "subscriptionStatus", "subscription_status")) },
          { label: "End date", keys: ["endDate", "end_date"] },
          { label: "Pass activation", render: r => adminActivationEnabled
            ? (value(r, "subscriptionStatus", "subscription_status") === "ACTIVE" && value(r, "paymentStatus", "payment_status") === "PAID" && new Date(value(r, "endDate", "end_date")).getTime() > Date.now()
              ? pill("ACTIVE")
              : '<button class="btn btn-primary" data-activate-pass="' + esc(value(r, "id")) + '">Activate 30 days</button>')
            : testRechargeEnabled
            ? '<button class="btn btn-primary" data-recharge="' + esc(value(r, "id")) + '">Recharge 30 days (test)</button>'
            : pill("DISABLED") }
        ], data));
  }
  async function renderPayments() {
    const data = asArray(await api("/api/admin/payments"), "payments");
    return pageHeader("Payments", "Read-only transaction history. Live Telebirr checkout is not enabled.") +
      section("Transaction ledger", data.length + " record(s)",
        table([
          { label: "Date", render: r => esc(dateText(value(r, "date", "createdAt", "created_at"))) },
          { label: "Passenger", keys: ["passengerName", "passenger_name"] },
          { label: "Phone", keys: ["passengerPhone", "passenger_phone"] },
          { label: "Reference", keys: ["referenceNumber", "reference_number"] },
          { label: "Amount", render: r => esc(money(value(r, "amountEtb", "amount_etb"))) },
          { label: "Provider", keys: ["provider"] },
          { label: "Status", render: r => pill(value(r, "status")) }
        ], data));
  }
  async function renderCheckins() {
    const data = asArray(await api("/api/admin/checkins"), "checkins");
    return pageHeader("Boarding check-ins", "Latest passenger boarding records returned by the server.") +
      section("Check-in history", data.length + " record(s)",
        table([
          { label: "Timestamp", render: r => esc(dateText(value(r, "timestamp", "createdAt", "created_at"))) },
          { label: "Passenger", keys: ["passengerName", "passenger_name"] },
          { label: "Stop", keys: ["stopName", "stop_name"] },
          { label: "Vehicle", keys: ["vehiclePlate", "vehicle_plate"] },
          { label: "Route", keys: ["routeName", "route_name"] },
          { label: "Status", render: r => pill(value(r, "status")) }
        ], data));
  }
  async function renderComplaints() {
    const data = asArray(await api("/api/admin/complaints"), "complaints");
    return pageHeader("Complaints", "Review reports and update the case status.") +
      section("Passenger reports", data.length + " case(s)",
        table([
          { label: "Created", render: r => esc(dateText(value(r, "createdAt", "created_at"))) },
          { label: "Passenger", keys: ["passengerName", "passenger_name"] },
          { label: "Phone", keys: ["passengerPhone", "passenger_phone"] },
          { label: "Category", keys: ["category"] },
          { label: "Description", render: r => '<span class="description-cell">' + esc(value(r, "description")) + "</span>" },
          { label: "Status", render: r => pill(value(r, "status")) },
          { label: "Update", render: r => {
            const id = esc(value(r, "id"));
            const status = String(value(r, "status"));
            return '<div class="inline-actions">' +
              (status !== "INVESTIGATING" ? '<button class="btn btn-secondary" data-complaint-id="' + id + '" data-status="INVESTIGATING">Investigate</button>' : "") +
              (status !== "RESOLVED" ? '<button class="btn btn-primary" data-complaint-id="' + id + '" data-status="RESOLVED">Resolve</button>' : "") +
              "</div>";
          }}
        ], data));
  }
  async function renderAuditLogs() {
    const data = asArray(await api("/api/admin/audit-logs"), "logs");
    return pageHeader("Audit log", "Recent administrative and operational events.") +
      section("Recorded activity", data.length + " event(s)",
        table([
          { label: "Time", render: r => esc(dateText(value(r, "timestamp", "createdAt", "created_at"))) },
          { label: "Action", keys: ["action"] },
          { label: "Actor role", keys: ["role"] },
          { label: "Actor ID", keys: ["userId", "user_id"] },
          { label: "Details", keys: ["details"] }
        ], data));
  }
  async function renderCompanyAccess() {
    return pageHeader("Company access", "Create a one-time company invitation. The company representative must register separately at the Company Portal; system-admin credentials are not company credentials.",
      '<a class="btn btn-secondary" href="/company" target="_blank" rel="noopener">Open Company Portal</a>') +
      section("Invite a transport company", "The code is displayed only once. Share it securely with the company's authorized representative.",
        '<form id="company-invite-form" class="form-stack" style="max-width:560px">' +
        '<label for="company-invite-name">Registered company name</label>' +
        '<input id="company-invite-name" name="name" minlength="2" maxlength="120" required placeholder="Company legal name">' +
        '<button class="btn btn-primary" type="submit">Generate one-time registration code</button>' +
        '</form><div id="company-invite-result" class="notice" hidden style="margin-top:16px"></div>');
  }

  async function createCompanyInvite(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    const output = $("#company-invite-result");
    button.disabled = true;
    output.hidden = true;
    try {
      const name = String(new FormData(form).get("name") || "").trim();
      const result = await api("/api/admin/companies/invite", {
        method: "POST", body: JSON.stringify({ name })
      });
      output.hidden = false;
      output.innerHTML = '<strong>Invitation created for ' + esc(result.company?.name || name) + '.</strong>' +
        '<p>One-time registration code:</p><p><code id="company-invite-code" style="font-size:1.25rem;font-weight:800;letter-spacing:.12em">' +
        esc(result.registrationCode) + '</code></p><p>Give this code to the company representative. They must open <a href="/company" target="_blank" rel="noopener">/company</a>, register using this code, and create a separate company password. This code cannot be viewed again.</p>' +
        '<button class="btn btn-secondary" type="button" id="copy-company-code">Copy code</button>';
      $("#copy-company-code")?.addEventListener("click", async () => {
        try { await navigator.clipboard.writeText(result.registrationCode); toast("Registration code copied."); }
        catch (_) { toast("Copy unavailable. Select and copy the code manually.", true); }
      });
      form.reset();
    } catch (error) {
      output.hidden = false;
      output.textContent = error.message;
      output.classList.add("error");
    } finally { button.disabled = false; }
  }

  async function renderView() {
    clearRouteControls();
    const revision = ++renderRevision;
    const view = state.view;
    fleetMapCleanup?.();
    fleetMapCleanup = null;
    resourcePanelCleanup?.();
    resourcePanelCleanup = null;
    masterDataCleanup?.();
    masterDataCleanup = null;
    applicationsCleanup?.();
    applicationsCleanup = null;
    mobilityCleanup?.();
    mobilityCleanup = null;
    ridesCleanup?.();
    ridesCleanup = null;
    recordsCleanup?.();
    recordsCleanup = null;
    const title = labels[state.view] || labels.overview;
    $("#page-title").textContent = title[0];
    $$(".nav-item").forEach(button => button.classList.toggle("active", button.dataset.view === state.view));
    $("#page-content").innerHTML = '<div class="loading">Loading ' + esc(title[0].toLowerCase()) + "…</div>";
    try {
      let html;
      switch (view) {
        case "gps": html = pageHeader("Driver GPS", "See live active-trip positions and last-known GPS across daily commute, taxi, shared taxi, group, cargo and intercity.") + '<section class="card section-card"><div id="admin-fleet-map"></div></section>'; break;
        case "reports": html = pageHeader("Performance reports", "Daily, weekly and monthly commute performance. Admin grants are excluded from revenue."); break;
        case "drivers": html = await renderDrivers(); break;
        case "applications": html = pageHeader("Driver & company applications", "Registration is open. Driver phone verification is optional for now; required documents and approval still apply.") + window.PassoApplications.markup(); break;
        case "mobility": html = pageHeader("Group travel & cargo", "Approve driver-proposed group trips, or assign an approved driver and vehicle to customer requests.") + window.PassoMobilityAdmin.markup(); break;
        case "rides": html = pageHeader("Taxi & shared rides", "Set fares before enabling new bookings. Shared fees apply once per vehicle trip.") + window.PassoRidesAdmin.markup(); break;
        case "records": html = pageHeader("Customers & service records", "Filter by date, inspect complete service details, and export the matching records for Excel.") + window.PassoAdminRecords.markup(); break;
        case "admin-access": html = await renderAdminAccess(); break;
        case "companies": html = await renderCompanyAccess(); break;
        case "routes": html = await renderRoutes(); break;
        case "vehicles": html = await renderVehicles(); break;
        case "subscriptions": html = await renderSubscriptions(); break;
        case "payments": html = await renderPayments(); break;
        case "checkins": html = await renderCheckins(); break;
        case "complaints": html = await renderComplaints(); break;
        case "audit-logs": html = await renderAuditLogs(); break;
        case "settings": html = await renderSettings(); break;
        case "master-data": html = pageHeader("Master Data", "Vehicle types and GPS settings used across daily commute and intercity travel.") + window.RoutepassMasterData.markup(); break;
        default: html = await renderOverview();
      }
      if (revision !== renderRevision) return;
      $("#page-content").innerHTML = html;
      if (view === "rides" && window.PassoRidesAdmin) {
        ridesCleanup = window.PassoRidesAdmin.mount({
          container: $("#rides-admin-panel"), api,
          isActive: () => state.view === "rides" && Boolean(state.token) && revision === renderRevision
        });
      }
      if (view === "records" && window.PassoAdminRecords) {
        recordsCleanup = window.PassoAdminRecords.mount({ container: $("#admin-records-panel"), api, token: () => state.token, permissions: state.user?.adminPermissions || [],
          isActive: () => state.view === "records" && Boolean(state.token) && revision === renderRevision });
      }
      if (view === "mobility" && window.PassoMobilityAdmin) {
        mobilityCleanup = window.PassoMobilityAdmin.mount({
          container: $("#mobility-admin-panel"), api, token: state.token,
          isActive: () => state.view === "mobility" && Boolean(state.token) && revision === renderRevision
        });
      }
      if (view === "applications" && window.PassoApplications) {
        applicationsCleanup = window.PassoApplications.mount({
          container: $("#applications-panel"), api, token: state.token,
          isActive: () => state.view === "applications" && Boolean(state.token) && revision === renderRevision
        });
      }
      if (view === "master-data" && window.RoutepassMasterData) {
        masterDataCleanup = window.RoutepassMasterData.mount({
          container: $("#master-data-panel"), api,
          isActive: () => state.view === "master-data" && Boolean(state.token) && revision === renderRevision
        });
      }
      if (view === "settings" && window.RoutepassResources && $("#resource-panel")) {
        resourcePanelCleanup = window.RoutepassResources.mount({
          container: $("#resource-panel"),
          fetchResources: signal => api("/api/admin/system/resources", { signal }),
          isActive: () => state.view === "settings" && Boolean(state.token) && revision === renderRevision
        });
      }
      if (view === "gps" && window.RoutepassFleetMap) {
        fleetMapCleanup = window.RoutepassFleetMap.mount({ container: $("#admin-fleet-map"), apiUrl: "/api/fleet/tracking/all", token: state.token });
      }
      if (view === "overview" && window.RoutepassFleetMap && $("#admin-overview-fleet-map")) {
        fleetMapCleanup = window.RoutepassFleetMap.mount({
          container: $("#admin-overview-fleet-map"), apiUrl: "/api/fleet/tracking/all", token: state.token, compact: true,
          onSummary: summary => {
            const activeTrips = $("[data-overview-active-trips]");
            const liveGps = $("[data-overview-live-gps]");
            const liveGpsDetail = $("[data-overview-live-gps-detail]");
            if (activeTrips) activeTrips.textContent = String(summary.activeTrips);
            if (liveGps) liveGps.textContent = String(summary.live);
            if (liveGpsDetail) liveGpsDetail.textContent = summary.total + " vehicles · " + summary.stale + " stale · " + summary.noGps + " without GPS";
          }
        });
      }
      if ((state.view === "overview" || state.view === "reports") && window.RoutepassReports) {
        $("#page-content").insertAdjacentHTML('beforeend', window.RoutepassReports.markup());
        window.RoutepassReports.load(api);
      }
      const routeForm = $("#create-route-form");
      if (routeForm) {
        routeEditor = window.PassoRouteEditor.mount({ container: $("#route-location-editor"), api });
        bindEthiopianTimePicker(routeForm, "morningDeparture");
        bindEthiopianTimePicker(routeForm, "eveningDeparture");
        routeForm.addEventListener("submit", submitRoute);
        const cancelButton = $("#route-cancel");
        if (cancelButton) cancelButton.addEventListener("click", cancelRouteEdit);
      }
      const companyInviteForm = $("#company-invite-form");
      if (companyInviteForm) companyInviteForm.addEventListener("submit", createCompanyInvite);
      const adminCreateForm = $("#admin-create-form");
      if (adminCreateForm) adminCreateForm.addEventListener("submit", createAdminAccount);
      const afroSmsForm = $("#afro-sms-form");
      if (afroSmsForm) afroSmsForm.addEventListener("submit", saveAfroSms);
      const pilotSmsForm = $("#pilot-sms-form");
      if (pilotSmsForm) pilotSmsForm.addEventListener("submit", savePilotSmsSettings);
      $("#phone-gateway-pair")?.addEventListener("click", async event => {
        const button = event.currentTarget, message = $("#phone-gateway-pair-code");
        button.disabled = true; message.hidden = true;
        try {
          const result = await api("/api/admin/integrations/phone-sms-gateway/pair-code", { method: "POST", body: "{}" });
          message.textContent = "Enter this one-time code in Passo SMS Gateway on the phone: " + result.code + ". It expires in 10 minutes.";
          message.className = "form-message"; message.hidden = false;
        } catch (error) { message.textContent = error.message; message.className = "form-message error"; message.hidden = false; }
        finally { button.disabled = false; }
      });
      document.querySelectorAll("[data-phone-gateway-revoke]").forEach(button => button.addEventListener("click", async event => {
        const target = event.currentTarget;
        target.disabled = true;
        try { await api("/api/admin/integrations/phone-sms-gateway/devices/" + encodeURIComponent(target.dataset.phoneGatewayRevoke), { method: "DELETE" }); toast("Phone gateway disconnected."); await renderView(); }
        catch (error) { target.disabled = false; toast(error.message); }
      }));
      $("#afro-sms-test")?.addEventListener("click", async event => {
        const button = event.currentTarget;
        const message = $("#afro-sms-message");
        button.disabled = true;
        try {
          await api("/api/admin/integrations/afro-sms/test", { method: "POST", body: JSON.stringify({ phone: $("#afro-sms-test-phone").value, message: $("#afro-sms-test-message").value }) });
          message.textContent = "Test SMS sent."; message.className = "form-message"; message.hidden = false; toast("Test SMS sent.");
        } catch (error) { message.textContent = error.message; message.className = "form-message error"; message.hidden = false; }
        finally { button.disabled = false; }
      });
    } catch (error) {
      if (revision !== renderRevision) return;
      $("#page-content").innerHTML = '<div class="card empty-note"><strong>Could not load this page.</strong><br>' + esc(error.message) +
        '<div style="margin-top:12px"><button class="btn btn-secondary" id="retry-button">Try again</button></div></div>';
      $("#retry-button")?.addEventListener("click", renderView);
    }
  }
  function clearRouteControls() {
    routeEditRequest++;
    routeEditor?.destroy();
    routeEditor = null;
    departureAreaController?.abort();
    departureAreaController = null;
  }

  async function submitRoute(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    const message = $("#route-form-message");
    const data = Object.fromEntries(new FormData(form).entries());
    const routeId = data.routeId;
    delete data.routeId;
    try {
      if (!routeEditor) throw Error('Refresh the route form before saving.');
      data.stops = routeEditor.getStops();
    } catch (error) {
      message.textContent = error.message;
      message.className = "form-message error";
      message.hidden = false;
      return;
    }
    data.distanceKm = Number(data.distanceKm);
    button.disabled = true;
    message.hidden = true;
    try {
      await api(routeId ? "/api/routes/" + encodeURIComponent(routeId) : "/api/routes", {
        method: routeId ? "PUT" : "POST", body: JSON.stringify(data)
      });
      toast(routeId ? "Route updated." : "Route created.");
      form.reset();
      await renderView();
    } catch (error) {
      message.textContent = error.message;
      message.className = "form-message error";
      message.hidden = false;
    } finally { button.disabled = false; }
  }

  async function updateDriverApproval(button) {
    const driverId = button.dataset.driverId;
    const status = button.dataset.driverApproval;
    if (status === "SUSPENDED" && !window.confirm("Reject/suspend this driver registration? The driver will not be able to sign in.")) return;
    button.disabled = true;
    try {
      const result = await api("/api/admin/drivers/" + encodeURIComponent(driverId) + "/approval", {
        method: "PATCH", body: JSON.stringify({ status })
      });
      toast(result.message || "Driver approval updated.");
      await renderView();
    } catch (error) { toast(error.message, true); button.disabled = false; }
  }

  async function editDriverPhone(button) {
    const driver = (state.cache.drivers || []).find(d => String(d.id) === String(button.dataset.editDriverPhone));
    const phone = window.prompt("New driver phone number", driver?.phone || "");
    if (phone === null) return;
    try {
      await api("/api/admin/drivers/" + encodeURIComponent(button.dataset.editDriverPhone) + "/contact", { method: "PATCH", body: JSON.stringify({ phone: phone.trim() }) });
      toast("Driver phone number updated."); await renderView();
    } catch (error) { toast(error.message, true); }
  }
  async function toggleDriver(button) {
    const status = button.dataset.driverStatus;
    if (status === "SUSPENDED" && !window.confirm("Deactivate this driver? They will be signed out and cannot operate until reactivated.")) return;
    try { const result = await api("/api/admin/drivers/" + encodeURIComponent(button.dataset.toggleDriver) + "/approval", { method: "PATCH", body: JSON.stringify({ status }) }); toast(result.message || (result.driver?.status === "ACTIVE" ? "Driver access restored." : result.driver?.status === "PENDING" ? "Driver restored to pending application review." : "Driver suspended. Approval and documents are retained.")); await renderView(); }
    catch (error) { toast(error.message, true); }
  }
  async function deleteDriver(button) {
    if (!window.confirm("Delete this driver account? This removes login access and takes the vehicle out of service.")) return;
    try { await api("/api/admin/drivers/" + encodeURIComponent(button.dataset.deleteDriver), { method: "DELETE" }); toast("Driver account deleted."); await renderView(); }
    catch (error) { toast(error.message, true); }
  }

  async function assignDriverRoute(button) {
    const driverId = button.dataset.assignRoute;
    const select = $$("[data-route-for]").find(item => item.dataset.routeFor === driverId);
    if (!select?.value) return toast("Choose an active route first.", true);
    const service = $$("[data-service-class-for]").find(item => item.dataset.serviceClassFor === driverId);
    if (!['ECONOMY', 'DELUXE', 'VIP'].includes(service?.value)) return toast("Choose Economy, Deluxe or VIP for this assignment.", true);
    const fare = $$("[data-monthly-fare-for]").find(item => item.dataset.monthlyFareFor === driverId);
    const monthlyFareEtb = Number(fare?.value);
    if (!fare?.value.trim() || !Number.isFinite(monthlyFareEtb) || monthlyFareEtb <= 0 || monthlyFareEtb > 1000000 || Math.abs(monthlyFareEtb * 100 - Math.round(monthlyFareEtb * 100)) > 0.000001) {
      return toast("Enter a monthly fare per passenger greater than ETB 0 and up to ETB 1,000,000, with at most two decimal places.", true);
    }
    button.disabled = true;
    try {
      await api("/api/admin/drivers/" + encodeURIComponent(driverId) + "/route", {
        method: "PATCH", body: JSON.stringify({ routeId: select.value, serviceClass: service.value, monthlyFareEtb })
      });
      toast("Route, service class and monthly fare saved for this driver.");
      await renderView();
    } catch (error) { toast(error.message, true); button.disabled = false; }
  }

  async function assignSubscriptionVehicle(button) {
    const subId = button.dataset.assignVehicle;
    const select = $$("[data-vehicle-for]").find(item => item.dataset.vehicleFor === subId);
    if (!select) return;
    button.disabled = true;
    try {
      const response = await api("/api/admin/subscriptions/" + encodeURIComponent(subId) + "/assignment", {
        method: "PATCH", body: JSON.stringify({ vehicleId: select.value })
      });
      toast(response.vehicle ? "Passenger vehicle assignment saved." : "Passenger vehicle assignment cleared.");
      await renderView();
    } catch (error) { toast(error.message, true); button.disabled = false; }
  }

  async function activatePass(button) {
    const reason = window.prompt("Reason for this 30-day admin activation (3–200 characters). No payment will be collected:");
    if (reason === null) return;
    if (reason.trim().length < 3 || reason.trim().length > 200) return toast("Enter a reason of 3 to 200 characters.", true);
    button.disabled = true;
    try {
      const result = await api("/api/admin/subscriptions/" + encodeURIComponent(button.dataset.activatePass) + "/activate", {
        method: "POST", body: JSON.stringify({ days: 30, reason: reason.trim() })
      });
      toast(result.message || "Passenger pass activated.");
      await renderView();
    } catch (error) { toast(error.message, true); button.disabled = false; }
  }

  async function configureDeparture(button) {
    const revision = renderRevision;
    button.disabled = true;
    try {
      const result = await api('/api/admin/routes/' + encodeURIComponent(button.dataset.geofenceRoute) + '/departure-settings');
      if (revision !== renderRevision || !state.token) return;
      departureAreaController?.abort();
      const controller = new AbortController();
      departureAreaController = controller;
      const route = (state.cache.routes || []).find(item => item.id === button.dataset.geofenceRoute);
      const selected = await window.PassoRouteEditor.selectDepartureArea({ api, settings: result.settings,
        routeName: route?.name, signal: controller.signal });
      if (!selected || controller.signal.aborted || revision !== renderRevision) return;
      const saved = await api('/api/admin/routes/' + encodeURIComponent(button.dataset.geofenceRoute) + '/departure-settings', {method:'PUT',body:JSON.stringify(selected)});
      toast(saved.message);
    } catch(e) { toast(e.message,true); } finally { button.disabled=false; }
  }

  async function rechargeSubscription(button) {
    const id = button.dataset.recharge;
    if (!window.confirm("Activate this passenger subscription for 30 test days? This is an ADMIN_TEST entry, not a real Telebirr payment.")) return;
    button.disabled = true;
    try {
      const result = await api("/api/admin/subscriptions/" + encodeURIComponent(id) + "/recharge", {
        method: "POST", body: JSON.stringify({ days: 30 })
      });
      toast(result.message || "Manual test recharge complete.");
      await renderView();
    } catch (error) { toast(error.message, true); button.disabled = false; }
  }

  async function editRoute(button) {
    const request = ++routeEditRequest;
    const id = button.dataset.editRoute;
    const summary = (state.cache.routes || []).find(item => item.id === id);
    if (!summary) return toast("Route data is stale. Refresh and try again.", true);
    button.disabled = true;
    try {
      const details = await api("/api/routes/" + encodeURIComponent(id));
      const route = details.route || summary;
      const currentStops = asArray(details, "stops");
      if (request !== routeEditRequest || state.view !== 'routes') return;
      await renderRoutesIntoEditForm(route, currentStops, id);
    } catch (error) {
      toast(error.message, true);
    } finally {
      button.disabled = false;
    }
  }

  async function renderRoutesIntoEditForm(route, stops, routeId) {
    const form = $("#create-route-form");
    if (!form) return;
    for (const [name, keys] of Object.entries({
      name: ["name"], nameAm: ["nameAm", "name_am"], description: ["description"],
      distanceKm: ["distanceKm", "distance_km"], morningDeparture: ["morningDeparture", "morning_departure"],
      eveningDeparture: ["eveningDeparture", "evening_departure"]
    })) {
      const field = form.elements.namedItem(name);
      if (field) field.value = value(route, ...keys) === "—" ? "" : value(route, ...keys);
    }
    form.elements.namedItem("routeId").value = routeId;
    refreshEthiopianTimePicker(form, "morningDeparture");
    refreshEthiopianTimePicker(form, "eveningDeparture");
    routeEditor.setStops(stops);
    form.querySelector('button[type="submit"]').textContent = "Save route changes";
    $("#route-cancel").hidden = false;
    form.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function cancelRouteEdit() {
    routeEditRequest++;
    const form = $("#create-route-form");
    if (!form) return;
    form.reset();
    routeEditor?.reset();
    form.elements.namedItem("routeId").value = "";
    form.querySelector('button[type="submit"]').textContent = "Create route";
    $("#route-cancel").hidden = true;
    $("#route-form-message").hidden = true;
  }

  async function toggleRoute(button) {
    const id = button.dataset.toggleRoute;
    const route = (state.cache.routes || []).find(item => item.id === id);
    if (!route) return toast("Route data is stale. Refresh and try again.", true);
    const active = route.active === false || route.active === 0;
    if (!window.confirm((active ? "Activate" : "Deactivate") + " route " + value(route, "name") + "?")) return;
    button.disabled = true;
    try {
      await api("/api/routes/" + encodeURIComponent(id), {
        method: "PUT",
        body: JSON.stringify({ ...route, active })
      });
      toast(active ? "Route activated." : "Route deactivated.");
      await renderView();
    } catch (error) { toast(error.message, true); button.disabled = false; }
  }

  async function changeComplaint(button) {
    button.disabled = true;
    try {
      await api("/api/admin/complaints/" + encodeURIComponent(button.dataset.complaintId), {
        method: "PATCH", body: JSON.stringify({ status: button.dataset.status })
      });
      toast("Complaint status updated.");
      await renderView();
    } catch (error) { toast(error.message, true); button.disabled = false; }
  }
  async function renderAdminAccess() {
    const response = await api('/api/admin/roles');
    const roles = asArray(response, 'roles');
    const admins = asArray(response, 'admins');
    const assignableRoles = roles.filter(role => role.key !== 'SUPER_ADMIN');
    const hasOtherActiveSuperAdmin = admins.some(admin => String(admin.id) !== String(state.user?.id) && admin.adminRole === 'SUPER_ADMIN' && admin.status === 'ACTIVE');
    const body = admins.map(admin => {
      const current = admin.adminRole || 'LEGACY_ADMIN';
      const selected = current === 'LEGACY_ADMIN'
        ? '<option value="" selected disabled>Choose a role to unlock this account</option>'
        : '';
      const roleOptions = roles.map(role => '<option value="' + esc(role.key) + '"' + (role.key === current ? ' selected' : '') + '>' + esc(role.label) + '</option>').join('');
      const isSelf = String(admin.id) === String(state.user?.id);
      const disabled = isSelf && !hasOtherActiveSuperAdmin ? ' disabled aria-label="Keep another active Super Admin before changing your role"' : '';
      const statusAction = admin.status === 'SUSPENDED' ? 'ACTIVE' : 'SUSPENDED';
      const statusLabel = statusAction === 'ACTIVE' ? 'Restore access' : 'Suspend access';
      return '<tr><td><strong>' + esc(admin.fullName) + '</strong><small>' + esc(admin.email || admin.phone) + '</small></td>' +
        '<td><div class="admin-account-actions"><span class="account-status ' + (admin.status === 'ACTIVE' ? 'active' : 'suspended') + '">' + esc(admin.status) + '</span>' +
        '<button type="button" class="btn btn-ghost btn-small" data-admin-status-user="' + esc(admin.id) + '" data-next-status="' + statusAction + '"' + (isSelf ? ' disabled aria-label="Your account cannot be suspended here"' : '') + '>' + statusLabel + '</button></div></td><td><span class="role-pill">' + esc(admin.roleLabel || current) + '</span></td><td>' +
        '<select data-admin-role-user="' + esc(admin.id) + '" data-current-role="' + esc(current === 'LEGACY_ADMIN' ? '' : current) + '"' + disabled + '>' + selected + roleOptions + '</select></td></tr>';
    }).join('');
    const descriptions = [
      ['Super Admin','Full system control, administrator roles, sensitive settings and operational resolution.'],
      ['Operations Admin','Drivers, applications, routes, vehicles, subscriptions, complaints and service operations.'],
      ['Dispatcher','Live fleet, assignments and active service dispatch.'],
      ['Customer Support','Customer records, trip details and complaint handling.'],
      ['Finance Admin','Payment records, financial reports and controlled exports.'],
      ['Read-only Auditor','Reports, service records and audit history without write access.']
    ].map(([name, description]) => '<div class="role-card"><strong>' + esc(name) + '</strong><span>' + esc(description) + '</span></div>').join('');
    const createOptions = assignableRoles.map(role => '<option value="' + esc(role.key) + '">' + esc(role.label) + '</option>').join('');
    return pageHeader('Super Admin access', 'Create trusted staff accounts, assign the right level of access, and review every change.') +
      '<section class="card section-card admin-access-panel"><div class="section-title"><div><h3>Create an administrator account</h3><p>Add a staff member directly with a limited role. New accounts never receive Super Admin access by default.</p></div></div>' +
      '<form id="admin-create-form" class="form-card"><div class="driver-form-grid">' +
      '<div class="field"><label for="new-admin-name">Full name</label><input id="new-admin-name" name="fullName" maxlength="120" autocomplete="name" required></div>' +
      '<div class="field"><label for="new-admin-phone">Ethiopian mobile number</label><input id="new-admin-phone" name="phone" type="tel" inputmode="tel" placeholder="09XXXXXXXX" autocomplete="tel" required></div>' +
      '<div class="field"><label for="new-admin-email">Email <span>(optional)</span></label><input id="new-admin-email" name="email" type="email" maxlength="254" autocomplete="email"></div>' +
      '<div class="field"><label for="new-admin-role">Staff role</label><select id="new-admin-role" name="role" required><option value="">Choose the access they need</option>' + createOptions + '</select></div>' +
      '<div class="field"><label for="new-admin-password">Initial password</label><input id="new-admin-password" name="password" type="password" minlength="12" maxlength="72" autocomplete="new-password" required><span class="hint">Use a unique password of at least 12 characters and share it privately.</span></div>' +
      '</div><div class="form-actions"><button class="btn btn-primary" type="submit">Create staff account</button></div><p id="admin-create-message" class="form-message" role="status" hidden></p></form></section>' +
      '<section class="card section-card admin-access-panel"><div class="section-title"><div><h3>Administrator accounts</h3><p>Assign or remove access, promote trusted staff when needed, and review changes in the audit log. Unassigned legacy accounts have no portal permissions.</p></div></div>' +
      '<div class="table-wrap"><table><thead><tr><th>Administrator</th><th>Account access</th><th>Current role</th><th>Change role</th></tr></thead><tbody>' +
      (body || '<tr><td colspan="4">No administrator accounts found.</td></tr>') + '</tbody></table></div>' +
      '<div class="role-grid">' + descriptions + '</div><p class="form-message" id="role-save-message" role="status" hidden></p>' +
      '<p class="role-safety-note">The last Super Admin cannot be downgraded. Create staff with a limited role, then promote a trusted existing administrator only when full access is required.</p></section>';
  }
  async function createAdminAccount(event) {
    event.preventDefault();
    const form = event.currentTarget, button = form.querySelector('button[type="submit"]'), message = $('#admin-create-message');
    button.disabled = true; message.hidden = true;
    try {
      const data = new FormData(form);
      const result = await api('/api/admin/users', { method: 'POST', body: JSON.stringify({
        fullName: String(data.get('fullName') || '').trim(), phone: String(data.get('phone') || '').trim(),
        email: String(data.get('email') || '').trim(), role: String(data.get('role') || ''), password: data.get('password')
      }) });
      form.reset();
      toast((result.admin?.fullName || 'Administrator') + ' created as ' + (result.admin?.roleLabel || 'staff'));
      await renderView();
    } catch (error) {
      message.textContent = error.message || 'Could not create administrator account.';
      message.className = 'form-message error'; message.hidden = false;
    } finally { button.disabled = false; }
  }
  async function updateAdminRole(select) {
    const prior = select.dataset.currentRole || '';
    if (!select.value) return;
    const adminName = select.closest('tr')?.querySelector('strong')?.textContent || 'this administrator';
    const nextLabel = select.options[select.selectedIndex]?.textContent || 'the selected role';
    const currentLabel = select.closest('tr')?.querySelector('.role-pill')?.textContent || 'Unassigned';
    if ((select.value === 'SUPER_ADMIN' || currentLabel === 'Super Admin') &&
        !window.confirm('Change ' + adminName + ' from ' + currentLabel + ' to ' + nextLabel + '? This changes full system access.')) {
      select.value = prior; return;
    }
    select.disabled = true;
    try {
      await api('/api/admin/users/' + encodeURIComponent(select.dataset.adminRoleUser) + '/role', {
        method: 'PATCH', body: JSON.stringify({ role: select.value })
      });
      toast('Administrator access updated.');
      await renderView();
    } catch (error) { toast(error.message, true); select.value = prior; select.disabled = false; }
  }
  async function updateAdminStatus(button) {
    const nextStatus = button.dataset.nextStatus;
    const adminName = button.closest('tr')?.querySelector('strong')?.textContent || 'this administrator';
    const action = nextStatus === 'SUSPENDED' ? 'suspend access for ' : 'restore access for ';
    if (!window.confirm('Are you sure you want to ' + action + adminName + '? Active sessions will be revoked.')) return;
    button.disabled = true;
    try {
      await api('/api/admin/users/' + encodeURIComponent(button.dataset.adminStatusUser) + '/status', {
        method: 'PATCH', body: JSON.stringify({ status: nextStatus })
      });
      toast(nextStatus === 'SUSPENDED' ? 'Administrator access suspended.' : 'Administrator access restored.');
      await renderView();
    } catch (error) { toast(error.message, true); button.disabled = false; }
  }
  async function signIn(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    $("#login-error").hidden = true;
    try {
      const formData = new FormData(form);
      const phone = String(formData.get("phone") || "").trim();
      const password = String(formData.get("password") || "");
      if (!adminOtpSentFor) {
        button.textContent = "Sending code…";
        await api("/api/auth/request-otp", { method: "POST", body: JSON.stringify({ phone, purpose: "LOGIN" }) });
        adminOtpSentFor = phone;
        $("#login-phone").readOnly = true;
        $("#login-otp-step").hidden = false;
        $("#login-otp").disabled = false;
        $("#login-otp").required = true;
        $("#login-otp").focus();
        button.textContent = "Verify and sign in";
        startAdminResendCooldown();
        return;
      }
      if (adminOtpSentFor !== phone) throw new Error("Change the phone number and request a new code.");
      button.textContent = "Verifying…";
      if (!adminVerificationToken) {
        const verified = await api("/api/auth/verify-otp", { method: "POST", body: JSON.stringify({
          phone, purpose: "LOGIN", code: String(formData.get("otp") || "").trim()
        }) });
        adminVerificationToken = verified.verificationToken || "";
        if (!adminVerificationToken) throw new Error("The code could not be confirmed. Request a new one.");
        $("#login-otp").disabled = true;
        $("#login-otp").required = false;
      }
      const result = await api("/api/auth/login-otp", {
        method: "POST",
        body: JSON.stringify({ phone, password, role: "ADMIN", verificationToken: adminVerificationToken })
      });
      if (!result.user || result.user.role !== "ADMIN") throw new Error("This account does not have administrator access.");
      state.token = result.token;
      sessionStorage.setItem(TOKEN_KEY, state.token);
      const profile = await api('/api/auth/me');
      state.user = profile.user || result.user;
      showApp();
      await renderView();
    } catch (error) { showLogin(error.message); }
    finally {
      button.disabled = false;
      if (adminOtpSentFor) button.textContent = "Verify and sign in";
      else button.textContent = "Send sign-in code";
    }
  }
  function startAdminResendCooldown(seconds = 60) {
    const resend = $("#login-resend");
    if (adminResendTimer) window.clearInterval(adminResendTimer);
    const endsAt = Date.now() + seconds * 1000;
    const update = () => {
      const remaining = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
      resend.disabled = remaining > 0;
      resend.textContent = remaining ? `Resend in ${remaining}s` : "Send code again";
      if (!remaining && adminResendTimer) { window.clearInterval(adminResendTimer); adminResendTimer = null; }
    };
    update();
    adminResendTimer = window.setInterval(update, 1000);
  }
  async function resendAdminCode() {
    const button = $("#login-resend");
    button.disabled = true;
    $("#login-error").hidden = true;
    try {
      await api("/api/auth/request-otp", { method: "POST", body: JSON.stringify({ phone: adminOtpSentFor, purpose: "LOGIN" }) });
      adminVerificationToken = "";
      $("#login-otp").value = "";
      $("#login-otp").disabled = false;
      $("#login-otp").required = true;
      $("#login-otp").focus();
      startAdminResendCooldown();
    } catch (error) { showLogin(error.message); button.disabled = false; button.textContent = "Send code again"; }
  }
  function resetAdminOtp() {
    adminOtpSentFor = "";
    adminVerificationToken = "";
    if (adminResendTimer) window.clearInterval(adminResendTimer);
    adminResendTimer = null;
    $("#login-phone").readOnly = false;
    $("#login-otp-step").hidden = true;
    $("#login-otp").disabled = true;
    $("#login-otp").required = false;
    $("#login-otp").value = "";
    $("#login-resend").disabled = false;
    $("#login-resend").textContent = "Send code again";
    const submit = $("#login-form button[type='submit']");
    submit.textContent = "Send sign-in code";
  }
  document.addEventListener("click", event => {
    const adminStatusButton = event.target.closest('[data-admin-status-user]');
    if (adminStatusButton) { updateAdminStatus(adminStatusButton); return; }
    const navButton = event.target.closest("[data-view]");
    if (navButton) { state.view = navButton.dataset.view; renderView(); return; }
    const goButton = event.target.closest("[data-go]");
    if (goButton) { state.view = goButton.dataset.go; renderView(); return; }
    const approvalButton = event.target.closest("[data-driver-approval]");
    if (approvalButton) { updateDriverApproval(approvalButton); return; }
    const editDriverPhoneButton = event.target.closest("[data-edit-driver-phone]");
    if (editDriverPhoneButton) { editDriverPhone(editDriverPhoneButton); return; }
    const toggleDriverButton = event.target.closest("[data-toggle-driver]");
    if (toggleDriverButton) { toggleDriver(toggleDriverButton); return; }
    const deleteDriverButton = event.target.closest("[data-delete-driver]");
    if (deleteDriverButton) { deleteDriver(deleteDriverButton); return; }
    const assignRouteButton = event.target.closest("[data-assign-route]");
    if (assignRouteButton) { assignDriverRoute(assignRouteButton); return; }
    const assignVehicleButton = event.target.closest("[data-assign-vehicle]");
    if (assignVehicleButton) { assignSubscriptionVehicle(assignVehicleButton); return; }
    const rechargeButton = event.target.closest("[data-recharge]");
    const geofenceButton = event.target.closest('[data-geofence-route]');
    if (geofenceButton) { configureDeparture(geofenceButton); return; }
    const activateButton = event.target.closest("[data-activate-pass]");
    if (activateButton) { activatePass(activateButton); return; }
    if (rechargeButton) { rechargeSubscription(rechargeButton); return; }
    const editRouteButton = event.target.closest("[data-edit-route]");
    if (editRouteButton) { editRoute(editRouteButton); return; }
    const toggleRouteButton = event.target.closest("[data-toggle-route]");
    if (toggleRouteButton) { toggleRoute(toggleRouteButton); return; }
    const complaintButton = event.target.closest("[data-complaint-id]");
    if (complaintButton) changeComplaint(complaintButton);
  });
  document.addEventListener('change', event => {
    const roleSelect = event.target.closest('[data-admin-role-user]');
    if (roleSelect) updateAdminRole(roleSelect);
  });
  $("#login-form").addEventListener("submit", signIn);
  $("#login-resend").addEventListener("click", resendAdminCode);
  $("#login-change-phone").addEventListener("click", resetAdminOtp);
  $("#logout-button").addEventListener("click", () => logout());
  async function boot() {
    if (!state.token) return showLogin();
    try {
      const response = await api("/api/auth/me");
      if (response.user?.role !== "ADMIN") return logout(false);
      state.user = response.user;
      showApp();
      await renderView();
    } catch (_) { logout(false); }
  }
  boot();
})();
