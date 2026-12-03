-- Rollback of 20261215100000_pac_rules_5b: drops the rules of the CAP (with their versions and
-- history) and the invented companies they are tried on, and forgets the migration.
DROP TABLE IF EXISTS "pac_rule_event";
DROP TABLE IF EXISTS "pac_rule_version";
DROP TABLE IF EXISTS "pac_rule";
DROP TABLE IF EXISTS "pac_rule_case";
DROP FUNCTION IF EXISTS pac_rule_event_deny_update();
DROP FUNCTION IF EXISTS pac_rule_version_guard();
DROP TYPE IF EXISTS "PacRuleCertainty";
DROP TYPE IF EXISTS "PacRuleState";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261215100000_pac_rules_5b';
