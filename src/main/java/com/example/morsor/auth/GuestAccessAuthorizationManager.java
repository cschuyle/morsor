package com.example.morsor.auth;

import jakarta.servlet.http.HttpServletRequest;
import java.util.function.Supplier;
import java.util.regex.Pattern;
import org.springframework.security.authorization.AuthorizationDecision;
import org.springframework.security.authorization.AuthorizationManager;
import org.springframework.security.authorization.AuthorizationResult;
import org.springframework.security.core.Authentication;
import org.springframework.security.web.access.intercept.RequestAuthorizationContext;

/**
 * Guests may only read, and only what the demo needs: troves, searches, and their own (empty) settings. Every
 * other API request of theirs is refused; everyone else's goes to the delegate.
 */
public class GuestAccessAuthorizationManager implements AuthorizationManager<RequestAuthorizationContext> {

    private static final Pattern GUEST_READABLE = Pattern.compile(
            "/api/(troves(/[^/]+)?|status|search(/(duplicates|uniques)(/stream)?)?"
                    + "|auth/(session|me|csrf-prime)|saved-queries|trove-groups|trove-dir-links)");

    private final AuthorizationManager<RequestAuthorizationContext> delegate;

    public GuestAccessAuthorizationManager(AuthorizationManager<RequestAuthorizationContext> delegate) {
        this.delegate = delegate;
    }

    @Override
    public AuthorizationResult authorize(Supplier<? extends Authentication> authentication,
                                         RequestAuthorizationContext context) {
        if (Guests.isGuest(authentication.get()) && !guestMay(context.getRequest())) {
            return new AuthorizationDecision(false);
        }
        return delegate.authorize(authentication, context);
    }

    static boolean guestMay(HttpServletRequest request) {
        String method = request.getMethod();
        if (!"GET".equals(method) && !"HEAD".equals(method)) {
            return false;
        }
        String path = request.getRequestURI();
        String context = request.getContextPath();
        if (context != null && !context.isEmpty() && path.startsWith(context)) {
            path = path.substring(context.length());
        }
        return GUEST_READABLE.matcher(path).matches();
    }
}
