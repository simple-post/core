import { googleBusiness, googleBusinessRequestSchema, GoogleBusinessError } from "@simple-post/sdk/googlebusiness";
import { Router } from "express";

const router = Router();

// Operator-owned and private only. No access through a shared publisher project,
// no credentials in request bodies, and no caller-selected destination.
router.post("/", async (req, res): Promise<void> => {
  res.setHeader("Cache-Control", "private, no-store");
  const {
    GOOGLE_BUSINESS_OPERATOR_API,
    GOOGLE_BUSINESS_ACCOUNT_ID,
    GOOGLE_BUSINESS_LOCATION_ID,
    GOOGLE_BUSINESS_ACCESS_TOKEN,
  } = process.env;
  if (
    GOOGLE_BUSINESS_OPERATOR_API !== "true" ||
    !GOOGLE_BUSINESS_ACCESS_TOKEN ||
    !GOOGLE_BUSINESS_ACCOUNT_ID ||
    !GOOGLE_BUSINESS_LOCATION_ID
  ) {
    res.status(403).json({ error: "Google Business Profile is disabled on this server." });
    return;
  }
  const input = googleBusinessRequestSchema.safeParse(req.body);
  if (!input.success || !("locationId" in input.data)) {
    res.status(400).json({ error: "Check the location, action, fields and explicit approval." });
    return;
  }
  if (input.data.accountId !== GOOGLE_BUSINESS_ACCOUNT_ID || input.data.locationId !== GOOGLE_BUSINESS_LOCATION_ID) {
    res.status(403).json({ error: "This server cannot access that Google location." });
    return;
  }
  try {
    res.json(await googleBusiness(GOOGLE_BUSINESS_ACCESS_TOKEN, input.data));
  } catch (error) {
    if (error instanceof GoogleBusinessError) {
      res.status(error.status).json({ error: error.message, uncertain: error.uncertain });
      return;
    }
    res.status(502).json({ error: "Unable to confirm this Google operation. Check the listing before retrying." });
  }
});
export default router;
