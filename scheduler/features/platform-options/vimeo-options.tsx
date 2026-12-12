"use client";

import { useId } from "react";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

interface VimeoOptionsProps {
  options?: { title?: unknown; description?: unknown; privacyStatus?: unknown };
  update: (key: "title" | "description" | "privacyStatus", value?: string) => void;
}

export function VimeoOptions({ options = {}, update }: VimeoOptionsProps) {
  const id = useId();
  const { copy } = useUiCopy();
  return (
    <>
      <div>
        <Label htmlFor={`${id}-privacy`}>{copy("Privacy Status")}</Label>
        <Select
          value={typeof options.privacyStatus === "string" ? options.privacyStatus : "private"}
          onValueChange={(value) => update("privacyStatus", value)}>
          <SelectTrigger id={`${id}-privacy`} className="mt-1 border-border">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="private">{copy("Private")}</SelectItem>
            <SelectItem value="unlisted">{copy("Unlisted")}</SelectItem>
            <SelectItem value="public">{copy("Public")}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div>
        <Label htmlFor={`${id}-title`}>{copy("Video title")}</Label>
        <Input
          id={`${id}-title`}
          className="mt-1 border-border"
          value={typeof options.title === "string" ? options.title : ""}
          onChange={(event) => update("title", event.target.value || undefined)}
        />
      </div>
      <div>
        <Label htmlFor={`${id}-description`}>{copy("Video description")}</Label>
        <Textarea
          id={`${id}-description`}
          className="mt-1 border-border"
          value={typeof options.description === "string" ? options.description : ""}
          onChange={(event) => update("description", event.target.value || undefined)}
        />
      </div>
    </>
  );
}
