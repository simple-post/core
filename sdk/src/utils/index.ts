export const getContentType = (filePath: string): string => {
  const fileExtension = filePath.toLowerCase().split(".").pop();
  let contentType = "application/octet-stream"; // default

  switch (fileExtension) {
    case "mp4":
    case "mov": {
      contentType = "video/mp4";
      break;
    }
    case "jpg":
    case "jpeg": {
      contentType = "image/jpeg";
      break;
    }
    case "png": {
      contentType = "image/png";
      break;
    }
    case "gif": {
      contentType = "image/gif";
      break;
    }
    case "webp": {
      contentType = "image/webp";
      break;
    }
    case "pdf": {
      contentType = "application/pdf";
      break;
    }
  }

  return contentType;
};

export * from "./crypto";
export * from "./dpop";
export * from "./media";
export * from "./platform-requirements";
export * from "./media-resolver";
export * from "./s3";
export * from "./thread";
