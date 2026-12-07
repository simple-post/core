-- Members can turn review emails off per workspace.
ALTER TABLE "TeamMember" ADD COLUMN "reviewEmails" BOOLEAN NOT NULL DEFAULT true;

-- Events recorded before review emails existed must never be emailed.
ALTER TABLE "TeamEvent" ADD COLUMN "notifiedAt" TIMESTAMP(3);
UPDATE "TeamEvent" SET "notifiedAt" = "createdAt";
