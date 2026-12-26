package com.example.morsor.auth;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Clock;
import java.util.Base64;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * Guest links: another site (the portfolio) sends a visitor to {@code /login/guest?t=<payload>.<sig>}.
 * payload is unpadded base64url of the JSON {@code {"exp": <unix seconds>, "nonce": "<random>"}}; sig is unpadded
 * base64url of HMAC-SHA256 over the payload's ASCII, keyed with the UTF-8 bytes of the shared secret
 * ({@code morsor.guest.key}). A link works once, until exp.
 */
@Component
public class GuestLinks {

    /** Seconds of clock difference allowed. */
    static final long SKEW_SECONDS = 10;

    private static final Base64.Decoder B64 = Base64.getUrlDecoder();
    private static final Base64.Encoder B64_OUT = Base64.getUrlEncoder().withoutPadding();

    private final String key;
    private final ObjectMapper objectMapper;
    private final Clock clock;
    /** Nonces used, with their link's expiry, so each works once. */
    private final Map<String, Long> usedNonces = new ConcurrentHashMap<>();

    @Autowired
    public GuestLinks(@Value("${morsor.guest.key:}") String key, ObjectMapper objectMapper) {
        this(key, objectMapper, Clock.systemUTC());
    }

    GuestLinks(String key, ObjectMapper objectMapper, Clock clock) {
        this.key = key != null ? key : "";
        this.objectMapper = objectMapper;
        this.clock = clock;
    }

    public boolean isConfigured() {
        return !key.isBlank();
    }

    /** Whether the token is a good link not used before; if so, it is used up. */
    public boolean open(String token) {
        if (!isConfigured() || token == null) {
            return false;
        }
        int dot = token.indexOf('.');
        if (dot <= 0 || dot != token.lastIndexOf('.')) {
            return false;
        }
        String payload = token.substring(0, dot);
        byte[] sig;
        try {
            sig = B64.decode(token.substring(dot + 1));
        } catch (IllegalArgumentException e) {
            return false;
        }
        if (!MessageDigest.isEqual(sig, hmac(key, payload))) {
            return false;
        }
        long exp;
        String nonce;
        try {
            JsonNode json = objectMapper.readTree(B64.decode(payload));
            if (!json.path("exp").isIntegralNumber() || !json.path("nonce").isTextual()) {
                return false;
            }
            exp = json.get("exp").asLong();
            nonce = json.get("nonce").asText();
        } catch (Exception e) {
            return false;
        }
        long now = clock.instant().getEpochSecond();
        if (nonce.isBlank() || exp + SKEW_SECONDS < now) {
            return false;
        }
        usedNonces.values().removeIf(e -> e + SKEW_SECONDS < now);
        return usedNonces.putIfAbsent(nonce, exp) == null;
    }

    /** A link's token, as the linking site makes it. */
    static String sign(String key, long exp, String nonce) {
        String payload = B64_OUT.encodeToString(
                ("{\"exp\":" + exp + ",\"nonce\":\"" + nonce + "\"}").getBytes(StandardCharsets.UTF_8));
        return payload + "." + B64_OUT.encodeToString(hmac(key, payload));
    }

    private static byte[] hmac(String key, String payload) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(key.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            return mac.doFinal(payload.getBytes(StandardCharsets.US_ASCII));
        } catch (Exception e) {
            throw new IllegalStateException("HMAC-SHA256 unavailable", e);
        }
    }
}
