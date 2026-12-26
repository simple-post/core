import { useContext, type ReactNode } from "react";

import { LoaderCircle, Sparkles, UserRound } from "lucide-react";

import { MediaContext } from "@/components/partner-context";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { cn } from "@/lib/utils";

export function ChatMessage({ user = false, children }: { user?: boolean; children: ReactNode }) {
  const avatar = useContext(MediaContext)?.avatar;
  const { copy } = useUiCopy();
  return (
    <li className={cn("flex items-start gap-2 text-sm", user && "flex-row-reverse")}>
      <Avatar aria-hidden className="mt-0.5 size-6">
        {user && avatar && <AvatarImage src={avatar} alt="" />}
        <AvatarFallback className={user ? "bg-secondary" : "bg-primary/15 text-primary"}>
          {user ? <UserRound className="size-3.5" /> : <Sparkles className="size-3.5" />}
        </AvatarFallback>
      </Avatar>
      <div
        className={cn(
          "min-w-0 whitespace-pre-wrap break-words leading-relaxed",
          user && "rounded-2xl rounded-tr-sm bg-secondary px-3 py-2",
        )}>
        <span className="sr-only">{user ? copy("You") : copy("Media assistant")}</span>
        {children}
      </div>
    </li>
  );
}

export function PendingReply() {
  const { copy } = useUiCopy();
  return (
    <ChatMessage>
      <span role="status" className="inline-flex items-center gap-2 text-xs text-muted-foreground">
        <LoaderCircle aria-hidden className="size-3.5 motion-safe:animate-spin" />
        {copy("Looking through the album…")}
      </span>
    </ChatMessage>
  );
}
