"use client";

import { createContext, useContext, type ComponentProps, type ComponentType } from "react";

export const SectionNavigation = createContext<((href: string) => void) | null>(null);

type LinkProps = ComponentProps<"a"> & { href: string; replace?: boolean; scroll?: boolean };
export const SectionLinkComponent = createContext<ComponentType<LinkProps> | null>(null);

/**
 * A plain link to an app URL that is not a page, such as a file or an OAuth start.
 * The browser follows it on the web; the MCP App hands it to the host.
 */
export function AppLink({ href, onClick, ...props }: ComponentProps<"a"> & { href: string }) {
  const navigate = useContext(SectionNavigation);
  return (
    <a
      href={href}
      {...props}
      onClick={(event) => {
        onClick?.(event);
        if (!navigate || event.defaultPrevented) return;
        event.preventDefault();
        navigate(href);
      }}
    />
  );
}

export function SectionLink({ href, onClick, replace, scroll, ...props }: LinkProps) {
  const navigate = useContext(SectionNavigation);
  const WebLink = useContext(SectionLinkComponent);
  if (!navigate && WebLink)
    return <WebLink href={href} onClick={onClick} replace={replace} scroll={scroll} {...props} />;
  return (
    <a
      href={href}
      {...props}
      onClick={(event) => {
        onClick?.(event);
        if (navigate && !event.defaultPrevented) {
          event.preventDefault();
          navigate(href);
        }
      }}
    />
  );
}
