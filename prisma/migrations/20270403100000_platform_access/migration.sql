-- A3-4 (docs/consolidamento/A3_PIANO.md): who works on the platform reads the data of a company
-- only when one of its administrators accepts, for the parts and the hours agreed. One row for
-- each request, and one for each reading. Additions only.
-- Rollback: prisma/rollback/20270403100000_platform_access.down.sql
-- The request, the answer of the company and the end.
CREATE TYPE "PlatformAccessStatus" AS ENUM
  ('PENDING', 'ACTIVE', 'REFUSED', 'WITHDRAWN', 'EXPIRED', 'CLOSED');

CREATE TABLE "platform_access" (
  "id"              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id"          UUID NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "requested_by"    UUID NOT NULL REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "reason"          TEXT NOT NULL,
  "requested_parts" TEXT[] NOT NULL,
  "requested_hours" INTEGER NOT NULL,
  "status"          "PlatformAccessStatus" NOT NULL DEFAULT 'PENDING',
  "answer_by"       TIMESTAMPTZ(6) NOT NULL,
  "decided_by"      UUID REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "decided_at"      TIMESTAMPTZ(6),
  "granted_parts"   TEXT[] NOT NULL DEFAULT '{}',
  "valid_until"     TIMESTAMPTZ(6),
  "closed_by"       UUID REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "closed_at"       TIMESTAMPTZ(6),
  "created_at"      TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "platform_access_hours" CHECK ("requested_hours" BETWEEN 1 AND 24),
  CONSTRAINT "platform_access_parts" CHECK (cardinality("requested_parts") > 0),
  -- The company may reduce, never widen.
  CONSTRAINT "platform_access_reduced" CHECK ("granted_parts" <@ "requested_parts"),
  -- Nobody accepts their own request.
  CONSTRAINT "platform_access_consent" CHECK ("decided_by" IS DISTINCT FROM "requested_by"),
  -- Active only with an answer, at least one part and an end within the hours asked.
  CONSTRAINT "platform_access_active" CHECK ("status" <> 'ACTIVE' OR COALESCE(
    cardinality("granted_parts") > 0
    AND "valid_until" > "decided_at"
    AND "valid_until" <= "decided_at" + make_interval(hours => "requested_hours"), false))
);
CREATE INDEX "platform_access_org_id_status_idx" ON "platform_access" ("org_id", "status");
CREATE INDEX "platform_access_requested_by_idx" ON "platform_access" ("requested_by");
-- One request waiting for each person and company.
CREATE UNIQUE INDEX "platform_access_one_pending"
  ON "platform_access" ("org_id", "requested_by") WHERE "status" = 'PENDING';

-- What was read: one row for each reading, never the data read.
-- Without foreign keys, like platform_audit_log: it outlives what it names.
CREATE TABLE "platform_access_view" (
  "id"         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "access_id"  UUID NOT NULL,
  "org_id"     UUID NOT NULL,
  "user_id"    UUID NOT NULL,
  "part"       TEXT NOT NULL,
  "action"     TEXT NOT NULL,
  "object_id"  UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);
CREATE INDEX "platform_access_view_access_id_created_at_idx" ON "platform_access_view" ("access_id", "created_at");
CREATE INDEX "platform_access_view_org_id_created_at_idx" ON "platform_access_view" ("org_id", "created_at");

CREATE FUNCTION platform_access_view_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'platform_access_view: % is not allowed (immutable log)', TG_OP;
END $$;
CREATE TRIGGER "platform_access_view_immutable"
  BEFORE UPDATE OR DELETE ON "platform_access_view"
  FOR EACH ROW EXECUTE FUNCTION platform_access_view_immutable();
