import dns from "node:dns";
import { isIP } from "node:net";

import ipaddr from "ipaddr.js";

import type { AxiosRequestConfig } from "axios";

export function publicInstanceOrigin(value: string, platform: string): string {
  const url = URL.canParse(value) ? new URL(value) : null;
  if (
    !url ||
    !/^https:\/\/[^/\\\s?#@]+\/?$/iu.test(value) ||
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    isIP(url.hostname.replaceAll(/^\[|\]$/gu, "")) ||
    !url.hostname.includes(".") ||
    /(?:^|\.)(?:localhost|local|internal|onion)\.?$/iu.test(url.hostname)
  ) {
    throw new Error(`Provide your ${platform} server’s public HTTPS origin.`);
  }
  return url.origin;
}

// Validate all answers at socket connection time. Never send credentials through a
// proxy, follow a redirect or issue a second, unchecked DNS lookup.
export const publicInstanceLookup: NonNullable<AxiosRequestConfig["lookup"]> = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (error, answers) => {
    if (error) return callback(error, []);
    if (
      answers.length === 0 ||
      answers.some(({ address }) => !ipaddr.isValid(address) || ipaddr.process(address).range() !== "unicast")
    ) {
      return callback(new Error("Server did not resolve to a public address."), []);
    }
    callback(null, answers as Parameters<typeof callback>[1]);
  });
};

export function httpsLink(value: unknown): string | undefined {
  const url = typeof value === "string" && URL.canParse(value) ? new URL(value) : null;
  if (!url || url.protocol !== "https:" || url.username || url.password) return undefined;
  return url.href;
}
