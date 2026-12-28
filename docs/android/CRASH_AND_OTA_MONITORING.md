# Crash & OTA Update-Failure Monitoring Options

No paid third-party monitoring service has been added without your approval. Below is an honest comparison of monitoring options for Sensoory Android.

| Option | Monthly Cost | What It Captures | Privacy & Play Data Safety Impact | Store Compatibility | Recommendation |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **1. Google Play Android Vitals + Existing GA4 OTA Events (Already Wired)** | **$0/month** | Native Android crashes & ANRs (via Play Console Vitals) + `ota_update_staged`, `ota_update_applied`, `ota_update_rejected`, `ota_rollback` (bundle version & reason only, zero PII) | Minimal: uses Play's built-in system telemetry + existing GA4 property `G-53KVQR4SPR` with zero new SDKs and zero personal data | Play Vitals covers Google Play; GA4 OTA events work across Play, Galaxy Store, and Amazon Appstore | **Recommended default for Internal Testing & v1 launch** |
| **2. Sentry (Developer Free Tier)** | $0/mo up to 5,000 errors/mo; paid ~$26+/mo if exceeded | Full JavaScript stack traces, WebView errors, and native Android Java crashes + breadcrumbs | Moderate: adds Sentry SDK; must be disclosed under Crash Logs / Diagnostics in Play Data Safety; must scrub emails/diary notes before sending | Works on Play, Galaxy Store, and Amazon Appstore | Good optional upgrade later if you want detailed JS stack traces |
| **3. Firebase Crashlytics** | $0/month (Spark/Blaze) | Native Android crashes & non-fatals | Moderate: adds Firebase Android native SDK + Google Play Services dependency; requires Play Data Safety Crash Logs disclosure | Requires GMS; not ideal for Amazon Fire OS devices | Not recommended while keeping Amazon Appstore GMS-free |

## What Is Active Right Now
- **Zero-PII GA4 OTA events** are already wired in `src/ota-updater.js`:
  - `ota_update_staged` (`bundle_version`, `channel`)
  - `ota_update_applied` (`bundle_version`, `channel`)
  - `ota_update_rejected` (`reason`, `channel`)
  - `ota_rollback` (`reason`, `channel`)
- **Google Play Android Vitals** activates automatically at $0 cost as soon as you upload your signed `.aab` to Google Play Internal Testing.
