import { sourceCopy, type SourceCopy } from "@/lib/i18n/source-copy";

import type { Album, Item } from "./client";

export function statusLabel(status: string, copy: SourceCopy = sourceCopy) {
  if (status === "ready") return copy("Ready");
  if (status === "processing") return copy("Processing");
  if (status === "failed") return copy("Failed");
  return status;
}

export function gallerySections(items: Item[], album?: Album) {
  if (!album) return [{ id: "", title: "", files: items }];
  const groups = new Map<string, { item: Item; order: number }[]>();
  for (const item of items) {
    for (const membership of item.memberships) {
      if (membership.albumId !== album.id) continue;
      const group = groups.get(membership.sectionId) ?? [];
      group.push({ item, order: membership.order });
      groups.set(membership.sectionId, group);
    }
  }
  return album.sections.map((section) => ({
    ...section,
    files: (groups.get(section.id) ?? []).sort((a, b) => a.order - b.order).map((entry) => entry.item),
  }));
}

export function selectRange(order: string[], selected: string[], anchor: string, id: string, shift: boolean) {
  const start = order.indexOf(anchor),
    end = order.indexOf(id);
  if (shift && start !== -1 && end !== -1) {
    const range = order.slice(Math.min(start, end), Math.max(start, end) + 1);
    return [...new Set([...selected, ...range])];
  }
  return selected.includes(id) ? selected.filter((key) => key !== id) : [...selected, id];
}

export function insertionAnchor(files: Item[], index: number, moving: string[]) {
  return files.slice(index).find((item) => !moving.includes(item.id))?.id;
}
