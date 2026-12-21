-- Preserve work and invalidate stale editors when folding In progress into Draft.
UPDATE "TeamPost" p SET "stateId" = draft.id, revision = revision + 1
FROM "TeamState" old, "TeamState" draft
WHERE p."stateId" = old.id AND old.kind = 'progress'
  AND draft."workspaceId" = p."workspaceId" AND draft.kind = 'draft';
-- Older workspaces with only one editable state can reuse it as Draft.
UPDATE "TeamState" old SET kind = 'draft', name = 'Draft', position = 0
WHERE old.kind = 'progress' AND NOT EXISTS (
  SELECT 1 FROM "TeamState" draft WHERE draft."workspaceId" = old."workspaceId" AND draft.kind = 'draft'
);
DELETE FROM "TeamState" WHERE kind = 'progress';
