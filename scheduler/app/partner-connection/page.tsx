import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";

import { LoginForm } from "@/components/login-form";
import { pilot } from "@/lib/partner/protocol";
import { sessionFor } from "@/lib/partner/session";

export const dynamic = "force-dynamic";
export const metadata = {
  title: "Connected apps",
  // Native form POSTs need their same-origin Origin header for the connection guard.
  referrer: "same-origin" as const,
  robots: { index: false, follow: false },
};

export default async function ConnectionPage({
  searchParams,
}: {
  searchParams: Promise<{ invite?: string; approval?: string; error?: string }>;
}) {
  const params = await searchParams;
  const query = new URLSearchParams();
  if (typeof params.invite === "string") query.set("invite", params.invite);
  if (typeof params.approval === "string") query.set("approval", params.approval);
  const session = await sessionFor(new Headers(await headers()));
  if (!session) {
    const returnPath = "/partner-connection" + (query.size > 0 ? "?" + query : "");
    return <LoginForm callbackURL={returnPath} />;
  }
  if (!pilot(session.user)) notFound();
  query.set("partner", "simplephoto");
  if (typeof params.error === "string") query.set("error", params.error.slice(0, 200));
  redirect("/settings?" + query);
}
