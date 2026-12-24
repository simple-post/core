import { prisma } from "@/lib/prisma";
import { validatePostForAccounts } from "@/lib/validation/sdk-validation";

import { connectAccount, createUser, removeUsers } from "./support/harness";

const bigBang = "outbound-bigbang";
const plain = "outbound-plain";

beforeAll(async () => {
  await removeUsers([bigBang, plain]);
  await createUser(bigBang, { features: ["BIGBANG"] });
  await createUser(plain);
  for (const userId of [bigBang, plain]) await connectAccount(userId, `${userId}-ig`, "instagram");
});
afterAll(async () => {
  await removeUsers([bigBang, plain]);
  await prisma.$disconnect();
});

// The scheduled dispatcher runs this validation again right before publishing.
const validate = (userId: string, options: Record<string, unknown>) =>
  validatePostForAccounts({
    userId,
    message: "Scheduled before the release",
    accountIds: [`${userId}-ig`],
    checkAccountReadiness: false,
    media: [
      { id: "m", type: "image", url: "https://media.example.invalid/a.jpg", filename: "a.jpg", size: 1000 },
    ] as never,
    accountOptions: { [`${userId}-ig`]: options } as never,
  });

const existing: [string, unknown][] = [
  ["collaborators", ["friend"]],
  ["userTags", [{ username: "friend", x: 0.5, y: 0.5 }]],
];

it.each(existing)("still publishes a scheduled Instagram post with %s for a BIGBANG user", async (key, value) => {
  await expect(validate(bigBang, { [key]: value })).resolves.toHaveProperty("summary");
  await expect(validate(plain, { [key]: value })).rejects.toMatchObject({ statusCode: 403 });
});

it("keeps the new tag format behind the outbound grant", async () => {
  const options = { instagramTags: [{ mediaIndex: 0, username: "friend", x: 0.5, y: 0.5 }] };
  await expect(validate(bigBang, options)).rejects.toMatchObject({ statusCode: 403 });
  await prisma.userFeature.create({ data: { userId: bigBang, feature: "OUTBOUND_MENTIONS_INSTAGRAM" } });
  await expect(validate(bigBang, options)).resolves.toHaveProperty("summary");
});
