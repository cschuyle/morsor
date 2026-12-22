-- Development database only (./run-dev.sh adds this folder to Flyway's locations): a user to sign
-- in with, dev / dev. Flyway runs it after the schema migrations, and again if this file changes.
INSERT INTO morsor_users (username, password_hash, enabled)
SELECT 'dev', '$2a$10$9d/Y10VjHYx8SqAuEGEKdeM3nA7/RDxtM2YMTKAoPqkcZ52dzgEz6', TRUE
WHERE NOT EXISTS (SELECT 1 FROM morsor_users WHERE username = 'dev');
