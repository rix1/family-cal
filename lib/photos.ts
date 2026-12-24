import type { Photo } from "./model.ts";
import { ValidationError } from "./validation.ts";

/** A database value holds 64 KB; this leaves room for what is stored around it. */
export const MAX_PHOTO_BYTES = 60 * 1024;

/** The type the bytes themselves show, whatever the sender calls them. */
function photoType(bytes: Uint8Array): Photo["type"] | null {
  const text = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  if (
    bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff &&
    bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9
  ) return "image/jpeg";
  if (bytes.length > 16 && text(0, 4) === "RIFF" && text(8, 12) === "WEBP") {
    const size = new DataView(bytes.buffer, bytes.byteOffset).getUint32(4, true) + 8;
    if (size === bytes.length) return "image/webp";
  }
  return null;
}

/** Read a photo sent as a `data:` URL. Only JPEG and WebP of a limited size. */
export function readPhoto(dataUrl: unknown): Photo {
  const refuse = (reason: string, key: string) => new ValidationError(reason, { key });
  if (typeof dataUrl !== "string") throw refuse("photo is not text", "validation.photo.type");
  const start = dataUrl.match(/^data:image\/(?:jpeg|webp);base64,/)?.[0];
  if (!start) throw refuse("photo is not a JPEG or WebP", "validation.photo.type");
  const encoded = dataUrl.slice(start.length);
  if (encoded.length > Math.ceil(MAX_PHOTO_BYTES / 3) * 4) {
    throw refuse("photo is too large", "validation.photo.size");
  }
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
  } catch {
    throw refuse("photo is damaged", "validation.photo.type");
  }
  const type = photoType(bytes);
  if (!type) throw refuse("photo is not a JPEG or WebP", "validation.photo.type");
  return { id: crypto.randomUUID(), type, bytes };
}

/** Where a person's photo is served, or null without one. */
export function photoUrl({ id, photo }: { id: string; photo?: string }): string | null {
  return photo ? `/photos/${encodeURIComponent(id)}/${photo}` : null;
}
