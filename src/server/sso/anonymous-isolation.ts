// Isolasi Identitas Anonim

import { ApiError } from '@/server/errors/api-error';
import type {
  ReportDocument,
  SiskaSessionDocument,
  UserDocument,
} from '@/types/domain';

if (typeof window !== 'undefined') {
  throw new Error(
    '[SISKA Security Violation] src/server/sso/anonymous-isolation.ts tidak boleh diimpor di sisi browser/client.',
  );
}

// Cek Pengguna Anonim
export function isAnonymousUserRecord(
  user: Partial<UserDocument> | null | undefined,
): boolean {
  return Boolean(
    user && (user.isAnonymous === true || user.identityChannel === 'anonymous'),
  );
}

// Cek Laporan Anonim
export function isAnonymousReportRecord(
  report: Partial<ReportDocument> | null | undefined,
): boolean {
  return Boolean(
    report &&
      (report.isAnonymous === true || report.identityChannel === 'anonymous'),
  );
}

// Cek Sesi Anonim
export function isAnonymousSessionRecord(
  session: Partial<SiskaSessionDocument> | null | undefined,
): boolean {
  return Boolean(session && session.identityChannel === 'anonymous');
}

// Validasi Identitas Institusi
export function assertInstitutionIdentityEligibleForSso(
  user: Partial<UserDocument> | null | undefined,
): void {
  if (isAnonymousUserRecord(user)) {
    throw ApiError.forbidden(
      'Identitas anonim terisolasi dan tidak dapat ditautkan atau diakses melalui jalur SSO My-SUKA.',
    );
  }
}
