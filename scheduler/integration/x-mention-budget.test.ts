import { reserveXMentionLookup } from "@/lib/accounts/x-mention-budget";
import { prisma } from "@/lib/prisma";

const owners = ["mention-budget-a", "mention-budget-b"];
const originalLimit = process.env.X_MENTION_LOOKUP_MONTHLY_LIMIT;

beforeEach(async () => {
  process.env.X_MENTION_LOOKUP_MONTHLY_LIMIT = "6";
  await prisma.user.deleteMany({ where: { id: { in: owners } } });
  await prisma.user.createMany({ data: owners.map((id) => ({ id, name: id, email: `${id}@example.com` })) });
});

afterAll(async () => {
  if (originalLimit === undefined) delete process.env.X_MENTION_LOOKUP_MONTHLY_LIMIT;
  else process.env.X_MENTION_LOOKUP_MONTHLY_LIMIT = originalLimit;
  await prisma.user.deleteMany({ where: { id: { in: owners } } });
  await prisma.$disconnect();
});

it("reserves against one owner's allowance atomically and leaves other owners independent", async () => {
  const [a, b] = owners;
  const searches = await Promise.allSettled(Array.from({ length: 4 }, () => reserveXMentionLookup(a, 5)));
  expect(searches.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  for (const result of searches) {
    if (result.status === "rejected") expect(result.reason).toMatchObject({ statusCode: 429 });
  }
  await reserveXMentionLookup(a, 1);
  await expect(reserveXMentionLookup(a, 1)).rejects.toMatchObject({ statusCode: 429 });
  await reserveXMentionLookup(b, 5);
  expect(await prisma.xMentionLookupBudget.findUniqueOrThrow({ where: { userId: a } })).toMatchObject({ units: 6 });
});

it("opens a new UTC month and enforces a lower limit on first use and after reconfiguration", async () => {
  const [a, b] = owners;
  await prisma.xMentionLookupBudget.create({ data: { userId: a, month: new Date("2000-01-01Z"), units: 800 } });
  await reserveXMentionLookup(a, 5);
  expect(await prisma.xMentionLookupBudget.findUniqueOrThrow({ where: { userId: a } })).toMatchObject({ units: 5 });
  process.env.X_MENTION_LOOKUP_MONTHLY_LIMIT = "0";
  for (const owner of [a, b]) await expect(reserveXMentionLookup(owner, 1)).rejects.toMatchObject({ statusCode: 429 });
  process.env.X_MENTION_LOOKUP_MONTHLY_LIMIT = "invalid";
  await expect(reserveXMentionLookup(b, 1)).rejects.toMatchObject({ statusCode: 503 });
});
