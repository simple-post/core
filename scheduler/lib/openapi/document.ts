import { createDocument } from "zod-openapi";

import { appSettings } from "@/lib/config/runtime";

import { buildPaths } from "./helpers";
import { schedulerOpenApiRoutes } from "./routes";

export function createSchedulerOpenApiDocument() {
  const baseUrl = appSettings.NEXT_PUBLIC_APP_URL || "http://localhost:3000";

  return createDocument(
    {
      openapi: "3.1.0",
      info: {
        title: "SimplePost Scheduler API",
        version: "1.0.0",
        description:
          "OpenAPI reference for the Scheduler app API, OAuth/MCP support endpoints, and internal scheduler operations.",
      },
      servers: [
        {
          url: baseUrl.replace(/\/$/, ""),
          description: "Scheduler app",
        },
      ],
      tags: [
        { name: "OpenAPI", description: "Generated API reference metadata." },
        { name: "Auth", description: "Better Auth session endpoints." },
        { name: "CLI", description: "CLI authorization helpers." },
        { name: "Connect", description: "Social account connection and OAuth callback endpoints." },
        { name: "OAuth", description: "OAuth endpoints for MCP clients." },
        { name: "Accounts", description: "Connected social account management." },
        { name: "API Keys", description: "User-managed API keys for direct Scheduler API access." },
        {
          name: "Social inbox",
          description:
            "Replies, comments and quotes on posts published through SimplePost. Available actions depend on the network and account permissions.",
        },
        { name: "Posts", description: "Post listing, creation, publishing, scheduling, and mutation." },
        {
          name: "Analytics",
          description: "Post and account analytics (views, likes, comments, shares, followers) and summaries.",
        },
        { name: "Upload", description: "Media upload and presigned upload URL endpoints." },
        { name: "Validation", description: "Platform validation for draft posts." },
        { name: "Internal", description: "Trusted infrastructure endpoints." },
        { name: "MCP", description: "Model Context Protocol Streamable HTTP endpoint." },
      ],
      paths: buildPaths(schedulerOpenApiRoutes),
      components: {
        securitySchemes: {
          cookieAuth: {
            type: "apiKey",
            in: "cookie",
            name: "session",
            description: "Browser session cookie managed by Better Auth.",
          },
          cliBearerAuth: {
            type: "http",
            scheme: "bearer",
            bearerFormat: "sp_cli",
            description: "CLI bearer token issued by the Scheduler app.",
          },
          mcpBearerAuth: {
            type: "http",
            scheme: "bearer",
            bearerFormat: "sp_mcp",
            description: "MCP bearer token issued through the Scheduler OAuth flow.",
          },
          apiBearerAuth: {
            type: "http",
            scheme: "bearer",
            bearerFormat: "sp_api",
            description: "User-managed API key issued by the Scheduler app.",
          },
          scheduledDispatchBearer: {
            type: "http",
            scheme: "bearer",
            description: "Shared dispatch secret configured as SCHEDULED_POST_DISPATCH_SECRET.",
          },
        },
      },
    },
    {
      // The SDK schema is shared with the web composer. External callers
      // cannot use YouTube or its video-specific options.
      override: ({ jsonSchema }) => {
        if (Array.isArray(jsonSchema.enum)) jsonSchema.enum = jsonSchema.enum.filter((id) => id !== "youtube");
        const fields = jsonSchema.properties;
        if (fields && typeof fields === "object" && "selfDeclaredMadeForKids" in fields) {
          for (const key of ["selfDeclaredMadeForKids", "playlistId", "privacyStatus", "publishAt", "categoryId"])
            Reflect.deleteProperty(fields, key);
        }
      },
      cycles: "ref",
      reused: "ref",
    },
  );
}
