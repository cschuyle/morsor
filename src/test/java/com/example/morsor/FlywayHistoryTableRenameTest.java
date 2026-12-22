package com.example.morsor;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

class FlywayHistoryTableRenameTest {

    private static final String TABLE = "morsor_flyway_schema_history";

    private DriverManagerDataSource dataSource;
    private JdbcTemplate jdbc;

    @BeforeEach
    void setUp() {
        dataSource = new DriverManagerDataSource("jdbc:h2:mem:flyway-rename-" + System.nanoTime() + ";DB_CLOSE_DELAY=-1");
        jdbc = new JdbcTemplate(dataSource);
    }

    private void createHistoryTable(String name) {
        // As Flyway creates it.
        jdbc.execute("CREATE TABLE \"" + name + "\" (\"installed_rank\" INT NOT NULL, \"success\" BOOLEAN NOT NULL,"
                + " CONSTRAINT \"" + name + "_pk\" PRIMARY KEY (\"installed_rank\"))");
        jdbc.execute("CREATE INDEX \"" + name + "_s_idx\" ON \"" + name + "\" (\"success\")");
        jdbc.update("INSERT INTO \"" + name + "\" VALUES (1, TRUE)");
    }

    private int count(String sql, Object... args) {
        return jdbc.queryForObject(sql, Integer.class, args);
    }

    @Test
    void renamesLegacyTableWithItsPrimaryKeyAndIndex() throws Exception {
        createHistoryTable("flyway_schema_history");

        assertTrue(FlywayHistoryTableRename.renameLegacyTable(dataSource, TABLE));

        assertEquals(1, count("SELECT COUNT(*) FROM \"" + TABLE + "\""));
        assertEquals(0, count("SELECT COUNT(*) FROM information_schema.tables WHERE table_name = ?",
                "flyway_schema_history"));
        assertEquals(1, count("SELECT COUNT(*) FROM information_schema.table_constraints WHERE constraint_name = ?",
                TABLE + "_pk"));
        assertEquals(1, count("SELECT COUNT(*) FROM information_schema.indexes WHERE index_name = ?",
                TABLE + "_s_idx"));
    }

    @Test
    void leavesDatabaseWithoutLegacyTableAlone() throws Exception {
        assertFalse(FlywayHistoryTableRename.renameLegacyTable(dataSource, TABLE));
    }

    @Test
    void leavesBothAloneWhenNewTableAlreadyExists() throws Exception {
        createHistoryTable("flyway_schema_history");
        createHistoryTable(TABLE);

        assertFalse(FlywayHistoryTableRename.renameLegacyTable(dataSource, TABLE));

        assertEquals(1, count("SELECT COUNT(*) FROM \"flyway_schema_history\""));
    }
}
