-- Rollback of 20270331100000_auth_challenge_origin. Codes and sessions stay as they are.
DROP INDEX "auth_challenge_origin_hash_idx";
ALTER TABLE "auth_challenge" DROP COLUMN "origin_hash";
