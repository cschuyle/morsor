package com.example.morsor.auth;

import java.security.SecureRandom;
import java.time.Clock;
import java.time.Duration;
import java.util.Base64;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

/**
 * Guests' API tokens, for apps that sign a guest in through morsor (e.g. brdzai): made from a guest link, good for a
 * day, kept only in memory (a demo restart ends them).
 */
@Component
public class GuestTokens {

    static final Duration LIFETIME = Duration.ofDays(1);
    private static final int MAX = 10_000;

    private final SecureRandom random = new SecureRandom();
    private final Clock clock;
    /** Token -> when it expires (epoch seconds). */
    private final Map<String, Long> expiries = new ConcurrentHashMap<>();

    @Autowired
    public GuestTokens() {
        this(Clock.systemUTC());
    }

    GuestTokens(Clock clock) {
        this.clock = clock;
    }

    public String issue() {
        long now = clock.instant().getEpochSecond();
        expiries.values().removeIf(exp -> exp <= now);
        if (expiries.size() >= MAX) {
            expiries.clear();
        }
        byte[] bytes = new byte[32];
        random.nextBytes(bytes);
        String token = "guest_" + Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
        expiries.put(token, now + LIFETIME.toSeconds());
        return token;
    }

    public boolean isValid(String token) {
        Long exp = token != null ? expiries.get(token) : null;
        return exp != null && exp > clock.instant().getEpochSecond();
    }
}
