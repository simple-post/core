import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";

import { Feature } from "@prisma/client";
import { PlatformSchema } from "@simple-post/sdk";

import { LoginForm } from "@/components/login-form";
import { Button } from "@/components/ui/button";
import { auth } from "@/lib/auth/auth";
import { prisma } from "@/lib/prisma";

const path = "/admin/platform-access";
const features = [
  { feature: Feature.POST_ANALYTICS, label: "Analytics" },
  { feature: Feature.SOCIAL_INBOX, label: "Social inbox" },
] as const;

async function isOperator() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return false;
  const operator = await prisma.user.findUnique({ where: { id: session.user.id }, select: { isAdmin: true } });
  if (!operator?.isAdmin) notFound();
  return true;
}

async function save(form: FormData) {
  "use server";
  if (!(await isOperator())) redirect(path);

  const userId = form.get("userId");
  const feature = features.find((entry) => entry.feature === form.get("feature"))?.feature;
  const mode = form.get("mode");
  if (typeof userId !== "string" || !feature || (mode !== "default" && mode !== "all" && mode !== "selected")) {
    redirect(path);
  }

  const platforms = [...new Set(form.getAll("platform"))].map((value) => PlatformSchema.safeParse(value));
  if (mode === "selected" && platforms.some((platform) => !platform.success)) redirect(path);
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
  if (!user) notFound();

  if (mode === "default") {
    await prisma.userFeature.deleteMany({ where: { userId, feature } });
  } else {
    const access = {
      restrictPlatforms: mode === "selected",
      platforms: mode === "selected" ? platforms.flatMap((platform) => (platform.success ? [platform.data] : [])) : [],
    };
    await prisma.userFeature.upsert({
      where: { userId_feature: { userId, feature } },
      create: { userId, feature, ...access },
      update: access,
    });
  }

  redirect(`${path}?${new URLSearchParams({ email: user.email, saved: feature })}`);
}

export default async function PlatformAccessAdmin({
  searchParams,
}: {
  searchParams: Promise<{ email?: string; saved?: string }>;
}) {
  if (!(await isOperator())) return <LoginForm callbackURL={path} />;
  const { email, saved } = await searchParams;
  const selectedEmail = typeof email === "string" ? email.trim() : "";
  const user = selectedEmail
    ? await prisma.user.findFirst({
        where: { email: { equals: selectedEmail, mode: "insensitive" } },
        select: {
          id: true,
          email: true,
          features: { where: { feature: { in: features.map(({ feature }) => feature) } } },
        },
      })
    : null;

  return (
    <main className="mx-auto max-w-3xl space-y-6 p-8">
      <h1 className="text-3xl font-semibold">Analytics and inbox access</h1>
      <form className="flex flex-wrap items-end gap-3" action={path}>
        <label className="grid gap-1">
          User email
          <input
            required
            type="email"
            name="email"
            defaultValue={selectedEmail}
            className="rounded-md border bg-background px-3 py-2"
          />
        </label>
        <Button type="submit">Find user</Button>
      </form>
      {selectedEmail && !user ? <p role="status">No user found for that email.</p> : null}
      {user && (
        <>
          <p className="font-medium">{user.email}</p>
          <div className="grid gap-4 md:grid-cols-2">
            {features.map(({ feature, label }) => {
              const grant = user.features.find((entry) => entry.feature === feature);
              return (
                <form key={feature} action={save} className="space-y-4 rounded-lg border p-4">
                  <input type="hidden" name="userId" value={user.id} />
                  <input type="hidden" name="feature" value={feature} />
                  <fieldset className="grid gap-2">
                    <legend className="mb-2 font-semibold">{label}</legend>
                    <label className="flex items-center gap-2">
                      <input type="radio" name="mode" value="default" defaultChecked={!grant} /> Use rollout default
                    </label>
                    <label className="flex items-center gap-2">
                      <input
                        type="radio"
                        name="mode"
                        value="all"
                        defaultChecked={!!grant && !grant.restrictPlatforms}
                      />{" "}
                      Grant all platforms
                    </label>
                    <label className="flex items-center gap-2">
                      <input type="radio" name="mode" value="selected" defaultChecked={grant?.restrictPlatforms} />{" "}
                      Grant selected platforms
                    </label>
                  </fieldset>
                  <fieldset className="grid grid-cols-2 gap-2">
                    <legend className="mb-2 text-sm text-muted-foreground">Platforms to grant</legend>
                    {PlatformSchema.options.map((platform) => (
                      <label key={platform} className="flex items-center gap-2 capitalize">
                        <input
                          type="checkbox"
                          name="platform"
                          value={platform}
                          defaultChecked={grant?.platforms.includes(platform)}
                        />{" "}
                        {platform}
                      </label>
                    ))}
                  </fieldset>
                  <Button type="submit">Save access</Button>
                  {saved === feature ? (
                    <p role="status" className="text-sm">
                      Access saved.
                    </p>
                  ) : null}
                </form>
              );
            })}
          </div>
        </>
      )}
    </main>
  );
}
