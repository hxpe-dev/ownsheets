import { supabase } from './supabase'
import { readPDFCache, writePDFCache } from './pdfCache'
import { recordGuestEgress } from './queries'

interface LoadedPDF {
  buffer: ArrayBuffer
  fromCache: boolean
}

// Downloads in progress, so a thumbnail and the viewer never fetch the same file twice.
const inFlight = new Map<string, Promise<ArrayBuffer>>()

async function download(filePath: string, isOwner: boolean): Promise<ArrayBuffer> {
  const { data, error } = await supabase.storage.from('sheets').createSignedUrl(filePath, 3600)
  if (error) throw error
  const res = await fetch(data.signedUrl)
  // Without this check an error page would be cached as if it were the PDF.
  if (!res.ok) throw new Error(`Download failed (${res.status})`)
  const buffer = await res.arrayBuffer()
  await writePDFCache(filePath, buffer)
  if (!isOwner) recordGuestEgress(buffer.byteLength)
  return buffer
}

// Local cache first, Supabase Storage on a miss.
export async function loadPDF(filePath: string, isOwner: boolean): Promise<LoadedPDF> {
  const cached = await readPDFCache(filePath)
  if (cached) return { buffer: cached, fromCache: true }

  let pending = inFlight.get(filePath)
  if (!pending) {
    pending = download(filePath, isOwner).finally(() => inFlight.delete(filePath))
    inFlight.set(filePath, pending)
  }
  return { buffer: await pending, fromCache: false }
}
