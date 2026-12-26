"use client";

import { useMemo, useState } from "react";

import { ArrowDown, ArrowUp, ChevronRight, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { CategoryColorPicker } from "@/components/scheduling/category-color-picker";
import { CategoryDot } from "@/components/scheduling/category-dot";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { Input } from "@/components/ui/input";
import { useCategories, useCategoryMutations, type PostingSlotScopeConfig } from "@/hooks/use-scheduling";
import {
  CATEGORY_COLORS,
  CATEGORY_NAME_MAX_LENGTH,
  MAX_CATEGORIES_PER_SCOPE,
  type CategoryColor,
  type PostCategorySummary,
  type PostCategoryWithCounts,
} from "@/lib/categories/constants";
import { movePositions, sortCategories } from "@/lib/categories/reorder";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { cn } from "@/lib/utils";

function CategoryRow({
  category,
  index,
  count,
  scopes,
  canEdit,
  busy,
  onMove,
  onDelete,
  onUpdate,
}: {
  category: PostCategoryWithCounts;
  index: number;
  count: number;
  scopes: PostingSlotScopeConfig[];
  canEdit: boolean;
  busy: boolean;
  onMove: (direction: "up" | "down") => void;
  onDelete: () => void;
  onUpdate: (input: { name?: string; color?: CategoryColor; paused?: boolean; shuffle?: boolean }) => Promise<boolean>;
}) {
  const { copy } = useUiCopy();
  const confirm = useConfirm();
  const [expanded, setExpanded] = useState(false);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(category.name);
  const [color, setColor] = useState<CategoryColor>(category.color);
  const hasOwnSlots = scopes.some(
    (scope) => scope.categoryId === category.id && scope.slots.some((slot) => slot.weekdays.length > 0),
  );
  const panelId = `category-panel-${category.id}`;

  return (
    <li className="@container rounded-lg border border-border bg-background/40">
      <div className="flex flex-col p-1.5 @md:flex-row @md:items-center @md:gap-1">
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={panelId}
          onClick={() => setExpanded((value) => !value)}
          className="flex min-h-9 min-w-0 flex-1 flex-wrap items-center gap-2 rounded-md px-2 text-start outline-none hover:bg-secondary focus-visible:ring-[3px] focus-visible:ring-primary/30">
          <ChevronRight
            className={cn(
              "size-4 shrink-0 text-muted-foreground transition-transform rtl:rotate-180",
              expanded && "rotate-90 rtl:rotate-90",
            )}
            aria-hidden
          />
          <CategoryDot color={category.color} />
          <span className="min-w-0 max-w-full truncate text-sm font-medium">{category.name}</span>
          {category.paused ? (
            <span className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground">
              {copy("Paused")} · {category.postCounts?.scheduled ?? 0}
            </span>
          ) : null}
          {category.shuffle ? (
            <span className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground">
              {copy("Shuffle")}
            </span>
          ) : null}
          {hasOwnSlots ? (
            <span className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground">
              {copy("Own slots")}
            </span>
          ) : null}
        </button>
        {canEdit ? (
          <div className="flex shrink-0 items-center justify-end">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-8"
              disabled={busy || index === 0}
              aria-label={copy("Move {{name}} up", { name: category.name })}
              onClick={() => onMove("up")}>
              <ArrowUp className="size-4" aria-hidden />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-8"
              disabled={busy || index === count - 1}
              aria-label={copy("Move {{name}} down", { name: category.name })}
              onClick={() => onMove("down")}>
              <ArrowDown className="size-4" aria-hidden />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-8"
              disabled={busy}
              aria-label={copy("Edit {{name}}", { name: category.name })}
              onClick={() => {
                setName(category.name);
                setColor(category.color);
                setEditing((value) => !value);
              }}>
              <Pencil className="size-4" aria-hidden />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-8 text-muted-foreground hover:text-destructive"
              disabled={busy}
              aria-label={copy("Delete {{name}}", { name: category.name })}
              onClick={onDelete}>
              <Trash2 className="size-4" aria-hidden />
            </Button>
          </div>
        ) : null}
      </div>

      {editing && canEdit ? (
        <form
          className="space-y-3 border-t border-border p-3"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!name.trim()) return;
            if (await onUpdate({ name: name.trim(), color })) setEditing(false);
          }}>
          <Input
            aria-label={copy("Category name")}
            value={name}
            maxLength={CATEGORY_NAME_MAX_LENGTH}
            onChange={(event) => setName(event.target.value)}
            className="h-9"
          />
          <CategoryColorPicker value={color} onChange={setColor} disabled={busy} />
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={busy || !name.trim()}>
              {copy("Save")}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>
              {copy("Cancel")}
            </Button>
          </div>
        </form>
      ) : null}

      {expanded ? (
        <div id={panelId} className="space-y-4 border-t border-border p-3">
          {canEdit ? (
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant={category.paused ? "default" : "outline"}
                disabled={busy}
                onClick={() => {
                  if (!category.paused) {
                    void onUpdate({ paused: true });
                    return;
                  }
                  confirm(
                    [
                      copy("Scheduled posts on hold") + " · " + (category.postCounts?.scheduled ?? 0),
                      copy(
                        "Overdue posts move to their next free posting slots. Posts without a free slot publish right away.",
                      ),
                    ].join("\n"),
                    () => void onUpdate({ paused: false }),
                  );
                }}>
                {category.paused ? copy("Resume category") : copy("Pause category")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant={category.shuffle ? "default" : "outline"}
                disabled={busy}
                onClick={() => void onUpdate({ shuffle: !category.shuffle })}>
                {category.shuffle ? copy("Shuffle on") : copy("Shuffle off")}
              </Button>
            </div>
          ) : null}
          <p className="text-xs text-muted-foreground">
            {copy(
              "Pause holds scheduled posts in this category until you resume it. Shuffle picks a random upcoming slot instead of the soonest one.",
            )}
          </p>
        </div>
      ) : null}
    </li>
  );
}

export function CategoriesSettings({
  workspaceId,
  scopes,
  canEdit,
}: {
  workspaceId: string | null;
  scopes: PostingSlotScopeConfig[];
  canEdit: boolean;
}) {
  const { copy } = useUiCopy();
  const { data, isLoading, error } = useCategories(workspaceId);
  const { create, update, remove } = useCategoryMutations(workspaceId);
  const categories = useMemo(() => sortCategories(data ?? []), [data]);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const duplicate = categories.some((category) => category.name.trim().toLowerCase() === newName.trim().toLowerCase());
  const [newColor, setNewColor] = useState<CategoryColor>("blue");
  const [deleting, setDeleting] = useState<PostCategorySummary | null>(null);
  const [reordering, setReordering] = useState(false);
  const busy = create.isPending || update.isPending || remove.isPending || reordering;
  const atLimit = categories.length >= MAX_CATEGORIES_PER_SCOPE;

  const fail = (fallback: string) => (cause: unknown) => toast.error(cause instanceof Error ? cause.message : fallback);

  const addCategory = async () => {
    const name = newName.trim();
    if (!name || duplicate) return;
    try {
      await create.mutateAsync({ name, color: newColor });
      setNewName("");
      setAdding(false);
      // Offer the next unused color so consecutive categories look different.
      const used = new Set([...categories.map((category) => category.color), newColor]);
      setNewColor(CATEGORY_COLORS.find((color) => !used.has(color)) ?? "slate");
      toast.success(copy("Category created"));
    } catch (error_) {
      fail(copy("Failed to create category"))(error_);
    }
  };

  const move = async (id: string, direction: "up" | "down") => {
    const changes = movePositions(categories, id, direction);
    if (changes.length === 0) return;
    setReordering(true);
    try {
      await Promise.all(changes.map((change) => update.mutateAsync(change)));
    } catch (error_) {
      fail(copy("Failed to update category"))(error_);
    } finally {
      setReordering(false);
    }
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{copy("Saved automatically")}</p>
      {isLoading ? <p className="text-sm text-muted-foreground">{copy("Loading categories…")}</p> : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error.message}
        </p>
      ) : null}
      {!isLoading && !error && categories.length === 0 ? (
        <p className="text-sm text-muted-foreground">{copy("No categories yet.")}</p>
      ) : null}

      {categories.length > 0 ? (
        <ul className="space-y-2">
          {categories.map((category, index) => (
            <CategoryRow
              key={category.id}
              category={category}
              index={index}
              count={categories.length}
              scopes={scopes}
              canEdit={canEdit}
              busy={busy}
              onMove={(direction) => void move(category.id, direction)}
              onDelete={() => setDeleting(category)}
              onUpdate={async (input) => {
                try {
                  await update.mutateAsync({ id: category.id, ...input });
                  toast.success(copy("Category updated"));
                  return true;
                } catch (error_) {
                  fail(copy("Failed to update category"))(error_);
                  return false;
                }
              }}
            />
          ))}
        </ul>
      ) : null}

      {canEdit && !adding && (
        <Button type="button" size="sm" variant="outline" disabled={busy || atLimit} onClick={() => setAdding(true)}>
          <Plus className="size-4" />
          {copy("Add category")}
        </Button>
      )}
      {canEdit && adding ? (
        <form
          className="space-y-3 rounded-lg border border-dashed border-border p-3"
          onSubmit={(event) => {
            event.preventDefault();
            void addCategory();
          }}>
          <div className="flex items-center gap-2">
            <Input
              aria-label={copy("New category name")}
              placeholder={copy("New category name")}
              value={newName}
              maxLength={CATEGORY_NAME_MAX_LENGTH}
              disabled={busy || atLimit}
              onChange={(event) => setNewName(event.target.value)}
              className="h-9"
            />
            <Button
              type="submit"
              size="sm"
              disabled={busy || atLimit || duplicate || !newName.trim()}
              className="shrink-0 gap-1.5">
              <Plus className="size-3.5" aria-hidden />
              {copy("Add category")}
            </Button>
          </div>
          {duplicate && (
            <p role="alert" className="text-sm text-destructive">
              {copy("A category with this name already exists.")}
            </p>
          )}
          <CategoryColorPicker value={newColor} onChange={setNewColor} disabled={busy || atLimit} />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => {
              setAdding(false);
              setNewName("");
            }}>
            {copy("Cancel")}
          </Button>
          {atLimit ? (
            <p className="text-xs text-muted-foreground">
              {copy("You can have up to {{count}} categories.", { count: MAX_CATEGORIES_PER_SCOPE })}
            </p>
          ) : null}
        </form>
      ) : null}

      <AlertDialog open={deleting !== null} onOpenChange={(open) => !open && !remove.isPending && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{copy("Delete category?")}</AlertDialogTitle>
            <AlertDialogDescription>
              {copy(
                "Posts in {{name}} become uncategorized and its posting slots are removed. The posts themselves are not deleted.",
                { name: deleting?.name ?? "" },
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={remove.isPending}>{copy("Cancel")}</AlertDialogCancel>
            <AlertDialogAction
              disabled={remove.isPending}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={async (event) => {
                event.preventDefault();
                if (!deleting) return;
                try {
                  await remove.mutateAsync(deleting.id);
                  toast.success(copy("Category deleted"));
                  setDeleting(null);
                } catch (error_) {
                  fail(copy("Failed to delete category"))(error_);
                }
              }}>
              {remove.isPending ? copy("Deleting...") : copy("Delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
