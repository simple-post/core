import { Command, Flags } from "@oclif/core";
import { inboxApi } from "../../lib/scheduler/inbox.js";
export default class InboxMonitor extends Command {
  // Only some accounts have this, and the server answers "not found" for the rest.
  static override hidden = true;
  static override description = "List monitors and matching posts, search once, or manage a saved search.";
  static override enableJsonFlag = true;
  static override flags = {
    action: Flags.string({
      options: ["list", "search", "save", "pause", "resume", "delete", "seen", "dismiss", "reply"],
      default: "list",
    }),
    accountId: Flags.string(),
    query: Flags.string(),
    name: Flags.string(),
    id: Flags.string(),
    intervalMinutes: Flags.integer(),
    body: Flags.string(),
    top: Flags.boolean(),
    paid: Flags.boolean({ description: "Allow a paid X search." }),
  };
  async run() {
    const { flags } = await this.parse(InboxMonitor);
    const result = await inboxApi<Record<string, unknown>>(
      this.config.configDir,
      "monitors",
      flags.action === "list" ? "GET" : "POST",
      flags.action === "list" ? undefined : flags,
    );
    if (!this.jsonEnabled()) this.log(JSON.stringify(result, null, 2));
    return result;
  }
}
