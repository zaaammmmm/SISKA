// Guardrail Isolasi Identitas Anonim vs Domain Institusi SSO (Contract §10 & Integration §0, §5, §11)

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

// Deteksi apakah dokumen pengguna termasuk jalur anonim SISKA
export function isAnonymousUserRecord(
  user: Partial<UserDocument> | null | undefined,
): boolean {
  return Boolean(
    user && (user.isAnonymous === true || user.identityChannel === 'anonymous'),
  );
}

// Deteksi apakah dokumen laporan termasuk jalur anonim SISKA
export function isAnonymousReportRecord(
  report: Partial<ReportDocument> | null | undefined,
): boolean {
  return Boolean(
    report &&
      (report.isAnonymous === true || report.identityChannel === 'anonymous'),
  );
}

// Deteksi apakah dokumen sesi menandai jalur anonim SISKA
export function isAnonymousSessionRecord(
  session: Partial<SiskaSessionDocument> | null | undefined,
): boolean {
  return Boolean(session && session.identityChannel === 'anonymous');
}

// Penegakan Invariant: Identitas anonim dilarang keras diproses/ditautkan oleh alur SSO
export function assertInstitutionIdentityEligibleForSso(
  user: Partial<UserDocument> | null | undefined,
): void {
  if (isAnonymousUserRecord(user)) {
    throw ApiError.forbidden(
      'Identitas anonim terisolasi dan tidak dapat ditautkan atau diakses melalui jalur SSO My-SUKA.',
    );
  }
}
