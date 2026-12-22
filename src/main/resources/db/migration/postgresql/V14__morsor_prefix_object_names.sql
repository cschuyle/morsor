-- PostgreSQL: prefix with morsor_ every constraint, index and sequence of morsor's tables (V13 renamed
-- the tables). Done by catalog lookup rather than by name: the auth tables may predate Flyway
-- (baseline-on-migrate), so their constraint and index names are not known for certain.
DO $$
DECLARE
    r RECORD;
BEGIN
    -- The dir-links primary key still carries the table's first name (V9).
    IF EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
               WHERE t.relnamespace = current_schema()::regnamespace
                 AND t.relname = 'morsor_trove_dir_links' AND c.conname = 'trove_local_roots_pkey') THEN
        ALTER TABLE morsor_trove_dir_links RENAME CONSTRAINT trove_local_roots_pkey TO morsor_trove_dir_links_pkey;
    END IF;

    -- Constraints (renaming a primary key or unique constraint renames its index too).
    FOR r IN SELECT t.relname AS tbl, c.conname AS name
             FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
             WHERE t.relnamespace = current_schema()::regnamespace
               AND t.relname LIKE 'morsor\_%' AND c.conname NOT LIKE 'morsor\_%' LOOP
        EXECUTE format('ALTER TABLE %I RENAME CONSTRAINT %I TO %I', r.tbl, r.name, 'morsor_' || r.name);
    END LOOP;

    -- Indexes that back no constraint.
    FOR r IN SELECT i.relname AS name
             FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid JOIN pg_class t ON t.oid = x.indrelid
             WHERE t.relnamespace = current_schema()::regnamespace
               AND t.relname LIKE 'morsor\_%' AND i.relname NOT LIKE 'morsor\_%' LOOP
        EXECUTE format('ALTER INDEX %I RENAME TO %I', r.name, 'morsor_' || r.name);
    END LOOP;

    -- Sequences owned by a column (identity or serial).
    FOR r IN SELECT DISTINCT s.relname AS name
             FROM pg_class s JOIN pg_depend d ON d.objid = s.oid AND d.deptype IN ('a', 'i')
                             JOIN pg_class t ON t.oid = d.refobjid
             WHERE s.relkind = 'S' AND s.relnamespace = current_schema()::regnamespace
               AND t.relname LIKE 'morsor\_%' AND s.relname NOT LIKE 'morsor\_%' LOOP
        EXECUTE format('ALTER SEQUENCE %I RENAME TO %I', r.name, 'morsor_' || r.name);
    END LOOP;
END $$;
