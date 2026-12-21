import { localeFromRequestHeaders } from "@/lib/i18n/locales";
import arabic from "@/lib/i18n/messages/ar.json";
import { OTP_EXPIRY_SECONDS, otpEmail } from "@/lib/resend/otp-email";

it("formats subject, HTML and plain text for Gmail-style OTP detection", () => {
  const message = otpEmail("012345", "sign-in", "https://app.simplepost.social");
  expect(message.subject).toBe("SimplePost verification code: 012345");
  expect(message.html).toContain(">Your verification code:</p>");
  expect(message.html).toMatch(/<p dir="ltr"[^>]*>012345<\/p>/);
  expect(message.text).toContain("Your verification code: 012345");
  expect(message.html).toContain("#c6f432");
  expect(message.html).toContain("ten minutes");
  expect(message.html).not.toMatch(/expires[^<]*\d/);
  expect(message.text).toContain("can only be used once");
  expect(message.text).not.toMatch(/expires[^\n]*\d/);
});

it.each(["12345", "1234567", "<script>", "12 3456"])("rejects malformed code %s", (code) => {
  expect(() => otpEmail(code, "sign-in", "https://app.simplepost.social")).toThrow("six-digit");
});

it("uses the preferred language and direction while preserving the exact code", () => {
  const locale = localeFromRequestHeaders(new Headers({ cookie: "ui_locale=ar", "accept-language": "en-US" }));
  const message = otpEmail("012345", "sign-in", "https://app.simplepost.social", locale, arabic);
  expect(message.html).toContain('<html lang="ar" dir="rtl">');
  expect(message.html).toMatch(/<p dir="ltr"[^>]*>012345<\/p>/);
  // The label follows the email's right-to-left direction; only the code is forced left-to-right.
  expect(message.html).toMatch(/<p style="[^"]*">رمز التحقق الخاص بك:<\/p>/);
  expect(message.subject).toBe("رمز التحقق من SimplePost: 012345");
  expect(message.text).toContain("012345");
});

it("keeps the written expiry in step with the code lifetime", () => {
  // Every locale's otpEmailExpiry spells out "ten minutes". Change those strings with this value.
  expect(OTP_EXPIRY_SECONDS).toBe(10 * 60);
});
