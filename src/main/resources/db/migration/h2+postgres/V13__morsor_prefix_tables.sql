-- Prefix every table with morsor_, so the database can be shared with other apps (as the sibling
-- apps do). Constraint, index and sequence names differ between engines: V14, under db/migration/{vendor}.
ALTER TABLE users RENAME TO morsor_users;
ALTER TABLE api_tokens RENAME TO morsor_api_tokens;
ALTER TABLE saved_queries RENAME TO morsor_saved_queries;
ALTER TABLE trove_staleness RENAME TO morsor_trove_staleness;
ALTER TABLE dynamic_troves RENAME TO morsor_dynamic_troves;
ALTER TABLE dynamic_trove_items RENAME TO morsor_dynamic_trove_items;
ALTER TABLE trove_groups RENAME TO morsor_trove_groups;
ALTER TABLE trove_group_members RENAME TO morsor_trove_group_members;
ALTER TABLE trove_dir_links RENAME TO morsor_trove_dir_links;
