import { Fragment, type ReactNode } from "react";

// Assistant replies use a little Markdown. Build React nodes only, never HTML.
// Unclosed markers stay literal, so partially received text is safe.
function inline(text: string): ReactNode {
  const parts = text.split(/\*\*(?=\S)([^\n]*?\S)\*\*/);
  if (parts.length === 1) return text;
  return parts.map((part, i) => (i % 2 ? <strong key={i}>{part}</strong> : <Fragment key={i}>{part}</Fragment>));
}

const marker = /^\s*(?:[-*•]|(\d{1,3})[.)])\s+(.*)$/;

export function ReplyText({ text }: { text: string }) {
  const blocks: { lines: string[]; list?: "ul" | "ol"; start?: number }[] = [];
  for (const line of text.split("\n")) {
    const match = marker.exec(line);
    const list = match ? (match[1] ? "ol" : "ul") : undefined;
    const last = blocks.at(-1);
    if (last && last.list === list) last.lines.push(match ? match[2] : line);
    else blocks.push({ lines: [match ? match[2] : line], list, start: match?.[1] ? Number(match[1]) : undefined });
  }
  return blocks.map((block, i) => {
    if (!block.list) return <Fragment key={i}>{inline(block.lines.join("\n"))}</Fragment>;
    const List = block.list;
    return (
      <List
        key={i}
        start={block.start}
        className={"whitespace-normal pl-5 " + (List === "ol" ? "list-decimal" : "list-disc")}>
        {block.lines.map((line, j) => (
          <li key={j}>{inline(line)}</li>
        ))}
      </List>
    );
  });
}
