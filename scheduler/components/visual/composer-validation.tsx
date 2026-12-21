import { AlertTriangle, Info } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ValidationIssueList } from "@/components/validation-issue-list";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { DisplayAccount } from "@/lib/validation/issue-display";

import type { ValidationIssue } from "@simple-post/sdk";

export function ComposerValidation({
  errors,
  warnings,
  accounts,
  failure,
  onFitImages,
}: {
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  accounts?: DisplayAccount[];
  failure?: string | null;
  onFitImages?: () => void;
}) {
  const { copy } = useUiCopy();
  const skips = warnings.filter((issue) =>
    ["first_comment_permission_required", "first_comment_story_unsupported", "first_comment_not_supported"].includes(
      issue.code,
    ),
  );
  const tips = warnings.filter((issue) => !skips.includes(issue));
  const fitImages = onFitImages && (
    <Button type="button" variant="outline" size="sm" onClick={onFitImages}>
      {copy("Fit images…")}
    </Button>
  );

  return (
    <div className="space-y-3" aria-live="polite">
      {failure && (
        <div className="p-3 rounded-lg border border-destructive/30 bg-destructive/10 text-sm">
          <div className="flex items-center gap-1.5 text-destructive">
            <AlertTriangle className="h-3.5 w-3.5" />
            <p className="font-medium">{copy("Something went wrong")}</p>
          </div>
          <p className="mt-1 text-muted-foreground">{failure}</p>
        </div>
      )}
      {errors.length > 0 && (
        <div className="p-3 rounded-lg border border-destructive/30 bg-destructive/10 text-sm space-y-1">
          <div className="flex items-center gap-1.5 text-destructive">
            <AlertTriangle className="h-3.5 w-3.5" />
            <p className="font-medium">{copy("Blocks publishing")}</p>
          </div>
          {fitImages}
          <ValidationIssueList issues={errors} accounts={accounts} className="pt-1" />
        </div>
      )}
      {skips.length > 0 && (
        <div className="rounded-lg border border-border bg-secondary/40 p-3 text-sm">
          <p className="font-medium">{copy("Will be skipped")}</p>
          <ValidationIssueList issues={skips} accounts={accounts} />
        </div>
      )}
      {tips.length > 0 && (
        <div className="p-3 rounded-lg border border-border bg-card text-sm space-y-1">
          <div className="flex items-center gap-1.5 text-foreground">
            <Info className="h-3.5 w-3.5" />
            <p className="font-medium">{copy("Tips")}</p>
          </div>
          {errors.length === 0 && fitImages}
          <ValidationIssueList issues={tips} accounts={accounts} className="pt-1" />
        </div>
      )}
    </div>
  );
}
