import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { getAccountById, getAccounts, getAccountsByIds, loadAccounts } from "../src/config/accounts.js";

it("hides configured YouTube accounts and rejects mixed selections before publishing", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "simplepost-accounts-"));
  const previous = process.env.SIMPLE_POST_ACCOUNTS_FILE;
  try {
    const file = path.join(directory, "accounts.json");
    await writeFile(
      file,
      JSON.stringify({
        accounts: [
          { id: "channel", platform: "YouTube", credentials: {} },
          { id: "other", platform: "threads", credentials: {} },
        ],
      })
    );
    process.env.SIMPLE_POST_ACCOUNTS_FILE = file;
    await loadAccounts();
    expect(getAccounts().map((account) => account.id)).toEqual(["other"]);
    const unsupported = expect.objectContaining({ code: "YOUTUBE_NOT_SUPPORTED", statusCode: 403 });
    expect(() => getAccountById("channel")).toThrow(unsupported);
    expect(() => getAccountsByIds(["other", "channel"])).toThrow(unsupported);
  } finally {
    if (previous === undefined) delete process.env.SIMPLE_POST_ACCOUNTS_FILE;
    else process.env.SIMPLE_POST_ACCOUNTS_FILE = previous;
    await rm(directory, { recursive: true, force: true });
  }
});
