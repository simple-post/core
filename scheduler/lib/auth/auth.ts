import { hostedConfig } from "../../hosted-config/runtime";
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { APIError, createAuthEndpoint, createAuthMiddleware } from "better-auth/api";
import { emailOTP } from "better-auth/plugins";

import { enrollOpenAiMeasurement, syncAdsPermission } from "../analytics/ads-permission";
import { acquisitionContext } from "../analytics/first-touch";
import { env } from "../env";
import { signupExperiment } from "../experiments/signup";
import { localeFromRequestHeaders } from "../i18n/locales";
import { loadMessages } from "../i18n/resources";
import { createServerCopy } from "../i18n/server";
import { createLogger } from "../logger";
import { prisma } from "../prisma";
import { sendEmail } from "../resend";
import { otpEmail, OTP_EXPIRY_SECONDS } from "../resend/otp-email";

import { nativeAppleSignIn, nativeAppleSignInPath } from "./native-apple";
import { isMuseReviewPassword, isMuseReviewUserEmail, isTestUserEmail } from "./test-users";

const measurementLog = createLogger("auth:ads-measurement");
function reportMeasurementFailure() {
  measurementLog.warn({ errorCode: "measurement_enrollment_failed" }, "Could not update ad measurement");
}

function nativeIOS(context: { path?: string; headers?: Headers | null } | null | undefined) {
  return (
    context?.path === nativeAppleSignInPath ||
    context?.headers?.get("x-simplepost-client") === "ios" ||
    /^SimplePost\/\S+ CFNetwork\//.test(context?.headers?.get("user-agent") ?? "")
  );
}

async function stopIOSAdMeasurement(userId: string) {
  const measurement = await prisma.openAiAdsMeasurement.findUnique({
    where: { userId },
    select: { permissionRevokedAt: true },
  });
  if (!measurement?.permissionRevokedAt) await syncAdsPermission(userId, "", false);
}

function museReviewPassword() {
  const password = hostedConfig.MUSE_REVIEW_LOGIN_PASSWORD;
  return isMuseReviewPassword(password) ? password : undefined;
}

function testLoginPassword(email: string, type: string) {
  if (type !== "sign-in") return undefined;
  if (isMuseReviewUserEmail(email)) return museReviewPassword();
  if (env.ENABLE_OPENAI_TEST_LOGIN && isTestUserEmail(email)) return "123456";
  return undefined;
}

function demoLoginConfig() {
  return {
    id: "demo-login-config",
    endpoints: {
      getDemoLoginConfig: createAuthEndpoint(
        "/demo-login",
        {
          method: "GET",
          metadata: {
            openapi: {
              description: "Return whether the demo password login is enabled.",
              responses: {
                200: {
                  description: "Demo sign-in configuration.",
                  content: {
                    "application/json": {
                      schema: {
                        type: "object",
                        properties: {
                          enabled: { type: "boolean" },
                          museReviewEnabled: { type: "boolean" },
                        },
                        required: ["enabled"],
                      },
                    },
                  },
                },
              },
            },
          },
        },
        async (ctx) => {
          return ctx.json({
            enabled: env.ENABLE_OPENAI_TEST_LOGIN,
            museReviewEnabled: Boolean(museReviewPassword()),
          });
        },
      ),
    },
  };
}

export const auth = betterAuth({
  database: prismaAdapter(prisma, {
    provider: "postgresql",
  }),
  user: {
    additionalFields: {
      uiLocale: { type: "string", required: false, input: false, returned: false },
      analyticsExcluded: { type: "boolean", required: false, input: false, returned: false },
      acquisition: { type: "json", required: false, input: false, returned: false },
      experimentAttribution: { type: "json", required: false, input: false, returned: false },
    },
  },
  databaseHooks: {
    user: {
      create: {
        after: async (user, ctx) => {
          if (!nativeIOS(ctx)) {
            await enrollOpenAiMeasurement(user.id, ctx?.headers?.get("cookie") || "").catch(reportMeasurementFailure);
          }
        },
        before: async (user, ctx) => {
          if (env.SELF_HOSTED) return { data: user };
          // Written atomically with account creation. Never updated on later sign-ins.
          const touch = acquisitionContext(ctx?.headers?.get("cookie") || "");
          const previewOffer = (ctx?.headers?.get("cookie") || "")
            .split(";")
            .some((cookie) => cookie.trim() === "sp_preview_trial=30d_v1");
          return {
            data: {
              ...user,
              analyticsExcluded: isTestUserEmail(user.email) || Boolean(testLoginPassword(user.email, "sign-in")),
              acquisition: {
                ...touch,
                ...(previewOffer ? { trialOffer: "preview_30d_v1" } : {}),
              },
              experimentAttribution: signupExperiment(ctx?.headers),
            },
          };
        },
      },
    },
    session: {
      create: {
        after: async (session, ctx) => {
          if (nativeIOS(ctx)) {
            await stopIOSAdMeasurement(session.userId);
            return;
          }
          await syncAdsPermission(session.userId, ctx?.headers?.get("cookie") || "").catch(reportMeasurementFailure);
        },
      },
    },
  },
  secret: env.BETTER_AUTH_SECRET,
  baseURL: env.NEXT_PUBLIC_APP_URL,
  hooks: {
    after: createAuthMiddleware(async (ctx) => {
      // Protect sessions issued before the iOS policy changed as soon as the app restores them.
      if (ctx.request && ctx.path === "/get-session" && ctx.context.session && nativeIOS(ctx)) {
        await stopIOSAdMeasurement(ctx.context.session.user.id);
      }
      // Better Auth catches sendVerificationOTP errors as background-task failures.
      // Carry the failure on this request's context so the form receives an error.
      const delivery = ctx.context as typeof ctx.context & { otpDeliveryFailed?: boolean };
      if (delivery.otpDeliveryFailed) {
        const locale = localeFromRequestHeaders(ctx.headers ?? ctx.request?.headers);
        const copy = createServerCopy(locale);
        throw new APIError("SERVICE_UNAVAILABLE", {
          message: copy("Failed to send verification code. Please try again."),
        });
      }
    }),
  },
  emailAndPassword: {
    enabled: false,
  },
  socialProviders: {
    google: {
      clientId: hostedConfig.GOOGLE_CLIENT_ID || "",
      clientSecret: hostedConfig.GOOGLE_CLIENT_SECRET || "",
      scope: ["openid", "profile", "email"],
      enabled: !!(hostedConfig.GOOGLE_CLIENT_ID && hostedConfig.GOOGLE_CLIENT_SECRET),
    },
  },
  plugins: [
    demoLoginConfig(),
    nativeAppleSignIn(),
    emailOTP({
      otpLength: 6,
      expiresIn: OTP_EXPIRY_SECONDS,
      allowedAttempts: 5,
      storeOTP: "hashed",
      generateOTP({ email, type }) {
        return testLoginPassword(email, type);
      },
      async sendVerificationOTP({ email, otp, type }, ctx) {
        if (testLoginPassword(email, type)) return;
        const locale = localeFromRequestHeaders(ctx?.headers ?? ctx?.request?.headers);
        const message = otpEmail(otp, type, env.NEXT_PUBLIC_APP_URL, locale, await loadMessages(locale));
        try {
          await sendEmail(email, message.subject, message.html, message.text);
        } catch (error) {
          if (!ctx) throw error;
          Object.assign(ctx.context, { otpDeliveryFailed: true });
        }
      },
    }),
  ],
});
