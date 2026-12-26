package com.example.morsor.auth;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * On a demo instance the only way in is a guest link: the sign-in page says so, and signing in with a password
 * (form or app) is not there. Runs before Spring Security, so its login filter never sees the request.
 */
@Component
@ConditionalOnProperty(name = "morsor.demo", havingValue = "true")
@Order(Ordered.HIGHEST_PRECEDENCE + 10)
public class DemoModeFilter extends OncePerRequestFilter {

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        String path = request.getRequestURI().substring(request.getContextPath().length());
        String method = request.getMethod();
        if ("/login".equals(path) && "GET".equals(method)) {
            response.setStatus(HttpServletResponse.SC_OK);
            response.setContentType("text/html;charset=UTF-8");
            response.setHeader("Cache-Control", "no-store");
            response.getOutputStream().write(GuestLoginController.HOW_TO_GET_IN.getBytes(StandardCharsets.UTF_8));
            return;
        }
        if (("/login".equals(path) || "/api/auth/app-login".equals(path)) && "POST".equals(method)) {
            // Not sendError: its error page would go through Spring Security, which sends it to the sign-in page.
            response.setStatus(HttpServletResponse.SC_NOT_FOUND);
            response.setContentType("text/plain;charset=UTF-8");
            response.getOutputStream().write("Not found\n".getBytes(StandardCharsets.UTF_8));
            return;
        }
        chain.doFilter(request, response);
    }
}
