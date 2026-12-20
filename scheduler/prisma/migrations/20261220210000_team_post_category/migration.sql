ALTER TABLE "TeamPost" ADD COLUMN "categoryId" TEXT;
CREATE INDEX "TeamPost_categoryId_idx" ON "TeamPost"("categoryId");
ALTER TABLE "TeamPost" ADD CONSTRAINT "TeamPost_categoryId_fkey"
    FOREIGN KEY ("categoryId") REFERENCES "post_category"("id") ON DELETE SET NULL ON UPDATE CASCADE;
