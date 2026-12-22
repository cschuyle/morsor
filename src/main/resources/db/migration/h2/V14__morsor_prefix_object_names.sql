-- H2 (tests): prefix the named constraints and indexes with morsor_ (V13 renamed the tables).
-- Primary keys and identity sequences have generated names in H2 and are left as they are.
ALTER TABLE morsor_api_tokens RENAME CONSTRAINT fk_api_tokens_user TO morsor_fk_api_tokens_user;
ALTER TABLE morsor_api_tokens RENAME CONSTRAINT uq_api_tokens_token_hash TO morsor_uq_api_tokens_token_hash;
ALTER TABLE morsor_saved_queries RENAME CONSTRAINT fk_saved_queries_user TO morsor_fk_saved_queries_user;
ALTER TABLE morsor_dynamic_trove_items RENAME CONSTRAINT fk_dynamic_trove_items_trove TO morsor_fk_dynamic_trove_items_trove;
ALTER TABLE morsor_trove_group_members RENAME CONSTRAINT fk_trove_group_members_group TO morsor_fk_trove_group_members_group;
ALTER INDEX uq_users_username RENAME TO morsor_uq_users_username;
ALTER INDEX idx_api_tokens_token_hash RENAME TO morsor_idx_api_tokens_token_hash;
ALTER INDEX idx_api_tokens_user_id RENAME TO morsor_idx_api_tokens_user_id;
ALTER INDEX idx_saved_queries_user_created RENAME TO morsor_idx_saved_queries_user_created;
