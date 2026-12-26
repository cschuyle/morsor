package com.example.morsor;

import org.springframework.boot.EnvironmentPostProcessor;
import org.springframework.boot.SpringApplication;
import org.springframework.core.Ordered;
import org.springframework.core.env.ConfigurableEnvironment;
import org.springframework.core.env.MapPropertySource;

import java.util.Map;

/**
 * A demo instance ({@code MORSOR_DEMO=true}) needs nothing else. Its troves are always the canned demo troves in
 * the app's resources, whatever {@code MORSOR_TROVE_SOURCE} says: a demo's lists are public, so it must never serve
 * anything else. Unless set, the database is an in-memory H2 that starts empty on every start.
 * Runs before {@link MorsorDatasourceEnvironmentPostProcessor}, which then finds the datasource set.
 */
public class DemoEnvironmentPostProcessor implements EnvironmentPostProcessor, Ordered {

    static final String ENV_VAR = "MORSOR_DEMO";
    static final String DEMO_TROVES = "classpath*:demo/*.json";
    static final String DEMO_DATABASE = "jdbc:h2:mem:morsor-demo;DB_CLOSE_DELAY=-1";

    @Override
    public int getOrder() {
        return Ordered.LOWEST_PRECEDENCE - 10;
    }

    @Override
    public void postProcessEnvironment(ConfigurableEnvironment environment, SpringApplication application) {
        if (!"true".equalsIgnoreCase(String.valueOf(environment.getProperty(ENV_VAR, "")).trim())) {
            return;
        }
        boolean databaseGiven = notBlank(environment.getProperty(MorsorDatasourceEnvironmentPostProcessor.ENV_VAR))
                || notBlank(environment.getProperty("spring.datasource.url"));
        // Highest precedence: nothing overrides the demo troves. MORSOR_TROVE_SOURCE is what morsor.trove.source reads.
        environment.getPropertySources().addFirst(new MapPropertySource("morsorDemoTroves",
                Map.of("MORSOR_TROVE_SOURCE", DEMO_TROVES, "morsor.trove.source", DEMO_TROVES)));
        if (!databaseGiven) {
            // Lowest precedence: a database set explicitly wins.
            environment.getPropertySources().addLast(new MapPropertySource("morsorDemoDefaults", Map.of(
                    "spring.datasource.url", DEMO_DATABASE,
                    "spring.datasource.username", "sa",
                    "spring.datasource.password", "")));
        }
    }

    private static boolean notBlank(String s) {
        return s != null && !s.isBlank();
    }
}
