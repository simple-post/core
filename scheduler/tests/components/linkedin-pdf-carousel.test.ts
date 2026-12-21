/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });

import { createElement, createRef } from "react";

import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";

import { MediaUpload, type MediaUploadHandle } from "@/components/media-upload";
import { TooltipProvider } from "@/components/ui/tooltip";
import { LinkedInPdfCarouselPreview } from "@/features/platform-preview/linkedin-pdf-carousel-preview";
import { PlatformPostPreview, usePreviewPhoto } from "@/features/platform-preview/platform-post-preview";
import { UiLocaleProvider } from "@/lib/i18n/client";
import * as pdfRenderer from "@/lib/pdf/pdf-renderer";
import { validatePostForResolvedAccounts } from "@/lib/validation/post-validation";
import type { MediaFile } from "@/types";

jest.mock("@simple-post/preview-react", () => ({
  PostPreview: ({ data }: { data: { platform?: string; message?: string } }) =>
    createElement("div", { "data-testid": `mock-post-preview-${data.platform}` }, data.message ?? ""),
}));

jest.mock("@/lib/pdf/pdf-renderer", () => ({
  cacheLocalPdfFile: jest.fn(async () => {}),
  inspectLocalPdfPageCount: jest.fn(async () => 3),
  loadPdfDocument: jest.fn(),
  renderPdfCoverThumbnail: jest.fn(async () => null),
}));

const mockedPdfRenderer = pdfRenderer as jest.Mocked<typeof pdfRenderer>;

function renderWithProviders(element: React.ReactElement) {
  return render(
    createElement(UiLocaleProvider, {
      locale: "en",
      messages: {},
      children: createElement(TooltipProvider, { children: element }),
    }),
  );
}

afterEach(() => {
  cleanup();
  jest.clearAllMocks();
});

describe("LinkedIn-only PDF upload in MediaUpload", () => {
  it("treats PDFs as unsupported when BIGBANG feature is not enabled", async () => {
    const ref = createRef<MediaUploadHandle>();
    const onMediaChange = jest.fn();
    const { container } = renderWithProviders(
      createElement(MediaUpload, { ref, media: [], onMediaChange, pdfEnabled: false, allowPdf: true }),
    );

    const fileInput = container.querySelector('input[type="file"]');
    expect(fileInput?.getAttribute("accept")).not.toContain("application/pdf");

    const pdf = new File([Buffer.from("%PDF-1.7\n")], "deck.pdf", { type: "application/pdf" });
    await act(async () => ref.current!.processFiles([pdf]));

    expect(container.textContent).toContain("deck.pdf is not a supported file type.");
    expect(container.textContent).not.toContain("PDF carousels are only supported for LinkedIn.");
    expect(onMediaChange).not.toHaveBeenCalled();
  });

  it("rejects PDFs with a LinkedIn-only error when BIGBANG is enabled but allowPdf is false", async () => {
    const ref = createRef<MediaUploadHandle>();
    const onMediaChange = jest.fn();
    const { container } = renderWithProviders(
      createElement(MediaUpload, { ref, media: [], onMediaChange, pdfEnabled: true, allowPdf: false }),
    );

    const fileInput = container.querySelector('input[type="file"]');
    expect(fileInput?.getAttribute("accept")).not.toContain("application/pdf");

    const pdf = new File([Buffer.from("%PDF-1.7\n")], "deck.pdf", { type: "application/pdf" });
    await act(async () => ref.current!.processFiles([pdf]));

    expect(container.textContent).toContain("PDF carousels are only supported for LinkedIn.");
    expect(onMediaChange).not.toHaveBeenCalled();
  });

  it("allows uploading PDFs when BIGBANG and allowPdf are true and supports editing the carousel title", async () => {
    const ref = createRef<MediaUploadHandle>();
    const onMediaChange = jest.fn();
    const storeFile = jest.fn(
      async (file: File): Promise<MediaFile> => ({
        id: "doc-1",
        url: "https://files.simplepost.social/uploads/u1/deck.pdf",
        type: "document",
        contentType: "application/pdf",
        filename: file.name,
        size: file.size,
      }),
    );

    const { container, rerender } = renderWithProviders(
      createElement(MediaUpload, { ref, media: [], onMediaChange, pdfEnabled: true, allowPdf: true, storeFile }),
    );

    const fileInput = container.querySelector('input[type="file"]');
    expect(fileInput?.getAttribute("accept")).toContain("application/pdf");

    const pdf = new File([Buffer.from("%PDF-1.7\n")], "launch-deck.pdf", { type: "application/pdf" });
    await act(async () => ref.current!.processFiles([pdf]));

    expect(storeFile).toHaveBeenCalledTimes(1);
    expect(mockedPdfRenderer.cacheLocalPdfFile).toHaveBeenCalledWith(
      "https://files.simplepost.social/uploads/u1/deck.pdf",
      pdf,
    );
    expect(onMediaChange).toHaveBeenCalledWith([
      expect.objectContaining({
        id: "doc-1",
        type: "document",
        filename: "launch-deck.pdf",
      }),
    ]);

    const uploadedMedia = onMediaChange.mock.calls[0][0] as MediaFile[];
    rerender(
      createElement(UiLocaleProvider, {
        locale: "en",
        messages: {},
        children: createElement(TooltipProvider, {
          children: createElement(MediaUpload, {
            ref,
            media: uploadedMedia,
            onMediaChange,
            allowPdf: true,
            storeFile,
          }),
        }),
      }),
    );

    const titleInput = screen.getByLabelText("Carousel title") as HTMLInputElement;
    fireEvent.change(titleInput, { target: { value: "Product Launch 2026" } });
    expect(onMediaChange).toHaveBeenLastCalledWith([
      expect.objectContaining({
        id: "doc-1",
        title: "Product Launch 2026",
      }),
    ]);
  });

  it("rejects PDFs with more than 300 pages", async () => {
    mockedPdfRenderer.inspectLocalPdfPageCount.mockResolvedValueOnce(305);
    const ref = createRef<MediaUploadHandle>();
    const onMediaChange = jest.fn();
    const storeFile = jest.fn();

    const { container } = renderWithProviders(
      createElement(MediaUpload, { ref, media: [], onMediaChange, pdfEnabled: true, allowPdf: true, storeFile }),
    );

    const pdf = new File([Buffer.from("%PDF-1.7\n")], "huge.pdf", { type: "application/pdf" });
    await act(async () => ref.current!.processFiles([pdf]));

    expect(storeFile).not.toHaveBeenCalled();
    expect(onMediaChange).not.toHaveBeenCalled();
    expect(container.textContent).toContain("305 pages");
  });
});

describe("LinkedInPdfCarouselPreview and PlatformPostPreview", () => {
  const sampleDocument: MediaFile = {
    id: "doc-1",
    url: "https://files.simplepost.social/uploads/u1/strategy.pdf",
    type: "document",
    contentType: "application/pdf",
    filename: "strategy.pdf",
    title: "2026 Growth Strategy",
    size: 4096,
  };

  beforeEach(() => {
    mockedPdfRenderer.loadPdfDocument.mockResolvedValue({
      numPages: 3,
      renderPage: jest.fn(async (pageNumber: number) => ({
        pageNumber,
        dataUrl: `data:image/jpeg;base64,PAGE_${pageNumber}`,
        width: 800,
        height: 1000,
      })),
      destroy: jest.fn(async () => {}),
    });
  });

  it("renders PDF pages in an interactive carousel with next, prev, and keyboard navigation", async () => {
    renderWithProviders(
      createElement(LinkedInPdfCarouselPreview, {
        account: { displayName: "Jane Doe", profilePicture: null },
        message: "Here is our 2026 growth playbook!",
        document: sampleDocument,
      }),
    );

    await waitFor(() => {
      expect(screen.getByTestId("pdf-carousel-slide-image").getAttribute("src")).toBe("data:image/jpeg;base64,PAGE_1");
    });

    expect(screen.getByTestId("pdf-carousel-title").textContent).toBe("2026 Growth Strategy");
    expect(screen.getByTestId("pdf-carousel-page-count").textContent).toBe("3 pages");
    expect(screen.getByTestId("pdf-carousel-counter").textContent).toBe("1 / 3");
    expect((screen.getByTestId("pdf-carousel-prev") as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByTestId("pdf-carousel-next"));
    await waitFor(() => {
      expect(screen.getByTestId("pdf-carousel-slide-image").getAttribute("src")).toBe("data:image/jpeg;base64,PAGE_2");
    });
    expect(screen.getByTestId("pdf-carousel-counter").textContent).toBe("2 / 3");

    const carouselSection = screen.getByLabelText("LinkedIn PDF carousel preview");
    fireEvent.keyDown(carouselSection, { key: "ArrowRight" });
    await waitFor(() => {
      expect(screen.getByTestId("pdf-carousel-slide-image").getAttribute("src")).toBe("data:image/jpeg;base64,PAGE_3");
    });
    expect((screen.getByTestId("pdf-carousel-next") as HTMLButtonElement).disabled).toBe(true);

    fireEvent.keyDown(carouselSection, { key: "Home" });
    await waitFor(() => {
      expect(screen.getByTestId("pdf-carousel-counter").textContent).toBe("1 / 3");
    });
  });

  it("does not render the PDF carousel preview when BIGBANG feature is disabled", () => {
    renderWithProviders(
      createElement(PlatformPostPreview, {
        message: "PDF post",
        media: [sampleDocument],
        pdfPreviewEnabled: false,
        selectedAccounts: [
          {
            id: "li-1",
            platform: "linkedin",
            username: "janedoe",
            displayName: "Jane Doe",
            profilePicture: null,
            email: null,
            platformAccountId: "member-1",
          },
        ],
      }),
    );

    expect(screen.queryByTestId("linkedin-pdf-carousel-preview")).toBeNull();
    expect(screen.getByTestId("mock-post-preview-linkedin")).toBeTruthy();
  });

  it("renders the PDF carousel preview only for LinkedIn in PlatformPostPreview when BIGBANG is enabled", async () => {
    renderWithProviders(
      createElement(PlatformPostPreview, {
        message: "PDF post",
        media: [sampleDocument],
        pdfPreviewEnabled: true,
        selectedAccounts: [
          {
            id: "li-1",
            platform: "linkedin",
            username: "janedoe",
            displayName: "Jane Doe",
            profilePicture: null,
            email: null,
            platformAccountId: "member-1",
          },
          {
            id: "x-1",
            platform: "x",
            username: "janedoe",
            displayName: "Jane Doe",
            profilePicture: null,
            email: null,
            platformAccountId: "x-member-1",
          },
        ],
      }),
    );

    await waitFor(() => {
      expect(screen.getByTestId("linkedin-pdf-carousel-preview")).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId("preview-platform-x"));
    expect(screen.queryByTestId("linkedin-pdf-carousel-preview")).toBeNull();
    expect(screen.getByTestId("mock-post-preview-x")).toBeTruthy();
  });

  it("validates PDFs as valid for LinkedIn and invalid for non-LinkedIn accounts", () => {
    const validation = validatePostForResolvedAccounts({
      message: "Check this carousel",
      media: [sampleDocument],
      accounts: [
        { id: "li-1", platform: "linkedin", username: "jane" },
        { id: "x-1", platform: "x", username: "jane" },
      ],
    });

    const linkedinResult = validation.results.find((r) => r.platform === "linkedin");
    const xResult = validation.results.find((r) => r.platform === "x");

    expect(linkedinResult?.isValid).toBe(true);
    expect(xResult?.isValid).toBe(false);
    expect(xResult?.errors.some((e) => e.code === "document_not_supported")).toBe(true);
    expect(validation.summary.isValid).toBe(false);
  });
});

it("shows a monogram until a preview photo loads and never reuses a previous account's photo", () => {
  const img = document.createElement("img");
  const spy = jest.spyOn(window, "Image").mockImplementation(() => img);
  try {
    const account = {
      id: "alice",
      platform: "linkedin",
      platformAccountId: "123",
      username: null,
      displayName: "Alice",
      email: null,
      profilePicture: null,
      updatedAt: new Date(),
    };
    const { result, rerender } = renderHook((a: typeof account) => usePreviewPhoto(a, a.platform), {
      initialProps: account,
    });
    expect(decodeURIComponent(result.current)).toContain(">A</text>");
    fireEvent.load(img);
    expect(result.current).toContain("/accounts/alice/avatar");
    rerender({ ...account, id: "bob", displayName: "Bob" });
    fireEvent.error(img);
    expect(decodeURIComponent(result.current)).toContain(">B</text>");
  } finally {
    spy.mockRestore();
  }
});
