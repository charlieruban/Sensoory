package com.sensoory.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class SensooryOtaCoreTest {

    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    private File createBundleZip(String name, Map<String, String> files) throws Exception {
        File zf = tmp.newFile(name);
        try (ZipOutputStream zos = new ZipOutputStream(new FileOutputStream(zf))) {
            for (Map.Entry<String, String> e : files.entrySet()) {
                zos.putNextEntry(new ZipEntry(e.getKey()));
                zos.write(e.getValue().getBytes(StandardCharsets.UTF_8));
                zos.closeEntry();
            }
        }
        return zf;
    }

    private Map<String, String> validWebFiles(String marker) {
        Map<String, String> map = new LinkedHashMap<>();
        map.put("index.html", "<!doctype html><html><body>" + marker + "</body></html>");
        map.put("app.js", "console.log('" + marker + "');");
        map.put("tailwind.min.css", "body{color:#222}");
        map.put("vendor/firebase.bundle.js", "export const ok = true;");
        return map;
    }

    private KeyPair generateEcdsaKeyPair() throws Exception {
        KeyPairGenerator kpg = KeyPairGenerator.getInstance("EC");
        kpg.initialize(new ECGenParameterSpec("secp256r1"));
        return kpg.generateKeyPair();
    }

    private String toPublicPem(KeyPair kp) {
        String b64 = Base64.getEncoder().encodeToString(kp.getPublic().getEncoded());
        return "-----BEGIN PUBLIC KEY-----\n" + b64 + "\n-----END PUBLIC KEY-----\n";
    }

    private String signPayload(KeyPair kp, String payload) throws Exception {
        Signature sig = Signature.getInstance("SHA256withECDSA");
        sig.initSign(kp.getPrivate());
        sig.update(payload.getBytes(StandardCharsets.UTF_8));
        return Base64.getEncoder().encodeToString(sig.sign());
    }

    private SensooryOtaCore.Manifest makeManifest(String version, File zip, KeyPair kp) throws Exception {
        SensooryOtaCore.Manifest m = new SensooryOtaCore.Manifest();
        m.channel = "production";
        m.bundleVersion = version;
        m.commitSha = "abcdef1234567890abcdef1234567890abcdef12";
        m.minNativeVersion = "1.1.0";
        m.maxNativeVersion = "1.99.99";
        m.minNativeVersionCode = 10100;
        m.maxNativeVersionCode = 19999;
        m.url = "https://sensoory.com/ota/android/bundles/" + version + ".zip";
        m.sizeBytes = zip.length();
        m.sha256 = SensooryOtaCore.sha256Hex(zip);
        if (kp != null) {
            m.signature = signPayload(kp, SensooryOtaCore.buildCanonicalPayload(m));
        }
        return m;
    }

    @Test
    public void oldAppReceivesStagesAndAppliesSignedBundleOnNextLaunch() throws Exception {
        SensooryOtaCore core = new SensooryOtaCore(tmp.newFolder("ota1"));
        KeyPair kp = generateEcdsaKeyPair();
        String pubPem = toPublicPem(kp);

        // Cold boot with no OTA -> builtin APK fallback
        assertNull(core.resolveBootBundleDir());

        // Stage v1 in background (does not interrupt active session)
        File zipV1 = createBundleZip("v1.zip", validWebFiles("V1_RELEASE"));
        SensooryOtaCore.Manifest m1 = makeManifest("2026.12.28.aaa1111", zipV1, kp);
        SensooryOtaCore.StageResult r1 = core.verifyAndStageZip(m1, zipV1, 10100, "1.1.0", pubPem);
        assertTrue(r1.ok);
        assertEquals("staged", r1.status);
        assertEquals("", core.loadState().activeVersion);
        assertEquals("2026.12.28.aaa1111", core.loadState().pendingVersion);

        // Next launch promotes staged bundle & arms health check
        File booted = core.resolveBootBundleDir();
        assertNotNull(booted);
        assertTrue(new File(booted, "index.html").isFile());
        assertEquals("2026.12.28.aaa1111", core.loadState().activeVersion);
        assertTrue(core.loadState().pendingHealthCheck);

        // JS confirms healthy startup
        assertTrue(core.confirmAppReady());
        assertFalse(core.loadState().pendingHealthCheck);
    }

    @Test
    public void corruptedZipAndInvalidSignatureAreRejected() throws Exception {
        SensooryOtaCore core = new SensooryOtaCore(tmp.newFolder("ota2"));
        KeyPair kp = generateEcdsaKeyPair();
        KeyPair wrongKp = generateEcdsaKeyPair();
        String pubPem = toPublicPem(kp);

        File zip = createBundleZip("good.zip", validWebFiles("GOOD"));
        SensooryOtaCore.Manifest badHash = makeManifest("2026.12.28.badhash", zip, kp);
        badHash.sha256 = "0000000000000000000000000000000000000000000000000000000000000000";
        SensooryOtaCore.StageResult rHash = core.verifyAndStageZip(badHash, zip, 10100, "1.1.0", pubPem);
        assertFalse(rHash.ok);
        assertEquals("sha256_mismatch", rHash.reason);

        SensooryOtaCore.Manifest badSig = makeManifest("2026.12.28.badsig1", zip, wrongKp);
        SensooryOtaCore.StageResult rSig = core.verifyAndStageZip(badSig, zip, 10100, "1.1.0", pubPem);
        assertFalse(rSig.ok);
        assertEquals("invalid_signature", rSig.reason);
        assertNull(core.resolveBootBundleDir());
    }

    @Test
    public void nativeExecutablesAndZipSlipAreRejected() throws Exception {
        SensooryOtaCore core = new SensooryOtaCore(tmp.newFolder("ota3"));
        Map<String, String> evilDex = validWebFiles("EVIL");
        evilDex.put("classes.dex", "not-allowed");
        File dexZip = createBundleZip("evil_dex.zip", evilDex);
        SensooryOtaCore.Manifest mDex = makeManifest("2026.12.28.evildex", dexZip, null);
        SensooryOtaCore.StageResult rDex = core.verifyAndStageZip(mDex, dexZip, 10100, "1.1.0", "");
        assertFalse(rDex.ok);
        assertTrue(rDex.reason.contains("rejected"));

        Map<String, String> evilSlip = validWebFiles("SLIP");
        evilSlip.put("../escape.txt", "escape");
        File slipZip = createBundleZip("evil_slip.zip", evilSlip);
        SensooryOtaCore.Manifest mSlip = makeManifest("2026.12.28.evilslp", slipZip, null);
        SensooryOtaCore.StageResult rSlip = core.verifyAndStageZip(mSlip, slipZip, 10100, "1.1.0", "");
        assertFalse(rSlip.ok);
        assertTrue(rSlip.reason.contains("Zip-Slip"));
    }

    @Test
    public void failedBundleAutomaticallyRollsBackToPreviousWorkingBundle() throws Exception {
        SensooryOtaCore core = new SensooryOtaCore(tmp.newFolder("ota4"));

        // Install & confirm working v1
        File zipV1 = createBundleZip("work_v1.zip", validWebFiles("WORKING_V1"));
        assertTrue(core.verifyAndStageZip(makeManifest("2026.12.28.v100001", zipV1, null), zipV1, 10100, "1.1.0", "").ok);
        assertNotNull(core.resolveBootBundleDir());
        core.confirmAppReady();

        // Stage broken v2 -> boots v2 -> simulates crash BEFORE confirmAppReady()
        File zipV2 = createBundleZip("broken_v2.zip", validWebFiles("BROKEN_V2"));
        assertTrue(core.verifyAndStageZip(makeManifest("2026.12.28.v200002", zipV2, null), zipV2, 10100, "1.1.0", "").ok);
        File v2Boot = core.resolveBootBundleDir();
        assertNotNull(v2Boot);
        assertEquals("2026.12.28.v200002", core.loadState().activeVersion);
        assertTrue(core.loadState().pendingHealthCheck);

        // Next launch sees pendingHealthCheck still true -> rolls back to v1 and blacklists v2!
        File rolledBack = core.resolveBootBundleDir();
        assertNotNull(rolledBack);
        assertEquals("2026.12.28.v100001", core.loadState().activeVersion);
        assertTrue(core.loadState().blacklistedVersions.contains("2026.12.28.v200002"));
        assertTrue(core.loadState().lastRollbackReason.contains("startup_health_check_failed"));

        // Attempting to re-stage blacklisted v2 is refused
        SensooryOtaCore.StageResult retry = core.verifyAndStageZip(makeManifest("2026.12.28.v200002", zipV2, null), zipV2, 10100, "1.1.0", "");
        assertFalse(retry.ok);
        assertEquals("version_blacklisted", retry.reason);
    }

    @Test
    public void incompatibleNativeShellRefusesBundleActivation() throws Exception {
        SensooryOtaCore core = new SensooryOtaCore(tmp.newFolder("ota5"));
        File zip = createBundleZip("future.zip", validWebFiles("FUTURE"));
        SensooryOtaCore.Manifest future = makeManifest("2026.12.28.future1", zip, null);
        future.minNativeVersion = "2.0.0";
        future.minNativeVersionCode = 20000;

        SensooryOtaCore.StageResult res = core.verifyAndStageZip(future, zip, 10100, "1.1.0", "");
        assertFalse(res.ok);
        assertEquals("incompatible", res.status);
        assertNull(core.resolveBootBundleDir());
    }
}
