"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";

import type { ScheduleWarning } from "@/lib/billing/schedule-warning";
import type { SourceCopy } from "@/lib/i18n/source-copy";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { queryKeys } from "@/lib/query-client";
import { ApiResponseError } from "@/lib/utils/api-response-error";
import type { PostingMode, SocialPost } from "@/types";

import type { PlacementResult } from "@simple-post/sdk";

const workspaceQuery = (workspaceId?: string | null) =>
  workspaceId ? `?workspace=${encodeURIComponent(workspaceId)}` : "";

const POSTING_PROGRESS_CONTENT_TYPE = "application/x-ndjson";

// Delete post mutation
async function deletePost(postId: string, copy: SourceCopy): Promise<void> {
  const response = await fetch(`/api/v1/posts/${postId}`, {
    method: "DELETE",
  });
  if (!response.ok) {
    throw new Error(copy("Failed to delete post"));
  }
}

export function useDeletePost() {
  const { copy } = useUiCopy();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (postId: string) => deletePost(postId, copy),
    onSuccess: () => {
      // Invalidate all post queries to refetch
      queryClient.invalidateQueries({ queryKey: ["posts"] });
    },
  });
}

// Disconnect account mutation
async function disconnectAccount(accountId: string, copy: SourceCopy, workspaceId?: string | null): Promise<void> {
  const response = await fetch(`/api/v1/accounts/${accountId}${workspaceQuery(workspaceId)}`, {
    method: "DELETE",
  });
  if (!response.ok) {
    throw new Error(copy("Failed to disconnect account"));
  }
}

export function useDisconnectAccount(workspaceId?: string | null) {
  const { copy } = useUiCopy();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (accountId: string) => disconnectAccount(accountId, copy, workspaceId),
    onSuccess: () => {
      // Invalidate accounts query to refetch
      queryClient.invalidateQueries({ queryKey: queryKeys.accounts });
      void queryClient.invalidateQueries({ queryKey: queryKeys.analytics });
      void queryClient.invalidateQueries({ queryKey: ["social-inbox"] });
      void queryClient.invalidateQueries({ queryKey: ["team-workspace"] });
      // The first connected account completes an onboarding step.
      queryClient.invalidateQueries({ queryKey: queryKeys.onboarding });
    },
  });
}

// Connect Telegram account mutation
interface ConnectTelegramParams {
  handoffToken?: string;
  botToken: string;
  chatId: string;
  channelName?: string;
}

async function connectTelegram(
  params: ConnectTelegramParams,
  copy: SourceCopy,
  workspaceId?: string | null,
): Promise<void> {
  const response = await fetch(`/api/connect/telegram${workspaceQuery(workspaceId)}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(params),
  });

  if (!response.ok) {
    const data = await response.json();
    throw new ApiResponseError(data, copy("Failed to connect Telegram account"), response.status);
  }
}

export function useConnectTelegram(workspaceId?: string | null) {
  const { copy } = useUiCopy();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (params: ConnectTelegramParams) => connectTelegram(params, copy, workspaceId),
    onSuccess: () => {
      // Invalidate accounts query to refetch
      queryClient.invalidateQueries({ queryKey: queryKeys.accounts });
      // The first connected account completes an onboarding step.
      queryClient.invalidateQueries({ queryKey: queryKeys.onboarding });
    },
  });
}
export function useConnectForem(workspaceId?: string | null) {
  const { copy } = useUiCopy();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (params: { instanceUrl: string; apiKey: string; handoffToken?: string }) => {
      const response = await fetch(`/api/connect/forem${workspaceQuery(workspaceId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(params),
      });
      if (!response.ok) {
        const data = await response.json();
        throw new ApiResponseError(data, copy("Failed to connect Forem"), response.status);
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.accounts });
      queryClient.invalidateQueries({ queryKey: queryKeys.onboarding });
    },
  });
}

// Create/Update post mutation
interface PostMutationParams {
  previewId?: string;
  body: {
    message: string;
    accountIds: string[];
    postingMode: PostingMode;
    scheduledFor?: string;
    repeatDates?: string[];
    recycledFromId?: string;
    accountOptions?: Record<string, unknown>;
    accountOverrides?: Record<string, unknown>;
    repost?: {
      enabled: boolean;
      delayHours: number;
    };
    firstComment?: {
      enabled: boolean;
      text: string;
      delayMinutes: number;
    };
    media: Array<{
      id: string;
      url: string;
      thumbnailUrl?: string;
      type: "image" | "video";
      filename: string;
      size: number;
    }>;
    thread?: Array<{
      message: string;
      media?: Array<{
        id: string;
        url: string;
        thumbnailUrl?: string;
        type: "image" | "video";
        filename: string;
        size: number;
      }>;
    }>;
    quotePostId?: string | null;
  };
  mode: "create" | "edit";
  postId?: string;
  onPostingResult?: (result: PostingResult) => void;
}

export interface PostingResult {
  accountId: string;
  platform: string;
  success: boolean;
  error?: string;
  message?: string;
  postUrl?: string;
  postId?: string;
  details?: unknown;
  placementResults?: PlacementResult[];
  threadResults?: Array<{
    index: number;
    success: boolean;
    postId?: string;
    postUrl?: string;
    error?: string;
    message?: string;
    details?: unknown;
  }>;
}

interface PostMutationResult {
  post: SocialPost;
  postingResults?: PostingResult[];
  warnings?: ScheduleWarning[];
}

type PostingProgressEvent =
  | { type: "result"; result: PostingResult }
  | { type: "complete"; data: PostMutationResult }
  | { type: "error"; error: string; status?: number; code?: string; reason?: string; details?: unknown };

async function readPostingProgress(
  response: Response,
  onPostingResult: (result: PostingResult) => void,
  copy: SourceCopy,
): Promise<PostMutationResult> {
  if (!response.body) {
    throw new Error(copy("Posting progress stream was unavailable"));
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let completed: PostMutationResult | undefined;

  const processLine = (line: string) => {
    if (!line.trim()) return;

    const event = JSON.parse(line) as PostingProgressEvent;
    switch (event.type) {
      case "result": {
        onPostingResult(event.result);
        break;
      }
      case "complete": {
        completed = event.data;
        break;
      }
      case "error": {
        throw new ApiResponseError(event, copy("Posting request failed"), event.status ?? 500);
      }
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value, { stream: !done });

    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) processLine(line);

    if (done) break;
  }

  processLine(buffer);

  if (!completed) {
    throw new Error(copy("Posting finished without a final response"));
  }

  return completed;
}

async function submitPost(
  { body, mode, postId, onPostingResult, previewId }: PostMutationParams,
  copy: SourceCopy,
): Promise<PostMutationResult> {
  const url = mode === "edit" ? `/api/v1/posts/${postId}` : "/api/v1/posts";
  const method = mode === "edit" ? "PATCH" : "POST";
  const streamProgress = body.postingMode === "now" && typeof onPostingResult === "function";

  const response = await fetch(url, {
    method,
    headers: {
      ...(mode === "create" && previewId ? { "X-SimplePost-Preview": previewId } : {}),
      ...(streamProgress ? { Accept: POSTING_PROGRESS_CONTENT_TYPE } : {}),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const data = (await response.json().catch(() => null)) as { error?: unknown } | null;
    throw new ApiResponseError(
      data,
      mode === "edit" ? copy("Failed to edit post") : copy("Failed to create post"),
      response.status,
    );
  }

  if (streamProgress && response.headers.get("content-type")?.includes(POSTING_PROGRESS_CONTENT_TYPE)) {
    return readPostingProgress(response, onPostingResult, copy);
  }

  const result = (await response.json()) as PostMutationResult;
  if (streamProgress) {
    result.postingResults?.forEach(onPostingResult);
  }
  return result;
}

export function useSubmitPost() {
  const { copy } = useUiCopy();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (params: PostMutationParams) => submitPost(params, copy),
    onSuccess: (_data: PostMutationResult, variables: PostMutationParams) => {
      queryClient.invalidateQueries({ queryKey: ["posts"] });
      // Posting consumes trial allowance, so the banner and compose-form
      // counters need the fresh usage numbers.
      queryClient.invalidateQueries({ queryKey: queryKeys.billing });
      queryClient.invalidateQueries({ queryKey: queryKeys.accounts });
      queryClient.invalidateQueries({ queryKey: queryKeys.onboarding });
      if (variables.postId) {
        queryClient.invalidateQueries({ queryKey: queryKeys.post(variables.postId) });
      }
    },
  });
}
