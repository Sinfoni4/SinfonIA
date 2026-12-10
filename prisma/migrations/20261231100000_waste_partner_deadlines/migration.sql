-- Fase 7B-2 follow-up: transporters, plants and other partners saved before the 7B-2 have no
-- deadline in the calendar, because it is written only when a partner is added or changed.
-- Same rule as syncPartnerDeadline (src/core/waste/waste-deadlines.ts): the first expiry among
-- Albo, authorization and agreement, for partners not archived. Partners that already have their
-- deadline are left alone, so the migration can run again without doubles.
INSERT INTO "compliance_deadline"
  ("tenant_id", "created_by", "category", "title", "due_date", "notes", "certainty", "waste_partner_id")
SELECT
  p."org_id",
  p."created_by",
  'RIFIUTI',
  left('Scadenza ' || f.label || ': ' || p."name", 200),
  f.day,
  'Dopo questa data il soggetto non può più ricevere o trasportare i rifiuti: chiedi il rinnovo e aggiorna i dati.',
  'CONFIRMED',
  p."id"
FROM "waste_partner" p
CROSS JOIN LATERAL (
  SELECT d.label, d.day
  FROM (VALUES
    (1, 'iscrizione all’Albo', p."albo_expires_on"),
    (2, 'autorizzazione', p."authorization_expires_on"),
    (3, 'convenzione', p."agreement_expires_on")
  ) AS d(ord, label, day)
  WHERE d.day IS NOT NULL
  ORDER BY d.day, d.ord
  LIMIT 1
) f
WHERE p."archived_at" IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM "compliance_deadline" c WHERE c."waste_partner_id" = p."id"
  );
