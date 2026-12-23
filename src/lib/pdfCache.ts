const PDF_CACHE_NAME = 'ownsheets-pdfs-v1'
const THUMBNAIL_CACHE_NAME = 'ownsheets-thumbnails-v2'

// The Cache API only exists on https and localhost. Every helper here treats a
// missing or full cache as a plain miss, so the app keeps working without it.

export async function readPDFCache(filePath: string): Promise<ArrayBuffer | null> {
  try {
    const cache = await caches.open(PDF_CACHE_NAME)
    const res = await cache.match(filePath)
    if (!res) return null
    const buffer = await res.arrayBuffer()
    // Older versions could cache a JSON error response in place of the PDF. Drop those.
    if (buffer.byteLength === 0 || new Uint8Array(buffer, 0, 1)[0] === 0x7b /* { */) {
      await cache.delete(filePath)
      return null
    }
    return buffer
  } catch { return null }
}

export async function writePDFCache(filePath: string, buffer: ArrayBuffer): Promise<void> {
  try {
    const cache = await caches.open(PDF_CACHE_NAME)
    await cache.put(filePath, new Response(buffer, { headers: { 'Content-Type': 'application/pdf' } }))
  } catch { /* storage quota or private browsing */ }
}

export async function readThumbnailCache(filePath: string): Promise<Blob | null> {
  try {
    const cache = await caches.open(THUMBNAIL_CACHE_NAME)
    const res = await cache.match(filePath)
    return res ? await res.blob() : null
  } catch { return null }
}

export async function writeThumbnailCache(filePath: string, blob: Blob): Promise<void> {
  try {
    const cache = await caches.open(THUMBNAIL_CACHE_NAME)
    await cache.put(filePath, new Response(blob, { headers: { 'Content-Type': 'image/jpeg' } }))
  } catch { /* storage quota or private browsing */ }
}

// Frees the local copies of a deleted sheet.
export async function evictFromCache(filePath: string): Promise<void> {
  try {
    await Promise.all([PDF_CACHE_NAME, THUMBNAIL_CACHE_NAME].map(async name =>
      (await caches.open(name)).delete(filePath),
    ))
  } catch { /* no cache available */ }
}
