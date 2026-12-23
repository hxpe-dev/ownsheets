import { useEffect, useState } from 'react'
import { supabase } from './lib/supabase'
import type { AuthChangeEvent, Session } from '@supabase/supabase-js'
import LibraryRoute from './routes/Library'
import AuthRoute from './routes/Auth'
import { UserContext } from './lib/UserContext'
import { isOwnerEmail } from './lib/auth'
import { clearLibraryCache, readLibraryCache } from './lib/libraryCache'
import { touchGuestSession } from './lib/queries'

// Whether this anonymous user has redeemed a code that is still valid.
// null means the server could not be asked.
async function hasGuestAccess(userId: string): Promise<boolean | null> {
  if (!navigator.onLine) return null
  const { data, error } = await supabase
    .from('validated_guests')
    .select('user_id')
    .eq('user_id', userId)
    .limit(1)
  return error ? null : data.length > 0
}

// Access tokens last an hour and can't be renewed offline, so a signed-in user
// would be stuck without a session. A stored library means they never signed
// out: open it read-only until the connection is back.
const canBrowseOffline = () => !navigator.onLine && readLibraryCache() !== null

export default function App() {
  // undefined until the stored session has been checked
  const [session, setSession] = useState<Session | null | undefined>(undefined)
  const [offline, setOffline] = useState(canBrowseOffline)

  useEffect(() => {
    let latest = 0                        // only the most recent event may change the session
    let admittedGuest: string | null = null

    async function resolveSession(event: AuthChangeEvent, s: Session | null) {
      const run = ++latest
      if (event === 'SIGNED_OUT') clearLibraryCache()
      setOffline(!s && event === 'INITIAL_SESSION' && canBrowseOffline())

      if (!s?.user.is_anonymous) {
        admittedGuest = null
        setSession(s)
        return
      }

      // Supabase re-emits SIGNED_IN on every tab focus. Keep an admitted guest's
      // screen as it is and only re-check in the background for a revoked code.
      const admitted = s.user.id === admittedGuest
      if (admitted) setSession(s)

      // On the very first use of a code, validate_guest_code() writes the row a
      // moment after the anonymous session appears, so poll briefly. The login
      // form stays mounted meanwhile, and a wrong code ends this with SIGNED_OUT.
      const attempts = admitted || event === 'INITIAL_SESSION' ? 1 : 15
      let access: boolean | null = false
      for (let i = 0; i < attempts && access === false; i++) {
        if (i > 0) await new Promise(r => setTimeout(r, 200))
        access = await hasGuestAccess(s.user.id)
        if (run !== latest) return
      }

      if (access === false) {
        await supabase.auth.signOut()
        if (run === latest) setSession(null) // in case the sign-out request itself failed
        return
      }
      // When the server is unreachable, let the guest see what is cached on the
      // device. Anything else is still refused by the database.
      admittedGuest = s.user.id
      setSession(s)
      if (access) touchGuestSession() // update last_seen_at for usage tracking
    }

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, s) => {
      resolveSession(event, s)
    })
    return () => {
      latest = -1
      subscription.unsubscribe()
    }
  }, [])

  if (session === undefined && !offline) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#080808]">
        <div className="w-5 h-5 border border-zinc-800 border-t-indigo-500 rounded-full animate-spin" />
      </div>
    )
  }

  return (
    <UserContext.Provider value={{ isOwner: isOwnerEmail(session?.user?.email) }}>
      {session || offline ? <LibraryRoute /> : <AuthRoute />}
    </UserContext.Provider>
  )
}
