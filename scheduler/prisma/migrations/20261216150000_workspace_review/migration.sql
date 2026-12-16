ALTER TABLE "TeamInvite" ADD COLUMN "inviterEmail" TEXT;
ALTER TABLE "TeamPost" ALTER COLUMN "plannedAt" DROP NOT NULL;

-- Keep work in progress when retiring custom workflow columns.
UPDATE "TeamPost" p SET "stateId" = progress.id, revision = revision + 1
FROM "TeamState" old, "TeamState" progress
WHERE p."stateId" = old.id AND old.kind = 'custom'
  AND progress."workspaceId" = p."workspaceId" AND progress.kind = 'progress';
DELETE FROM "TeamState" WHERE kind = 'custom';
UPDATE "TeamState" SET name = repeat('~', 81) || id;
UPDATE "TeamState" s SET name = defaults.name, position = defaults.position
FROM (VALUES ('draft','Draft',0), ('progress','In progress',10),
             ('review','In review',1000), ('approved','Approved',1001)) AS defaults(kind,name,position)
WHERE s.kind = defaults.kind;
