import { graph, GitHubError, destination, nodeId, scopeFields, checkScope, type GitHubCredentials } from "./client";
import { GITHUB_VALIDATION_RULES, discussionTitle, validateGitHubContent } from "./validation";

import { record, number, string } from "../../social/shared";
import { PostError, PostErrorType, type PostResult } from "../../types";
import { readinessFailure } from "../../utils/account-readiness";
import { postAnalyticsResult, numericFields } from "../../utils/analytics";
import { Publisher } from "../base";

import type { AccountAnalytics, AnalyticsTarget } from "../../analytics";
import type { Content, PostOptionsWithCredentials } from "../../types/post";

export class GitHubPublisher extends Publisher {
  static readonly mediaRequirement = "path" as const;
  static getValidationRules() {
    return GITHUB_VALIDATION_RULES;
  }
  static validate = validateGitHubContent;
  private readonly c: GitHubCredentials;
  constructor(options?: PostOptionsWithCredentials) {
    super("GitHub Discussions", options, "github");
    if (!options?.github?.credentials)
      throw new PostError(PostErrorType.CREDENTIALS_ERROR, "Provide GitHub Discussions credentials.");
    this.c = options.github.credentials;
  }
  async validateReadiness() {
    try {
      await destination(this.c);
      return [];
    } catch (error) {
      return [
        readinessFailure(
          "github",
          error instanceof GitHubError && [400, 401, 403, 404].includes(error.response.status)
            ? new PostError(PostErrorType.CREDENTIALS_ERROR, error.message)
            : error,
        ),
      ];
    }
  }
  protected async postContent(content: Content, options?: PostOptionsWithCredentials): Promise<PostResult> {
    const title = discussionTitle(content, options?.github?.title);
    const validation = validateGitHubContent(content, title);
    if (!validation.isValid)
      throw new PostError(PostErrorType.INVALID_CONTENT, validation.errors[0].message, validation);
    try {
      const { repositoryId, categoryId } = await destination(this.c);
      const data = await graph(
        this.c,
        `mutation Publish($input:CreateDiscussionInput!){createDiscussion(input:$input){discussion{id number url}}}`,
        { input: { repositoryId, categoryId, title, body: content.text } },
      );
      const discussion = record(record(data.createDiscussion).discussion);
      if (!nodeId(discussion.id) || !string(discussion.url)?.startsWith("https://github.com/"))
        throw new GitHubError(0);
      return { error: PostErrorType.NO_ERROR, id: discussion.id, url: String(discussion.url) };
    } catch (error) {
      if (!(error instanceof GitHubError)) throw error;
      const status = error.response.status;
      if (status === 429) throw new PostError(PostErrorType.RATE_LIMIT_ERROR, error.message);
      if (status === 401) throw new PostError(PostErrorType.CREDENTIALS_ERROR, error.message);
      throw new PostError(
        [400, 403, 404].includes(status) ? PostErrorType.PUBLISH_REJECTED : PostErrorType.API_ERROR,
        error.message,
      );
    }
  }
  protected async fetchPostAnalytics(
    targets: AnalyticsTarget[],
    _options?: PostOptionsWithCredentials,
    signal?: AbortSignal,
  ) {
    return Promise.all(
      targets.map(async ({ postId }) => {
        if (!nodeId(postId)) return postAnalyticsResult("github", postId, "not_found");
        const data = await graph(
          this.c,
          `query Metrics($id:ID!){node(id:$id){... on Discussion{${scopeFields} upvoteCount comments(first:1){totalCount} reactions(first:1,content:THUMBS_UP){totalCount}}}}`,
          { id: postId },
          signal,
        );
        const post = record(data.node);
        checkScope(this.c, postId, post);
        const likes = number(record(post.reactions).totalCount),
          comments = number(record(post.comments).totalCount);
        return postAnalyticsResult("github", postId, "ok", {
          metrics: { ...(likes !== undefined && { likes }), ...(comments !== undefined && { comments }) },
          platformMetrics: numericFields({ upvotes: post.upvoteCount }),
        });
      }),
    );
  }
  protected async fetchAccountAnalytics(
    _options?: PostOptionsWithCredentials,
    signal?: AbortSignal,
  ): Promise<AccountAnalytics> {
    const { repo } = await destination(this.c, signal);
    const followers = number(record(repo.watchers).totalCount),
      posts = number(record(repo.discussions).totalCount);
    return {
      platform: "github",
      status: "ok",
      metrics: { ...(followers !== undefined && { followers }), ...(posts !== undefined && { posts }) },
      platformMetrics: numericFields({ stars: repo.stargazerCount }),
      fetchedAt: new Date().toISOString(),
    };
  }
}
