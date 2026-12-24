import { describeDisplayMessage } from "./display-message";
import { telegramMarkdown } from "./telegram-markdown";

/** Telegram's HTML subset is deliberately smaller than browser HTML. */
const tags = new Set([
  "b",
  "strong",
  "i",
  "em",
  "u",
  "ins",
  "s",
  "strike",
  "del",
  "span",
  "tg-spoiler",
  "a",
  "tg-emoji",
  "code",
  "pre",
  "blockquote",
  "tg-time",
]);
const entities: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"' };
const literals: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };
const escapeLiterals = (text: string) => text.replaceAll(/[&<>]/g, (character) => literals[character]);

/**
 * HTML for text sent without a chosen format. Telegram's own tags and entities
 * keep working; any other &, < or > is shown as typed instead of making
 * Telegram refuse the message. Unbalanced tags are shown as typed too.
 */
export function telegramDefaultHtml(text: string): string {
  if (!telegramText(text, "HTML").error) return text;
  const escaped = text.replaceAll(
    /<\/?([a-zA-Z-]+)(?:\s+[\w-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'))?)*\s*>|&(?:#[xX][\da-fA-F]+|#\d+|lt|gt|amp|quot);|[&<>]/g,
    (token, tag?: string) => ((tag ? tags.has(tag.toLowerCase()) : token.length > 1) ? token : escapeLiterals(token)),
  );
  return telegramText(escaped, "HTML").error ? escapeLiterals(text) : escaped;
}

export function telegramText(text: string, mode?: string): { text: string; error?: string; warning?: string } {
  if (!mode) return { text };
  if (mode !== "HTML") return telegramMarkdown(text, mode === "Markdown");
  const stack: string[] = [];
  let output = "";
  const invalid = () =>
    describeDisplayMessage(
      {
        text: output,
        error:
          "Telegram HTML is invalid or unsupported. Balance formatting tags, escape literal <, > and & as &lt;, &gt; and &amp;, and use Telegram-supported tags and attributes.",
      },
      "Telegram HTML is invalid or unsupported. Balance formatting tags, escape literal <, > and & as &lt;, &gt; and &amp;, and use Telegram-supported tags and attributes.",
    );
  for (let index = 0; index < text.length; ) {
    switch (text[index]) {
      case "<": {
        const token = /^<(\/)?([a-z-]+)((?:\s+[\w-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'))?)*)\s*>/i.exec(text.slice(index));
        if (!token) return invalid();
        const [, closing, rawTag, attributes] = token;
        const tag = rawTag.toLowerCase();
        if (!tags.has(tag)) return invalid();
        if (closing) {
          if (attributes.trim() || stack.pop() !== tag) return invalid();
        } else {
          const allowed: Record<string, RegExp> = {
            a: /^\s+href\s*=\s*(?:"[^"<>]+"|'[^'<>]+')\s*$/i,
            span: /^\s+class\s*=\s*(?:"tg-spoiler"|'tg-spoiler')\s*$/i,
            "tg-emoji": /^\s+emoji-id\s*=\s*(?:"\d+"|'\d+')\s*$/i,
            code: /^(?:\s+class\s*=\s*(?:"language-[\w+-]+"|'language-[\w+-]+'))?\s*$/i,
            blockquote: /^(?:\s+expandable)?\s*$/i,
            "tg-time": /^\s+unix\s*=\s*(?:"\d+"|'\d+')(?:\s+format\s*=\s*(?:"[^"]+"|'[^']+'))?\s*$/i,
          };
          if (allowed[tag] ? !allowed[tag].test(attributes) : !!attributes.trim()) return invalid();
          if ((tag === "pre" || tag === "code") && stack.some((parent) => parent !== "pre")) return invalid();
          stack.push(tag);
        }
        index += token[0].length;

        break;
      }
      case "&": {
        const entity = /^&(#(?:x|X)[\da-fA-F]+|#\d+|lt|gt|amp|quot);/.exec(text.slice(index));
        if (!entity) return invalid();
        const key = entity[1];
        const point = key.startsWith("#")
          ? Number.parseInt(key.slice(/^#x/i.test(key) ? 2 : 1), /^#x/i.test(key) ? 16 : 10)
          : undefined;
        if (
          point !== undefined &&
          (!Number.isFinite(point) || point > 1_114_111 || point === 0 || (point >= 55_296 && point <= 57_343))
        )
          return invalid();
        output += point === undefined ? entities[key] : String.fromCodePoint(point);
        index += entity[0].length;

        break;
      }
      case ">": {
        return invalid();
      }
      default: {
        output += text[index++];
      }
    }
  }
  return stack.length > 0 ? invalid() : { text: output };
}
