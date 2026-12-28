# Google Play Data Safety & Privacy Draft Answers

This draft maps directly to Sensoory's actual runtime behaviour as of Phase 4. Items marked **[CONFIRM BEFORE SUBMITTING]** require your explicit review before completing Google Play Console's Data Safety form.

---

## 1. High-Level Declarations
- **Does your app collect or share any of the required user data types?** **Yes** (when a user creates an account or uses online features; analytics collects standard app interaction data).
- **Is all of the user data collected by your app encrypted in transit?** **Yes** (all Firebase Auth, Cloud Firestore, Google Analytics, and OTA manifest/bundle requests use HTTPS/TLS).
- **Do you provide a way for users to request that their data is deleted?** **[CONFIRM BEFORE SUBMITTING]**
  - Confirm that you have a clear account/data deletion contact flow on `https://sensoory.com/contact/` or in-app account deletion before checking "Yes" in Play Console, as Google Play requires an accessible web link for account deletion whenever in-app account creation is supported.

## 2. Data Types Collected (Based on Actual App Code)

| Play Data Safety Category | Data Type | Collected? | Shared with Third Parties? | Purpose | Optional or Required? |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Personal info** | Email address | Yes (only if user signs up / signs in via Firebase Auth) | No (processed by Google Firebase Auth as service provider) | Account management, authentication, password reset | Optional (guest browsing requires no email) |
| **Personal info** | User IDs / Username | Yes (Firebase UID + chosen public username) | No | App functionality, public profile & reviews attribution | Optional (only when signed in) |
| **User-generated content** | Ratings, reviews, lists, custom experiences, diary notes, private mood check-ins | Yes (when user submits them while signed in) | No (public reviews/lists are visible to other Sensoory users by user choice; diary & mood calendar are personal) | App functionality & personalization | Optional |
| **App activity** | App interactions / page views (Google Analytics `G-53KVQR4SPR`) | Yes | Processed by Google Analytics (confirm whether Ads personalization / Google Signals is disabled in GA4 console) **[CONFIRM BEFORE SUBMITTING]** | Analytics (including non-PII Story audio & OTA update health events) | Collected automatically on online use |
| **App info and performance** | Diagnostics (OTA applied / rollback / rejected events via GA4, no PII) | Yes | No | App functionality & reliability | Automatic when OTA runs |
| **Financial info, Location, Contacts, Photos/Camera, Microphone, SMS** | None | **No** | **No** | Not collected | N/A |

## 3. On-Device Storage & Multi-Account Cache Safety
- Guest preferences (theme, haptics, reduced transparency, Story audio speed, guest local actions) remain strictly on-device in `localStorage`.
- On native Android, signed-in Firestore offline persistence is isolated per account and **wiped cleanly on sign-out or account switch** (with fail-closed crash recovery and `android:allowBackup="false"` so Android Auto Backup does not carry one account's cached data across sessions).
- **Reminder (Paused Privacy Work):** Remember that your wider Firestore Security Rules privacy project is currently paused per your instruction. **[CONFIRM BEFORE SUBMITTING]** Before a public Play Store launch, review whether you want to resume and finish that Firestore privacy phase so personal diary entries and emails are fully locked down at the Firestore rules level as well.

## 4. Ads & Data Selling
- **Does Sensoory show third-party ads?** **No.**
- **Does Sensoory sell user data to data brokers?** **No.**
- **Privacy Policy URL to enter in Play Console:** **[CONFIRM BEFORE SUBMITTING]** Publish/confirm a dedicated `https://sensoory.com/privacy/` page (or confirm `https://sensoory.com/guidelines/` covers your privacy disclosures) before public store submission.
