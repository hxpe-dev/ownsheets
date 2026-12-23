// Supabase returns database errors as plain objects, not Error instances, so
// `err instanceof Error` alone would hide the real message.
export function errorMessage(err: unknown, fallback: string): string {
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const { message } = err
    if (typeof message === 'string' && message) return message
  }
  return fallback
}
