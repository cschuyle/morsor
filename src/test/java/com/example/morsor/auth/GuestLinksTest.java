package com.example.morsor.auth;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import org.junit.jupiter.api.Test;

class GuestLinksTest {

    private static final String KEY = "shared secret";
    private static final long NOW = 1_800_000_000L;

    private final GuestLinks links = new GuestLinks(KEY, new ObjectMapper(),
            Clock.fixed(Instant.ofEpochSecond(NOW), ZoneOffset.UTC));

    @Test
    void aGoodLinkWorksOnce() {
        String t = GuestLinks.sign(KEY, NOW + 60, "n1");
        assertTrue(links.open(t));
        assertFalse(links.open(t));
    }

    @Test
    void anExpiredLinkIsRefused() {
        assertTrue(links.open(GuestLinks.sign(KEY, NOW - GuestLinks.SKEW_SECONDS, "n2")));
        assertFalse(links.open(GuestLinks.sign(KEY, NOW - GuestLinks.SKEW_SECONDS - 1, "n3")));
    }

    @Test
    void aLinkSignedWithAnotherKeyIsRefused() {
        assertFalse(links.open(GuestLinks.sign("other", NOW + 60, "n4")));
    }

    @Test
    void aChangedPayloadIsRefused() {
        String t = GuestLinks.sign(KEY, NOW + 60, "n5");
        String other = GuestLinks.sign(KEY, NOW + 6000, "n5");
        assertFalse(links.open(other.substring(0, other.indexOf('.')) + t.substring(t.indexOf('.'))));
    }

    @Test
    void garbageIsRefused() {
        assertFalse(links.open(null));
        assertFalse(links.open(""));
        assertFalse(links.open("abc"));
        assertFalse(links.open("a.b.c"));
        assertFalse(links.open("!!!.@@@"));
    }

    @Test
    void withoutAKeyNothingWorks() {
        GuestLinks none = new GuestLinks("", new ObjectMapper(), Clock.systemUTC());
        assertFalse(none.isConfigured());
        assertFalse(none.open(GuestLinks.sign("x", NOW + 60, "n6")));
    }
}
