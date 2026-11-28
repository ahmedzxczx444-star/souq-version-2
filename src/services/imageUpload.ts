// Photos chosen on the website are shrunk in the browser when large, then
// uploaded as files (POST /api/cars/upload), so listings store /uploads/...
// paths instead of inline images. The server accepts JPEG, PNG or WebP up to
// 5 MB each and checks the bytes itself.

const MAX_SIDE = 2048;
const TARGET_BYTES = 1.5 * 1024 * 1024;
const SERVER_TYPES = ["image/jpeg", "image/png", "image/webp"];

function loadImage(file: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("unreadable image")); };
    img.src = url;
  });
}

/**
 * A copy of the photo that the server accepts: small photos in a supported
 * format go as they are; others are redrawn as JPEG, at most 2048 px on the
 * long side. Browsers apply the photo's EXIF orientation when drawing it.
 */
export async function prepareImage(file: File): Promise<Blob> {
  if (SERVER_TYPES.includes(file.type) && file.size <= TARGET_BYTES) return file;
  const img = await loadImage(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return file;
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  for (const quality of [0.85, 0.75, 0.6]) {
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", quality));
    if (blob && (blob.size <= TARGET_BYTES || quality === 0.6)) return blob;
  }
  return file;
}

/** Uploads photos and returns their stored paths, in the order given. */
export async function uploadImages(files: File[]): Promise<string[]> {
  const form = new FormData();
  for (const file of files) {
    const prepared = await prepareImage(file);
    const name = prepared === file ? file.name : file.name.replace(/\.[^.]+$/, "") + ".jpg";
    form.append("images", prepared, name);
  }
  const token = localStorage.getItem("token");
  const res = await fetch("/api/cars/upload", {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  let data: any = null;
  try { data = await res.json(); } catch { /* not JSON */ }
  if (!res.ok) throw new Error(data?.error || "Failed to upload the photos");
  return data.images as string[];
}
