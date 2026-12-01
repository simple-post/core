import { headers } from "next/headers";
import { notFound } from "next/navigation";

import { ConnectionPrompt, type ConnectionParams } from "@/app/partner-connection/connection-prompt";
import SettingsPage from "@/components/settings-page";
import { currentConnection } from "@/lib/partner/connection";
import { pilot } from "@/lib/partner/protocol";
import { sessionFor } from "@/lib/partner/session";
type Props = { searchParams: Promise<ConnectionParams> };
export async function generateMetadata({ searchParams }: Props) {
  const { partner } = await searchParams;
  return partner === "simplephoto" ? { referrer: "same-origin" as const } : {};
}
export default async function Page({ searchParams }: Props) {
  const params = await searchParams;
  if (params.partner !== "simplephoto") return <SettingsPage />;
  const session = await sessionFor(new Headers(await headers()));
  if (!session || !pilot(session.user)) notFound();
  return (
    <>
      <SettingsPage />
      <ConnectionPrompt params={params} email={session.user.email} row={await currentConnection(session.user.id)} />
    </>
  );
}
