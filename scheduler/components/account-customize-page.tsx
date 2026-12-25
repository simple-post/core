"use client";

import { useParams } from "next/navigation";

import {
  AccountCustomizeView,
  CustomizeLoading,
  type AccountCustomizePageProps,
} from "@/components/account-customize-view";
import { Navbar } from "@/components/navbar";
import { useOptionalPostDraft } from "@/components/post-draft-context";

export function AccountCustomizePage(props: AccountCustomizePageProps) {
  const { accountId } = useParams<{ accountId: string }>();
  // An edited post's draft exists only once the post has loaded.
  const ready = useOptionalPostDraft() !== null;
  return (
    <div className="min-h-screen bg-background">
      <Navbar />
      {ready ? <AccountCustomizeView {...props} accountId={accountId} /> : <CustomizeLoading />}
    </div>
  );
}
