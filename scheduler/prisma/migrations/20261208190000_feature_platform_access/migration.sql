ALTER TABLE "user_feature"
ADD COLUMN "restrictPlatforms" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "platforms" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
