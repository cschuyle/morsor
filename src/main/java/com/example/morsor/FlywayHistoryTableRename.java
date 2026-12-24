package com.example.morsor;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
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

    /**
     * PostgreSQL: renames the constraints of {@code table} still named after {@link #LEGACY_TABLE}. Since version 18
     * every NOT NULL is a named constraint, and renaming the table leaves those names alone. V14 renames any that
     * lack the prefix, but Flyway keeps its history table locked while it migrates, so V14 would wait for ever: do
     * it here, before Flyway starts. Also covers a database whose table was renamed without them. Returns how many.
     */
    static int renameLegacyConstraints(DataSource dataSource, String table) throws SQLException {
        if (LEGACY_TABLE.equals(table)) {
            return 0;
        }
        try (Connection c = dataSource.getConnection()) {
            if (!"PostgreSQL".equals(c.getMetaData().getDatabaseProductName())) {
                return 0;
            }
            List<String> names = legacyConstraints(c, table);
            if (names.isEmpty()) {
                return 0;
            }
            boolean autoCommit = c.getAutoCommit();
            c.setAutoCommit(false);
            try (Statement s = c.createStatement()) {
                // Fail the startup, rather than hang, if another instance has the table locked.
                s.execute("SET LOCAL lock_timeout = '30s'");
                for (String name : names) {
                    s.execute("ALTER TABLE " + q(table) + " RENAME CONSTRAINT " + q(name)
                            + " TO " + q(table + name.substring(LEGACY_TABLE.length())));
                }
                c.commit();
            } catch (SQLException e) {
                c.rollback();
                throw e;
            } finally {
                c.setAutoCommit(autoCommit);
            }
            return names.size();
        }
    }

    private static List<String> legacyConstraints(Connection c, String table) throws SQLException {
        String sql = "SELECT con.conname FROM pg_constraint con JOIN pg_class t ON t.oid = con.conrelid"
                + " WHERE t.relnamespace = current_schema()::regnamespace AND t.relname = ?"
                + " AND starts_with(con.conname::text, ?) ORDER BY con.conname";
        List<String> names = new ArrayList<>();
        try (PreparedStatement ps = c.prepareStatement(sql)) {
            ps.setString(1, table);
            ps.setString(2, LEGACY_TABLE);
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    names.add(rs.getString(1));
                }
            }
        }
        return names;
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
