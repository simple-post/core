import MarkdownIt, { type Token } from "markdown-it";

// This tree is shared with the web and MCP previews. Neither the browser nor
// WordPress receives HTML, attributes, or tag names supplied by the author.
const containers = [
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "blockquote",
  "ul",
  "ol",
  "li",
  "strong",
  "em",
  "a",
] as const;
export type WordPressNode =
  | string
  | {
      tag: (typeof containers)[number] | "br" | "hr" | "pre" | "code";
      children: WordPressNode[];
      href?: string;
      start?: number;
    };

const parser = new MarkdownIt("commonmark", { html: false, linkify: false, typographer: false, maxNesting: 20 });
parser.validateLink = (value) => {
  if (!/^https?:\/\//iu.test(value) || value.includes("\\")) return false;
  try {
    const url = new URL(value);
    return !url.username && !url.password;
  } catch {
    return false;
  }
};

function nodes(tokens: Token[]): WordPressNode[] {
  const root: WordPressNode[] = [];
  const stack = [root];
  let inLink = false;
  for (const token of tokens) {
    if (token.hidden) continue;
    const children = stack.at(-1) ?? root;
    if (token.nesting === -1) {
      if (token.tag === "a") inLink = false;
      stack.pop();
    } else if (token.nesting === 1) {
      const tag = containers.find((item) => item === token.tag);
      const node: WordPressNode = { tag: tag ?? "p", children: [] };
      if (tag === "a") {
        inLink = true;
        const href = String(token.attrGet("href") ?? "");
        if (href && parser.validateLink(href)) node.href = href;
      }
      if (tag === "ol" && token.attrGet("start")) node.start = Number(token.attrGet("start"));
      children.push(node);
      stack.push(node.children);
    } else {
      switch (token.type) {
        case "inline": {
          for (const child of nodes(token.children ?? [])) children.push(child);
          break;
        }
        case "image": {
          // Only attachments may embed media. Never hotlink to third-party images.
          const href = String(token.attrGet("src") ?? "");
          const label = token.content || href || "";
          children.push(href && !inLink && parser.validateLink(href) ? { tag: "a", href, children: [label] } : label);
          break;
        }
        case "code_inline": {
          children.push({ tag: "code", children: [token.content] });
          break;
        }
        case "fence":
        case "code_block": {
          children.push({ tag: "pre", children: [{ tag: "code", children: [token.content] }] });
          break;
        }
        case "hr":
        case "hardbreak": {
          children.push({ tag: token.type === "hr" ? "hr" : "br", children: [] });
          break;
        }
        default: {
          children.push(token.type === "softbreak" ? "\n" : token.content);
        }
      }
    }
  }
  return root;
}

export const WORDPRESS_MAX_BODY = 100_000;

export function parseWordPressMarkdown(text: string): WordPressNode[] {
  if (text.length > WORDPRESS_MAX_BODY) return [];
  const tokens = parser.parse(text, {});
  // A single large reference definition can be expanded thousands of times.
  // Bound the combined URLs before building either preview or publication.
  let remaining = 4 * WORDPRESS_MAX_BODY;
  for (const token of tokens) {
    for (const child of token.children ?? []) {
      if (child.type !== "link_open" && child.type !== "image") continue;
      remaining -= String(child.attrGet(child.type === "image" ? "src" : "href") ?? "").length;
      if (remaining < 0) return [];
    }
  }
  return nodes(tokens);
}
