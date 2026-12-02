# RoutePass Production Readiness Audit

**Audit date:** 2026-10-17
**Repository:** `thailu70/app-test`
**Target branch:** `feature/passo-dual-ownership-company-portal-2026-10-14`
**Scope:** Android passenger/driver/admin/company flows; admin and company web portals; authentication and roles; company tenant boundaries; routes, fleet, trips, GPS, check-ins, subscriptions, PostgreSQL behavior, CI and Android packaging.

## Verdict

The source needed several security and operational fixes. This change set addresses the code-level issues listed below and adds PostgreSQL regression coverage. **It is not a certification that the system is fully production-ready.** The final release decision depends on green GitHub Actions for this exact revision, a fresh APK build, an install check on a real Android device, and confirming the VPS has pulled this revision.

Payment and OTP are intentionally excluded from this audit’s implementation scope. Live Telebirr remains fail-closed; a debug prototype APK is not a Play Store release.

## VPS evidence supplied during this audit

The operator’s checks reported HTTP 200 from both the container-local and public `/api/ready` endpoints, healthy API and PostgreSQL containers, the expected Traefik host rule, and dated database/source backups. This confirms the checked VPS was healthy at that time. It does not prove the VPS is running the revision produced by this audit, and the backup restore path has not been exercised here.

## Changes implemented

- Protected HTTP requests now load the account’s current role and active status from PostgreSQL/SQLite. Existing driver and company sessions stop authorizing requests after suspension. Database verification failures fail closed as a temporary service error.
- WebSocket connections validate current accounts, periodically re-check sessions, and scope fleet updates to administrators, the owning company, the assigned driver, or a passenger’s subscribed route. GPS updates now persist to the live-location table as well as the vehicle record.
- Driver GPS endpoints require an active assigned trip, validate coordinates and speed, enforce a per-driver update limit, and only return fresh locations during an active trip. Public vehicle responses no longer expose driver identity, company IDs, or precise coordinates; authorized admin/company clients retain their scoped fleet view.
- Company portal endpoints now have a single route implementation. Company access codes use PostgreSQL boolean values, expire after seven days, are single-use under a transaction lock, and company signup/login have dedicated rate limits.
- Company route assignments now require a company-owned active route, driver and vehicle. Assignment checks and writes run in one transaction, prevent double assignment, block changes during active trips, create audit entries, and support soft unassignment without deleting company vehicles.
- Passenger rosters shown to companies are limited to active paid subscriptions on their active assignments.
- Manual test recharges require both the test environment and the explicit test flag. The admin screen hides this control outside test mode.
- The company portal now uses an external JavaScript file under a route-specific Content Security Policy, and its form fields have explicit accessible names. Admin route editing uses the existing labeled form instead of chained browser prompts.
- The Android prototype version is incremented to `1.0.2` / version code `3` so the updated build can replace the older APK on a device.
- PostgreSQL CI now exercises company invitation and registration, expired invitation rejection, company-owned route/vehicle/driver assignment, cross-company assignment rejection, active-trip unassignment protection, public vehicle data minimization, production test-recharge rejection, and token invalidation after suspension.

## Release gates still open

1. Run CI and the Android workflow against the final pushed commit; this audit must not be treated as passing until the PostgreSQL and Android jobs are green.
2. Install the generated debug APK on an Android device and walk the passenger, driver, admin, and company flows. CI proves compilation, not device behavior or visual acceptance.
3. Pull this exact GitHub commit on the VPS, then re-run `/api/ready`, public HTTPS, container health, backup, and key API checks. The VPS update is not performed by this document.
4. Keep real-money payment unavailable until the official Telebirr checkout, signed callback, order/amount binding, replay protection, and reconciliation pass sandbox and production review. OTP remains deferred by request.
5. A signed distribution APK needs the production keystore and signing secrets. They are not present in this workspace; the CI artifact is an installable **debug/test APK**.
6. Test backup restoration, production monitoring/alerting, and real load on the target VPS before opening the service to passengers.

## Audit limitations

This is a code audit and CI-backed prototype effort, not a penetration test, regulatory review, payment certification, Android device acceptance run, or proof of VPS deployment. The prior audit dated 2026-10-09 has been superseded by this report.

## 2026-12-01 follow-up

**Current release candidate:** Android debug build `1.1.91` / version code `94` (`live.passo.app`). The production API readiness endpoint returned `READY` during this follow-up. No backend source changed in this follow-up, so the running backend was not redeployed.

### Changes and checks

- Driver taxi/shared-call portal now exposes the read-only Daily Commute route browser for all driver service types. Browsing public routes does not grant commute assignment or trip permissions; those remain in their approved service portals.
- Full Android unit-test run completed across 47 classes: **276 tests passed, 0 failures, 0 errors, 0 skipped**. Classes ran in isolated test processes to avoid Robolectric Compose state leaking between suites.
- The focused regressions also passed separately: driver GPS/background service/readiness/push/taxi-flow tests (42), driver assignments and roster (9), passenger assignment (3), intercity layouts and tickets (4), and passenger/driver/service layout and navigation (41). These checks are included in the full-run total above.
- `AuthLayoutTest` was rerun after its approval fixture was corrected; all 17 tests passed. The fixture now clears the prior correction note and marks the license uploaded, matching the backend approval response. Its application screen receives a no-prefetch list state in tests while normal screens use Compose's default list behavior.
- Debug APK assembly succeeded with Android SDK AAPT2. `aapt` confirmed `live.passo.app` version `1.1.91` / code `94`, and `apksigner` verified its APK Signature Scheme v2 signature. Artifact: `artifacts/Passo-Mobility-1.1.91-debug.apk` (79,497,551 bytes), SHA-256: `64305034DFE9F26273D09E749F810C49FC638F2413267DDD6E7426534986F179`. This is a debug-signed install build, not a Play upload bundle.
- The unchanged backend revision passed 438 supported automated tests, with 0 failures. Two PostgreSQL tests requiring a disposable `DATABASE_URL` and two Compose scripts requiring piped input were excluded. This follow-up made no backend-code changes.
- The APK installed on the Pixel 8 emulator and Android reported the app activity start successfully. The emulator then showed a System UI / launcher not responding state, so it did not provide a stable app-screen acceptance check. ADB now lists no devices.

### Release decision and remaining checks

This is **not a 100% production-readiness certification**. No two-phone taxi, group ride/travel, cargo, commute, GPS, SMS, or push-notification journey was performed in this follow-up. Live SMS through the selected phone-SIM gateway and actual Firebase delivery therefore remain unverified here. ADB hardware acceptance is still required, including received SMS content, driver/passenger matching, foreground/background GPS, and audible/vibrating notifications. Restore testing for backups, production alerting, and real-load validation also remain release gates. Telebirr remains explicitly out of scope for the current pilot.

Google Play was not updated.

### Additional focused server verification (2026-12-01)

- Re-ran the taxi ride, phone SMS gateway, mobility push and ride push suites against isolated SQLite fixtures: **39 tests passed, 0 failed**. The taxi cases include a seven-minute GPS traffic stop, GPS drift, automatic wait ending when movement resumes, stopping short of the planned destination, and the English street-pickup completion SMS.
- In the seven-minute traffic-stop fixture, one accurate GPS sample arrives each minute and the configured free allowance is one minute. The server reports five billable minutes. The fare meter remains GPS-evidence based: when samples become stale or inaccurate it pauses the verified waiting window instead of charging for an unobserved interval. This test does not reproduce or explain a physical phone showing `00:00`; its submitted GPS history must be inspected on a device.
- SMS tests prove one encrypted job per event key and that multipart payloads and gateway acknowledgement handling work in fixtures. The gateway acknowledgement confirms Android's send result, not delivery to the recipient handset. No live SMS was sent during this continuation.
- Push tests cover FCM HTTP v1 request signing, token scoping, deduplication and retry behavior with a fake provider. They do not prove delivery through the production Firebase project or audible/vibration behavior on a physical phone.
- No backend source changed during this continuation, so no VPS deploy was performed. The Android app source and APK are unchanged from the `1.1.91` candidate above. ADB still lists no connected devices, and Google Play remains unchanged.

### Completion-state regression follow-up (2026-12-01)

- Added Android coverage for the driver taxi completion path: it must submit `online=true` with the assigned vehicle ID, restore the online dashboard state, and clear the completed ride. The focused `TaxiFlowTest` run passed **15 tests, 0 failures, 0 errors**.
- Added backend assertions that taxi and shared-trip completion leave the driver online with the assigned vehicle. The focused `rides-test.js` run passed **29 tests, 0 failures**.
- `git diff --check` reported no whitespace errors; only expected LF-to-CRLF notices appeared. The repository has no checked-in `gradlew.bat`, so Android unit tests were run with the cached Gradle 9.3.1 distribution and Android Studio's bundled Java runtime.
- These additions are test-only. The app source and artifact did not change; the latest local debug APK remains `1.1.91` / code `94`, SHA-256 `64305034DFE9F26273D09E749F810C49FC638F2413267DDD6E7426534986F179`. No backend source changed, so VPS deployment was unnecessary. No phone hardware was available for live acceptance, and Google Play was not updated.

### WebSocket security hardening and deployment (2026-12-01)

- Updated the backend `ws` dependency from `8.22.0` to `8.23.0` after confirming the older version was affected by `GHSA-37g9-w4hg-h9qr`. The public WebSocket server now caps incoming frames at 64 KiB and disables per-message compression.
- Added a regression proving an oversized WebSocket frame closes with code `1009`. The focused WebSocket, ride, and mobility suites passed **39 tests**. A live probe inside the rebuilt VPS API container also received close code `1009` for a 70 KiB frame.
- Updated the route-stop test fixture to assign its test administrator the explicit `SUPER_ADMIN` role, matching the current admin authorization model. Route identity and approval suites passed **17 tests**.
- The complete runnable backend test set passed **439 tests, 0 failures** in 136 seconds. The two PostgreSQL-only cases require a disposable `DATABASE_URL`; the review and Traefik checks are Compose-input scripts and were not part of that Node test run. Docker Compose configuration itself was inspected on the VPS.
- Backed up the three VPS files before editing under `/var/backups/routepass/ws-security-20261201-043351`. Rebuilt and restarted the API using both `docker-compose.yml` and `docker-compose.traefik.yml`; the override is required for the public Traefik labels. Final VPS checks showed the API and PostgreSQL healthy, public `/api/ready` returning `READY`, and the WebSocket payload limit active.
- `:app:assembleDebug` completed successfully; Gradle reported all 39 tasks up-to-date. The verified installable APK is still `1.1.91` / code `94` because this continuation changed backend code only. APK Signature Scheme v2 verification passed. SHA-256 remains `64305034DFE9F26273D09E749F810C49FC638F2413267DDD6E7426534986F179`.
- No Google Play changes were made. No phones were available or used in this continuation; actual SMS delivery through the selected phone-SIM gateway, production Firebase delivery, background GPS behavior, and two-phone ride/cargo/group/commute acceptance remain unverified. This audit is not a 100% production certification.

### Verification follow-up (2026-12-01)

- Rechecked the public API: `https://passo.live/api/ready` returned HTTP 200 with `READY`. The public landing page serves the Passo home HTML to browser requests. `/admin/` still carries `noindex,nofollow`; its APIs remain server-authenticated.
- Ran these Android suites in separate invocations on this Windows host: `TaxiFlowTest` (15), `CargoRequestUiTest` (5), `MobilityFlowTest` (9), `DriverLocationServiceTest` (4), and `MobilityPushTest` (8) all passed with zero failures/errors (41 tests total). One combined `:app:testDebugUnitTest` attempt did not finish after six minutes and was stopped while Robolectric's main test thread was stalled. The earlier 276-test isolated run remains the full-suite evidence; the current combined run is not a pass.
- Confirmed the APK and Gradle output are byte-identical: `live.passo.app`, version `1.1.91` / code `94`, target SDK 36, SHA-256 `64305034DFE9F26273D09E749F810C49FC638F2413267DDD6E7426534986F179`; APK Signature Scheme v2 verification passed.
- Installed that APK to the Pixel 8 AVD and Android accepted the app launch command. The AVD then consumed heavy CPU and ADB screenshot capture did not complete; the emulator was stopped. Therefore this is an install/launch smoke attempt, not a visual screen acceptance pass.
- No backend code changed since the deployed WebSocket hardening. The production health/readiness and 64 KiB frame-limit checks from the prior section still apply; no additional VPS deployment was needed.
- No physical phones were available. The selected SMS mode remains phone-SIM, so recipient delivery, multi-part SMS, Firebase delivery/audio, real background GPS, and two-device taxi/street pickup, cargo, group, and daily-commute journeys remain unverified. Google Play was not updated; Telebirr remains outside this pilot.

### Live readiness follow-up (2026-12-01)

- Public `https://passo.live/api/ready` returned HTTP 200 with `READY`.
- The live Admin integration health page reports the selected phone-SIM gateway is offline: zero paired phones online and 14 failed sends. Its latest failure is that the phone did not process the message before expiry. Keep the selected provider unchanged; SMS delivery cannot be validated until the paired gateway is online.
- Live Admin reports FCM credentials configured but no successful device delivery recorded. This confirms configuration visibility, not end-to-end push delivery; a registered app device is needed to complete that check.
- Fresh focused backend run passed `rides-test.js` (33 cases), `phone-sms-gateway-test.js`, and `mobility-push-test.js` with zero failures. These exercise ride state, automatic GPS waiting/fare, street-pickup completion SMS content, group ride booking/seat concurrency, phone-gateway encryption/queueing, push delivery policy, and FCM HTTP v1 request handling with a mock provider.
- Rebuilt `:app:assembleDebug` successfully; Gradle reported all 39 tasks up-to-date. The artifact is `live.passo.app` v1.1.91 / code 94 and matches the current build output. APK v2 signature verification passed. SHA-256: `64305034DFE9F26273D09E749F810C49FC638F2413267DDD6E7426534986F179`.
- The Hostinger Web Terminal session timed out during this follow-up, and no backend source changed, so no additional VPS deploy was needed. No Google Play changes were made.
- ADB detected no physical phones. The prior Pixel AVD attempt was unstable; visual UI acceptance and live two-phone end-to-end trips remain open. Do not treat these checks as production certification or a 100% readiness sign-off.

### Android dependency security follow-up (2026-12-01)

- A fresh OSV batch check of the Android `debugRuntimeClasspath` found `com.google.guava:guava:33.3.1-android`, affected by [GHSA-xxph-c9ww-hj94](https://github.com/google/guava/security/advisories/GHSA-xxph-c9ww-hj94). Added a Gradle dependency constraint to `33.7.2-android`, the vendor-patched Android release, and bumped the debug package to `1.1.92` / code `95`.
- Re-resolved 304 Android runtime coordinates; the patched graph returned zero advisories from the OSV query. A separate check of 157 locked backend npm packages also returned zero advisories.
- `:app:assembleDebug` succeeded, and the filtered Android suites `TaxiFlowTest` (15) and `MobilityPushTest` (8) passed with 0 failures/errors. APK v2 signature verification passed. Artifact: `artifacts/Passo-Mobility-1.1.92-debug.apk`; SHA-256 `1F5AF1CE48F46BAF2335146BBBEB1E87022C1ABE9D5F6986DE36729DD6B0B01A`.
- No app-server code changed, so no new VPS deployment was required. The latest APK is local only. Admin still reports the selected phone-SIM gateway offline and no successful FCM device delivery; no SMS was sent, no physical phone was available, and no Google Play changes were made.
