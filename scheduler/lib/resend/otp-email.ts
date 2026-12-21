import type { Locale } from "../i18n/locales";
import { createTranslator, type MessageKey, type Messages } from "../i18n/translate";

import { escapeHtml, renderEmailLayout } from "./email-layout";

/** The emails say "ten minutes" in words (see otpEmailExpiry); update every locale if this changes. */
export const OTP_EXPIRY_SECONDS = 10 * 60;

type OtpPurpose = "sign-in" | "email-verification" | "forget-password" | "change-email";

const titles: Record<OtpPurpose, MessageKey> = {
  "sign-in": "otpSignInTitle",
  "email-verification": "otpVerifyTitle",
  "forget-password": "otpResetTitle",
  "change-email": "otpChangeTitle",
};

/**
 * Keep the code as one contiguous text node of digits (no spaces, dashes, or per-digit
 * markup) so mail clients can detect a copyable OTP. Pair it with the word "code" in
 * subject and body, and avoid other digits in the same sentence as the OTP.
 */
export function otpEmail(
  otp: string,
  purpose: OtpPurpose,
  appUrl: string,
  locale: Locale = "en",
  messages: Messages = {},
) {
  if (!/^\d{6}$/.test(otp)) throw new Error("Expected a six-digit verification code");
  const t = createTranslator(locale, messages);
  const title = t(titles[purpose]);
  const codeText = t("otpEmailCode", { code: otp });
  const codeLabel = t("otpEmailCodeLabel");
  const instruction = t("otpEmailInstruction");
  const expiry = t("otpEmailExpiry");
  const unrequested = t("otpEmailUnrequested");
  return {
    subject: t("otpEmailSubject", { code: otp }),
    text: [codeText, title, instruction, expiry, unrequested, "SimplePost"].join("\n\n"),
    html: renderEmailLayout({
      appUrl,
      locale,
      title: `${title} · SimplePost`,
      preheader: codeText,
      bodyHtml: `<h1 class="email-heading" style="margin:0 0 24px;font-size:28px;line-height:1.2;letter-spacing:-0.5px;color:#f5f5f5;">${escapeHtml(title)}</h1>
<p style="margin:0 0 24px;font-size:15px;line-height:1.65;color:#b7b7b7;">${escapeHtml(instruction)}</p>
<table role="presentation" width="100%" style="width:100%;border-collapse:separate;border-spacing:0;margin:0 0 24px;border:1px solid #c6f432;border-radius:8px;background:#161616"><tr><td style="padding:20px 12px;text-align:center">
<p style="margin:0 0 12px;font-size:14px;line-height:1.4;color:#b7b7b7;">${escapeHtml(codeLabel)}</p>
<p dir="ltr" style="margin:0;font-family:monospace;font-size:36px;line-height:1.3;font-weight:bold;letter-spacing:6px;color:#c6f432;">${otp}</p>
</td></tr></table>
<p style="margin:0 0 24px;font-size:14px;line-height:1.65;color:#b7b7b7;">${escapeHtml(expiry)}</p>
<p style="margin:0;padding-top:24px;border-top:1px solid #232323;font-size:12px;line-height:1.6;color:#858585;">${escapeHtml(unrequested)}</p>`,
    }),
  };
}
