export function workspaceHref(path: string, id?: string | null) {
  return id ? `${path}${path.includes("?") ? "&" : "?"}workspace=${encodeURIComponent(id)}` : path;
}
