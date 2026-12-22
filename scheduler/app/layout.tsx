import type React from "react";
import { Suspense } from "react";

import { Inter, JetBrains_Mono } from "next/font/google";

import { AppAnalytics } from "@/components/app-analytics";
import { ClientErrorLogger } from "@/components/client-error-logger";
import { Toaster } from "@/components/ui/sonner";
import { appSettings, selectedProfile } from "@/lib/config/runtime";
import { env } from "@/lib/env";
import { UiLocaleProvider } from "@/lib/i18n/client";
import { UiLanguageSelect } from "@/lib/i18n/language-select";
import { direction } from "@/lib/i18n/locales";
import { getUiTranslation } from "@/lib/i18n/request";
import { schedulerMetadata } from "@/lib/i18n/social-metadata";
import { QueryClientProvider } from "@/lib/query-client";

import type { Metadata } from "next";
import "./globals.css";

const appUrl = appSettings.NEXT_PUBLIC_APP_URL || "http://localhost:3000";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-jetbrains-mono",
  display: "swap",
});

export async function generateMetadata(): Promise<Metadata> {
  const { locale } = await getUiTranslation();
  return schedulerMetadata(locale, appUrl);
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const { locale, messages, t } = await getUiTranslation();
  return (
    <html
      data-app-env={selectedProfile()}
      data-pricing-v2={process.env.PRICING_V2_ENABLED === "true" ? "true" : "false"}
      data-self-hosted={env.SELF_HOSTED ? "true" : "false"}
      lang={locale}
      dir={direction(locale)}
      className={`dark ${inter.variable} ${jetbrainsMono.variable}`}>
      <body className="antialiased flex min-h-svh flex-col">
        <UiLocaleProvider locale={locale} messages={messages}>
          <QueryClientProvider>
            <ClientErrorLogger />
            {!env.SELF_HOSTED && appSettings.NODE_ENV === "production" && (
              <Suspense fallback={null}>
                <AppAnalytics />
              </Suspense>
            )}
            <div className="app-content flex-1">
              <Suspense fallback={<div>{t("loading")}</div>}>{children}</Suspense>
            </div>
            <footer className="flex h-14 shrink-0 items-center justify-center px-6 text-muted-foreground">
              <Suspense fallback={null}>
                <UiLanguageSelect />
              </Suspense>
            </footer>
            <Toaster />
          </QueryClientProvider>
        </UiLocaleProvider>
      </body>
    </html>
  );
}
