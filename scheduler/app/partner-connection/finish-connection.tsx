"use client";
import { useEffect, useRef } from "react";
// Complete the browser round trip in the session that started it. The button also works without JavaScript.
export function FinishConnection({ ticket }: { ticket: string }) {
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
      <button type="submit" className="rounded border px-4 py-2">
        Finish connecting
      </button>
    </form>
  );
}
