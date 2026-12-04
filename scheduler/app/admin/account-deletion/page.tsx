import { headers } from "next/headers";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { LoginForm } from "@/components/login-form";
import { Button } from "@/components/ui/button";
import { processAccountDeletion } from "@/lib/auth/account-deletion";
import { auth } from "@/lib/auth/auth";
import { DEMO_LOGIN_EMAIL } from "@/lib/auth/test-users";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";
const path = "/admin/account-deletion";

async function operatorSession() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return null;
  const operator = await prisma.user.findUnique({ where: { id: session.user.id }, select: { isAdmin: true } });
  if (!operator?.isAdmin) notFound();
  return session;
}

async function processRequest(form: FormData) {
  "use server";
  if (!(await operatorSession())) redirect(path);
  const id = form.get("id");
  if (typeof id !== "string" || !/^c[a-z0-9]{20,35}$/.test(id) || form.get("confirm") !== "checked") redirect(path);
  try {
    await processAccountDeletion(id);
  } catch {
    redirect(`${path}?id=${id}&result=retry`);
  }
  redirect(`${path}?result=complete`);
}

export default async function AccountDeletionQueue({
  searchParams,
}: {
  searchParams: Promise<{ id?: string; result?: string }>;
}) {
  if (!(await operatorSession())) return <LoginForm callbackURL={path} />;
  const { id, result } = await searchParams;
  const pending = await prisma.accountDeletionRequest.findMany({
    where: {
      completedAt: null,
      OR: [{ user: { email: { not: DEMO_LOGIN_EMAIL, mode: "insensitive" } } }, { purgedAt: { not: null } }],
    },
    select: {
      id: true,
      requestedAt: true,
      startedAt: true,
      purgedAt: true,
      user: { select: { email: true, _count: { select: { ownedWorkspaces: true } } } },
    },
    orderBy: { requestedAt: "asc" },
    take: 100,
  });
  const selected = id ? pending.find((item) => item.id === id) : undefined;

  return (
    <main className="mx-auto max-w-3xl space-y-6 p-8">
      <h1 className="text-3xl font-semibold">Account deletion requests</h1>
      {result === "complete" && <p role="status">Deletion completed.</p>}
      {result === "retry" && (
        <p role="alert">The request still needs attention. Check for an active publishing run and retry.</p>
      )}
      {selected ? (
        <form action={processRequest} className="space-y-4 rounded-lg border p-4">
          <input type="hidden" name="id" value={selected.id} />
          <p>{selected.user?.email ?? "Account already deleted"}</p>
          {selected.purgedAt ? (
            <p>Retry delivery of the completion email.</p>
          ) : (
            <p>
              Processing cancels any active subscription and permanently deletes the account, its data, and its
              remaining owned workspaces ({selected.user?._count.ownedWorkspaces ?? 0}).
            </p>
          )}
          <label className="flex items-center gap-2">
            <input type="checkbox" required name="confirm" value="checked" />
            I’ve confirmed this is the request to process.
          </label>
          <Button type="submit" variant="destructive">
            {selected.purgedAt ? "Send confirmation" : "Complete deletion"}
          </Button>
          <Link className="ms-4 underline" href={path}>
            Back to requests
          </Link>
        </form>
      ) : pending.length === 0 ? (
        <p>No pending requests.</p>
      ) : (
        <ul className="divide-y">
          {pending.map((request) => (
            <li key={request.id} className="py-3">
              <Link className="underline" href={`${path}?id=${request.id}`}>
                {request.user?.email ?? "Confirmation pending"} · {request.requestedAt.toISOString().slice(0, 10)}
                {request.startedAt && !request.purgedAt && " · Started"}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
