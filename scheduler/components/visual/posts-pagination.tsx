import { ChevronLeft, ChevronRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { PaginationInfo } from "@/hooks/use-posts";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

export function PostListFooter({
  pagination,
  pageSize,
  onPageChange,
  onPageSizeChange,
  isFetching = false,
}: {
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
  pagination?: PaginationInfo;
  isFetching?: boolean;
}) {
  const { copy, locale } = useUiCopy();
  return (
    <>
      {" "}
      <div className="flex justify-end">
        <div className="flex items-center gap-2">
          <span className="text-sm text-muted-foreground">{copy("Show")}</span>
          <Select
            value={String(pageSize)}
            onValueChange={(value) => onPageSizeChange(Number(value))}
            disabled={isFetching}>
            <SelectTrigger className="w-24 h-8">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="25">{new Intl.NumberFormat(locale).format(25)}</SelectItem>
              <SelectItem value="50">{new Intl.NumberFormat(locale).format(50)}</SelectItem>
              <SelectItem value="100">{new Intl.NumberFormat(locale).format(100)}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
      {pagination && pagination.totalPages > 1 && (
        <Pagination pagination={pagination} onPageChange={onPageChange} isFetching={isFetching} />
      )}
    </>
  );
}
function Pagination({
  pagination,
  onPageChange,
  isFetching,
}: {
  pagination: PaginationInfo;
  onPageChange: (page: number) => void;
  isFetching: boolean;
}) {
  const { copy, locale } = useUiCopy();
  const { page, totalPages, total, hasNextPage, hasPreviousPage } = pagination;

  // Generate page numbers to show
  const getPageNumbers = (): (number | "ellipsis")[] => {
    const pages: (number | "ellipsis")[] = [];
    const showPages = 5; // Number of page buttons to show

    if (totalPages <= showPages + 2) {
      // Show all pages if total is small
      for (let i = 1; i <= totalPages; i++) {
        pages.push(i);
      }
    } else {
      // Always show first page
      pages.push(1);

      // Calculate start and end of middle section
      let start = Math.max(2, page - 1);
      let end = Math.min(totalPages - 1, page + 1);

      // Adjust if at the start
      if (page <= 3) {
        start = 2;
        end = Math.min(showPages - 1, totalPages - 1);
      }

      // Adjust if at the end
      if (page >= totalPages - 2) {
        start = Math.max(2, totalPages - showPages + 2);
        end = totalPages - 1;
      }

      // Add ellipsis before middle section if needed
      if (start > 2) {
        pages.push("ellipsis");
      }

      // Add middle pages
      for (let i = start; i <= end; i++) {
        pages.push(i);
      }

      // Add ellipsis after middle section if needed
      if (end < totalPages - 1) {
        pages.push("ellipsis");
      }

      // Always show last page
      pages.push(totalPages);
    }

    return pages;
  };

  const pageNumbers = getPageNumbers();

  return (
    <div className="flex items-center justify-between border-t border-border pt-4 mt-4">
      <div className="font-mono text-[11px] uppercase tracking-[0.08em] text-muted-foreground">
        {copy("{{count, number}} posts total", { count: total })}{" "}
      </div>

      <div className="flex items-center gap-1">
        <Button
          variant="outline"
          size="sm"
          onClick={() => onPageChange(page - 1)}
          aria-label={copy("Previous page")}
          disabled={!hasPreviousPage || isFetching}
          className="h-8 w-8 p-0">
          <ChevronLeft className="h-4 w-4 rtl:rotate-180" />
        </Button>

        {pageNumbers.map((pageNum, idx) =>
          pageNum === "ellipsis" ? (
            <span key={`ellipsis-${idx}`} className="px-2 text-muted-foreground">
              ...
            </span>
          ) : (
            <Button
              key={new Intl.NumberFormat(locale).format(pageNum)}
              variant={pageNum === page ? "default" : "outline"}
              size="sm"
              onClick={() => onPageChange(pageNum)}
              aria-label={copy("Page {{page, number}}", { page: pageNum })}
              aria-current={pageNum === page ? "page" : undefined}
              disabled={isFetching}
              className="h-8 w-8 p-0">
              {new Intl.NumberFormat(locale).format(pageNum)}
            </Button>
          ),
        )}

        <Button
          variant="outline"
          size="sm"
          onClick={() => onPageChange(page + 1)}
          aria-label={copy("Next page")}
          disabled={!hasNextPage || isFetching}
          className="h-8 w-8 p-0">
          <ChevronRight className="h-4 w-4 rtl:rotate-180" />
        </Button>
      </div>
    </div>
  );
}
