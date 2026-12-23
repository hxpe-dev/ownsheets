// Prompts the browser to save a blob as a file.
export function saveFile(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  // Some browsers start the download after click() returns, so don't revoke right away.
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
