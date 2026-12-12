import axios from "axios";

import { record, string } from "../../social/shared";
import { foremSafeLookup, normalizeForemInstanceUrl } from "../forem/security";

import type { DiscourseOptionsWithCredentials } from "../../types/post";

export type DiscourseCredentials = DiscourseOptionsWithCredentials["credentials"];

export function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function validId(value: string) {
  return /^[1-9]\d{0,14}$/u.test(value);
}

const messages: Record<number, string> = {
  400: "Discourse rejected the request.",
  401: "Discourse rejected the credentials.",
  403: "Discourse denied access. Check the user and API key permissions.",
  404: "Discourse could not find this resource.",
  413: "The attachment exceeds this forum’s upload limit.",
  422: "Discourse rejected the content. Check the category rules, title and post length.",
  429: "Discourse rate limit reached. Try again later.",
};
export class DiscourseError extends Error {
  readonly response: { status: number };
  constructor(status: number) {
    super(messages[status] ?? "Discourse did not confirm the request.");
    this.response = { status };
  }
}

export function forumOrigin(url: string) {
  try {
    const origin = normalizeForemInstanceUrl(url);
    const parsed = new URL(origin);
    if (parsed.port || !/^[a-z0-9.-]+\.[a-z][a-z0-9-]*$/iu.test(parsed.hostname)) throw new DiscourseError(400);
    return origin;
  } catch {
    throw new DiscourseError(400);
  }
}

export async function forumRequest(
  credentials: DiscourseCredentials,
  path: string,
  body?: FormData | Record<string, unknown>,
  signal?: AbortSignal,
) {
  const origin = forumOrigin(credentials.instanceUrl);
  const { username, apiKey, categoryId } = credentials;
  if (!/^[a-z0-9_-][a-z0-9_.-]*$/iu.test(username) || !apiKey || /\s/u.test(apiKey) || !positive(categoryId))
    throw new DiscourseError(401);
  // Only pinned HTTPS origins. Never forward a key through redirects or a proxy.
  const response = await axios
    .request<unknown>({
      url: origin + path,
      method: body ? "POST" : "GET",
      data: body,
      headers: { "Api-Key": apiKey, "Api-Username": username, Accept: "application/json" },
      proxy: false,
      maxRedirects: 0,
      lookup: foremSafeLookup,
      signal,
      timeout: body instanceof FormData ? 60_000 : 15_000,
      maxContentLength: 8 * 1024 * 1024,
      validateStatus: () => true,
    })
    .catch(() => {
      throw new DiscourseError(0);
    });
  if (response.status < 200 || response.status >= 300) throw new DiscourseError(response.status);
  const value = record(response.data);
  if (Object.keys(value).length === 0) throw new DiscourseError(0);
  return value;
}

export async function verifyDiscourseConnection(credentials: DiscourseCredentials) {
  const instanceUrl = forumOrigin(credentials.instanceUrl);
  const session = await forumRequest(credentials, "/session/current.json");
  const user = record(session.current_user);
  if (
    !positive(user.id) ||
    !string(user.username) ||
    String(user.username).toLowerCase() !== credentials.username.toLowerCase()
  )
    throw new DiscourseError(401);
  const categoryId = credentials.categoryId;
  const response = await forumRequest(credentials, `/c/${categoryId}/show.json`);
  const category = record(response.category);
  if (category.id !== categoryId || !string(category.name)) throw new DiscourseError(404);
  if (category.permission != null && category.permission !== 1) throw new DiscourseError(403);
  return {
    id: `${instanceUrl}#${user.id}/${categoryId}`,
    username: String(user.username),
    displayName: `${String(category.name)} · ${new URL(instanceUrl).hostname} (@${String(user.username)})`,
    metadata: { instanceUrl, categoryId },
  };
}

export async function getTopic(credentials: DiscourseCredentials, id: string, signal?: AbortSignal) {
  if (!validId(id)) throw new DiscourseError(400);
  const topic = await forumRequest(credentials, `/t/${id}.json`, undefined, signal);
  if (topic.id !== Number(id) || topic.category_id !== credentials.categoryId || topic.archetype !== "regular")
    throw new DiscourseError(404);
  return topic;
}
