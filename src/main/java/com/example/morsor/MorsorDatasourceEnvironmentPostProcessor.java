package com.example.morsor;

import org.springframework.boot.EnvironmentPostProcessor;
import org.springframework.boot.SpringApplication;
import org.springframework.core.env.ConfigurableEnvironment;
import org.springframework.core.env.MapPropertySource;

import java.net.URI;
import java.net.URISyntaxException;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Database from {@code MORSOR_DATABASE_URL}, a libpq-style URL
 * ({@code postgresql://user:pass@host[:port]/db[?sslmode=require]}, as {@code psql} and {@code pg_dump} take it).
 * JDBC can't carry the user and password in the URL, so this sets {@code spring.datasource.url} (as
 * {@code jdbc:postgresql://…}), {@code .username} and {@code .password} for Spring's datasource and Flyway.
 * <p>
 * Required, except when {@code spring.datasource.url} is already set (tests and demo instances use an in-memory H2
 * database).
 * Error messages never include the URL, which carries the password.
 */
public class MorsorDatasourceEnvironmentPostProcessor implements EnvironmentPostProcessor {

    static final String ENV_VAR = "MORSOR_DATABASE_URL";
    private static final String FORM = "postgresql://user:password@host[:port]/database[?sslmode=require]";

    record JdbcSettings(String url, String username, String password) {}

    @Override
    public void postProcessEnvironment(ConfigurableEnvironment environment, SpringApplication application) {
        String raw = environment.getProperty(ENV_VAR);
        if (raw == null || raw.isBlank()) {
            String existing = environment.getProperty("spring.datasource.url");
            if (existing != null && !existing.isBlank()) {
                return;
            }
            throw new IllegalStateException(ENV_VAR + " is not set: give the database as " + FORM);
        }
        JdbcSettings jdbc = toJdbc(raw);
        Map<String, Object> props = new LinkedHashMap<>();
        props.put("spring.datasource.url", jdbc.url());
        props.put("spring.datasource.username", jdbc.username());
        props.put("spring.datasource.password", jdbc.password());
        environment.getPropertySources().addFirst(new MapPropertySource("morsorDatasourceUrl", props));
    }

    static JdbcSettings toJdbc(String libpqUrl) {
        URI uri;
        try {
            uri = new URI(libpqUrl.trim());
        } catch (URISyntaxException e) {
            throw invalid("it is not a valid URL");
        }
        String scheme = uri.getScheme();
        if (!"postgresql".equalsIgnoreCase(scheme) && !"postgres".equalsIgnoreCase(scheme)) {
            throw invalid("it must start with postgresql://");
        }
        String host = uri.getHost();
        if (host == null || host.isBlank()) {
            throw invalid("it has no host");
        }
        String userInfo = uri.getRawUserInfo();
        if (userInfo == null || userInfo.isBlank()) {
            throw invalid("it has no user");
        }
        int colon = userInfo.indexOf(':');
        String user = decode(colon >= 0 ? userInfo.substring(0, colon) : userInfo);
        String password = colon >= 0 ? decode(userInfo.substring(colon + 1)) : "";
        if (user.isEmpty()) {
            throw invalid("it has no user");
        }
        String path = uri.getRawPath();
        String database = path != null ? path.replaceFirst("^/", "") : "";
        if (database.isEmpty() || database.contains("/")) {
            throw invalid("it has no database name");
        }
        int port = uri.getPort() > 0 ? uri.getPort() : 5432;
        String query = uri.getRawQuery();
        String url = "jdbc:postgresql://" + host + ":" + port + "/" + database
                + (query != null && !query.isEmpty() ? "?" + query : "");
        return new JdbcSettings(url, user, password);
    }

    private static String decode(String s) {
        return URLDecoder.decode(s.replace("+", "%2B"), StandardCharsets.UTF_8);
    }

    private static IllegalStateException invalid(String why) {
        return new IllegalStateException(ENV_VAR + " is not usable (" + why + "): give the database as " + FORM);
    }
}
