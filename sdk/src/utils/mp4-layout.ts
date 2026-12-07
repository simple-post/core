import { open } from "node:fs/promises";

interface Box {
  type: string;
  start: number;
  data: number;
  end: number;
}

export interface Mp4Layout {
  fastStart: boolean;
  hasEditList: boolean;
}

/** Read box headers by offset so large media payloads are never read twice. */
export async function inspectMp4Layout(path: string): Promise<Mp4Layout | undefined> {
  const file = await open(path, "r");
  try {
    const header = Buffer.alloc(8);
    let remainingHeaders = 512;
    async function readBoxes(start: number, end: number): Promise<Box[]> {
      const boxes: Box[] = [];
      for (let offset = start; offset < end; ) {
        if (--remainingHeaders < 0 || end - offset < 8) throw new Error("Unrecognized MP4 box layout");
        const standard = await file.read(header, 0, 8, offset);
        if (standard.bytesRead !== 8) throw new Error("Incomplete MP4 box");
        const type = header.toString("latin1", 4, 8);
        let size = header.readUInt32BE();
        let headerSize = 8;
        if (size === 1) {
          const extended = await file.read(header, 0, 8, offset + 8);
          if (extended.bytesRead !== 8) throw new Error("Incomplete MP4 box");
          size = Number(header.readBigUInt64BE());
          headerSize = 16;
        } else if (size === 0) {
          size = end - offset;
        }
        if (!Number.isSafeInteger(size) || size < headerSize || size > end - offset)
          throw new Error("Invalid MP4 box length");
        boxes.push({ type, start: offset, data: offset + headerSize, end: offset + size });
        offset += size;
      }
      return boxes;
    }
    const info = await file.stat();
    const root = await readBoxes(0, info.size);
    const movie = root.find((box) => box.type === "moov");
    const media = root.find((box) => box.type === "mdat");
    if (!movie || !media) return undefined;
    const fastStart = movie.start < media.start;
    const movieBoxes = await readBoxes(movie.data, movie.end);
    for (const track of movieBoxes.filter((box) => box.type === "trak")) {
      const trackBoxes = await readBoxes(track.data, track.end);
      for (const edit of trackBoxes.filter((box) => box.type === "edts")) {
        const editBoxes = await readBoxes(edit.data, edit.end);
        if (editBoxes.some((box) => box.type === "elst")) return { fastStart, hasEditList: true };
      }
    }
    return { fastStart, hasEditList: false };
  } catch {
    // ffprobe already verified readability. Leave the layout unknown when a
    // MOV variant does not use this box structure or reaches the header cap.
    return undefined;
  } finally {
    await file.close();
  }
}
