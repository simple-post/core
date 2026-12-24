BEGIN;
ALTER TABLE "user_subscription"
  ADD COLUMN "billingInterval" TEXT CHECK ("billingInterval" IN ('monthly', 'yearly')),
  ADD COLUMN "billingCurrency" TEXT;
ALTER TABLE "complimentary_access"
  DROP CONSTRAINT "complimentary_access_planKey_check",
  ADD CONSTRAINT "complimentary_access_planKey_check" CHECK ("planKey" IN ('basic', 'advanced', 'pro', 'starter', 'creator', 'studio', 'agency'));
ALTER TABLE "complimentary_access_invite"
  DROP CONSTRAINT "complimentary_access_invite_planKey_check",
  ADD CONSTRAINT "complimentary_access_invite_planKey_check" CHECK ("planKey" IN ('basic', 'advanced', 'pro', 'starter', 'creator', 'studio', 'agency'));
COMMIT;
