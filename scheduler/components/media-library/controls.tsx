import { useContext, type ComponentProps, useState } from "react";

import { useQuery } from "@tanstack/react-query";
import {
  Check,
  ChevronDown,
  Ellipsis,
  Folder,
  FolderInput,
  FolderPlus,
  Images,
  History,
  Layers3,
  MinusCircle,
  Pencil,
  Settings2,
  Trash2,
  X,
} from "lucide-react";

import { MediaContext } from "@/components/partner-context";
import { PartnerSettingsLink, usePartnerStatus } from "@/components/partner-library";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { UiCopy } from "@/components/ui-copy";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { cn } from "@/lib/utils";

import { useMediaRequest, type Album, type Shelf } from "./client";

// A menu can open a dialog. Returning focus to the old trigger would
// steal focus from the new dialog and break keyboard dismissal.
export function keepDialogFocus(event: Event) {
  if (document.activeElement?.closest("[role=dialog]")) event.preventDefault();
}

export type Prompt = {
  title: string;
  description?: string;
  label: string;
  value?: string;
  save: (value: string) => Promise<void>;
};
export function Confirm({ prompt, close }: { prompt: Prompt; close: () => void }) {
  const { copy } = useUiCopy();
  const [value, setValue] = useState(prompt.value ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const editing = prompt.value !== undefined;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}>
      <DialogContent showCloseButton={!busy} className="sm:max-w-sm">
        <DialogTitle>{prompt.title}</DialogTitle>
        <DialogDescription className={editing ? "sr-only" : ""}>
          {prompt.description || copy("Enter a name.")}
        </DialogDescription>
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            if (busy) return;
            setBusy(true);
            try {
              await prompt.save(value.trim());
              close();
            } catch (error_) {
              setError(copy((error_ as Error).message));
            } finally {
              setBusy(false);
            }
          }}>
          {editing && (
            <Label className="flex-col items-stretch">
              {copy("Name")}
              <Input
                aria-label={prompt.title}
                required
                value={value}
                onChange={(e) => setValue(e.target.value)}
                maxLength={160}
              />
            </Label>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" disabled={busy} variant="ghost" onClick={close}>
              {copy("Cancel")}
            </Button>
            <Button
              type="submit"
              disabled={busy || (editing && !value.trim())}
              variant={editing ? "default" : "destructive"}>
              {prompt.label}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function AlbumRail({
  albums,
  album,
  navigate,
  create,
  children,
  history,
  attention,
}: React.PropsWithChildren<ComponentProps<typeof Albums> & { history: () => void; attention?: boolean }>) {
  const { copy } = useUiCopy();
  const row =
    "flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-muted-foreground hover:bg-muted hover:text-foreground [&_svg]:size-4 [&_svg]:shrink-0 aria-[current=page]:bg-muted aria-[current=page]:text-foreground";
  return (
    <nav
      aria-label={copy("Albums")}
      className="sticky top-20 hidden max-h-[calc(100dvh-8.25rem)] overflow-y-auto rounded-2xl border bg-card p-2 lg:block">
      <button type="button" className={row} aria-current={album ? undefined : "page"} onClick={() => navigate("")}>
        <Images /> {copy("All media")}
      </button>
      <div className="mx-2 mt-2 mb-1 flex items-center justify-between border-t pt-2 text-xs font-medium text-muted-foreground">
        {copy("Albums")}
        <button
          type="button"
          className={cn(
            "cursor-pointer rounded p-1.5 hover:bg-muted hover:text-foreground",
            attention && "text-amber-600",
          )}
          aria-label={copy("Series history")}
          title={copy("Series history")}
          onClick={history}>
          <History className="size-3.5" />
        </button>
      </div>
      {children}
      {albums.map((a) => (
        <button
          type="button"
          key={a.id}
          className={row}
          aria-current={album?.id === a.id ? "page" : undefined}
          title={a.name}
          onClick={() => navigate(a.id)}>
          {a.series ? <Layers3 className="text-primary" /> : <Folder />}
          <span className="truncate">
            {a.name}
            {a.connected && <span className="block text-left text-[10px] text-muted-foreground">Simple Photo</span>}
            {a.imported && (
              <span className="block text-left text-[10px] text-muted-foreground">{copy("Simple Photo · copy")}</span>
            )}
          </span>
          <span className="ml-auto font-mono text-xs text-muted-foreground">
            {a.sections.reduce((sum, s) => sum + s._count.sectionAssets, 0)}
          </span>
        </button>
      ))}
      <button type="button" className={row} onClick={create}>
        <FolderPlus /> {copy("New album")}
      </button>
    </nav>
  );
}
export function Albums({
  albums,
  album,
  navigate,
  create,
}: {
  albums: Album[];
  album?: Album;
  navigate: (id: string) => void;
  create?: () => void;
}) {
  const { copy } = useUiCopy();
  // The composer picker already owns a modal focus trap. Keep the album
  // switcher inside it, including on mobile where the OS handles the list.
  if (!create)
    return (
      <select
        aria-label={copy("Choose album")}
        className="min-w-0 max-w-full truncate bg-card py-1 text-lg font-semibold tracking-tight"
        value={album?.id ?? ""}
        onChange={(event) => {
          const id = event.target.value;
          navigate(id);
        }}>
        <option value="">{copy("All media")}</option>
        {albums.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
            {a.connected ? " · Simple Photo" : ""}
          </option>
        ))}
      </select>
    );
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="flex min-w-0 items-center gap-2 rounded-lg py-1 text-lg font-semibold tracking-tight hover:text-foreground/80 focus-visible:ring-2 focus-visible:ring-ring sm:text-xl">
          <span className="truncate">{album?.name ?? copy("All media")}</span>
          <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        onCloseAutoFocus={keepDialogFocus}
        align="start"
        className="max-h-[70dvh] w-60 overflow-y-auto">
        <DropdownMenuItem onSelect={() => navigate("")}>
          <Images />
          {copy("All media")}
          {!album && <Check className="ml-auto" />}
        </DropdownMenuItem>
        {albums.map((a) => (
          <DropdownMenuItem key={a.id} onSelect={() => navigate(a.id)}>
            {a.series ? <Layers3 className="text-primary" /> : <Folder />}
            <span className="truncate">
              {a.name}
              {a.connected && <span className="block text-left text-[10px] text-muted-foreground">Simple Photo</span>}
              {a.imported && (
                <span className="block text-left text-[10px] text-muted-foreground">{copy("Simple Photo · copy")}</span>
              )}
            </span>
            {a.id === album?.id && <Check className="ml-auto" />}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={create}>
          <FolderPlus />
          {copy("New album")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function Options({
  album,
  settings,
  rename,
  remove,
}: {
  album?: Album;
  settings: () => void;
  rename: () => void;
  remove: () => void;
}) {
  const { copy } = useUiCopy();
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="icon" className="size-9" aria-label={copy("Media options")}>
          <Ellipsis />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent onCloseAutoFocus={keepDialogFocus} align="end">
        <DropdownMenuItem onSelect={settings}>
          <Settings2 />
          {copy("Media settings")}
        </DropdownMenuItem>
        {album && !album.unsorted && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={rename}>
              <Pencil />
              {copy("Rename album")}
            </DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onSelect={remove}>
              <Trash2 />
              {copy("Delete album")}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// Storage limits are binary. Show them with the unit people expect.
function formatSize(bytes: number, locale: string) {
  const mib = bytes / 1_048_576;
  const [value, unit] =
    mib >= 1024 ? [mib / 1024, "gigabyte"] : mib >= 1 || !bytes ? [mib, "megabyte"] : [bytes / 1024, "kilobyte"];
  return new Intl.NumberFormat(locale, { style: "unit", unit, maximumFractionDigits: 1 }).format(value);
}

export function Settings({ data, close, refresh }: { data: Shelf; close: () => void; refresh: () => Promise<void> }) {
  const { copy, locale } = useUiCopy();
  const mediaRequest = useMediaRequest();
  const connection = usePartnerStatus().status.data;
  const team = useContext(MediaContext)?.workspaceId;
  const connectionId = !team && connection?.connected ? connection.connection?.id : null;
  const sharing = useQuery({
    queryKey: ["media-sharing", connectionId],
    enabled: !!connectionId,
    queryFn: () => mediaRequest<{ enabled: boolean }>({ action: "share", connectionId }),
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  async function save(action: string, enabled: boolean) {
    setError("");
    setSaving(true);
    try {
      await mediaRequest({ action, enabled, connectionId });
      await (action === "share" ? sharing.refetch() : refresh());
    } catch (error_) {
      setError(copy((error_ as Error).message));
    } finally {
      setSaving(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto text-sm">
        <DialogTitle>{copy("Media settings")}</DialogTitle>
        <DialogDescription className="sr-only">{copy("Manage analysis, storage and sharing.")}</DialogDescription>
        <label className="flex items-center justify-between gap-5">
          <span>
            <strong>{copy("Analyze uploads with AI")}</strong>
            <span className="mt-1 block text-muted-foreground">
              {copy("Allow AI providers to analyze photos and sampled video frames for descriptions and sorting.")}
            </span>
          </span>
          <Switch disabled={saving} checked={!!data.consent} onCheckedChange={(v) => save("consent", v)} />
        </label>
        <div className="space-y-1 border-t pt-4">
          <h3 className="font-semibold">{copy("Usage")}</h3>
          <p>
            {copy("{{used}} of {{limit}} used · {{perFile}} per file", {
              used: formatSize(data.storageBytes, locale),
              limit: formatSize(data.storageMiB * 1_048_576, locale),
              perFile: formatSize(100 * 1_048_576, locale),
            })}
          </p>
          <p>
            {copy("{{remaining, number}} of {{limit, number}} analyses left this month", {
              remaining: data.ai.monthlyRemaining,
              limit: data.ai.monthlyLimit,
            })}
          </p>
        </div>
        {!team && <PartnerSettingsLink />}
        {connectionId && sharing.data && (
          <label className="flex items-center justify-between gap-4">
            {copy("Allow Simple Photo to browse and copy my SimplePost media")}
            <Switch disabled={saving} checked={sharing.data.enabled} onCheckedChange={(v) => save("share", v)} />
          </label>
        )}
        {(error || sharing.error) && (
          <p role="alert" className="text-destructive">
            {error || copy(sharing.error?.message ?? "")}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}

type SelectionProps = {
  series: () => void;
  album?: Album;
  albums: Album[];
  count: number;
  picker: boolean;
  max: number;
  busy: boolean;
  ready: boolean;
  clear: () => void;
  submit?: () => void;
  remove: () => void;
  erase: () => void;
  create: () => void;
  file: (section: string, move: boolean) => Promise<void>;
};
export function Selection(props: SelectionProps) {
  const { picker, album, albums, count, busy, max } = props;
  const { copy } = useUiCopy();
  const [filing, setFiling] = useState(false);
  const [error, setError] = useState("");
  const [destination, setDestination] = useState("");
  async function file(move: boolean) {
    setError("");
    try {
      await props.file(destination, move);
      setFiling(false);
    } catch (error_) {
      setError(copy((error_ as Error).message));
    }
  }
  return (
    <div
      className={cn(
        "pointer-events-none inset-x-0 z-30 flex justify-center px-2",
        picker ? "sticky bottom-2 mt-3" : "fixed bottom-[max(1.25rem,env(safe-area-inset-bottom))]",
      )}>
      <div className="pointer-events-auto flex max-w-full items-center gap-1 whitespace-nowrap rounded-full border border-foreground/20 bg-card py-1.5 pr-2 pl-3 shadow-xl motion-safe:animate-in motion-safe:slide-in-from-bottom-2 sm:gap-2 sm:pl-5">
        <span className="text-xs tabular-nums sm:text-sm" role="status">
          {copy("{{count, number}} selected", { count })}
        </span>
        {!picker && (
          <>
            <Button
              type="button"
              disabled={busy || count > 1000}
              variant="ghost"
              size="sm"
              className="rounded-full px-2"
              aria-label={copy("Organize selection")}
              onClick={() => setFiling(true)}>
              <FolderInput />
              <span className="hidden sm:inline">{copy("Organize")}</span>
            </Button>
            <Button
              type="button"
              className="hidden rounded-full sm:inline-flex"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={props.series}>
              {copy("Create Post Series")}
            </Button>
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  disabled={busy || count > 1000}
                  variant="ghost"
                  size="icon"
                  className="size-8 rounded-full"
                  aria-label={copy("More selection actions")}>
                  <Ellipsis />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent onCloseAutoFocus={keepDialogFocus}>
                <DropdownMenuItem className="sm:hidden" onSelect={props.series}>
                  {copy("Create Post Series")}
                </DropdownMenuItem>
                {album && !album.unsorted && (
                  <DropdownMenuItem onSelect={props.remove}>
                    <MinusCircle />
                    {copy("Remove from album")}
                  </DropdownMenuItem>
                )}
                {!album?.connected && (
                  <DropdownMenuItem variant="destructive" onSelect={props.erase}>
                    <Trash2 />
                    {copy("Delete files")}
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        )}
        {props.submit && (
          <Button
            type="button"
            size="sm"
            className="rounded-full px-3 text-xs sm:text-sm"
            disabled={busy || !props.ready || count > max}
            onClick={props.submit}>
            {count > 1000
              ? copy("Max {{limit, number}}", { limit: 1000 })
              : count > max
                ? copy("Max {{limit, number}}", { limit: max })
                : picker
                  ? copy("Attach")
                  : copy("Use in post")}
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="rounded-full px-2 text-xs"
          aria-label={copy("Clear selection")}
          onClick={props.clear}>
          <X className="hidden sm:block" />
          <UiCopy
            source="Clear<part1> selection</part1>"
            components={{ part1: <span className="hidden sm:inline" /> }}
          />
        </Button>
      </div>
      {filing && (
        <Dialog open onOpenChange={setFiling}>
          <DialogContent className="text-sm sm:max-w-sm">
            <DialogTitle>{copy("Organize selection")}</DialogTitle>
            <DialogDescription>
              {album && !album.unsorted
                ? copy("Move these files or keep them in both albums.")
                : copy("Choose an album and section for the selected files.")}
            </DialogDescription>
            <Button
              className="justify-start"
              variant="outline"
              onClick={() => {
                setFiling(false);
                props.create();
              }}>
              <FolderPlus />
              {copy("New album")}
            </Button>
            {albums.some((a) => !a.unsorted || a.id === album?.id) && (
              <>
                <select
                  aria-label={copy("Destination")}
                  className="w-full min-w-0 rounded-lg border bg-background p-2"
                  value={destination}
                  onChange={(e) => setDestination(e.target.value)}>
                  <option value="">{copy("Choose destination")}</option>
                  {albums
                    .filter((a) => !a.unsorted || a.id === album?.id)
                    .map((a) => (
                      <optgroup key={a.id} label={a.name}>
                        {a.sections.map((s) => (
                          <option key={s.id} value={s.id}>
                            {a.name}
                            {s.title ? " / " + s.title : a.sections.length > 1 ? " / " + copy("Main") : ""}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                </select>
                {error && <p role="alert">{error}</p>}
                <div className="flex justify-end gap-2">
                  {!album?.sections.some((s) => s.id === destination) && (
                    <Button
                      disabled={!destination || busy}
                      variant={album ? "outline" : "default"}
                      onClick={() => file(false)}>
                      {copy("Add to album")}
                    </Button>
                  )}
                  {album && (
                    <Button disabled={!destination || busy} onClick={() => file(true)}>
                      {copy("Move")}
                    </Button>
                  )}
                </div>
              </>
            )}
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
