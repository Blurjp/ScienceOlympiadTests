import NextAuth from "next-auth"
import Google from "next-auth/providers/google"
import Credentials from "next-auth/providers/credentials"
import { createUser, getUserByEmail, getUserById, getSubscriptionStatus, updateUser } from "@/lib/database"

// How often the JWT's subscription status is refreshed from the database.
// Without this, plan changes made via Stripe webhooks (upgrade, cancel,
// downgrade at period end) would not appear until the user signs in again.
const SUBSCRIPTION_REFRESH_MS = 60_000

/**
 * Find the account for a sign-in. The provider id is the stable key and is
 * tried first: a Google account's email can change, and a changed email that
 * now belongs to a different row must never adopt that row's entitlements.
 * Email is the fallback for rows created before ids were stored this way.
 */
async function findUser(email?: string | null, id?: string | null) {
  if (id) {
    const byId = await getUserById(id);
    if (byId) return byId;
  }
  return email ? getUserByEmail(email) : null;
}

export const { handlers, signIn, signOut, auth } = NextAuth({
  providers: [
    Google({
      clientId: process.env.GOOGLE_CLIENT_ID!,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
    }),
    // Google One Tap (Identity Services): returning users can sign in from an
    // on-page Google prompt that names the account it will use, without the
    // full OAuth redirect flow. The prompt returns a signed Google ID token
    // which we verify below before creating a session.
    Credentials({
      id: "google-one-tap",
      name: "Google One Tap",
      credentials: {
        credential: { label: "Credential", type: "text" },
      },
      async authorize(credentials) {
        const credential = credentials?.credential
        if (!credential || typeof credential !== "string") return null

        // tokeninfo verifies the token's signature server-side; it only
        // returns a payload for valid, unexpired tokens.
        const res = await fetch(
          `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`
        )
        if (!res.ok) return null
        const payload = await res.json()

        // The token must be minted for *our* client ID (critical: prevents
        // tokens obtained for another app from being replayed here).
        if (payload.aud !== process.env.GOOGLE_CLIENT_ID) return null
        if (payload.email_verified !== "true" && payload.verified_email !== true) return null
        if (!payload.email || !payload.sub) return null
        if (Number(payload.exp) * 1000 < Date.now()) return null

        // The signIn and jwt callbacks below handle the DB upsert and
        // subscription enrichment, exactly like the full OAuth flow.
        return {
          id: payload.sub,
          email: payload.email,
          name: payload.name || payload.email,
          image: payload.picture || undefined,
        }
      },
    }),
  ],
  trustHost: true,
  callbacks: {
    async signIn({ user, account }) {
      if (!user.email) return false

      try {
        // Check if user exists
        let existingUser = await findUser(user.email, user.id)

        if (!existingUser) {
          // Create new user
          existingUser = await createUser({
            id: user.id || crypto.randomUUID(),
            email: user.email,
            name: user.name || undefined,
            image: user.image || undefined,
            provider: account?.provider,
            providerAccountId: account?.providerAccountId,
          })
        } else if (
          existingUser.email?.toLowerCase() !== user.email.toLowerCase()
        ) {
          // The provider reports a new address. Persist it so checkout, the
          // billing portal and email keep finding this account. A conflict
          // (the address belongs to another row) is caught below and leaves
          // the sign-in working.
          await updateUser(existingUser.id, { email: user.email })
        }

        return true
      } catch (error) {
        console.error("Error during sign in:", error)
        // Still allow sign in even if DB fails - user data will be in token
        return true
      }
    },
    async jwt({ token, user, trigger }) {
      if (user) {
        // Set basic info from OAuth provider
        token.id = user.id
        token.email = user.email
        token.name = user.name
        token.picture = user.image
        token.subscriptionStatus = 'free'
        token.isPro = false
        token.subscriptionIsSeason = false

        // Try to get additional info from DB
        try {
          const dbUser = await findUser(user.email!, user.id)
          if (dbUser) {
            token.id = dbUser.id
            // Apply read-time Season Pass expiry so an expired season never
            // grants Pro, even immediately after sign-in.
            const status = await getSubscriptionStatus(dbUser.id)
            token.subscriptionStatus = status
            token.isPro = status === 'active'
            // Active with no Stripe subscription object = Season Pass
            token.subscriptionIsSeason = token.isPro && !dbUser.subscriptionId
            // Only stamp a successful lookup: a failed one must retry on the
            // next request instead of caching `free` for a paying user.
            token.subscriptionCheckedAt = Date.now()
          }
        } catch (error) {
          console.error("Error fetching user from DB:", error)
          // Continue with OAuth data
        }
      }

      // Refresh subscription status from the DB when stale (throttled), on
      // session update, or when never checked. Uses getSubscriptionStatus so
      // Season Pass expiry is applied at read time, keeping the token accurate.
      const lastCheckedAt = (token.subscriptionCheckedAt as number) || 0
      if (
        token.email &&
        (trigger === 'update' || Date.now() - lastCheckedAt > SUBSCRIPTION_REFRESH_MS)
      ) {
        try {
          const dbUser = await findUser(token.email as string, token.id as string | undefined)
          if (dbUser) {
            // Self-heal the token identity: if the sign-in DB lookup
            // failed, token.id is the OAuth provider id, which matches no
            // rows in tests/users. That silently empties "My Tests" for
            // the life of the JWT. Repair it from the authoritative row.
            token.id = dbUser.id
            const status = await getSubscriptionStatus(dbUser.id)
            token.subscriptionStatus = status
            token.isPro = status === 'active'
            // Active with no Stripe subscription object = Season Pass
            token.subscriptionIsSeason = token.isPro && !dbUser.subscriptionId
          }
          token.subscriptionCheckedAt = Date.now()
        } catch (error) {
          console.error("Error refreshing subscription status:", error)
        }
      }

      return token
    },
    async session({ session, token }) {
      if (session.user) {
        session.user.id = token.id as string || token.sub || ""
        session.user.email = token.email as string || ""
        session.user.name = token.name as string || ""
        session.user.image = token.picture as string || ""
        session.user.subscriptionStatus = (token.subscriptionStatus as 'free' | 'active' | 'canceled' | 'past_due') || 'free'
        session.user.isPro = token.isPro as boolean || false
        session.user.subscriptionIsSeason = token.subscriptionIsSeason as boolean || false
      }
      return session
    },
  },
  pages: {
    signIn: "/login",
  },
  session: {
    strategy: "jwt",
  },
})
