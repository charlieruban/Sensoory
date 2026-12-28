# Sensoory Android Store & Internal Testing Checklist

## 1. Google Play Console (Internal Testing First)
- [ ] Confirm package ID is `com.sensoory.app` (locked permanently once first AAB is uploaded).
- [ ] Add the 4 Android signing secrets (`ANDROID_KEYSTORE_B64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`) in GitHub Actions Secrets.
- [ ] Run **Build Sensoory Android App** workflow and verify `Sensoory-Android-Release-Signed.aab` is produced.
- [ ] Enroll in **Play App Signing** and add the Play App Signing SHA-256 fingerprint to `SENSOORY_APP_LINKS_SHA256` secret, then re-run `seo-build.yml` so `https://sensoory.com/.well-known/assetlinks.json` validates Android App Links.
- [ ] Create app in Play Console -> **Testing -> Internal testing** -> upload `Sensoory-Android-Release-Signed.aab` + paste `whats-new-en-US.txt`.
- [ ] Complete Store Listing (`STORE_LISTING_DRAFT.md`), Privacy Policy URL (`https://sensoory.com/guidelines/`), and Data Safety form (`DATA_SAFETY_PRIVACY_DRAFT.md`).
- [ ] Complete Content Rating questionnaire (IARC) and Target Audience declaration (recommended 13+ / general audience; confirm age rating before submission).
- [ ] Upload phone screenshots (390px / 1080x2340), 7-inch and 10-inch tablet screenshots (light and dark), 512x512 hi-res app icon (`icon-512.png`), and 1024x500 feature graphic.
- [ ] Add yourself and QA testers to the Internal Testing email list and verify installation via the Play opt-in link.
- [ ] Verify cold start, offline start, dark mode, Story audio player, sign-in/sign-out cache isolation, deep link (`https://sensoory.com/blog/why-does-a-cold-pillow-feel-so-good/`), and one harmless OTA web update from `main`.

## 2. Samsung Galaxy Store Readiness
- [ ] Uses the signed universal Release APK (`Sensoory-Android-Release-Signed.apk`) produced by the same GitHub Actions workflow.
- [ ] Zero Google Play Services dependency for core browsing, offline catalog, Stories, or Firebase Web SDK auth/sync.
- [ ] Edge-to-edge layout verified for Samsung One UI gesture navigation and punch-hole camera cutouts.

## 3. Amazon Appstore Readiness
- [ ] Uses the same signed Release APK (`Sensoory-Android-Release-Signed.apk`).
- [ ] Does not depend on Google Play Services (GMS) or Google Play Billing.
- [ ] Tablet layout (820px+) verified with zero horizontal overflow for Fire Tablet compatibility.

## 4. What Requires a Store Update vs Automatic OTA
- **Automatic OTA on `main` push (no store resubmission):** UI/glass tweaks, copy, `app.js`, CSS, `data/*.json` experiences/lists/countries/Stories, mobile banners, Story audio improvements.
- **Requires a new `.aab` / `.apk` store release:** New/upgraded Capacitor native plugins, `AndroidManifest.xml` permissions or deep link hosts, `targetSdkVersion` bumps, launcher icon or native splash changes, or rotating `OTA_SIGNING_PUBLIC_KEY`.
