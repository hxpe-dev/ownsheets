import { supabase } from './supabase'
import { getPageCount } from './pdf'
import { hashCode } from './auth'
import { evictFromCache } from './pdfCache'
import type { Setlist, Sheet } from '../types'

// Access codes

export interface AccessCodeGuest {
  user_id: string
  last_seen_at: string
  download_count: number
  download_bytes: number
}

export interface AccessCode {
  id: string
  label: string
  created_at: string
  validated_guests: AccessCodeGuest[]
}

export async function getAccessCodes() {
  return supabase
    .from('access_codes')
    .select('id, label, created_at, validated_guests(user_id, last_seen_at, download_count, download_bytes)')
    .order('created_at')
}

// Returns the id of the new code.
export async function createAccessCode(label: string, code: string): Promise<string> {
  const code_hash = await hashCode(code)
  const { data, error } = await supabase
    .from('access_codes').insert({ label: label.trim(), code_hash }).select('id').single()
  if (error?.code === '23505') throw new Error('This code already exists, pick another one.')
  if (error) throw error
  return data.id as string
}

export async function deleteAccessCode(id: string): Promise<void> {
  const { error } = await supabase.from('access_codes').delete().eq('id', id)
  if (error) throw error
}

export async function touchGuestSession() {
  await supabase.rpc('touch_guest_session')
}

export async function getStorageUsage(): Promise<number> {
  const { data } = await supabase.rpc('get_storage_usage')
  return (data as number) ?? 0
}

// Counts a download only. Its bytes were already reported by recordGuestEgress
// when the file was fetched, passing them again would count them twice.
export async function recordGuestDownload() {
  await supabase.rpc('record_guest_download', { p_bytes: 0 })
}

export async function recordGuestEgress(bytes: number) {
  await supabase.rpc('record_guest_egress', { p_bytes: bytes })
}

// Sheets

// Supabase caps every response (1000 rows by default), so read page by page.
export async function getSheets(): Promise<Sheet[]> {
  const sheets: Sheet[] = []
  for (;;) {
    const { data, count, error } = await supabase
      .from('sheets').select('*', { count: 'exact' })
      .order('title').order('id')
      .range(sheets.length, sheets.length + 999)
    if (error) throw error
    sheets.push(...(data as Sheet[]))
    if (data.length === 0 || sheets.length >= (count ?? 0)) return sheets
  }
}

export async function uploadSheet(
  file: File,
  meta: { 
    title: string
    composer: string
    arranger: string
    key: string
    difficulty: number | null
    tags: string[] 
  },
) {
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error('Not authenticated')

  // Read the PDF first: a corrupt file should fail before anything is stored.
  const pageCount = await getPageCount(file)

  const id = crypto.randomUUID()
  const path = `${user.id}/${id}.pdf`

  const { error: storageError } = await supabase.storage
    .from('sheets').upload(path, file, { contentType: 'application/pdf' })
  if (storageError) throw storageError

  const { error } = await supabase.from('sheets').insert({
    id, owner_id: user.id,
    title: meta.title.trim(),
    composer: meta.composer.trim() || null,
    arranger: meta.arranger.trim() || null,
    key: meta.key.trim() || null,
    difficulty: meta.difficulty,
    tags: meta.tags, file_path: path, page_count: pageCount,
  })
  if (error) {
    await supabase.storage.from('sheets').remove([path]) // don't leave an orphaned file behind
    throw error
  }
}

export async function updateSheet(
  id: string,
  meta: { 
    title: string
    composer: string
    arranger: string
    key: string
    difficulty: number | null
    tags: string[] 
  },
) {
  const { error } = await supabase.from('sheets').update({
    title: meta.title.trim(),
    composer: meta.composer.trim() || null,
    arranger: meta.arranger.trim() || null,
    key: meta.key.trim() || null,
    difficulty: meta.difficulty,
    tags: meta.tags,
    updated_at: new Date().toISOString(),
  }).eq('id', id)
  if (error) throw error
}

export async function deleteSheet(id: string, filePath: string) {
  const { error: storageError } = await supabase.storage.from('sheets').remove([filePath])
  if (storageError) throw storageError
  const { error } = await supabase.from('sheets').delete().eq('id', id)
  if (error) throw error
  await evictFromCache(filePath)
}

// Setlists

export async function getSetlists() {
  return supabase.from('setlists').select('*').order('name')
}

export async function createSetlist(name: string): Promise<Setlist> {
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error('Not authenticated')
  const { data, error } = await supabase
    .from('setlists').insert({ name: name.trim(), owner_id: user.id }).select().single()
  if (error) throw error
  return data as Setlist
}

export async function deleteSetlist(id: string) {
  const { error } = await supabase.from('setlists').delete().eq('id', id)
  if (error) throw error
}

export async function getSetlistSheets(setlistId: string) {
  return supabase
    .from('setlist_items').select('position, sheets(*)')
    .eq('setlist_id', setlistId).order('position')
}

export async function addToSetlist(setlistId: string, sheetId: string) {
  const { data, error: readError } = await supabase
    .from('setlist_items').select('position')
    .eq('setlist_id', setlistId).order('position', { ascending: false }).limit(1)
  if (readError) throw readError
  const position = (data[0]?.position ?? -1) + 1
  const { error } = await supabase
    .from('setlist_items').insert({ setlist_id: setlistId, sheet_id: sheetId, position })
  // 23505: the sheet is already in this setlist, which is what the user wanted
  if (error && error.code !== '23505') throw error
}

export async function removeFromSetlist(setlistId: string, sheetId: string) {
  const { error } = await supabase.from('setlist_items').delete()
    .eq('setlist_id', setlistId).eq('sheet_id', sheetId)
  if (error) throw error
}
