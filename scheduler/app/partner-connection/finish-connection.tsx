"use client";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { useEffect, useRef } from "react";

import { Button } from "@/components/ui/button";
// Complete the browser round trip in the session that started it. The button also works without JavaScript.
export function FinishConnection({ ticket }: { ticket: string }) {
  const { copy } = useUiCopy();
  const form = useRef<HTMLFormElement>(null);
  const submitted = useRef(false);
  useEffect(() => {
    if (!submitted.current) {
      submitted.current = true;
      form.current?.requestSubmit();
    }
  }, []);
  return (
    <form ref={form} method="post" action="/api/partner-link/manage">
      <input type="hidden" name="action" value="finish" />
      <input type="hidden" name="ticket" value={ticket} />
      <Button type="submit">{copy("Finish connecting")}</Button>
    </form>
  );
}
