"use client";

import type { ComponentProps } from "react";

import { BackLink } from "@/components/back-link";
import { Navbar } from "@/components/navbar";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

import { WorkspaceSettingsView } from "./settings-view";
import { workspaceHref } from "./workspace-href";

export function WorkspaceSettingsLayout({
  id,
  ...props
}: Omit<ComponentProps<typeof WorkspaceSettingsView>, "back"> & { id?: string }) {
  const { copy } = useUiCopy();
  return (
    <>
      <Navbar />
      <main>
        <WorkspaceSettingsView
          {...props}
          back={<BackLink href={workspaceHref("/", id)} label={copy("Back to posts")} />}
        />
      </main>
    </>
  );
}
