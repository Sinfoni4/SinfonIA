-- A4-2: exporting becomes a permission of its own. The custom roles already saved receive it where
-- they read today, so nobody who works with one loses anything without knowing. No table changes.
--
-- * Registers, calls and the list of the archive: as far as the role reads them.
-- * Waste, winery, excise: their files are always of the whole company, and who read them could
--   download them whatever the reach of the reading. Not for the roles built on «Collaboratore»:
--   collaborators no longer export them (choice 3 of docs/consolidamento/A4_PIANO.md).
-- * HACCP: only who reads all of it could download it.
-- Only adds entries, each at most once: running it again changes nothing.
UPDATE "org_role" AS r
SET "permissions" = r."permissions" || added.entries
FROM (
  SELECT role.id, array_agg(grants.entry ORDER BY grants.entry) AS entries
  FROM "org_role" AS role
  CROSS JOIN LATERAL unnest(role."permissions") AS has(entry)
  CROSS JOIN LATERAL (
    SELECT split_part(has.entry, '.', 1) AS area, split_part(has.entry, ':', 2) AS reach
  ) AS part
  CROSS JOIN LATERAL (
    SELECT CASE
      WHEN part.area IN (
        'risk_assessment', 'field_book', 'cap_file', 'farm_fuel', 'organic_certification',
        'training_safety', 'trade_licenses', 'grants', 'document'
      ) THEN part.area || '.export:' || part.reach
      WHEN part.area IN ('waste_records', 'winery', 'excise_refund')
        AND role."base_role" <> 'MEMBER' THEN part.area || '.export:tenant'
      WHEN part.area = 'food_safety'
        AND role."base_role" <> 'MEMBER' AND part.reach = 'tenant' THEN 'food_safety.export:tenant'
    END AS entry
  ) AS grants
  WHERE has.entry ~ '^[a-z_]+\.read:(own|tenant)$'
    AND grants.entry IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM unnest(role."permissions") AS old(entry)
      WHERE split_part(old.entry, ':', 1) = split_part(grants.entry, ':', 1)
    )
  GROUP BY role.id
) AS added
WHERE r.id = added.id;
