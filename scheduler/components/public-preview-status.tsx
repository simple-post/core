import type { ReactNode } from "react";

export function PublicPreviewStatus({
  title,
  message,
  children,
}: {
  title: string;
  message: string;
  children?: ReactNode;
}) {
  return (
    <main className="relative flex min-h-screen items-center justify-center bg-background px-6 py-10">
      <div className="pointer-events-none absolute inset-0 bg-grid" />
      <div className="pointer-events-none absolute inset-0 radial-glow" />
      <div className="relative flex w-full max-w-lg flex-col items-center gap-5 text-center">
        <div className="flex items-center gap-2 font-mono text-sm font-medium tracking-tight">
          <img src="/simplepost-logo.png" alt="" width={28} height={28} />
          SimplePost
        </div>
        <div className="space-y-3">
          <h1 className="text-balance text-3xl font-semibold tracking-[-0.03em]">{title}</h1>
          <p role="status" className="text-pretty text-sm leading-relaxed text-muted-foreground">
            {message}
          </p>
        </div>
        {children}
      </div>
    </main>
  );
}
