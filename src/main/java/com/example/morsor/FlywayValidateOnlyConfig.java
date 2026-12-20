package com.example.morsor;

import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.flyway.autoconfigure.FlywayMigrationStrategy;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * {@code morsor.flyway.validate-only=true} ({@code MORSOR_FLYWAY_VALIDATE_ONLY}): Flyway only validates instead of
 * migrating, for a local run pointed at the production database. A build with an unreleased migration then fails
 * fast at startup rather than changing the production schema.
 */
@Configuration
@ConditionalOnProperty(name = "morsor.flyway.validate-only", havingValue = "true")
public class FlywayValidateOnlyConfig {

    @Bean
    public FlywayMigrationStrategy validateOnlyFlywayMigrationStrategy() {
        return flyway -> flyway.validate();
    }
}
