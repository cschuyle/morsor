package com.example.morsor;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.configuration.FluentConfiguration;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;

/**
 * Upgrades a database from before the {@code morsor_} prefix (V12, {@code flyway_schema_history}) on the PostgreSQL
 * version production runs. H2 can't stand in for it: it has neither the named NOT NULL constraints nor the locking
 * that made this upgrade hang. Skipped when Docker isn't available.
 */
@Testcontainers(disabledWithoutDocker = true)
class PostgresUpgradeTest {

    private static final String TABLE = "morsor_flyway_schema_history";
    private static final Duration LIMIT = Duration.ofSeconds(30);

    @Container
    static final PostgreSQLContainer POSTGRES = new PostgreSQLContainer("postgres:18");

    private DriverManagerDataSource dataSource;
    private JdbcTemplate jdbc;

    @BeforeEach
    void databaseBeforeThePrefix() {
        dataSource = new DriverManagerDataSource(
                POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword());
        jdbc = new JdbcTemplate(dataSource);
        // An upgrade that hung in an earlier test leaves sessions holding locks: end them, or this one hangs too.
        jdbc.queryForList("SELECT pg_terminate_backend(pid) FROM pg_stat_activity"
                + " WHERE datname = current_database() AND pid <> pg_backend_pid()");
        jdbc.execute("DROP SCHEMA public CASCADE");
        jdbc.execute("CREATE SCHEMA public");
        flyway("flyway_schema_history").target("12").load().migrate();
        jdbc.update("INSERT INTO users (username, password_hash, enabled) VALUES ('alice', 'hash', TRUE)");
    }

    private FluentConfiguration flyway(String table) {
        return Flyway.configure().dataSource(dataSource).table(table)
                .locations("classpath:db/migration/h2+postgres", "classpath:db/migration/postgresql");
    }

    private void upgradeAsAtStartup() {
        Assertions.assertTimeoutPreemptively(LIMIT, () -> new FlywayMigrateConfig()
                .renameHistoryThenMigrateFlywayMigrationStrategy().migrate(flyway(TABLE).load()));
    }

    private void assertUpgraded() {
        assertThat(jdbc.queryForObject("SELECT username FROM morsor_users", String.class)).isEqualTo("alice");
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM \"" + TABLE + "\" WHERE version = '14' AND success", Integer.class)).isEqualTo(1);
        assertThat(jdbc.queryForList("SELECT c.conname FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid"
                + " WHERE t.relnamespace = 'public'::regnamespace AND c.conname NOT LIKE 'morsor\\_%'", String.class))
                .isEmpty();
    }

    @Test
    void upgradesDatabaseFromBeforeThePrefix() {
        upgradeAsAtStartup();

        assertUpgraded();
    }

    @Test
    void finishesAnUpgradeThatHungAfterRenamingTheHistoryTable() throws Exception {
        FlywayHistoryTableRename.renameLegacyTable(dataSource, TABLE);
        flyway(TABLE).target("13").load().migrate();

        upgradeAsAtStartup();

        assertUpgraded();
    }
}
