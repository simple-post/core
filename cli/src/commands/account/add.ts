import { Args, Command, Flags } from "@oclif/core";

import { assertCliPlatformSupported } from "../../lib/account/platforms.js";
import {
  getAccountPlatformOptions,
  getAccountPlatformValues,
  type AccountPlatform,
} from "../../lib/account/platforms.js";
import { getAuthProvider } from "../../lib/auth/registry.js";
import { getCliPaths, loadCliConfig, saveCliConfig } from "../../lib/config.js";
import { DEFAULT_CALLBACK_PORT } from "../../lib/constants.js";
import { fetchSchedulerApi, getSchedulerContext } from "../../lib/scheduler/client.js";
import { createSecretStore } from "../../lib/secrets.js";
import { configureStorage } from "../../lib/setup-storage.js";
import { openExternalUrl } from "../../lib/ux/browser.js";
import { PromptSession } from "../../lib/ux/prompt.js";

async function choosePlatform(prompt: PromptSession): Promise<AccountPlatform> {
  return prompt.select("Which platform do you want to connect?", getAccountPlatformOptions(), "x");
}

export default class AccountAddCommand extends Command {
  public static override args = {
    platform: Args.string({
      description: "Platform to connect",
      options: getAccountPlatformValues(),
      required: false,
    }),
  };

  public static override description = "Connect a new account.";

  public static override flags = {
    hosted: Flags.boolean({ description: "Install the scheduler's Discord bot and select channels in a browser" }),
    alias: Flags.string({
      description: "Alias to store for the connected account",
    }),
    "bot-token": Flags.string({
      description: "Telegram or Discord bot token (prefer interactive entry)",
    }),
    "callback-url": Flags.string({
      description: "Provide the final browser callback URL directly instead of waiting for the listener",
    }),
    "callback-port": Flags.integer({
      description: `Loopback callback port when no platform redirect URI override is set (default: ${DEFAULT_CALLBACK_PORT})`,
      env: "SIMPLE_POST_CALLBACK_PORT",
      min: 1,
      max: 65_535,
    }),
    "peertube-channel": Flags.string({ description: "PeerTube channel handle without @server" }),
    "channel-id": Flags.string({ description: "Discord or Slack channel ID" }),
    "team-id": Flags.string({ description: "Slack workspace ID" }),
    "private-channel": Flags.boolean({ description: "Require a private Slack channel" }),
    "chat-id": Flags.string({
      description: "Telegram chat ID (for non-interactive Telegram connect)",
    }),
    "no-browser": Flags.boolean({
      default: false,
      description: "Do not try to open the browser automatically",
    }),
    "redirect-uri": Flags.string({
      description: "Loopback redirect URI to use for the OAuth callback",
    }),
    "instance-url": Flags.string({ description: "Discourse, Forem, Matrix or Mastodon instance URL" }),
    username: Flags.string({ description: "Discourse or Lemmy username" }),
    fid: Flags.string({ description: "Farcaster account ID" }),
    relays: Flags.string({ description: "One to three comma-separated public wss:// Nostr relay URLs" }),
    "room-id": Flags.string({ description: "Matrix room ID" }),
    community: Flags.string({ description: "Lemmy community, e.g. news@example.org" }),
    "category-id": Flags.integer({ min: 1, description: "Discourse category ID" }),
    "api-key": Flags.string({
      description: "Discourse or Forem API key, or Lemmy session token (prefer interactive entry)",
    }),
  };

  public async run(): Promise<void> {
    const { args, flags } = await this.parse(AccountAddCommand);
    const prompt = new PromptSession();
    const platform =
      (args.platform as AccountPlatform | undefined) ?? (prompt.interactive ? await choosePlatform(prompt) : undefined);

    if (!platform) {
      throw new Error('Platform is required in non-interactive mode. Run "simplepost account add <platform>".');
    }

    assertCliPlatformSupported(platform);
    if (flags.hosted) {
      if (platform !== "discord" || flags.alias || flags["bot-token"] || flags["channel-id"])
        throw new Error("Use simplepost account add discord --hosted without local account flags.");
      const context = await getSchedulerContext(this.config.configDir, prompt);
      const handoff = await fetchSchedulerApi<{ url: string }>(context, "/api/connect/discord?intent=link", {
        redirect: "error",
      });
      const url = new URL(handoff.url);
      if (
        url.origin !== new URL(context.schedulerUrl).origin ||
        url.username ||
        url.password ||
        url.pathname !== "/accounts" ||
        !/^https?:$/u.test(url.protocol) ||
        url.searchParams.get("platform") !== "discord" ||
        !/^\d{13}\.[\w-]{43}$/u.test(url.searchParams.get("handoffToken") ?? "")
      )
        throw new Error("The scheduler did not provide a valid Discord connection link.");
      this.log("Choose your Discord server and channels in the connected SimplePost account.");
      this.log(url.href);
      if (!flags["no-browser"] && process.platform !== "win32") await openExternalUrl(url.href).catch(() => {});
      this.log("After connecting, use simplepost account to find your hosted channel IDs.");
      return;
    }
    const paths = getCliPaths(this.config.configDir);
    let config = await loadCliConfig(paths);

    // Non-interactively this succeeds when SIMPLE_POST_CONFIG_PASSWORD is set.
    if (!config.storage) {
      const setupResult = await configureStorage({
        cliConfig: config,
        paths,
        prompt,
      });
      config = setupResult.config;
      await saveCliConfig(paths, config);
      this.log(setupResult.summary);
    }

    const provider = getAuthProvider(platform);
    const loginFlags = {
      alias: flags.alias,
      botToken: flags["bot-token"],
      callbackPort: flags["callback-port"],
      callbackUrl: flags["callback-url"],
      channelName: flags["peertube-channel"],
      channelId: flags["channel-id"],
      teamId: flags["team-id"],
      privateChannel: flags["private-channel"],
      chatId: flags["chat-id"],
      noBrowser: flags["no-browser"],
      redirectUri: flags["redirect-uri"],
      instanceUrl: flags["instance-url"],
      username: flags.username,
      fid: flags.fid,
      roomId: flags["room-id"],
      relays: flags.relays,
      community: flags.community,
      categoryId: flags["category-id"],
      apiKey: flags["api-key"],
    };
    const nextConfig = await provider.login(loginFlags, {
      config,
      paths,
      prompt,
      secretStore: createSecretStore(paths, config.storage!, prompt),
    });

    await saveCliConfig(paths, nextConfig);
  }
}
