import AccountAddCommand from "../../src/commands/account/add.js";
import { fetchSchedulerApi, getSchedulerContext } from "../../src/lib/scheduler/client.js";
import { openExternalUrl } from "../../src/lib/ux/browser.js";

jest.mock("../../src/lib/scheduler/client.js", () => ({
  fetchSchedulerApi: jest.fn(),
  getSchedulerContext: jest.fn(),
}));
jest.mock("../../src/lib/ux/browser.js", () => ({ openExternalUrl: jest.fn() }));

it("opens only the signed Discord link for the connected scheduler and never passes bot credentials", async () => {
  const context = { schedulerUrl: "https://app.example.org", token: "only-for-api" };
  const url = context.schedulerUrl + "/accounts?platform=discord&handoffToken=1700000000000." + "a".repeat(43);
  jest.mocked(getSchedulerContext).mockResolvedValue(context);
  jest.mocked(fetchSchedulerApi).mockResolvedValue({ url });
  const log = jest.spyOn(AccountAddCommand.prototype, "log").mockImplementation(() => {});
  const previousExitCode = process.exitCode;
  try {
    await AccountAddCommand.run(["discord", "--hosted", "--no-browser"]);
    expect(fetchSchedulerApi).toHaveBeenCalledWith(context, "/api/connect/discord?intent=link", { redirect: "error" });
    expect(log).toHaveBeenCalledWith(url);
    expect(JSON.stringify(log.mock.calls)).not.toContain(context.token);
    expect(openExternalUrl).not.toHaveBeenCalled();
    jest.mocked(fetchSchedulerApi).mockResolvedValue({ url: url.replace("app.example.org", "other.example.org") });
    await expect(AccountAddCommand.run(["discord", "--hosted"])).rejects.toThrow("valid Discord connection link");
    expect(openExternalUrl).not.toHaveBeenCalled();
  } finally {
    // oclif sets a failing exit code even for a caught command rejection.
    process.exitCode = previousExitCode;
    log.mockRestore();
  }
});
