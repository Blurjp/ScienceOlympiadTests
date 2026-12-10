"use client"

// Google One Tap (Google Identity Services).
//
// Renders nothing on screen. For signed-out visitors it shows Google's
// official One Tap prompt: a card naming one Google account, one click to
// sign in with it. To use another account the visitor closes the card and
// uses "Sign in with Google", which opens Google's account picker.
//
// Auto-select stays off on purpose. With it on, a visitor who is signed in
// to Google is signed in here silently, as whoever used this browser last:
// on a device students share, the next one to open the site would practise
// under the previous one's account. A click on a card that shows the
// account is the smallest safe step.
//
// The GSI script is loaded even while signed in so that the sign-out flows
// can call disableAutoSelect() (which Google requires after an explicit
// sign-out whenever auto-select is in use, and is harmless otherwise).

import { useEffect } from "react"
import { useRouter } from "next/navigation"
import { signIn, useSession } from "next-auth/react"

interface CredentialResponse {
  credential: string
  select_by?: string
}

interface GoogleIdApi {
  initialize: (config: {
    client_id: string
    auto_select?: boolean
    cancel_on_tap_outside?: boolean
    callback: (response: CredentialResponse) => void
  }) => void
  prompt: (listener?: (notification: unknown) => void) => void
  disableAutoSelect: () => void
}

declare global {
  interface Window {
    google?: {
      accounts: { id: GoogleIdApi }
    }
  }
}

export function disableGoogleAutoSelect() {
  try {
    window.google?.accounts.id.disableAutoSelect()
  } catch {
    // GSI not loaded - nothing to disable
  }
}

export function OneTap({ clientId }: { clientId?: string }) {
  const { status } = useSession()
  const router = useRouter()

  useEffect(() => {
    if (!clientId) return

    let cancelled = false
    let api: GoogleIdApi | undefined

    const start = () => {
      if (cancelled) return
      api = window.google?.accounts.id
      if (!api) return

      api.initialize({
        client_id: clientId,
        // Never silent: see the note at the top of this file
        auto_select: false,
        cancel_on_tap_outside: false,
        callback: async (response) => {
          try {
            // signIn(..., { redirect: false }) resolves with an `error`
            // field instead of throwing when the server rejects the token.
            const result = await signIn("google-one-tap", {
              credential: response.credential,
              redirect: false,
            })
            if (result?.error) {
              console.error("One Tap sign-in failed:", result.error)
              return
            }
            // Refresh server components (header etc.) to reflect the session
            router.refresh()
          } catch (error) {
            console.error("One Tap sign-in failed:", error)
          }
        },
      })

      // Only show the prompt for signed-out visitors.
      if (status === "unauthenticated") api.prompt()
    }

    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://accounts.google.com/gsi/client"]'
    )
    if (existing) {
      // Script tag present (e.g. effect re-ran after status change). It may
      // still be loading, in which case this run's `start` has to run on load.
      start()
      if (!window.google?.accounts?.id) {
        existing.addEventListener("load", start, { once: true })
      }
    } else {
      const script = document.createElement("script")
      script.src = "https://accounts.google.com/gsi/client"
      script.async = true
      script.defer = true
      script.onload = start
      document.head.appendChild(script)
    }

    return () => {
      cancelled = true
    }
  }, [clientId, status, router])

  return null
}
