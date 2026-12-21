"use client";

import { AuthorizePage } from "@/components/authorize-page";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

export interface ConsentReview {
  clientId: string;
  name: string;
  provider: string | null;
  redirectUri: string;
  destination: string;
  requestedScope: string | null;
  scopes: string[];
}

export function OAuthConsent({
  review,
  allowReadOnly,
  teamWorkspacesEnabled = false,
}: {
  review: ConsentReview | null;
  allowReadOnly: boolean;
  teamWorkspacesEnabled?: boolean;
}) {
  const { copy } = useUiCopy();
  const scopes = new Set(review?.scopes);
  let title = copy("Connect SimplePost");
  let description;
  if (allowReadOnly) {
    title = copy("Connect {{client}}?", { client: "Muse" });
    description = copy("Choose how much access Muse gets to your SimplePost account.");
  } else if (review?.provider) {
    title = copy("Connect through {{provider}}?", { provider: review.provider });
  } else if (review) {
    title = copy("Connect {{client}}?", { client: review.name || copy("An app") });
    description = copy("Unverified app name");
  }
  return (
    <AuthorizePage
      config={{
        title,
        description,
        allowReadOnly,
        destination: review?.destination,
        canPublish: scopes.has("posts:write"),
        permissions: (readOnly) => [
          ...(scopes.has("openid") ? [copy("Confirm which account you use")] : []),
          ...(scopes.has("email") ? [copy("See your email address")] : []),
          ...(scopes.has("accounts:read") ? [copy("View connected social accounts")] : []),
          ...(scopes.has("media:read") ? [copy("Browse your private media library and AI descriptions")] : []),
          ...(!readOnly && scopes.has("media:write") ? [copy("Upload and organize media and request AI sorting")] : []),
          ...(scopes.has("posts:read") ? [copy("Inspect post history and upcoming schedules")] : []),
          ...(!readOnly && scopes.has("posts:validate") ? [copy("Validate drafts and import media")] : []),
          ...(!readOnly && scopes.has("posts:write")
            ? [copy("Create, edit, schedule and publish posts"), copy("Delete drafts and scheduled posts")]
            : []),
          ...(teamWorkspacesEnabled && scopes.has("posts:read")
            ? [copy("Read team workspace posts, members, files, analytics, and Inbox activity")]
            : []),
          ...(teamWorkspacesEnabled && !readOnly && scopes.has("posts:write")
            ? [
                copy(
                  "Manage team posts, approvals, members, settings, files, and account connections within your workspace role",
                ),
              ]
            : []),
        ],
        invalidMessage: copy(
          "This authorization link is invalid or has expired. Please try connecting again from your AI assistant.",
        ),
        successMessage: copy("Authorization successful. You can close this tab and return to your app."),
        loginCallbackPath: "/oauth/authorize",
        validateParams: (params) =>
          !!review &&
          review.clientId === params.get("client_id") &&
          review.redirectUri === params.get("redirect_uri") &&
          review.requestedScope === params.get("scope") &&
          ["client_id", "redirect_uri", "state", "code_challenge"].every(
            (parameter) => params.getAll(parameter).length === 1 && Boolean(params.get(parameter)),
          ) &&
          ["scope", "code_challenge_method", "resource", "nonce"].every(
            (parameter) => params.getAll(parameter).length <= 1,
          ),
        authorize: (params, accessMode) =>
          fetch("/api/oauth/authorize", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              client_id: params.get("client_id"),
              redirect_uri: params.get("redirect_uri"),
              state: params.get("state"),
              code_challenge: params.get("code_challenge"),
              code_challenge_method: params.get("code_challenge_method") || "S256",
              scope: params.get("scope"),
              resource: params.get("resource"),
              nonce: params.get("nonce") || undefined,
              ...(allowReadOnly ? { access_mode: accessMode } : {}),
            }),
          }),
        buildCancelUrl: (params) => {
          const redirect = new URL(params.get("redirect_uri")!);
          redirect.searchParams.set("error", "access_denied");
          redirect.searchParams.set("state", params.get("state")!);
          return redirect.toString();
        },
      }}
    />
  );
}
