import { NextRequest } from 'next/server';
import { auth } from '@/auth';
import {
  ADMIN_COOKIE_NAME,
  isAdminEmail,
  verifyAdminSessionCookie,
} from '@/lib/admin-auth';

/**
 * Whether a request comes from an admin: a valid admin session cookie, or a
 * signed-in session whose email is the configured admin address.
 */
export async function verifyAdmin(request: NextRequest): Promise<boolean> {
  if (verifyAdminSessionCookie(request.cookies.get(ADMIN_COOKIE_NAME)?.value) !== null) {
    return true;
  }
  try {
    const session = await auth();
    if (session?.user?.email && isAdminEmail(session.user.email)) return true;
  } catch {
    // NextAuth unavailable, fall through
  }
  return false;
}
