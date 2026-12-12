import { Args, Command, Flags } from "@oclif/core";
import {
  googleBusiness,
  googleBusinessHandoffSchema,
  googleBusinessRequestSchema,
  googleBusinessUpdateSchema,
} from "@simple-post/sdk/googlebusiness";

import { getSchedulerContext, fetchSchedulerApi } from "../lib/scheduler/client.js";
import { PromptSession } from "../lib/ux/prompt.js";

export default class GoogleBusinessCommand extends Command {
  public static override description =
    "Prepare a Google Business Profile browser action or use your own approved Google project locally.";
  public static override examples = [
    "simplepost googlebusiness publish --text 'Open this Saturday'",
    "simplepost googlebusiness reviews",
    "simplepost googlebusiness performance --local --account-id 123 --location-id 456 --start 2026-03-01 --end 2026-03-07",
  ];
  public static override args = {
    action: Args.string({
      required: true,
      options: ["accounts", "locations", "publish", "posts", "performance", "reviews", "reply"],
    }),
  };
  public static override enableJsonFlag = true;
  public static override flags = {
    local: Flags.boolean({ description: "Use your own OAuth access token locally. Never shared with SimplePost." }),
    "account-id": Flags.string({ description: "Google account ID for direct local access." }),
    "parent-account-id": Flags.string({ description: "Parent Google group or organization ID for discovery." }),
    "location-id": Flags.string({ description: "Google location ID for direct local access." }),
    cursor: Flags.string({ description: "Next page token returned by Google." }),
    text: Flags.string({ description: "Public update or owner reply." }),
    photo: Flags.string({ description: "Durable public HTTPS photo URL." }),
    language: Flags.string({ description: "Language code for the public post, e.g. en." }),
    button: Flags.string({
      description: "Call to action.",
      options: ["CALL", "BOOK", "ORDER", "SHOP", "LEARN_MORE", "SIGN_UP"],
    }),
    link: Flags.string({ description: "Public HTTPS button target, except for CALL." }),
    at: Flags.string({ description: "Schedule on Google at a future ISO 8601 timestamp with timezone." }),
    start: Flags.string({ description: "First day of location metrics (YYYY-MM-DD)." }),
    end: Flags.string({ description: "Last day of location metrics (YYYY-MM-DD, up to 31 days)." }),
    "review-id": Flags.string({ description: "Google review ID for a local reply." }),
    "review-time": Flags.string({ description: "Exact updatedAt timestamp of the selected review." }),
    "reply-time": Flags.string({ description: "Exact updatedAt timestamp of the existing reply to replace." }),
    confirm: Flags.boolean({ description: "Confirm the exact location and public text for a direct local write." }),
  };
  public async run() {
    const {
      flags,
      args: { action },
    } = await this.parse(GoogleBusinessCommand);
    const prompt = new PromptSession();
    const hasDraft = flags.photo || flags.language || flags.at || flags.button || flags.link;
    if (action !== "publish" && (hasDraft || (flags.text && action !== "reply")))
      throw new Error("Specify post fields only for publish.");
    if (flags.link && !flags.button) throw new Error("Choose a button for the link.");
    const draft =
      action === "publish" && (flags.text || hasDraft)
        ? googleBusinessUpdateSchema.safeParse({
            summary: flags.text,
            photoUrl: flags.photo,
            languageCode: flags.language,
            scheduledTime: flags.at,
            callToAction: flags.button
              ? { actionType: flags.button, ...(flags.link && { url: flags.link }) }
              : undefined,
          })
        : undefined;
    if (draft && !draft.success) throw new Error("Check the post text, public HTTPS links, button and scheduled time.");
    if (!flags.local) {
      if (
        flags.confirm ||
        flags.cursor ||
        flags.start ||
        flags.end ||
        flags["account-id"] ||
        flags["location-id"] ||
        flags["parent-account-id"] ||
        flags["review-time"] ||
        flags["reply-time"] ||
        flags["review-id"]
      )
        throw new Error("Choose the Google location, review and dates in the browser. Direct flags require --local.");
      const input = googleBusinessHandoffSchema.safeParse({ action, update: draft?.data });
      if (!input.success)
        throw new Error("Choose publish, posts, performance or reviews. Reply from the reviews page.");
      const context = await getSchedulerContext(this.config.configDir, prompt);
      const result = await fetchSchedulerApi<{ url: string; expiresAt: string; requiresUserAction: true }>(
        context,
        "/api/v1/googlebusiness",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input.data),
        },
      );
      if (!this.jsonEnabled())
        this.log("Sign in and approve your action in the browser. No Google change has been made.\n" + result.url);
      return result;
    }
    const accountId = flags["account-id"],
      locationId = flags["location-id"];
    const data = googleBusinessRequestSchema.safeParse({
      action,
      ...(action === "accounts" ? { parentAccountId: flags["parent-account-id"] } : { accountId }),
      ...(!["locations", "accounts"].includes(action) && { locationId }),
      ...(flags.cursor && { cursor: flags.cursor }),
      ...(action === "performance" && { start: flags.start, end: flags.end }),
      ...(action === "publish" && { update: draft?.data }),
      ...(action === "reply" && {
        text: flags.text,
        reviewId: flags["review-id"],
        expectedReviewTime: flags["review-time"],
        expectedReplyTime: flags["reply-time"],
      }),
      ...(["publish", "reply"].includes(action) && { confirmed: flags.confirm }),
    });
    if (!data.success)
      throw new Error("Check the required location, fields and timestamps. Local writes require --confirm.");
    const accessToken =
      process.env.GOOGLE_BUSINESS_ACCESS_TOKEN?.trim() ||
      (prompt.interactive ? await prompt.secret("Access token from your own approved Google project") : "");
    if (!accessToken) throw new Error("Provide GOOGLE_BUSINESS_ACCESS_TOKEN from your own approved Google project.");
    const result = await googleBusiness(accessToken, data.data);
    if (!this.jsonEnabled()) this.log(JSON.stringify(result, null, 2));
    return result;
  }
}
