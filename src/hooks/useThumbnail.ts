import { useState, useEffect, useRef } from 'react'
import { openPDF } from '../lib/pdf'
import { loadPDF } from '../lib/loadPdf'
import { useUser } from '../lib/UserContext'
import { readThumbnailCache, writeThumbnailCache } from '../lib/pdfCache'

// Limit how many PDFs render at once. Rendering is CPU-heavy, and without a cap
// every card visible on first load fires at the same time and locks up the page.
const MAX_CONCURRENT = Math.max(2, Math.min(4, Math.floor((navigator.hardwareConcurrency || 4) / 2)))
let active = 0
const waiters: (() => void)[] = []

function acquire(): Promise<void> {
  if (active < MAX_CONCURRENT) {
    active++
    return Promise.resolve()
  }
  return new Promise(resolve => waiters.push(resolve))
}

function release() {
  const next = waiters.shift()
  if (next) next()       // hand the slot straight to the next waiter
  else active--
}

async function renderThumbnail(filePath: string, isOwner: boolean): Promise<Blob | null> {
  // Cache hits are cheap and skip the concurrency queue entirely.
  const cached = await readThumbnailCache(filePath)
  if (cached) return cached

  await acquire()
  try {
    // Another card may have rendered the same file while we waited for a slot.
    const cachedAgain = await readThumbnailCache(filePath)
    if (cachedAgain) return cachedAgain

    // Also warms the PDF cache, so the viewer won't need to fetch this file again.
    const { buffer } = await loadPDF(filePath, isOwner)
    const pdfDoc = await openPDF(buffer)
    try {
      const page = await pdfDoc.getPage(1)
      const baseViewport = page.getViewport({ scale: 1 })
      const viewport = page.getViewport({ scale: 320 / baseViewport.width })

      const canvas = document.createElement('canvas')
      canvas.width = viewport.width
      canvas.height = viewport.height
      await page.render({ canvas, viewport }).promise

      // toBlob is async (does not block the main thread like toDataURL) and the
      // blob is lighter to store and decode than a base64 data URL.
      const blob = await new Promise<Blob | null>(resolve =>
        canvas.toBlob(resolve, 'image/jpeg', 0.82),
      )
      canvas.width = 0   // free canvas memory (matters on iOS)
      canvas.height = 0

      if (blob) await writeThumbnailCache(filePath, blob)
      return blob
    } finally {
      pdfDoc.loadingTask.destroy()
    }
  } finally {
    release()
  }
}

export function useThumbnail(filePath: string) {
  const { isOwner } = useUser()
  const [dataUrl, setDataUrl] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = containerRef.current
    if (!el) return

    let fetched = false
    let cancelled = false
    let objectUrl: string | null = null

    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting || fetched) return
      fetched = true
      setLoading(true)
      renderThumbnail(filePath, isOwner)
        .then(blob => {
          if (cancelled) return
          if (blob) {
            objectUrl = URL.createObjectURL(blob)
            setDataUrl(objectUrl)
          }
          setLoading(false)
        })
        .catch(() => { if (!cancelled) setLoading(false) })
    }, { threshold: 0.01, rootMargin: '300px' }) // start a little before the card scrolls in

    observer.observe(el)
    return () => {
      cancelled = true
      observer.disconnect()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [filePath, isOwner])

  return { dataUrl, loading, containerRef }
}
