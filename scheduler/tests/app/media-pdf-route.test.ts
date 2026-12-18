import { NextRequest } from "next/server";

import { getOwnedStorageKeyFromUrl } from "@simple-post/sdk";

import { GET } from "@/app/api/v1/media/pdf/route";
import { requireBigBang } from "@/lib/features";
import { ForbiddenError } from "@/lib/utils/errors";

jest.mock("@simple-post/sdk", () => ({
  getOwnedStorageKeyFromUrl: jest.fn(),
}));

jest.mock("@/lib/features", () => ({
  requireBigBang: jest.fn(async () => {}),
}));

jest.mock("@/lib/middleware/auth", () => ({
  requireReadAuth: jest.fn(async () => ({ user: { id: "user-1", email: "user@example.com" } })),
}));

jest.mock("@/lib/logger", () => ({
  apiLogger: { error: jest.fn(), warn: jest.fn() },
  serializeError: (error: Error) => ({ name: error.name, message: error.message }),
}));

const mockedGetOwnedKey = getOwnedStorageKeyFromUrl as jest.MockedFunction<typeof getOwnedStorageKeyFromUrl>;
const mockedRequireBigBang = requireBigBang as jest.MockedFunction<typeof requireBigBang>;

describe("GET /api/v1/media/pdf", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    mockedRequireBigBang.mockResolvedValue();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("rejects users without the BIGBANG feature", async () => {
    mockedRequireBigBang.mockRejectedValueOnce(
      new ForbiddenError("LinkedIn PDF carousels are not enabled for this account."),
    );
    const response = await GET(
      new NextRequest(
        "https://app.simplepost.social/api/v1/media/pdf?url=" +
          encodeURIComponent("https://files.simplepost.social/uploads/user-1/carousel.pdf"),
      ),
    );
    expect(response.status).toBe(403);
    expect(mockedRequireBigBang).toHaveBeenCalledWith("user-1");
  });

  it("rejects requests without a url parameter", async () => {
    const response = await GET(new NextRequest("https://app.simplepost.social/api/v1/media/pdf"));
    expect(response.status).toBe(400);
  });

  it("rejects PDFs that do not belong to the authenticated user", async () => {
    mockedGetOwnedKey.mockReturnValue(null);
    const response = await GET(
      new NextRequest(
        "https://app.simplepost.social/api/v1/media/pdf?url=" + encodeURIComponent("https://evil.example.com/file.pdf"),
      ),
    );
    expect(response.status).toBe(403);
    expect(mockedGetOwnedKey).toHaveBeenCalledWith("https://evil.example.com/file.pdf", "user-1");
  });

  it("rejects owned files whose bytes are not a valid PDF", async () => {
    mockedGetOwnedKey.mockReturnValue("uploads/user-1/not-a-pdf.pdf");
    global.fetch = jest.fn(async () => new Response("<html>not pdf</html>", { status: 200 })) as typeof fetch;

    const response = await GET(
      new NextRequest(
        "https://app.simplepost.social/api/v1/media/pdf?url=" +
          encodeURIComponent("https://files.simplepost.social/uploads/user-1/not-a-pdf.pdf"),
      ),
    );
    expect(response.status).toBe(400);
  });

  it("streams valid user-owned PDFs with nosniff and application/pdf headers", async () => {
    const pdfBytes = new Uint8Array(Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF"));
    mockedGetOwnedKey.mockReturnValue("uploads/user-1/carousel.pdf");
    global.fetch = jest.fn(async () => new Response(pdfBytes, { status: 200 })) as typeof fetch;

    const response = await GET(
      new NextRequest(
        "https://app.simplepost.social/api/v1/media/pdf?url=" +
          encodeURIComponent("https://files.simplepost.social/uploads/user-1/carousel.pdf"),
      ),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/pdf");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    const body = new Uint8Array(await response.arrayBuffer());
    expect(Buffer.from(body).toString("utf8")).toContain("%PDF-1.7");
  });
});
