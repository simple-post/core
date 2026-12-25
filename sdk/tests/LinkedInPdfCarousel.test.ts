import fs from "node:fs";
import { Readable } from "node:stream";

import axios from "axios";

import {
  ALLOWED_MEDIA_TYPES,
  detectMediaType,
  mediaHeaderMatchesContentType,
  normalizeContentType,
} from "../src/media-types";
import { LinkedInPublisher } from "../src/publishers/linkedin";
import { LINKEDIN_MAX_DOCUMENT_SIZE_BYTES } from "../src/publishers/linkedin/validation";
import { PostErrorType } from "../src/types";
import { mediaFormatFailure } from "../src/utils/media-format-validation";
import { validateContentForPlatform } from "../src/validation";
import { validateInspectedMedia } from "../src/validation/media-rules";

import type { Content, Platform } from "../src/types/post";

jest.mock("axios");
jest.mock("fs");
jest.mock("../src/utils/s3", () => ({
  S3MediaUploader: jest.fn().mockImplementation(() => ({
    uploadFile: jest.fn(),
    deleteFile: jest.fn(),
  })),
}));

const mockedAxios = axios as jest.Mocked<typeof axios>;
const mockedFs = fs as jest.Mocked<typeof fs>;

const NON_LINKEDIN_PLATFORMS: Platform[] = [
  "x",
  "bluesky",
  "facebook",
  "instagram",
  "threads",
  "tiktok",
  "youtube",
  "pinterest",
  "telegram",
  "forem",
];

describe("LinkedIn PDF carousel support", () => {
  describe("media-types PDF detection", () => {
    it("recognizes application/pdf in allowed types, extension mapping, and magic bytes", () => {
      expect(ALLOWED_MEDIA_TYPES.has("application/pdf")).toBe(true);
      expect(normalizeContentType("", "deck.pdf")).toBe("application/pdf");
      expect(normalizeContentType("application/pdf; charset=binary", "deck")).toBe("application/pdf");

      const validPdfHeader = Buffer.from("%PDF-1.7\n%\u00E2\u00E3\u00CF\u00D3\n");
      expect(mediaHeaderMatchesContentType(validPdfHeader, "application/pdf")).toBe(true);
      expect(detectMediaType(validPdfHeader)).toBe("application/pdf");

      const invalidHeader = Buffer.from("<html>not a pdf</html>");
      expect(mediaHeaderMatchesContentType(invalidHeader, "application/pdf")).toBe(false);
      expect(detectMediaType(invalidHeader)).toBeUndefined();
    });
  });

  describe("platform validation", () => {
    const pdfContent: Content = {
      text: "Swipe through our architecture breakdown",
      media: [
        {
          type: "document",
          url: "https://files.example.com/slides.pdf",
          title: "Architecture Breakdown",
          filename: "slides.pdf",
          size: 2 * 1024 * 1024,
          contentType: "application/pdf",
        },
      ],
    };

    it("accepts a single PDF document on LinkedIn", () => {
      const result = validateContentForPlatform("linkedin", pdfContent);
      expect(result.isValid).toBe(true);
      expect(result.errors).toEqual([]);
    });

    it("rejects more than one PDF document on LinkedIn", () => {
      const result = validateContentForPlatform("linkedin", {
        text: "Two PDFs",
        media: [
          { type: "document", url: "https://files.example.com/a.pdf" },
          { type: "document", url: "https://files.example.com/b.pdf" },
        ],
      });
      expect(result.isValid).toBe(false);
      expect(result.errors.some((issue) => issue.code === "too_many_documents")).toBe(true);
    });

    it("rejects mixing a PDF document with images or videos on LinkedIn", () => {
      const withImage = validateContentForPlatform("linkedin", {
        text: "Mixed",
        media: [
          { type: "document", url: "https://files.example.com/a.pdf" },
          { type: "image", url: "https://files.example.com/a.jpg" },
        ],
      });
      expect(withImage.isValid).toBe(false);
      expect(withImage.errors.some((issue) => issue.code === "mixed_media_not_supported")).toBe(true);

      const withVideo = validateContentForPlatform("linkedin", {
        text: "Mixed",
        media: [
          { type: "document", url: "https://files.example.com/a.pdf" },
          { type: "video", url: "https://files.example.com/a.mp4" },
        ],
      });
      expect(withVideo.isValid).toBe(false);
      expect(withVideo.errors.some((issue) => issue.code === "mixed_media_not_supported")).toBe(true);
    });

    it("rejects PDF documents exceeding LinkedIn's 100 MB limit", () => {
      const result = validateContentForPlatform("linkedin", {
        text: "Too large",
        media: [
          {
            type: "document",
            url: "https://files.example.com/huge.pdf",
            size: LINKEDIN_MAX_DOCUMENT_SIZE_BYTES + 1,
          },
        ],
      });
      expect(result.isValid).toBe(false);
      expect(result.errors.some((issue) => issue.code === "document_too_large")).toBe(true);
    });

    it.each(NON_LINKEDIN_PLATFORMS)("rejects PDF documents on %s", (platform) => {
      const result = validateContentForPlatform(platform, pdfContent);
      expect(result.isValid).toBe(false);
      expect(result.errors.some((issue) => issue.code === "document_not_supported")).toBe(true);
    });

    it("validates inspected PDF bytes strictly for LinkedIn", () => {
      const inspection = { size: 1024, contentType: "application/pdf" };
      expect(mediaFormatFailure(inspection, "linkedin", "document")).toBeUndefined();
      expect(mediaFormatFailure(inspection, "x", "document")?.code).toBe("document_not_supported");
      expect(mediaFormatFailure(inspection, "linkedin", "image")?.code).toBe("media_type_mismatch");
      expect(mediaFormatFailure({ size: 1024, contentType: "image/png" }, "linkedin", "document")?.code).toBe(
        "media_type_mismatch",
      );

      expect(validateInspectedMedia("linkedin", inspection, { mediaCount: 1 })).toEqual([]);
      expect(validateInspectedMedia("x", inspection, { mediaCount: 1 })[0]?.code).toBe("document_not_supported");
    });
  });

  describe("LinkedInPublisher document carousel publishing", () => {
    let publisher: LinkedInPublisher;
    let mockAxiosInstance: { post: jest.Mock; get: jest.Mock };

    beforeEach(() => {
      jest.clearAllMocks();
      jest.useFakeTimers();

      mockAxiosInstance = {
        post: jest.fn(),
        get: jest.fn(),
      };
      mockedAxios.create.mockReturnValue(mockAxiosInstance as unknown as ReturnType<typeof axios.create>);
      mockedAxios.put.mockResolvedValue({ status: 201 });
      mockedFs.existsSync.mockReturnValue(true);
      mockedFs.createReadStream.mockImplementation(
        () => Readable.from([Buffer.from("%PDF-1.7\n")]) as unknown as fs.ReadStream,
      );

      publisher = new LinkedInPublisher({
        linkedin: {
          credentials: {
            accessToken: "li_token",
            memberId: "member_42",
          },
        },
      });
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it("initializes upload, streams PDF bytes, polls until AVAILABLE, and publishes via /rest/posts", async () => {
      const documentUrn = "urn:li:document:C4E19AQ-deck";
      const uploadUrl = "https://www.linkedin.com/dms-uploads/D5510AQ-upload";

      mockedAxios.post
        .mockResolvedValueOnce({
          data: {
            value: {
              document: documentUrn,
              uploadUrl,
            },
          },
        })
        .mockResolvedValueOnce({
          data: {},
          headers: { "x-restli-id": "urn:li:share:99887766" },
        });

      mockedAxios.get
        .mockResolvedValueOnce({ data: { status: "PROCESSING" } })
        .mockResolvedValueOnce({ data: { status: "AVAILABLE" } });

      const promise = publisher.postContent({
        text: "Check out our Q4 playbook (free) #Growth",
        media: [
          {
            type: "document",
            path: "/tmp/q4-playbook.pdf",
            title: "Q4 Playbook",
            filename: "q4-playbook.pdf",
          },
        ],
      });

      await jest.advanceTimersByTimeAsync(3000);
      const result = await promise;

      expect(result).toEqual({
        id: "urn:li:share:99887766",
        error: PostErrorType.NO_ERROR,
      });

      expect(mockedAxios.post).toHaveBeenNthCalledWith(
        1,
        "https://api.linkedin.com/rest/documents?action=initializeUpload",
        { initializeUploadRequest: { owner: "urn:li:person:member_42" } },
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: "Bearer li_token",
            "X-Restli-Protocol-Version": "2.0.0",
            "Linkedin-Version": expect.any(String),
          }),
        }),
      );

      expect(mockedAxios.put).toHaveBeenCalledWith(
        uploadUrl,
        expect.anything(),
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: "Bearer li_token",
            "Content-Type": "application/pdf",
          }),
        }),
      );

      expect(mockedAxios.get).toHaveBeenCalledWith(
        `https://api.linkedin.com/rest/documents/${encodeURIComponent(documentUrn)}`,
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: "Bearer li_token",
            "Linkedin-Version": expect.any(String),
          }),
        }),
      );

      expect(mockedAxios.post).toHaveBeenNthCalledWith(
        2,
        "https://api.linkedin.com/rest/posts",
        {
          author: "urn:li:person:member_42",
          commentary: String.raw`Check out our Q4 playbook \(free\) #Growth`,
          visibility: "PUBLIC",
          distribution: {
            feedDistribution: "MAIN_FEED",
            targetEntities: [],
            thirdPartyDistributionChannels: [],
          },
          content: {
            media: {
              id: documentUrn,
              title: "Q4 Playbook",
            },
          },
          lifecycleState: "PUBLISHED",
          isReshareDisabledByAuthor: false,
        },
        expect.any(Object),
      );
    });

    it("derives the carousel title from the PDF filename when no explicit title is provided", async () => {
      mockedAxios.post
        .mockResolvedValueOnce({
          data: {
            value: {
              document: "urn:li:document:C4E19AQ-derived",
              uploadUrl: "https://www.linkedin.com/dms-uploads/upload",
            },
          },
        })
        .mockResolvedValueOnce({
          data: { id: "urn:li:ugcPost:12345" },
          headers: {},
        });
      mockedAxios.get.mockResolvedValueOnce({ data: { status: "AVAILABLE" } });

      await publisher.postContent({
        text: "Carousel",
        media: [{ type: "document", path: "/tmp/2026-State-of-Social.pdf", filename: "2026-State-of-Social.pdf" }],
      });

      expect(mockedAxios.post.mock.calls[1]?.[1]).toMatchObject({
        content: {
          media: {
            id: "urn:li:document:C4E19AQ-derived",
            title: "2026-State-of-Social",
          },
        },
      });
    });

    it("fails with INVALID_CONTENT when LinkedIn reports PROCESSING_FAILED without publishing a post", async () => {
      mockedAxios.post.mockResolvedValueOnce({
        data: {
          value: {
            document: "urn:li:document:C4E19AQ-bad",
            uploadUrl: "https://www.linkedin.com/dms-uploads/upload",
          },
        },
      });
      mockedAxios.get.mockResolvedValueOnce({ data: { status: "PROCESSING_FAILED" } });

      await expect(
        publisher.postContent({
          text: "Bad PDF",
          media: [{ type: "document", path: "/tmp/corrupt.pdf" }],
        }),
      ).rejects.toMatchObject({
        errorType: PostErrorType.INVALID_CONTENT,
      });

      expect(mockedAxios.post).toHaveBeenCalledTimes(1);
    });

    it("classifies a 401 during document upload registration as CREDENTIALS_ERROR", async () => {
      mockedAxios.post.mockRejectedValueOnce({ response: { status: 401 } });

      await expect(
        publisher.postContent({
          text: "Unauthorized",
          media: [{ type: "document", path: "/tmp/deck.pdf" }],
        }),
      ).rejects.toMatchObject({
        errorType: PostErrorType.CREDENTIALS_ERROR,
      });
    });
  });
});
