-- Who last edited a dynamic trove item's title, and when. NULL on items never edited.
ALTER TABLE dynamic_trove_items ADD COLUMN edited_date TIMESTAMP;
ALTER TABLE dynamic_trove_items ADD COLUMN edited_user VARCHAR(255);
