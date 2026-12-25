package com.example.morsor.auth;

import org.springframework.dao.DataAccessException;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.authentication.AnonymousAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.security.SecureRandom;
import java.util.Base64;
import java.util.Map;
import java.util.Optional;

/**
 * Sign-in for apps (CLI, phone, other servers acting for a user): username and password in, a
 * per-device API token out. No session, cookie or CSRF token is involved, so a client needs one
 * request. The token is an ordinary API token (see {@code POST /api/tokens}); revoke it with
 * {@code DELETE /api/tokens/current}.
 */
@RestController
@RequestMapping("/api/auth")
public class AppLoginController {

    static final int MAX_DEVICE_LEN = 255;
    private static final int TOKEN_BYTES = 32;
    private static final SecureRandom RNG = new SecureRandom();

    private final UserRepository userRepository;
    private final ApiTokenRepository apiTokenRepository;
    private final TokenHashService tokenHashService;
    private final PasswordEncoder passwordEncoder;
    /** Checked against when the user is unknown, so the reply takes as long as for a wrong password. */
    private final String dummyHash;

    public AppLoginController(UserRepository userRepository,
                              ApiTokenRepository apiTokenRepository,
                              TokenHashService tokenHashService,
                              PasswordEncoder passwordEncoder) {
        this.userRepository = userRepository;
        this.apiTokenRepository = apiTokenRepository;
        this.tokenHashService = tokenHashService;
        this.passwordEncoder = passwordEncoder;
        this.dummyHash = passwordEncoder.encode("not-a-password");
    }

    /**
     * {@code {"username","password","device"}} → 200 {@code {"token","username"}}.
     * 400 if username or password is missing, 401 if they don't match an enabled user,
     * 503 if the users table can't be read. {@code device} names the token (e.g. "iPhone").
     */
    @PostMapping("/app-login")
    public ResponseEntity<Map<String, String>> appLogin(@RequestBody(required = false) Map<String, String> body) {
        String username = body == null ? null : body.get("username");
        String password = body == null ? null : body.get("password");
        if (username == null || username.isBlank() || password == null || password.isEmpty()) {
            return ResponseEntity.badRequest().body(Map.of("error", "username and password are required"));
        }
        String device = body.get("device");
        if (device != null) {
            device = device.strip();
            if (device.length() > MAX_DEVICE_LEN) {
                device = device.substring(0, MAX_DEVICE_LEN);
            }
        }
        Optional<User> found;
        try {
            found = userRepository.findByUsername(username.strip());
        } catch (DataAccessException e) {
            return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE).body(Map.of("error", "service_unavailable"));
        }
        User user = found.orElse(null);
        boolean matches = passwordEncoder.matches(password, user != null ? user.getPasswordHash() : dummyHash);
        if (user == null || !matches || !user.isEnabled()) {
            return ResponseEntity.status(HttpStatus.UNAUTHORIZED).body(Map.of("error", "invalid username or password"));
        }
        String token = generateToken();
        apiTokenRepository.save(user.getId(), tokenHashService.hash(token), device == null || device.isEmpty() ? null : device);
        return ResponseEntity.ok(Map.of("token", token, "username", user.getUsername()));
    }

    /** The signed-in user (session or Bearer token): 200 {@code {"username"}}; 401 if not signed in. */
    @GetMapping("/me")
    public ResponseEntity<Map<String, String>> me() {
        Authentication auth = SecurityContextHolder.getContext().getAuthentication();
        if (auth == null || !auth.isAuthenticated() || auth instanceof AnonymousAuthenticationToken) {
            return ResponseEntity.status(HttpStatus.UNAUTHORIZED).build();
        }
        return ResponseEntity.ok(Map.of("username", auth.getName()));
    }

    private static String generateToken() {
        byte[] bytes = new byte[TOKEN_BYTES];
        RNG.nextBytes(bytes);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }
}
