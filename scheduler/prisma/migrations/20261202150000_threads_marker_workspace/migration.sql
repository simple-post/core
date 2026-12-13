ALTER TABLE "threads_schedule_marker" ADD COLUMN "workspaceId" TEXT REFERENCES "TeamWorkspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "threads_schedule_marker_workspaceId_scheduledFor_idx" ON "threads_schedule_marker"("workspaceId", "scheduledFor");
