package com.example.morsor.auth;

import java.util.List;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;

/** Guests: visitors signed in through a guest link. They read the demo troves and change nothing. */
public final class Guests {

    public static final String ROLE = "ROLE_GUEST";
    public static final String USERNAME = "guest";

    private Guests() {}

    /** A signed-in guest. */
    public static Authentication authentication() {
        return UsernamePasswordAuthenticationToken.authenticated(USERNAME, null, List.of(new SimpleGrantedAuthority(ROLE)));
    }

    public static boolean isGuest(Authentication auth) {
        return auth != null && auth.getAuthorities().stream().anyMatch(a -> ROLE.equals(a.getAuthority()));
    }

    /** Whether the current request is a guest's. */
    public static boolean isGuest() {
        return isGuest(SecurityContextHolder.getContext().getAuthentication());
    }
}
