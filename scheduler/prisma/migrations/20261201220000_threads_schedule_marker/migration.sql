CREATE TABLE "threads_schedule_marker" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "idempotencyKey" TEXT NOT NULL,
    "handle" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "scheduledFor" TIMESTAMP(3) NOT NULL,
    "threadsUrl" TEXT NOT NULL
);
CREATE UNIQUE INDEX "threads_schedule_marker_userId_idempotencyKey_key" ON "threads_schedule_marker"("userId", "idempotencyKey");
CREATE INDEX "threads_schedule_marker_userId_scheduledFor_idx" ON "threads_schedule_marker"("userId", "scheduledFor");
