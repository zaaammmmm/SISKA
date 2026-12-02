// Layanan JIT Provisioning, Pemetaan Identitas My-SUKA, & Rekonsiliasi Admin

import type { DocumentData, Query } from 'firebase-admin/firestore';
import { getAdminAuth, getAdminDb } from '@/lib/firebase/admin';
import {
  firestoreCollections,
  toIsoDateString,
  toIsoStringOrNull,
} from '@/lib/firebase/firestore';
import { requireAdmin } from '@/server/authz/permissions';
import type { AuthenticatedCaller } from '@/server/authz/verify-token';
import { ApiError } from '@/server/errors/api-error';
import { recordAuditEventInTransaction } from '@/server/services/audit.service';
import { serializeUserDoc } from '@/server/services/profile.service';
import {
  assertInstitutionIdentityEligibleForSso,
  isAnonymousUserRecord,
} from '@/server/sso/anonymous-isolation';
import { isFirestoreAlreadyExistsError } from '@/server/sso/jti-replay.service';
import type { VerifiedHandoffJwtPayload } from '@/server/sso/jwt-verifier';
import { sha256Hex } from '@/server/sso/transaction.service';
import {
  assertAllowlistedKeys,
  validateResourceId,
  type PaginationParams,
} from '@/server/validators/common';
import type {
  PaginatedResponse,
  SerializedSsoReconciliationItem,
  SerializedUserProfile,
} from '@/types/api';
import type {
  AuthSource,
  MysukaIdentityMappingDocument,
  SsoReconciliationDocument,
  SsoReconciliationStatus,
  UserDocument,
  UserRole,
} from '@/types/domain';

if (typeof window !== 'undefined') {
  throw new Error(
    '[SISKA Security Violation] src/server/services/sso-identity.service.ts tidak boleh diimpor di sisi browser/client.',
  );
}

export class SsoReconciliationRequiredError extends ApiError {
  public readonly reconciliationId: string;

  constructor(reconciliationId: string) {
    super({
      code: 'CONFLICT',
      status: 409,
      message:
        'Akun lokal dengan email yang sama sudah terdaftar dan memerlukan peninjauan administrator sebelum ditautkan ke My-SUKA.',
    });
    this.name = 'SsoReconciliationRequiredError';
    this.reconciliationId = reconciliationId;
  }
}

export interface ResolvedSsoIdentity {
  uid: string;
  role: UserRole;
  authSource: AuthSource;
  mysukaUserId: string;
  provisioned: boolean;
  profile: SerializedUserProfile;
}

function serializeReconciliationDoc(
  id: string,
  data: DocumentData,
): SerializedSsoReconciliationItem {
  return {
    id,
    mysukaUserId: String(data.mysukaUserId ?? ''),
    email: String(data.email ?? ''),
    displayName: String(data.displayName ?? ''),
    nimNip: typeof data.nimNip === 'string' ? data.nimNip : null,
    candidateUids: Array.isArray(data.candidateUids)
      ? data.candidateUids.map((uid) => String(uid))
      : [],
    reason:
      data.reason === 'multiple_matches' ? 'multiple_matches' : 'email_conflict',
    status: (data.status as SsoReconciliationStatus) ?? 'pending',
    resolvedBy: typeof data.resolvedBy === 'string' ? data.resolvedBy : null,
    resolvedUid: typeof data.resolvedUid === 'string' ? data.resolvedUid : null,
    resolvedAt: toIsoStringOrNull(data.resolvedAt),
    createdAt: toIsoDateString(data.createdAt),
    updatedAt: toIsoDateString(data.updatedAt),
  };
}

async function syncExistingMappedUser(params: {
  sub: string;
  firebaseUid: string;
  verifiedJwt: VerifiedHandoffJwtPayload;
  now: Date;
  provisioned: boolean;
}): Promise<ResolvedSsoIdentity> {
  const db = getAdminDb();
  const userRef = firestoreCollections.users().doc(params.firebaseUid);
  const { profile } = params.verifiedJwt;

  return db.runTransaction(async (tx) => {
    const userSnap = await tx.get(userRef);
    if (!userSnap.exists) {
      throw ApiError.internal(
        'Mapped Firebase user document does not exist.',
        'Data akun lokal untuk pengguna SSO tidak ditemukan.',
      );
    }

    const existing = userSnap.data() as UserDocument;
    assertInstitutionIdentityEligibleForSso(existing);

    if (existing.status === 'disabled') {
      throw ApiError.forbidden(
        'Akun SISKA Anda sedang dinonaktifkan. Hubungi administrator.',
      );
    }

    if (existing.mysukaUserId && existing.mysukaUserId !== params.sub) {
      throw ApiError.conflict(
        'Akun lokal SISKA ini sudah terhubung dengan identitas My-SUKA lain.',
      );
    }

    const patch: Record<string, unknown> = {
      displayName: profile.name,
      email: profile.email,
      mysukaUserId: params.sub,
      nimNip: profile.nim_nip,
      faculty: profile.faculty,
      department: profile.department,
      profileSyncedAt: params.now,
      updatedAt: params.now,
    };
    if (profile.photo_url) {
      patch.photoUrl = profile.photo_url;
    }

    // Invariant: jangan pernah menimpa role lokal maupun status akun dari klaim global
    tx.update(userRef, patch);

    const serialized = serializeUserDoc(params.firebaseUid, {
      ...existing,
      ...patch,
    });

    return {
      uid: params.firebaseUid,
      role: existing.role,
      authSource: 'mysuka',
      mysukaUserId: params.sub,
      provisioned: params.provisioned,
      profile: serialized,
    };
  });
}

async function recordReconciliationConflict(params: {
  sub: string;
  verifiedJwt: VerifiedHandoffJwtPayload;
  candidateUids: string[];
  requestId: string;
  now: Date;
}): Promise<string> {
  const db = getAdminDb();
  const reconciliationId = `recon_${sha256Hex(params.sub).slice(0, 32)}`;
  const queueRef = firestoreCollections
    .ssoReconciliationQueue()
    .doc(reconciliationId);
  const { profile } = params.verifiedJwt;

  await db.runTransaction(async (tx) => {
    const existingSnap = await tx.get(queueRef);

    if (!existingSnap.exists) {
      const reason: SsoReconciliationDocument['reason'] =
        params.candidateUids.length > 1 ? 'multiple_matches' : 'email_conflict';
      const newDoc: SsoReconciliationDocument = {
        mysukaUserId: params.sub,
        email: profile.email,
        displayName: profile.name,
        nimNip: profile.nim_nip,
        candidateUids: params.candidateUids,
        reason,
        status: 'pending',
        resolvedBy: null,
        resolvedUid: null,
        resolvedAt: null,
        createdAt: params.now,
        updatedAt: params.now,
      };
      tx.create(queueRef, newDoc);
    } else {
      const existingData = existingSnap.data() as SsoReconciliationDocument;
      if (existingData.status === 'pending') {
        const mergedCandidates = Array.from(
          new Set([
            ...(existingData.candidateUids ?? []),
            ...params.candidateUids,
          ]),
        );
        tx.update(queueRef, {
          candidateUids: mergedCandidates,
          reason:
            mergedCandidates.length > 1 ? 'multiple_matches' : 'email_conflict',
          displayName: profile.name,
          nimNip: profile.nim_nip,
          updatedAt: params.now,
        });
      }
    }

    recordAuditEventInTransaction(tx, {
      actorUid: 'system:sso',
      action: 'sso.login_failed',
      targetType: 'sso_reconciliation',
      targetId: reconciliationId,
      requestId: params.requestId,
      occurredAt: params.now,
    });
  });

  return reconciliationId;
}

// Resolusi atau JIT Provisioning Identitas My-SUKA Berdasarkan Claim `sub`
export async function resolveOrProvisionMysukaUser(
  verifiedJwt: VerifiedHandoffJwtPayload,
  requestId: string,
  options?: { now?: Date },
): Promise<ResolvedSsoIdentity> {
  const now = options?.now ?? new Date();
  const sub = verifiedJwt.sub;
  const { profile } = verifiedJwt;
  const db = getAdminDb();
  const adminAuth = getAdminAuth();
  const mappingRef = firestoreCollections.mysukaIdentityMappings().doc(sub);

  const existingMappingSnap = await mappingRef.get();
  if (existingMappingSnap.exists) {
    const mapping = existingMappingSnap.data() as MysukaIdentityMappingDocument;
    return syncExistingMappedUser({
      sub,
      firebaseUid: mapping.firebaseUid,
      verifiedJwt,
      now,
      provisioned: false,
    });
  }

  // Pemeriksaan Anti-Auto-Link: deteksi akun lokal dengan email sama
  const candidateUidSet = new Set<string>();
  const emailSnap = await firestoreCollections
    .users()
    .where('email', '==', profile.email)
    .get();
  for (const doc of emailSnap.docs) {
    const data = doc.data() as UserDocument;
    if (isAnonymousUserRecord(data)) {
      continue;
    }
    if (data.mysukaUserId !== sub) {
      candidateUidSet.add(doc.id);
    }
  }

  try {
    const existingAuthUser = await adminAuth.getUserByEmail(profile.email);
    if (existingAuthUser?.uid) {
      const authProfileSnap = await firestoreCollections
        .users()
        .doc(existingAuthUser.uid)
        .get();
      const authProfileData = authProfileSnap.exists
        ? (authProfileSnap.data() as UserDocument)
        : null;
      if (authProfileData && isAnonymousUserRecord(authProfileData)) {
        // Jalur anonim tidak pernah boleh ditautkan atau dianggap konflik akun institusi
      } else if (!authProfileData || authProfileData.mysukaUserId !== sub) {
        candidateUidSet.add(existingAuthUser.uid);
      }
    }
  } catch (error) {
    const code = (error as { code?: unknown })?.code;
    if (code !== 'auth/user-not-found') {
      throw ApiError.internal(
        error instanceof Error
          ? error.message
          : 'Gagal memeriksa akun Firebase Auth existing.',
        'Terjadi kendala saat memverifikasi identitas akun lokal.',
      );
    }
  }

  if (candidateUidSet.size > 0) {
    const reconciliationId = await recordReconciliationConflict({
      sub,
      verifiedJwt,
      candidateUids: Array.from(candidateUidSet),
      requestId,
      now,
    });
    throw new SsoReconciliationRequiredError(reconciliationId);
  }

  // Buat akun Firebase Auth tanpa password untuk user institusi baru
  let createdAuthUser: { uid: string };
  try {
    createdAuthUser = await adminAuth.createUser({
      displayName: profile.name,
      email: profile.email,
      ...(profile.photo_url ? { photoURL: profile.photo_url } : {}),
      disabled: false,
    });
  } catch (error) {
    const code = (error as { code?: unknown })?.code;
    if (code === 'auth/email-already-exists') {
      const authUser = await adminAuth
        .getUserByEmail(profile.email)
        .catch(() => null);
      const reconciliationId = await recordReconciliationConflict({
        sub,
        verifiedJwt,
        candidateUids: authUser?.uid ? [authUser.uid] : [],
        requestId,
        now,
      });
      throw new SsoReconciliationRequiredError(reconciliationId);
    }
    throw ApiError.internal(
      error instanceof Error
        ? error.message
        : 'Gagal membuat pengguna Firebase Auth baru untuk JIT SSO.',
      'Gagal menginisialisasi akun SISKA dari SSO My-SUKA.',
    );
  }

  try {
    // Role lokal awal wajib ditentukan aturan aplikasi ('reporter'), bukan role global IdP
    await adminAuth.setCustomUserClaims(createdAuthUser.uid, {
      role: 'reporter',
    });

    const txResult = await db.runTransaction(async (tx) => {
      const freshMappingSnap = await tx.get(mappingRef);
      if (freshMappingSnap.exists) {
        const winner = freshMappingSnap.data() as MysukaIdentityMappingDocument;
        return { winnerUid: winner.firebaseUid, newUser: null };
      }

      const newMapping: MysukaIdentityMappingDocument = {
        mysukaUserId: sub,
        firebaseUid: createdAuthUser.uid,
        createdAt: now,
        updatedAt: now,
        linkedBy: null,
      };

      const newUser: UserDocument = {
        uid: createdAuthUser.uid,
        displayName: profile.name,
        email: profile.email,
        role: 'reporter',
        mysukaUserId: sub,
        authSource: 'mysuka',
        status: 'active',
        isAnonymous: false,
        identityChannel: 'institution',
        nimNip: profile.nim_nip,
        faculty: profile.faculty,
        department: profile.department,
        ...(profile.photo_url ? { photoUrl: profile.photo_url } : {}),
        profileSyncedAt: now,
        createdAt: now,
        updatedAt: now,
      };

      const newUserRef = firestoreCollections.users().doc(createdAuthUser.uid);
      tx.create(mappingRef, newMapping);
      tx.create(newUserRef, newUser);
      recordAuditEventInTransaction(tx, {
        actorUid: createdAuthUser.uid,
        action: 'sso.jit_provisioned',
        targetType: 'user',
        targetId: createdAuthUser.uid,
        requestId,
        occurredAt: now,
      });

      return { winnerUid: null, newUser };
    });

    if (txResult.winnerUid) {
      await adminAuth.deleteUser(createdAuthUser.uid).catch(() => undefined);
      return syncExistingMappedUser({
        sub,
        firebaseUid: txResult.winnerUid,
        verifiedJwt,
        now,
        provisioned: false,
      });
    }

    return {
      uid: createdAuthUser.uid,
      role: 'reporter',
      authSource: 'mysuka',
      mysukaUserId: sub,
      provisioned: true,
      profile: serializeUserDoc(createdAuthUser.uid, txResult.newUser!),
    };
  } catch (error) {
    // Compensating cleanup jika transaksi gagal atau terjadi race condition commit
    await adminAuth.deleteUser(createdAuthUser.uid).catch(() => undefined);

    if (isFirestoreAlreadyExistsError(error)) {
      const winnerSnap = await mappingRef.get();
      if (winnerSnap.exists) {
        const winner = winnerSnap.data() as MysukaIdentityMappingDocument;
        return syncExistingMappedUser({
          sub,
          firebaseUid: winner.firebaseUid,
          verifiedJwt,
          now,
          provisioned: false,
        });
      }
    }

    throw error;
  }
}

// Daftar Antrean Rekonsiliasi Akun SSO (Admin Only)
export async function listSsoReconciliations(
  caller: AuthenticatedCaller,
  params: PaginationParams & { status?: SsoReconciliationStatus | 'all' },
): Promise<PaginatedResponse<SerializedSsoReconciliationItem>> {
  requireAdmin(caller);
  const db = getAdminDb();

  let fsQuery: Query = firestoreCollections.ssoReconciliationQueue();
  if (params.status && params.status !== 'all') {
    fsQuery = fsQuery.where('status', '==', params.status);
  }
  fsQuery = fsQuery.orderBy('createdAt', 'desc');

  if (params.cursor) {
    const cursorSnap = await firestoreCollections
      .ssoReconciliationQueue()
      .doc(params.cursor)
      .get();
    if (!cursorSnap.exists) {
      const msg = "Parameter 'cursor' rekonsiliasi tidak valid.";
      throw ApiError.validation(msg, { cursor: msg });
    }
    fsQuery = fsQuery.startAfter(cursorSnap);
  }

  const snap = await fsQuery.limit(params.limit + 1).get();
  const hasMore = snap.docs.length > params.limit;
  const pageDocs = hasMore ? snap.docs.slice(0, params.limit) : snap.docs;

  return {
    items: pageDocs.map((doc) => serializeReconciliationDoc(doc.id, doc.data())),
    nextCursor:
      hasMore && pageDocs.length > 0 ? pageDocs[pageDocs.length - 1].id : null,
  };
}

export function validateLinkSsoReconciliationInput(
  payload: Record<string, unknown>,
): { targetUid: string } {
  assertAllowlistedKeys(
    payload,
    ['targetUid'],
    'penautan rekonsiliasi akun SSO',
  );
  const targetUid = validateResourceId(payload.targetUid, 'targetUid');
  return { targetUid };
}

// Penautan Manual Akun Existing ke Identitas My-SUKA oleh Admin
export async function linkSsoReconciliationAccount(
  caller: AuthenticatedCaller,
  reconciliationId: string,
  input: { targetUid: string },
  requestId: string,
  options?: { now?: Date },
): Promise<SerializedSsoReconciliationItem> {
  const admin = requireAdmin(caller);
  const safeReconciliationId = validateResourceId(
    reconciliationId,
    'reconciliationId',
  );
  const targetUid = validateResourceId(input.targetUid, 'targetUid');
  const now = options?.now ?? new Date();
  const db = getAdminDb();

  return db.runTransaction(async (tx) => {
    const queueRef = firestoreCollections
      .ssoReconciliationQueue()
      .doc(safeReconciliationId);
    const queueSnap = await tx.get(queueRef);

    if (!queueSnap.exists) {
      throw ApiError.notFound('Permintaan rekonsiliasi SSO tidak ditemukan.');
    }

    const queueData = queueSnap.data() as SsoReconciliationDocument;
    if (queueData.status !== 'pending') {
      throw ApiError.conflict(
        'Permintaan rekonsiliasi SSO ini sudah selesai diproses.',
      );
    }

    const mappingRef = firestoreCollections
      .mysukaIdentityMappings()
      .doc(queueData.mysukaUserId);
    const existingMappingSnap = await tx.get(mappingRef);
    if (existingMappingSnap.exists) {
      throw ApiError.conflict(
        'Identitas My-SUKA pada antrean ini sudah tertaut ke akun SISKA.',
      );
    }

    const userRef = firestoreCollections.users().doc(targetUid);
    const userSnap = await tx.get(userRef);
    if (!userSnap.exists) {
      throw ApiError.notFound('Akun SISKA target tidak ditemukan.');
    }

    const userData = userSnap.data() as UserDocument;
    assertInstitutionIdentityEligibleForSso(userData);

    if (
      userData.mysukaUserId &&
      userData.mysukaUserId !== queueData.mysukaUserId
    ) {
      throw ApiError.conflict(
        'Akun SISKA target sudah tertaut ke identitas My-SUKA lain.',
      );
    }

    const existingReverseMapping = await tx.get(
      firestoreCollections
        .mysukaIdentityMappings()
        .where('firebaseUid', '==', targetUid)
        .limit(1),
    );
    if (!existingReverseMapping.empty) {
      throw ApiError.conflict(
        'Akun SISKA target sudah memiliki pemetaan identitas My-SUKA aktif.',
      );
    }

    const newMapping: MysukaIdentityMappingDocument = {
      mysukaUserId: queueData.mysukaUserId,
      firebaseUid: targetUid,
      createdAt: now,
      updatedAt: now,
      linkedBy: admin.uid,
    };

    tx.create(mappingRef, newMapping);
    // Pertahankan seluruh data bisnis & role lokal akun existing
    tx.update(userRef, {
      mysukaUserId: queueData.mysukaUserId,
      updatedAt: now,
    });
    tx.update(queueRef, {
      status: 'linked',
      resolvedBy: admin.uid,
      resolvedUid: targetUid,
      resolvedAt: now,
      updatedAt: now,
    });

    recordAuditEventInTransaction(tx, {
      actorUid: admin.uid,
      action: 'sso.account_reconciled',
      targetType: 'sso_reconciliation',
      targetId: safeReconciliationId,
      requestId,
      occurredAt: now,
    });

    return serializeReconciliationDoc(safeReconciliationId, {
      ...queueData,
      status: 'linked',
      resolvedBy: admin.uid,
      resolvedUid: targetUid,
      resolvedAt: now,
      updatedAt: now,
    });
  });
}
