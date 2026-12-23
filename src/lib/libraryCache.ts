import type { Sheet } from '../types'

// Last known sheet list, so cached PDFs can still be opened without a connection.
const KEY = 'ownsheets-library'

export function readLibraryCache(): Sheet[] | null {
  try {
    const raw = localStorage.getItem(KEY)
    return raw ? JSON.parse(raw) as Sheet[] : null
  } catch { return null }
}

export function writeLibraryCache(sheets: Sheet[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(sheets))
  } catch { /* storage quota or private browsing */ }
}

export function clearLibraryCache() {
  try {
    localStorage.removeItem(KEY)
  } catch { /* storage unavailable */ }
}
