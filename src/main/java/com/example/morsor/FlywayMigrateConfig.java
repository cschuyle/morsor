package com.example.morsor;

import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.flyway.autoconfigure.FlywayMigrationStrategy;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * Normal startup (not {@code morsor.flyway.validate-only}): rename a pre-prefix Flyway history table, then migrate.
 * Validate-only never renames: it changes nothing, so it fails until the database has been migrated.
 */
@Configuration
@ConditionalOnProperty(name = "morsor.flyway.validate-only", havingValue = "false", matchIfMissing = true)
public class FlywayMigrateConfig {

    @Bean
    public FlywayMigrationStrategy renameHistoryThenMigrateFlywayMigrationStrategy() {
        return flyway -> {
            try {
                FlywayHistoryTableRename.renameLegacyTable(
                        flyway.getConfiguration().getDataSource(), flyway.getConfiguration().getTable());
            } catch (java.sql.SQLException e) {
                throw new IllegalStateException("Could not rename Flyway's history table", e);
            }
            flyway.migrate();
        };
    }
}
