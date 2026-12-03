-- Rollback of 20261213100000_field_book_proposal_4e2: drops the proposals of the AI (and with them
-- what they recorded) and forgets the migration.
DROP TABLE IF EXISTS "field_book_proposal";
DROP FUNCTION IF EXISTS field_book_proposal_deny_update();
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261213100000_field_book_proposal_4e2';
