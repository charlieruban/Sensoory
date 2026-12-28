# Sensoory Android Release Signing & OTA Key Setup (One-Time Guide)

Sensoory never stores signing keys or passwords in git. Both Play Store release signing and cryptographic ECDSA P-256 OTA update signing are driven entirely by GitHub Actions Repository Secrets.

## Current Status
- No signing secrets are currently configured in this repository.
- Until you add the secrets below, GitHub Actions produces:
  - **Installable Debug APK** (`Sensoory-Android-APK`, ready for immediate sideloading on your phone).
  - **Unsigned Release APK** (`Sensoory-Android-Release-APK`, R8 shrunk).
  - **Unsigned Release AAB** (`Sensoory-Android-Release-AAB`, proves `bundleRelease` builds cleanly).
  - **OTA bundles** verified via HTTPS + SHA-256 checksum (`signatureMode: "sha256-https"`).

---

## Step 1: Generate Your Android Upload Keystore (On Your Own Machine)

Run once in a private folder on your personal computer (never inside the git repo) and back up the `.jks` file in a password manager:

```bash
keytool -genkeypair -v \
  -keystore sensoory-upload.jks \
  -keyalg RSA -keysize 2048 -validity 10000 \
  -alias sensoory-upload
```

Convert the keystore to a single-line Base64 string:

```bash
# macOS / Linux
base64 -i sensoory-upload.jks | tr -d '\n' > sensoory-upload.jks.b64
```

Get the SHA-256 certificate fingerprint (needed for Android App Links):

```bash
keytool -list -v -keystore sensoory-upload.jks -alias sensoory-upload | grep SHA256
```

*(Note: once you enroll in Play App Signing in Google Play Console, also copy the Play App Signing certificate SHA-256 fingerprint from Play Console -> Setup -> App signing.)*

---

## Step 2: Generate Optional ECDSA P-256 OTA Signing Keypair (Recommended)

Run once on your personal computer so every automatic website-to-app OTA bundle is cryptographically signed in GitHub Actions and verified against the pinned public key inside the Android binary:

```bash
openssl ecparam -name prime256v1 -genkey -noout -out ota-private.pem
openssl ec -in ota-private.pem -pubout -out ota-public.pem
```

Keep `ota-private.pem` strictly private.

---

## Step 3: Add GitHub Actions Repository Secrets

In GitHub: **Settings -> Secrets and variables -> Actions -> New repository secret**:

| Secret Name | Value | Required For |
| :--- | :--- | :--- |
| `ANDROID_KEYSTORE_B64` | Contents of `sensoory-upload.jks.b64` | Signed `.aab` (Google Play) and signed Release `.apk` (Galaxy / Amazon) |
| `ANDROID_KEYSTORE_PASSWORD` | Keystore password chosen in Step 1 | Signed `.aab` & Release `.apk` |
| `ANDROID_KEY_ALIAS` | `sensoory-upload` | Signed `.aab` & Release `.apk` |
| `ANDROID_KEY_PASSWORD` | Key password chosen in Step 1 | Signed `.aab` & Release `.apk` |
| `OTA_SIGNING_PRIVATE_KEY` | Full PEM contents of `ota-private.pem` | ECDSA P-256 signing of `sensoory.com/ota/android/*/manifest.json` |
| `OTA_SIGNING_PUBLIC_KEY` | Full PEM contents of `ota-public.pem` | Embedded in Android `BuildConfig.OTA_PUBLIC_KEY_PEM` to enforce signature verification |
| `SENSOORY_APP_LINKS_SHA256` | Comma-separated SHA-256 cert fingerprint(s) (`AA:BB:...`) | Automatic `https://sensoory.com/.well-known/assetlinks.json` App Links verification |

---

## Step 4: Trigger Your First Signed Release Build

1. Go to **Actions -> Build Sensoory Android App -> Run workflow** (or push a git tag like `android-v1.1.0`).
2. Download **`Sensoory-Android-Release-AAB`** (`Sensoory-Android-Release-Signed.aab`) for Google Play Internal Testing.
3. Download **`Sensoory-Android-Release-APK`** (`Sensoory-Android-Release-Signed.apk`) for Samsung Galaxy Store, Amazon Appstore, or direct phone testing.
