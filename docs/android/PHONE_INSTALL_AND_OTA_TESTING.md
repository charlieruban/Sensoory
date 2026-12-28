# Installing & Testing Sensoory Android on Your Phone

## 1. Download the Ready-to-Install Debug APK
1. Open the latest **Build Sensoory Android App** run on GitHub Actions (`main` branch).
2. Under **Artifacts**, download **`Sensoory-Android-APK`** (a zip containing `Sensoory-Android-Debug.apk`, `CHANGELOG.md`, and `whats-new-en-US.txt`).
3. Unzip the file to get `Sensoory-Android-Debug.apk`.

## 2. Install on Your Android Phone
- **Option A (Direct transfer):** Copy `Sensoory-Android-Debug.apk` to your phone (USB, Google Drive, or AirDrop-style transfer), tap it in your Files app, allow "Install unknown apps" for your Files app if prompted, and tap **Install**.
- **Option B (ADB from computer):**
  ```bash
  adb install -r Sensoory-Android-Debug.apk
  ```

## 3. Core Checks to Run on Your Phone
1. **Cold launch & splash:** Open Sensoory. Verify there is no white flash (especially in Android Dark Theme) and the app opens smoothly into the warm glass layout.
2. **Offline test:** Turn on **Airplane Mode**, force-close Sensoory, and reopen it. Verify fonts, Tailwind styling, icons, Home, Experiences, Lists, Calendar, and Stories all work offline, and a calm offline banner appears.
3. **Glassmorphism & accessibility:** Check the floating glass bottom navigation bar, glass header, Plus sheet, rating flow, and Story audio player in both Light Mode and Dark Mode. Try **Profile -> App Settings -> Glass: On/Off** and **Haptics: On/Off**.
4. **Native Android ergonomics:**
   - Open an experience or Story, verify the top-left Back button appears, and swipe/press Android Back (closes modals first, then returns to previous screen with scroll position preserved, then asks "Press back again to exit Sensoory" on Home).
   - Tap **Share story link** on a Story and confirm the native Android Share Sheet opens.
   - Test a deep link via ADB:
     ```bash
     adb shell am start -a android.intent.action.VIEW -d "sensoory://blog/why-does-a-cold-pillow-feel-so-good/" com.sensoory.app
     ```

## 4. How to Test Automatic Website-to-App OTA Updates Without Reinstalling the APK
1. With Sensoory installed and connected to Wi-Fi/mobile data, go to **Profile -> App Settings** and note the current **Bundle** version (e.g., `builtin` or `2026.12.28.<sha>`).
2. Make any harmless visible change on `main` (for example, edit a sentence in a Story or tweak a tagline in `app.js`), merge to `main`, and wait ~2 minutes for **Build & Deploy Sensoory SEO Pages** to finish deploying `sensoory.com` and `https://sensoory.com/ota/android/production/manifest.json`.
3. Reopen Sensoory (or tap **Profile -> App Settings -> Check for Updates** to bypass the 30-minute automatic rate limit).
4. You will see: `"Update 2026.12.28.<newSha> downloaded. It will apply on next launch."`
5. Swipe Sensoory away from Recents and open it again.
6. Your harmless change is now live inside the Android app and **Bundle** in Profile -> App Settings shows the new commit version, with zero APK reinstall!
7. If a broken web bundle ever fails to boot or confirm readiness within 10 seconds, Sensoory automatically rolls back to the previous working bundle (or the builtin APK bundle) and blacklists the broken version.
