import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import {
  LiveAdminDashboard,
  LiveUserDashboard,
} from '@/components/live-pages';
import { buildSsoLaunchHref, resolveCanonicalOrigin, withBasePath } from '@/lib/base-path';
import { ApiError } from '@/server/errors/api-error';
import { ensureCentralSessionActive } from '@/server/sso/central-session.service';
import { SSO_COOKIE_NAMES } from '@/server/sso/config';
import { verifySiskaSessionToken } from '@/server/sso/session.service';

export const metadata: Metadata = { title: 'Dashboard' };
export const dynamic = 'force-dynamic';

export default async function DashboardPage() {
  const cookieStore = await cookies();
  const rawToken = cookieStore.get(SSO_COOKIE_NAMES.SESSION)?.value?.trim();

  if (!rawToken) {
    // Next.js redirect() menambahkan basePath '/siska' otomatis pada tujuan app-relative
    const returnTo = withBasePath('/dashboard');
    redirect(
      resolveCanonicalOrigin()
        ? buildSsoLaunchHref(returnTo)
        : `/api/v1/auth/sso/launch?return_to=${encodeURIComponent(returnTo)}`,
    );
  }

  let isVerifiedAdmin: boolean | null = null;
  let redirectReason = 'session_expired';
  try {
    const verified = await verifySiskaSessionToken(rawToken, {
      touchActivity: false,
      requestId: 'ssr_dashboard',
    });

    await ensureCentralSessionActive({
      sessionHash: verified.sessionHash,
      session: verified.session,
      sensitiveOperation: false,
      requestId: 'ssr_dashboard',
    });

    isVerifiedAdmin = verified.role === 'admin' && verified.claimVerified;
  } catch (error) {
    isVerifiedAdmin = null;
    if (error instanceof ApiError) {
      redirectReason =
        error.reason ??
        error.headers?.['X-Siska-Session-Status'] ??
        error.headers?.['x-siska-session-status'] ??
        'session_expired';
    }
  }

  if (isVerifiedAdmin === null) {
    redirect(`/login?sso_error=${encodeURIComponent(redirectReason)}`);
  }

  return isVerifiedAdmin ? <LiveAdminDashboard /> : <LiveUserDashboard />;
}
