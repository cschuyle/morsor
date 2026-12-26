package com.example.morsor.auth;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.servlet.http.HttpSession;
import java.net.URI;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.context.SecurityContext;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.web.context.HttpSessionSecurityContextRepository;
import org.springframework.security.web.context.SecurityContextRepository;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * {@code GET /login/guest?t=...}: on a demo instance ({@code morsor.demo}), a guest link (see {@link GuestLinks})
 * signs the visitor in as a read-only guest. Elsewhere there is no such page.
 */
@RestController
public class GuestLoginController {

    private static final Logger log = LoggerFactory.getLogger(GuestLoginController.class);

    /** What a visitor without a good guest link sees. */
    static final String HOW_TO_GET_IN = """
            <!DOCTYPE html>
            <html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
            <title>Morsor demo</title></head>
            <body style="font-family: system-ui, sans-serif; max-width: 30rem; margin: 3rem auto; padding: 0 1rem">
            <h1>Morsor demo</h1>
            <p>The demo opens from a guest link, which works once, for a minute. If you came from one, it has
            expired: go back to the page that sent you here and follow the link again.</p>
            </body></html>
            """;

    private final GuestLinks guestLinks;
    private final GuestTokens guestTokens;
    private final boolean demo;
    private final SecurityContextRepository securityContextRepository = new HttpSessionSecurityContextRepository();

    public GuestLoginController(GuestLinks guestLinks, GuestTokens guestTokens,
                                @Value("${morsor.demo:false}") boolean demo) {
        this.guestLinks = guestLinks;
        this.guestTokens = guestTokens;
        this.demo = demo;
    }

    @GetMapping("/login/guest")
    public ResponseEntity<String> guest(@RequestParam(name = "t", required = false) String token,
                                        HttpServletRequest request, HttpServletResponse response) {
        if (!demo) {
            return ResponseEntity.notFound().build(); // guests only on a demo instance
        }
        if (!guestLinks.isConfigured()) {
            return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE)
                    .contentType(MediaType.TEXT_PLAIN)
                    .body("Guest access isn't available right now.\n");
        }
        if (!guestLinks.open(token)) {
            log.info("Guest link refused");
            return ResponseEntity.status(HttpStatus.FORBIDDEN).contentType(MediaType.TEXT_HTML).body(HOW_TO_GET_IN);
        }
        HttpSession old = request.getSession(false);
        if (old != null) {
            old.invalidate(); // a fresh session, so nothing of an earlier sign-in carries over
        }
        request.getSession(true);
        SecurityContext context = SecurityContextHolder.createEmptyContext();
        context.setAuthentication(Guests.authentication());
        SecurityContextHolder.setContext(context);
        securityContextRepository.saveContext(context, request, response);
        log.info("Guest signed in");
        return ResponseEntity.status(HttpStatus.SEE_OTHER).location(URI.create("/")).build();
    }

    public record GuestTokenRequest(String t) {}

    /**
     * {@code POST /api/auth/guest-token} with {@code {"t": "<guest link token>"}}: for an app signing a guest in
     * through morsor (on a demo instance). 200 {@code {"token", "username"}}: a read-only guest API token, good for a
     * day; 403 for a bad or used link; 404 when this isn't a demo.
     */
    @PostMapping("/api/auth/guest-token")
    public ResponseEntity<Map<String, String>> guestToken(@RequestBody(required = false) GuestTokenRequest body) {
        if (!demo) {
            return ResponseEntity.notFound().build();
        }
        if (!guestLinks.isConfigured()) {
            return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE).body(Map.of("error", "guest access isn't set up"));
        }
        if (body == null || !guestLinks.open(body.t())) {
            log.info("Guest link refused (app)");
            return ResponseEntity.status(HttpStatus.FORBIDDEN).body(Map.of("error", "expired_link"));
        }
        log.info("Guest token issued");
        return ResponseEntity.ok(Map.of("token", guestTokens.issue(), "username", Guests.USERNAME));
    }
}
