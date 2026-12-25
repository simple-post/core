// The host's OAuth connection identifies the user. Shared hooks only need to know that
// somebody is signed in, and a stable key for their caches.
export const WIDGET_USER_ID = "mcp";
const session = { data: { user: { id: WIDGET_USER_ID } } };

export function useSession() {
  return session;
}
