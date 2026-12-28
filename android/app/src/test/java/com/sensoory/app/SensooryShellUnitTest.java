package com.sensoory.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class SensooryShellUnitTest {

    @Test
    public void applicationIdMatchesProductionIdentity() {
        assertEquals("com.sensoory.app", BuildConfig.APPLICATION_ID);
    }

    @Test
    public void versionMetadataIsDeterministicAndMonotonic() {
        assertTrue("versionCode should be >= 10100", BuildConfig.VERSION_CODE >= 10100);
        assertTrue("versionName should start with semantic version", BuildConfig.VERSION_NAME.matches("^\\d+\\.\\d+\\.\\d+.*$"));
    }
}
