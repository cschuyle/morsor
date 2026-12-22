package com.example.morsor;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import javax.sql.DataSource;

/**
 * Flyway's history table is {@code morsor_flyway_schema_history} ({@code spring.flyway.table}). A database migrated
 * before that was {@code flyway_schema_history}: rename it, with its primary key and index, before Flyway looks for
 * it. A migration can't do this: Flyway reads its history table before running any.
 */
final class FlywayHistoryTableRename {

    static final String LEGACY_TABLE = "flyway_schema_history";

    private FlywayHistoryTableRename() {
    }

    /** Renames {@link #LEGACY_TABLE} to {@code table} when only the former exists. Returns whether it did. */
    static boolean renameLegacyTable(DataSource dataSource, String table) throws SQLException {
        if (LEGACY_TABLE.equals(table)) {
            return false;
        }
        try (Connection c = dataSource.getConnection()) {
            String schema = c.getSchema();
            if (!tableExists(c, schema, LEGACY_TABLE) || tableExists(c, schema, table)) {
                return false;
            }
            boolean autoCommit = c.getAutoCommit();
            c.setAutoCommit(false);
            try (Statement s = c.createStatement()) {
                // Flyway creates these names quoted and lowercase, on every engine.
                s.execute("ALTER TABLE " + q(LEGACY_TABLE) + " RENAME TO " + q(table));
                if (constraintExists(c, schema, table, LEGACY_TABLE + "_pk")) {
                    s.execute("ALTER TABLE " + q(table) + " RENAME CONSTRAINT " + q(LEGACY_TABLE + "_pk")
                            + " TO " + q(table + "_pk"));
                }
                s.execute("ALTER INDEX IF EXISTS " + q(LEGACY_TABLE + "_s_idx") + " RENAME TO " + q(table + "_s_idx"));
                c.commit();
            } catch (SQLException e) {
                c.rollback();
                throw e;
            } finally {
                c.setAutoCommit(autoCommit);
            }
            return true;
        }
    }

    private static String q(String identifier) {
        return "\"" + identifier + "\"";
    }

    private static boolean tableExists(Connection c, String schema, String table) throws SQLException {
        return exists(c, "SELECT 1 FROM information_schema.tables WHERE table_schema = ? AND table_name = ?",
                schema, table);
    }

    private static boolean constraintExists(Connection c, String schema, String table, String constraint)
            throws SQLException {
        return exists(c, "SELECT 1 FROM information_schema.table_constraints"
                + " WHERE table_schema = ? AND table_name = ? AND constraint_name = ?", schema, table, constraint);
    }

    private static boolean exists(Connection c, String sql, String... args) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement(sql)) {
            for (int i = 0; i < args.length; i++) {
                ps.setString(i + 1, args[i]);
            }
            try (ResultSet rs = ps.executeQuery()) {
                return rs.next();
            }
        }
    }
}
