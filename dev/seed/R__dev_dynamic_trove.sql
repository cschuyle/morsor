-- Development database only (see R__dev_user.sql): a dynamic trove to try adding, editing and
-- deleting items with. Some titles also appear in the DVDs fixture, so a search across both troves
-- gives mixed results. Only missing rows are inserted: edits made in the app are kept, unless this
-- file changes and Flyway runs it again.
INSERT INTO morsor_dynamic_troves (id, name)
SELECT 'watch-list', 'Watch List'
WHERE NOT EXISTS (SELECT 1 FROM morsor_dynamic_troves WHERE id = 'watch-list');

INSERT INTO morsor_dynamic_trove_items (trove_id, title)
SELECT 'watch-list', v.title
FROM (VALUES
    ('Fight Club'),
    ('Animatrix'),
    ('The Fountain (2006)'),
    ('Spirited Away'),
    ('Seven Samurai'),
    ('Paris, Texas')
) AS v (title)
WHERE NOT EXISTS (
    SELECT 1 FROM morsor_dynamic_trove_items i WHERE i.trove_id = 'watch-list' AND i.title = v.title
);
