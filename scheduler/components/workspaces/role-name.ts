import type { SourceCopy } from "@/lib/i18n/source-copy";

export function roleName(copy: SourceCopy, role: string) {
  switch (role) {
    case "Admin": {
      return copy("Admin");
    }
    case "Editor": {
      return copy("Editor");
    }
    case "Viewer": {
      return copy("Viewer");
    }
    default: {
      return role;
    }
  }
}
