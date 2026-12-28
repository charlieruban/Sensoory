package com.sensoory.app;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.MessageDigest;
import java.security.PublicKey;
import java.security.Signature;
import java.security.spec.X509EncodedKeySpec;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.Locale;
import java.util.Properties;
import java.util.Set;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/**
 * Pure-Java self-hosted OTA core for Sensoory Android.
 *
 * Handles:
 * - Native version compatibility gating (versionCode + SemVer bounds)
 * - SHA-256 checksum & ECDSA P-256 (SHA256withECDSA) signature verification
 * - Safe zip extraction with Zip-Slip protection & strict native-executable ban
 * - Atomic 3-tier bundle state machine (pending -> active -> previous -> builtin)
 * - Automatic rollback & blacklisting when a new bundle fails startup health check
 */
public final class SensooryOtaCore {

    public static final String STATE_FILENAME = "ota_state.properties";
    public static final String BUNDLES_DIRNAME = "bundles";

    private static final Set<String> FORBIDDEN_EXTENSIONS = Collections.unmodifiableSet(
        new HashSet<>(Arrays.asList(".dex", ".so", ".apk", ".jar", ".odex", ".vdex", ".art", ".elf", ".sh"))
    );

    private static final Set<String> REQUIRED_WEB_FILES = Collections.unmodifiableSet(
        new HashSet<>(Arrays.asList("index.html", "app.js", "tailwind.min.css", "vendor/firebase.bundle.js"))
    );

    public static final class Manifest {
        public int schemaVersion = 1;
        public String channel = "production";
        public String bundleVersion = "";
        public String commitSha = "";
        public String minNativeVersion = "1.1.0";
        public String maxNativeVersion = "1.99.99";
        public int minNativeVersionCode = 10100;
        public int maxNativeVersionCode = 19999;
        public String url = "";
        public long sizeBytes = 0;
        public String sha256 = "";
        public String signatureAlgorithm = "SHA256withECDSA";
        public String signature = "";
        public String releaseNotes = "";
    }

    public static final class OtaState {
        public String activeVersion = "";
        public String pendingVersion = "";
        public String previousVersion = "";
        public String channel = "production";
        public boolean pendingHealthCheck = false;
        public long lastCheckedAt = 0L;
        public String lastRollbackReason = "";
        public Set<String> blacklistedVersions = new LinkedHashSet<>();
    }

    public static final class StageResult {
        public final boolean ok;
        public final String status;
        public final String reason;
        public final String bundleVersion;

        public StageResult(boolean ok, String status, String reason, String bundleVersion) {
            this.ok = ok;
            this.status = status;
            this.reason = reason;
            this.bundleVersion = bundleVersion;
        }
    }

    private final File rootDir;
    private final File bundlesDir;
    private final File stateFile;

    public SensooryOtaCore(File rootDir) {
        this.rootDir = rootDir;
        this.bundlesDir = new File(rootDir, BUNDLES_DIRNAME);
        this.stateFile = new File(rootDir, STATE_FILENAME);
    }

    public File getBundleDir(String version) {
        if (version == null || version.trim().isEmpty()) return null;
        String safe = version.replaceAll("[^a-zA-Z0-9._-]", "_");
        return new File(bundlesDir, safe);
    }

    public synchronized OtaState loadState() {
        OtaState s = new OtaState();
        if (!stateFile.exists()) return s;
        Properties props = new Properties();
        try (FileInputStream fis = new FileInputStream(stateFile)) {
            props.load(fis);
            s.activeVersion = props.getProperty("activeVersion", "");
            s.pendingVersion = props.getProperty("pendingVersion", "");
            s.previousVersion = props.getProperty("previousVersion", "");
            s.channel = props.getProperty("channel", "production");
            s.pendingHealthCheck = Boolean.parseBoolean(props.getProperty("pendingHealthCheck", "false"));
            s.lastCheckedAt = Long.parseLong(props.getProperty("lastCheckedAt", "0"));
            s.lastRollbackReason = props.getProperty("lastRollbackReason", "");
            String bl = props.getProperty("blacklistedVersions", "");
            if (!bl.trim().isEmpty()) {
                for (String item : bl.split(",")) {
                    String trimmed = item.trim();
                    if (!trimmed.isEmpty()) s.blacklistedVersions.add(trimmed);
                }
            }
        } catch (Exception ignored) {
        }
        return s;
    }

    public synchronized void saveState(OtaState s) throws IOException {
        if (!rootDir.exists() && !rootDir.mkdirs()) {
            throw new IOException("Unable to create OTA root dir: " + rootDir);
        }
        Properties props = new Properties();
        props.setProperty("activeVersion", s.activeVersion == null ? "" : s.activeVersion);
        props.setProperty("pendingVersion", s.pendingVersion == null ? "" : s.pendingVersion);
        props.setProperty("previousVersion", s.previousVersion == null ? "" : s.previousVersion);
        props.setProperty("channel", s.channel == null ? "production" : s.channel);
        props.setProperty("pendingHealthCheck", Boolean.toString(s.pendingHealthCheck));
        props.setProperty("lastCheckedAt", Long.toString(s.lastCheckedAt));
        props.setProperty("lastRollbackReason", s.lastRollbackReason == null ? "" : s.lastRollbackReason);
        StringBuilder sb = new StringBuilder();
        for (String v : s.blacklistedVersions) {
            if (sb.length() > 0) sb.append(',');
            sb.append(v);
        }
        props.setProperty("blacklistedVersions", sb.toString());

        File tmp = new File(rootDir, STATE_FILENAME + ".tmp");
        try (FileOutputStream fos = new FileOutputStream(tmp)) {
            props.store(fos, "Sensoory OTA State");
        }
        if (stateFile.exists() && !stateFile.delete()) {
            // Best-effort overwrite fallback
        }
        if (!tmp.renameTo(stateFile)) {
            try (FileOutputStream fos = new FileOutputStream(stateFile)) {
                props.store(fos, "Sensoory OTA State");
            }
            //noinspection ResultOfMethodCallIgnored
            tmp.delete();
        }
    }

    public static int compareSemver(String a, String b) {
        int[] pa = parseSemver(a);
        int[] pb = parseSemver(b);
        for (int i = 0; i < 3; i++) {
            if (pa[i] != pb[i]) return Integer.compare(pa[i], pb[i]);
        }
        return 0;
    }

    private static int[] parseSemver(String raw) {
        int[] out = new int[]{0, 0, 0};
        if (raw == null) return out;
        String clean = raw.trim().split("-")[0];
        String[] parts = clean.split("\\.");
        for (int i = 0; i < Math.min(3, parts.length); i++) {
            try {
                out[i] = Integer.parseInt(parts[i].replaceAll("[^0-9]", ""));
            } catch (Exception ignored) {
                out[i] = 0;
            }
        }
        return out;
    }

    public static boolean isNativeVersionCompatible(
        int currentVersionCode,
        String currentVersionName,
        Manifest manifest
    ) {
        if (manifest == null) return false;
        if (manifest.minNativeVersionCode > 0 && currentVersionCode < manifest.minNativeVersionCode) {
            return false;
        }
        if (manifest.maxNativeVersionCode > 0 && currentVersionCode > manifest.maxNativeVersionCode) {
            return false;
        }
        if (manifest.minNativeVersion != null && !manifest.minNativeVersion.isEmpty()) {
            if (compareSemver(currentVersionName, manifest.minNativeVersion) < 0) {
                return false;
            }
        }
        if (manifest.maxNativeVersion != null && !manifest.maxNativeVersion.isEmpty()) {
            if (compareSemver(currentVersionName, manifest.maxNativeVersion) > 0) {
                return false;
            }
        }
        return true;
    }

    public static String buildCanonicalPayload(Manifest m) {
        return "v1|"
            + (m.channel == null ? "" : m.channel) + "|"
            + (m.bundleVersion == null ? "" : m.bundleVersion) + "|"
            + (m.commitSha == null ? "" : m.commitSha) + "|"
            + m.minNativeVersionCode + "|"
            + m.maxNativeVersionCode + "|"
            + m.sizeBytes + "|"
            + (m.sha256 == null ? "" : m.sha256.toLowerCase(Locale.US));
    }

    public static String sha256Hex(File file) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (BufferedInputStream bis = new BufferedInputStream(new FileInputStream(file))) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = bis.read(buf)) > 0) {
                digest.update(buf, 0, n);
            }
        }
        return toHex(digest.digest());
    }

    public static String sha256Hex(byte[] data) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        return toHex(digest.digest(data));
    }

    private static String toHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(String.format(Locale.US, "%02x", b & 0xff));
        }
        return sb.toString();
    }

    public static boolean verifyEcdsaSignature(String canonicalPayload, String signatureB64, String publicKeyPem) {
        if (publicKeyPem == null || publicKeyPem.trim().isEmpty()) {
            // No pinned public key compiled into this binary -> SHA-256 + HTTPS mode
            return true;
        }
        if (signatureB64 == null || signatureB64.trim().isEmpty()) {
            return false;
        }
        try {
            String stripped = publicKeyPem
                .replace("-----BEGIN PUBLIC KEY-----", "")
                .replace("-----END PUBLIC KEY-----", "")
                .replaceAll("\\s+", "");
            byte[] keyBytes = decodeBase64(stripped);
            byte[] sigBytes = decodeBase64(signatureB64.trim());
            KeyFactory kf = KeyFactory.getInstance("EC");
            PublicKey pubKey = kf.generatePublic(new X509EncodedKeySpec(keyBytes));
            Signature sig = Signature.getInstance("SHA256withECDSA");
            sig.initVerify(pubKey);
            sig.update(canonicalPayload.getBytes(StandardCharsets.UTF_8));
            return sig.verify(sigBytes);
        } catch (Exception e) {
            return false;
        }
    }

    // Pure-Java Base64 decoder compatible with Android API 24+ and standard JVM
    static byte[] decodeBase64(String input) {
        String clean = input.replaceAll("\\s+", "");
        int len = clean.length();
        ByteArrayOutputStream out = new ByteArrayOutputStream((len * 3) / 4);
        int buf = 0;
        int bits = 0;
        for (int i = 0; i < len; i++) {
            char c = clean.charAt(i);
            if (c == '=') break;
            int val;
            if (c >= 'A' && c <= 'Z') val = c - 'A';
            else if (c >= 'a' && c <= 'z') val = c - 'a' + 26;
            else if (c >= '0' && c <= '9') val = c - '0' + 52;
            else if (c == '+') val = 62;
            else if (c == '/') val = 63;
            else throw new IllegalArgumentException("Invalid Base64 char: " + c);
            buf = (buf << 6) | val;
            bits += 6;
            if (bits >= 8) {
                bits -= 8;
                out.write((buf >> bits) & 0xFF);
            }
        }
        return out.toByteArray();
    }

    public static void extractZipSafely(File zipFile, File destDir) throws IOException {
        if (destDir.exists()) {
            deleteRecursive(destDir);
        }
        if (!destDir.mkdirs()) {
            throw new IOException("Cannot create destination dir: " + destDir);
        }
        String canonicalDest = destDir.getCanonicalPath() + File.separator;
        Set<String> extracted = new HashSet<>();

        try (ZipInputStream zis = new ZipInputStream(new BufferedInputStream(new FileInputStream(zipFile)))) {
            ZipEntry entry;
            byte[] buf = new byte[8192];
            while ((entry = zis.getNextEntry()) != null) {
                String rawName = entry.getName().replace('\\', '/');
                if (rawName.startsWith("/") || rawName.contains("..")) {
                    throw new IOException("Zip-Slip path rejected: " + rawName);
                }
                String lower = rawName.toLowerCase(Locale.US);
                for (String ext : FORBIDDEN_EXTENSIONS) {
                    if (lower.endsWith(ext)) {
                        throw new IOException("Native executable or forbidden entry rejected: " + rawName);
                    }
                }
                File outFile = new File(destDir, rawName);
                String canonicalOut = outFile.getCanonicalPath();
                if (!canonicalOut.startsWith(canonicalDest)) {
                    throw new IOException("Zip entry escapes target directory: " + rawName);
                }
                if (entry.isDirectory()) {
                    //noinspection ResultOfMethodCallIgnored
                    outFile.mkdirs();
                } else {
                    File parent = outFile.getParentFile();
                    if (parent != null && !parent.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        parent.mkdirs();
                    }
                    try (FileOutputStream fos = new FileOutputStream(outFile)) {
                        int n;
                        while ((n = zis.read(buf)) > 0) {
                            fos.write(buf, 0, n);
                        }
                    }
                    extracted.add(rawName);
                }
                zis.closeEntry();
            }
        }

        for (String req : REQUIRED_WEB_FILES) {
            if (!extracted.contains(req)) {
                deleteRecursive(destDir);
                throw new IOException("Required web bundle file missing after extraction: " + req);
            }
        }
    }

    public boolean isValidBundleDir(File dir) {
        if (dir == null || !dir.isDirectory()) return false;
        for (String req : REQUIRED_WEB_FILES) {
            if (!new File(dir, req).isFile()) return false;
        }
        return true;
    }

    /**
     * Validates a downloaded zip against manifest metadata, SHA-256, optional ECDSA P-256
     * signature, native version bounds, and safe zip extraction; stages it for NEXT launch.
     */
    public synchronized StageResult verifyAndStageZip(
        Manifest manifest,
        File downloadedZip,
        int currentVersionCode,
        String currentVersionName,
        String publicKeyPem
    ) {
        try {
            if (manifest == null || manifest.bundleVersion == null || manifest.bundleVersion.trim().isEmpty()) {
                return new StageResult(false, "rejected", "invalid_manifest", "");
            }
            if (!isNativeVersionCompatible(currentVersionCode, currentVersionName, manifest)) {
                return new StageResult(false, "incompatible", "native_version_out_of_range", manifest.bundleVersion);
            }
            OtaState st = loadState();
            if (st.blacklistedVersions.contains(manifest.bundleVersion)) {
                return new StageResult(false, "rejected", "version_blacklisted", manifest.bundleVersion);
            }
            if (manifest.bundleVersion.equals(st.activeVersion) || manifest.bundleVersion.equals(st.pendingVersion)) {
                return new StageResult(true, "up_to_date", "already_installed_or_staged", manifest.bundleVersion);
            }
            if (downloadedZip == null || !downloadedZip.isFile()) {
                return new StageResult(false, "rejected", "missing_zip", manifest.bundleVersion);
            }
            if (manifest.sizeBytes > 0 && downloadedZip.length() != manifest.sizeBytes) {
                return new StageResult(false, "rejected", "size_mismatch", manifest.bundleVersion);
            }
            String actualSha = sha256Hex(downloadedZip);
            if (manifest.sha256 == null || !actualSha.equalsIgnoreCase(manifest.sha256.trim())) {
                return new StageResult(false, "rejected", "sha256_mismatch", manifest.bundleVersion);
            }
            String canonical = buildCanonicalPayload(manifest);
            if (!verifyEcdsaSignature(canonical, manifest.signature, publicKeyPem)) {
                return new StageResult(false, "rejected", "invalid_signature", manifest.bundleVersion);
            }

            File targetDir = getBundleDir(manifest.bundleVersion);
            extractZipSafely(downloadedZip, targetDir);

            st.pendingVersion = manifest.bundleVersion;
            st.lastCheckedAt = System.currentTimeMillis();
            saveState(st);
            return new StageResult(true, "staged", "ready_for_next_launch", manifest.bundleVersion);
        } catch (Exception e) {
            return new StageResult(false, "rejected", e.getMessage() == null ? "stage_error" : e.getMessage(),
                manifest != null ? manifest.bundleVersion : "");
        }
    }

    /**
     * Resolves which web bundle directory should boot on app startup.
     * - Automatically rolls back if the previous launch failed to call confirmAppReady().
     * - Promotes any staged pendingVersion for this launch and arms pendingHealthCheck.
     * - Returns null to fall back safely to the builtin APK assets.
     */
    public synchronized File resolveBootBundleDir() {
        OtaState st = loadState();
        boolean changed = false;

        // 1. Detect unconfirmed startup crash -> automatic rollback!
        if (st.pendingHealthCheck && !st.activeVersion.isEmpty()) {
            st.blacklistedVersions.add(st.activeVersion);
            st.lastRollbackReason = "startup_health_check_failed:" + st.activeVersion;
            st.pendingHealthCheck = false;
            if (!st.previousVersion.isEmpty()
                && !st.blacklistedVersions.contains(st.previousVersion)
                && isValidBundleDir(getBundleDir(st.previousVersion))) {
                st.activeVersion = st.previousVersion;
                st.previousVersion = "";
            } else {
                st.activeVersion = "";
                st.previousVersion = "";
            }
            changed = true;
        }

        // 2. Promote newly staged pending bundle for this launch
        if (!st.pendingVersion.isEmpty()) {
            File pendingDir = getBundleDir(st.pendingVersion);
            if (!st.blacklistedVersions.contains(st.pendingVersion) && isValidBundleDir(pendingDir)) {
                if (!st.activeVersion.isEmpty() && !st.activeVersion.equals(st.pendingVersion)) {
                    st.previousVersion = st.activeVersion;
                }
                st.activeVersion = st.pendingVersion;
                st.pendingVersion = "";
                st.pendingHealthCheck = true;
                changed = true;
            } else {
                st.pendingVersion = "";
                changed = true;
            }
        }

        // 3. Verify active bundle directory exists on disk; otherwise fall back to previous or builtin
        File activeDir = getBundleDir(st.activeVersion);
        if (!st.activeVersion.isEmpty() && !isValidBundleDir(activeDir)) {
            st.activeVersion = "";
            st.pendingHealthCheck = false;
            if (!st.previousVersion.isEmpty() && isValidBundleDir(getBundleDir(st.previousVersion))) {
                st.activeVersion = st.previousVersion;
                st.previousVersion = "";
                activeDir = getBundleDir(st.activeVersion);
            } else {
                activeDir = null;
            }
            changed = true;
        }

        if (changed) {
            try {
                saveState(st);
            } catch (IOException ignored) {
            }
        }
        return activeDir;
    }

    /**
     * Confirms the currently booted bundle is healthy, clears the rollback flag,
     * and cleans up obsolete bundle folders while preserving active & previous.
     */
    public synchronized boolean confirmAppReady() {
        OtaState st = loadState();
        boolean newlyConfirmed = st.pendingHealthCheck;
        if (st.pendingHealthCheck) {
            st.pendingHealthCheck = false;
            try {
                saveState(st);
            } catch (IOException ignored) {
            }
        }
        pruneUnusedBundles(st);
        return newlyConfirmed;
    }

    public synchronized File rollbackNow(String reason) {
        OtaState st = loadState();
        if (!st.activeVersion.isEmpty()) {
            st.blacklistedVersions.add(st.activeVersion);
        }
        st.pendingHealthCheck = false;
        st.lastRollbackReason = (reason == null || reason.isEmpty()) ? "manual_or_watchdog_rollback" : reason;
        if (!st.previousVersion.isEmpty()
            && !st.blacklistedVersions.contains(st.previousVersion)
            && isValidBundleDir(getBundleDir(st.previousVersion))) {
            st.activeVersion = st.previousVersion;
            st.previousVersion = "";
        } else {
            st.activeVersion = "";
            st.previousVersion = "";
        }
        try {
            saveState(st);
        } catch (IOException ignored) {
        }
        return st.activeVersion.isEmpty() ? null : getBundleDir(st.activeVersion);
    }

    private void pruneUnusedBundles(OtaState st) {
        if (!bundlesDir.isDirectory()) return;
        File[] children = bundlesDir.listFiles();
        if (children == null) return;
        File keepActive = getBundleDir(st.activeVersion);
        File keepPrev = getBundleDir(st.previousVersion);
        File keepPending = getBundleDir(st.pendingVersion);
        for (File child : children) {
            if (!child.isDirectory()) continue;
            if (sameFile(child, keepActive) || sameFile(child, keepPrev) || sameFile(child, keepPending)) {
                continue;
            }
            deleteRecursive(child);
        }
    }

    private static boolean sameFile(File a, File b) {
        return a != null && b != null && a.getName().equals(b.getName());
    }

    public static void deleteRecursive(File target) {
        if (target == null || !target.exists()) return;
        if (target.isDirectory()) {
            File[] list = target.listFiles();
            if (list != null) {
                for (File child : list) deleteRecursive(child);
            }
        }
        //noinspection ResultOfMethodCallIgnored
        target.delete();
    }
}
