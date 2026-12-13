"use client";
import type { ReactNode } from "react";

import { Navbar } from "@/components/navbar";
import { PostsDashboardBody } from "@/components/visual/posts-dashboard";
export function PostsDashboard({
  notices,
  calendar,
  children,
}: {
  notices?: ReactNode;
  calendar: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="min-h-screen bg-background">
      <Navbar />

      <main className="max-w-6xl mx-auto px-[clamp(18px,4vw,48px)] py-6">
        <PostsDashboardBody notices={notices} calendar={calendar}>
          {children}
        </PostsDashboardBody>
      </main>
    </div>
  );
}
