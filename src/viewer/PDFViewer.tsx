import { useEffect, useRef, useState } from 'react'
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist'
import { openPDF } from '../lib/pdf'
import { loadPDF } from '../lib/loadPdf'
import { saveFile } from '../lib/saveFile'
import { useUser } from '../lib/UserContext'
import { recordGuestDownload } from '../lib/queries'
import type { Sheet } from '../types'

const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3]

// iOS Safari shows a blank canvas above this size, which a zoomed page on an iPad exceeds.
const MAX_CANVAS_PIXELS = 4096 * 4096

const zoomUp = (z: number) => ZOOM_STEPS.find(s => s > z) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]
const zoomDown = (z: number) => [...ZOOM_STEPS].reverse().find(s => s < z) ?? ZOOM_STEPS[0]

interface Props {
  sheet: Sheet
  onClose: () => void
}

export default function PDFViewer({ sheet, onClose }: Props) {
  const { isOwner } = useUser()
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const docRef = useRef<PDFDocumentProxy | null>(null)
  const pdfBytesRef = useRef<ArrayBuffer | null>(null)
  const touchRef = useRef<{ x: number; y: number; multi: boolean } | null>(null)

  const [page, setPage] = useState(1)
  const [totalPages, setTotalPages] = useState(0)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [windowSize, setWindowSize] = useState({ width: window.innerWidth, height: window.innerHeight })
  const [zoom, setZoom] = useState(1)
  const [fromCache, setFromCache] = useState(false)

  // Load the document. The parent keys this component by sheet, so it never changes.
  useEffect(() => {
    let cancelled = false
    let doc: PDFDocumentProxy | null = null

    async function load() {
      try {
        const { buffer, fromCache } = await loadPDF(sheet.file_path, isOwner)
        if (cancelled) return
        pdfBytesRef.current = buffer
        setFromCache(fromCache)

        doc = await openPDF(buffer)
        if (cancelled) {
          doc.loadingTask.destroy()
          return
        }
        docRef.current = doc
        setTotalPages(doc.numPages)
        setStatus('ready')
      } catch (err) {
        console.error('Could not open the PDF', err)
        if (!cancelled) setStatus('error')
      }
    }

    load()

    return () => {
      cancelled = true
      docRef.current = null
      doc?.loadingTask.destroy()
    }
  }, [sheet.file_path, isOwner])

  useEffect(() => {
    const onResize = () => setWindowSize({ width: window.innerWidth, height: window.innerHeight })
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  // Render at correct resolution
  useEffect(() => {
    if (status !== 'ready') return
    let cancelled = false
    let task: RenderTask | null = null

    async function render() {
      const doc = docRef.current
      if (!doc) return
      const pdfPage = await doc.getPage(page)
      const canvas = canvasRef.current
      if (cancelled || !canvas) return

      const baseViewport = pdfPage.getViewport({ scale: 1 })

      // Fit to the full viewport width; height minus the top bar (56px) and bottom bar (56px mobile, 48px desktop)
      const mobile = windowSize.width < 640
      const fitScale = Math.min(
        windowSize.width / baseViewport.width,
        (windowSize.height - (mobile ? 112 : 104)) / baseViewport.height,
      )
      const cssWidth = fitScale * zoom * baseViewport.width
      const cssHeight = fitScale * zoom * baseViewport.height

      // Physical pixels (sharp on retina), within what the browser can allocate
      const pixelRatio = Math.min(
        window.devicePixelRatio || 1,
        Math.sqrt(MAX_CANVAS_PIXELS / (cssWidth * cssHeight)),
      )
      const viewport = pdfPage.getViewport({ scale: fitScale * zoom * pixelRatio })
      canvas.width = Math.floor(viewport.width)
      canvas.height = Math.floor(viewport.height)

      // CSS pixels (how large it appears)
      canvas.style.width = `${cssWidth}px`
      canvas.style.height = `${cssHeight}px`

      task = pdfPage.render({ canvas, viewport })
      await task.promise
    }

    render().catch(err => {
      if (!cancelled) console.error(`Could not render page ${page}`, err)
    })

    // Turning pages quickly drops the unfinished render instead of queueing behind it
    return () => {
      cancelled = true
      task?.cancel()
    }
  }, [status, page, zoom, windowSize])

  // Keyboard navigation + zoom
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        setPage(p => Math.max(1, p - 1))
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === ' ') {
        e.preventDefault()
        setPage(p => Math.min(Math.max(1, totalPages), p + 1)) // totalPages is 0 while loading
      } else if (e.key === 'Escape') {
        onClose()
      } else if ((e.key === '+' || e.key === '=') && !e.ctrlKey && !e.metaKey) {
        setZoom(zoomUp)
      } else if (e.key === '-' && !e.ctrlKey && !e.metaKey) {
        setZoom(zoomDown)
      } else if (e.key === '0') {
        setZoom(1)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [totalPages, onClose])

  // Ctrl/Cmd + scroll to zoom
  useEffect(() => {
    function onWheel(e: WheelEvent) {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      setZoom(e.deltaY > 0 ? zoomDown : zoomUp)
    }
    window.addEventListener('wheel', onWheel, { passive: false })
    return () => window.removeEventListener('wheel', onWheel)
  }, [])

  const prev = () => setPage(p => Math.max(1, p - 1))
  const next = () => setPage(p => Math.min(totalPages, p + 1))

  // Touch swipe to turn pages (mobile/tablet). Disabled while zoomed in so the
  // user can pan the page freely; only acts on a clearly horizontal swipe.
  function onTouchStart(e: React.TouchEvent) {
    if (e.touches.length > 1) {
      touchRef.current = { x: 0, y: 0, multi: true }
      return
    }
    touchRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, multi: false }
  }

  function onTouchEnd(e: React.TouchEvent) {
    const start = touchRef.current
    touchRef.current = null
    if (!start || start.multi || zoom > 1) return
    const t = e.changedTouches[0]
    const dx = t.clientX - start.x
    const dy = t.clientY - start.y
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      if (dx < 0) next()
      else prev()
    }
  }

  const canZoomIn = zoom < ZOOM_STEPS[ZOOM_STEPS.length - 1]
  const canZoomOut = zoom > ZOOM_STEPS[0]

  function handleDownload() {
    const buffer = pdfBytesRef.current
    if (!buffer) return
    saveFile(new Blob([buffer], { type: 'application/pdf' }), `${sheet.title}.pdf`)
    if (!isOwner) recordGuestDownload()
  }

  return (
    <div className="fixed inset-0 z-50 bg-[#080808] flex flex-col">
      {/* Top bar */}
      <div className="shrink-0 flex items-center justify-between px-6 h-14 border-b border-zinc-900/80">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <p className="text-sm font-medium text-zinc-200 truncate">{sheet.title}</p>
            {fromCache && (
              <span className="shrink-0 text-[10px] text-zinc-600 border border-zinc-800 px-1.5 py-0.5 rounded-full">
                cached
              </span>
            )}
          </div>
          {sheet.composer && <p className="text-xs text-zinc-600 truncate">{sheet.composer}</p>}
        </div>
        <div className="flex items-center gap-4 shrink-0 ml-4">
          {totalPages > 0 && (
            <span className="text-xs text-zinc-600 tabular-nums">{page} / {totalPages}</span>
          )}
          <button
            onClick={handleDownload}
            disabled={status !== 'ready'}
            title="Download PDF"
            className="text-zinc-600 hover:text-zinc-200 disabled:opacity-30 transition-colors cursor-pointer"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M12 4v12m-4-4l4 4 4-4" />
            </svg>
          </button>
          <button onClick={onClose} className="text-zinc-600 hover:text-zinc-200 transition-colors cursor-pointer">
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      </div>

      {/* Canvas / scroll area */}
      <div className="flex-1 overflow-auto" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
        {/* w-max grows with a zoomed page: centering it in a narrower box would cut off its left side */}
        <div className="min-h-full min-w-full w-max flex items-center justify-center">
          {status === 'error' ? (
            <p className="text-zinc-500 text-sm">Could not open this PDF. Check your connection and try again.</p>
          ) : status === 'loading' ? (
            <div
              className="animate-pulse bg-zinc-900 rounded-lg flex flex-col p-8 gap-5 shadow-2xl shadow-black/60 shrink-0"
              style={{
                width: 'min(100vw, calc((100vh - 7rem) * 0.707))',
                aspectRatio: '210 / 297',
              }}
            >
              {/* Title block */}
              <div className="flex flex-col items-center gap-2 shrink-0">
                <div className="h-3.5 bg-zinc-800 rounded-full w-2/5" />
                <div className="h-2.5 bg-zinc-800/60 rounded-full w-1/5" />
              </div>
              {/* Music staves: vertical bar + 5 horizontal lines each */}
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="shrink-0 flex items-stretch gap-2">
                  <div className="w-0.5 bg-zinc-800 rounded-full" />
                  <div className="flex-1 flex flex-col gap-2 py-1">
                    {Array.from({ length: 5 }).map((_, j) => (
                      <div key={j} className="h-px bg-zinc-800" />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <canvas
              ref={canvasRef}
              className="shadow-2xl shadow-black/80 block"
            />
          )}
        </div>
      </div>

      {/* Bottom bar */}
      {status === 'ready' && (
        <div className="shrink-0 flex items-center justify-between px-4 sm:px-6 h-14 sm:h-12 border-t border-zinc-900/80">
          {/* Page navigation */}
          <div className="flex items-center gap-4">
            {totalPages > 1 && (
              <>
                <button
                  onClick={prev}
                  disabled={page <= 1}
                  className="text-zinc-500 hover:text-zinc-200 disabled:opacity-20 transition-colors cursor-pointer p-2 sm:p-0"
                >
                  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
                  </svg>
                </button>
                <span className="text-xs text-zinc-600 tabular-nums">{page} / {totalPages}</span>
                <button
                  onClick={next}
                  disabled={page >= totalPages}
                  className="text-zinc-500 hover:text-zinc-200 disabled:opacity-20 transition-colors cursor-pointer p-2 sm:p-0"
                >
                  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                  </svg>
                </button>
              </>
            )}
          </div>

          {/* Zoom controls */}
          <div className="flex items-center gap-2">
            <button
              onClick={() => setZoom(zoomDown)}
              disabled={!canZoomOut}
              className="text-zinc-500 hover:text-zinc-200 disabled:opacity-20 transition-colors cursor-pointer p-1"
            >
              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M20 12H4" />
              </svg>
            </button>
            <button
              onClick={() => setZoom(1)}
              className="text-xs text-zinc-500 hover:text-zinc-200 transition-colors cursor-pointer tabular-nums w-12 text-center"
            >
              {zoom === 1 ? 'Fit' : `${Math.round(zoom * 100)}%`}
            </button>
            <button
              onClick={() => setZoom(zoomUp)}
              disabled={!canZoomIn}
              className="text-zinc-500 hover:text-zinc-200 disabled:opacity-20 transition-colors cursor-pointer p-1"
            >
              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
              </svg>
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
