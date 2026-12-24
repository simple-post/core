import { createHash } from "node:crypto";

import { pricingEnabled } from "@/lib/billing/plans";
import { pilot } from "@/lib/partner/protocol";

// Media has an additional QA identity. This does not grant partner access,
// replace the individual MEDIA grant, or change the OAuth scopes.
const mediaOnlyDigest = "eb1f6f5a59bb68d55afcaef0d2507859ea076e18ec3fc9d6d3a4bd2de203cf0d";

export function mediaPilot(user?: { email: string; emailVerified: boolean } | null) {
  return (
    (pricingEnabled() && !!user?.emailVerified) ||
    pilot(user) ||
    (!!user?.emailVerified &&
      createHash("sha256").update(user.email.trim().toLowerCase()).digest("hex") === mediaOnlyDigest)
  );
}
