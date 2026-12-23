import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { getVerifiedClaims } from '@/lib/supabase/claims';

/**
 * Session refresh proxy (Next.js 16 successor of middleware).
 *
 * Runs on every matched route, keeps the Supabase auth cookie current and
 * enforces the hard gates:
 *   1. unauthenticated users are redirected to /login;
 *   2. authenticated users with a deactivated/suspended account are signed out;
 *   3. signed-in users on auth pages go to /dashboard — but ONLY when they
 *      actually have an active profile. An orphan session (auth user with
 *      no profiles row) must fall through to /login; bouncing it to
 *      /dashboard would loop forever against the (authed) layout, which
 *      redirects profile-less sessions back to /login (signing them out).
 *
 * Fine-grained authorisation is NOT done here — RLS and route handlers own it.
 */

const PROTECTED_PREFIXES = ['/dashboard', '/staff', '/departments', '/tasks', '/inventory', '/facilities', '/maintenance', '/events', '/reports', '/notifications', '/announcements', '/communication', '/settings'];
const AUTH_PAGES = ['/login', '/forgot-password', '/reset-password'];

export async function proxy(request: NextRequest) {
  const url = request.nextUrl.clone();
  const pathname = url.pathname;

  const isProtected = PROTECTED_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
  const isAuthPage = AUTH_PAGES.some((p) => pathname === p || pathname.startsWith(`${p}/`));

  if (!isProtected && !isAuthPage) {
    return NextResponse.next();
  }

  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options),
          );
        },
      },
    },
  );

  // Verify the JWT locally via JWKS (getClaims) with a getUser() fallback
  // — see lib/supabase/claims.ts. Never trust getSession() claims.
  const claims = await getVerifiedClaims(supabase);
  const userId = claims?.sub ?? null;

  if (isProtected && !userId) {
    const loginUrl = new URL('/login', request.url);
    loginUrl.searchParams.set('next', pathname);
    return NextResponse.redirect(loginUrl);
  }

  if (userId) {
    // Account lifecycle check (FR-01: deactivation must end the session).
    const { data: profile } = await supabase
      .from('profiles')
      .select('status')
      .eq('id', userId)
      .maybeSingle();

    if (profile && profile.status !== 'active') {
      await supabase.auth.signOut();
      const loginUrl = new URL('/login', request.url);
      loginUrl.searchParams.set('reason', 'account_inactive');
      return NextResponse.redirect(loginUrl);
    }

    // Only a complete, active account is bounced away from auth pages.
    // A session without a profile falls through so /login can render (and
    // the (authed) layout can sign it out with an explanation).
    if (isAuthPage && profile?.status === 'active') {
      return NextResponse.redirect(new URL('/dashboard', request.url));
    }
  }

  return response;
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)',
  ],
};
