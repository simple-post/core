"use client";

import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useUiTranslation } from "@/lib/i18n/client";

export function MisskeyOptions({
  id,
  options,
  update,
}: {
  id: string;
  options: Record<string, unknown>;
  update: (key: string, value: unknown) => void;
}) {
  const { t } = useUiTranslation();

  return (
    <div className="space-y-3">
      <div>
        <Label htmlFor={`${id}-visibility`}>{t("audience")}</Label>
        <Select
          value={typeof options.visibility === "string" ? options.visibility : "public"}
          onValueChange={(value) => update("visibility", value)}>
          <SelectTrigger id={`${id}-visibility`} className="mt-1">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="public">{t("audiencePublic")}</SelectItem>
            <SelectItem value="home">{t("misskeyHome")}</SelectItem>
            <SelectItem value="followers">{t("audienceFollowers")}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div>
        <Label htmlFor={`${id}-spoiler`}>{t("mastodonWarning")}</Label>
        <Input
          id={`${id}-spoiler`}
          maxLength={100}
          className="mt-1"
          value={typeof options.spoilerText === "string" ? options.spoilerText : ""}
          onChange={(event) => update("spoilerText", event.target.value || undefined)}
        />
      </div>
      <div className="flex items-center gap-2">
        <Checkbox
          id={`${id}-local`}
          checked={options.localOnly === true}
          onCheckedChange={(value) => update("localOnly", value === true)}
        />
        <Label htmlFor={`${id}-local`}>{t("misskeyLocal")}</Label>
      </div>
      <div className="flex items-center gap-2">
        <Checkbox
          id={`${id}-sensitive`}
          checked={options.sensitive === true}
          onCheckedChange={(value) => update("sensitive", value === true)}
        />
        <Label htmlFor={`${id}-sensitive`}>{t("mastodonSensitive")}</Label>
      </div>
    </div>
  );
}
