CREATE TABLE "x_mention_lookup_budget" (
    "userId" TEXT PRIMARY KEY REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "month" DATE NOT NULL,
    "units" INTEGER NOT NULL CHECK ("units" >= 0)
);
