import * as pdfjsLib from 'pdfjs-dist'
import workerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

// Initialize the worker once here, all other files open documents through this module.
pdfjsLib.GlobalWorkerOptions.workerSrc = workerSrc

// Decoders and fonts PDF.js loads on demand (served by the plugin in vite.config.ts).
// Without them, scans using JBIG2/JPEG 2000 images and PDFs relying on
// non-embedded fonts render blank or garbled.
const ASSETS = `${import.meta.env.BASE_URL}pdfjs-${pdfjsLib.version}/`

// Close a document with `doc.loadingTask.destroy()`.
export function openPDF(buffer: ArrayBuffer) {
  return pdfjsLib.getDocument({
    // Pass a copy: PDF.js transfers the buffer to its worker, which would empty the caller's.
    data: new Uint8Array(buffer.slice(0)),
    wasmUrl: `${ASSETS}wasm/`,
    cMapUrl: `${ASSETS}cmaps/`,
    standardFontDataUrl: `${ASSETS}standard_fonts/`,
    iccUrl: `${ASSETS}iccs/`,
  }).promise
}

export async function getPageCount(file: File): Promise<number> {
  const doc = await openPDF(await file.arrayBuffer())
  const count = doc.numPages
  doc.loadingTask.destroy()
  return count
}
