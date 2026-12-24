import { MAX_PHOTO_BYTES } from "@/lib/photos.ts";

const SIDES = [640, 480, 360, 256];
const QUALITIES = [0.85, 0.7, 0.55];

/**
 * Shrink a chosen picture in the browser until it fits, as a `data:` URL.
 * Drawing it anew leaves behind everything but the picture, such as where it
 * was taken. Rejects when the browser can't read the file.
 */
export async function resizePhoto(file: Blob): Promise<string> {
  const picture = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    const canvas = document.createElement("canvas");
    for (const side of SIDES) {
      const scale = Math.min(1, side / Math.max(picture.width, picture.height));
      canvas.width = Math.max(1, Math.round(picture.width * scale));
      canvas.height = Math.max(1, Math.round(picture.height * scale));
      const context = canvas.getContext("2d");
      if (!context) break;
      context.fillStyle = "#ffffff"; // JPEG has no transparency
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(picture, 0, 0, canvas.width, canvas.height);
      for (const quality of QUALITIES) {
        const url = canvas.toDataURL("image/jpeg", quality);
        const bytes = Math.floor((url.length - url.indexOf(",") - 1) * 3 / 4);
        if (url.startsWith("data:image/jpeg") && bytes <= MAX_PHOTO_BYTES) return url;
      }
    }
  } finally {
    picture.close();
  }
  throw new Error("Could not make the photo small enough");
}
