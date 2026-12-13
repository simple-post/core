import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { linkPreviewPost, receivePreview, receipt } from "@/lib/preview/receipts";
import { prisma } from "@/lib/prisma";

const userId = "preview-" + randomUUID();
const other = "preview-" + randomUUID();
const id = randomUUID();
afterAll(async () => {
  await prisma.user.deleteMany({ where: { id: { in: [userId, other] } } });
  await prisma.$disconnect();
});
it("binds a receipt once and counts real publication once across retries", async () => {
  for (const key of [userId, other])
    await prisma.user.create({ data: { id: key, name: "Preview", email: key + "@example.org", acquisition: "{}" } });
  const event = receipt.parse({ id, source: "post-preview", origin: "user", platform: "x", step: "saved" });
  await receivePreview(event, null);
  await receivePreview({ ...event, step: "retrieved" }, userId);
  await receivePreview({ ...event, step: "applied" }, other);
  const post = await prisma.post.create({ data: { userId, message: "Review", status: "draft" } });
  await linkPreviewPost(id, userId, post.id);
  expect(await prisma.previewPost.count({ where: { postId: post.id } })).toBe(0);
  await Promise.all(
    ["applied", "connecting", "returned", "applied"].map((step) =>
      receivePreview(receipt.parse({ ...event, step }), userId),
    ),
  );
  await linkPreviewPost(id, userId, post.id);
  await linkPreviewPost(id, userId, post.id);
  const receipts = await prisma.$queryRawUnsafe(readFileSync("prisma/preview-receipts.sql", "utf8"));
  expect(receipts).toEqual([
    expect.objectContaining({
      received: BigInt(1),
      local_saves: BigInt(1),
      retrieved: BigInt(1),
      applied: BigInt(1),
      setup_returned: BigInt(1),
      setup_without_return: BigInt(0),
    }),
  ]);
  const query = readFileSync("prisma/preview-cohorts.sql", "utf8");
  const report = () =>
    prisma.$queryRawUnsafe<
      { published_transfers: bigint; pending_schedules: bigint; first_publishers: bigint; mature_transfers: bigint }[]
    >(query);
  await prisma.post.update({
    where: { id: post.id },
    data: { status: "scheduled", scheduledFor: new Date(Date.now() + 3_600_000) },
  });
  const [scheduled] = await report();
  expect(scheduled).toMatchObject({
    pending_schedules: BigInt(1),
    published_transfers: BigInt(0),
    mature_transfers: BigInt(0),
  });
  await prisma.post.update({ where: { id: post.id }, data: { status: "published", publishedAt: new Date() } });
  const [published] = await report();
  expect(published).toMatchObject({
    pending_schedules: BigInt(0),
    published_transfers: BigInt(1),
    first_publishers: BigInt(1),
  });
});
