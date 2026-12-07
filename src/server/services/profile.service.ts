// Layanan Domain Profil

import type { DocumentData } from 'firebase-admin/firestore';
import {
  buildCloudinaryPublicImageUrl,
  deleteFromCloudinary,
  resolveActiveStorageProvider,
  uploadBytesToCloudinary,
} from '@/lib/cloudinary';
import {
  getAdminAuth,
  getAdminBucket,
  getAdminDb,
  isFirebaseEmulatorMode,
  resolveAdminConfig,
} from '@/lib/firebase/admin';
import { toIsoDateString } from '@/lib/firebase/firestore';
import {
  INDISTINGUISHABLE_NOT_FOUND_MESSAGE,
  requireAuthorizedUser,
} from '@/server/authz/permissions';
import type { AuthenticatedCaller } from '@/server/authz/verify-token';
import {
  CACHE_TTL_SECONDS,
  getOrSetCache,
  invalidateCacheKeys,
  redisKeys,
} from '@/server/cache';
import { ApiError } from '@/server/errors/api-error';
import {
  recordAuditEventInBatch,
  recordAuditEventInTransaction,
} from '@/server/services/audit.service';
import { extensionForEvidenceType } from '@/server/validators/evidence.validator';
import type {
  UpdateProfileAliasInput,
  UpdateProfileInput,
} from '@/server/validators/profile.validator';
import type { SerializedUserProfile } from '@/types/api';
import {
  ALIAS_ONBOARDING_STATUSES,
  type AliasOnboardingStatus,
  type AuthSource,
  type UserAccountStatus,
  type UserDocument,
  type UserRole,
} from '@/types/domain';

export type { SerializedUserProfile };

// Resolusi URL Avatar
function resolveAvatarUrl(data: DocumentData): string | null | undefined {
  if (typeof data.photoUrl === 'string' && data.photoUrl.trim().length > 0) {
    return data.photoUrl;
  }
  if (typeof data.avatarPath === 'string' && data.avatarPath.trim().length > 0) {
    if (resolveActiveStorageProvider() === 'cloudinary') {
      return buildCloudinaryPublicImageUrl({
        storagePath: data.avatarPath,
        preset: 'avatar',
      });
    }
    if (isFirebaseEmulatorMode()) {
      const cfg = resolveAdminConfig();
      const host = cfg.storageHost || '127.0.0.1:9199';
      return `http://${host}/v0/b/${cfg.storageBucket}/o/${encodeURIComponent(data.avatarPath)}?alt=media`;
    }
  }
  return undefined;
}

// Serialisasi Dokumen Pengguna
export function serializeUserDoc(
  uid: string,
  data: DocumentData,
): SerializedUserProfile {
  const resolvedPhotoUrl = resolveAvatarUrl(data);
  const authSource =
    data.authSource === 'mysuka' || data.authSource === 'local'
      ? (data.authSource as AuthSource)
      : undefined;
  const status =
    data.status === 'active' || data.status === 'disabled'
      ? (data.status as UserAccountStatus)
      : undefined;
  const chatAlias =
    typeof data.chatAlias === 'string' && data.chatAlias.trim().length > 0
      ? data.chatAlias.trim()
      : data.chatAlias === null
        ? null
        : undefined;
  const aliasOnboardingStatus =
    typeof data.aliasOnboardingStatus === 'string' &&
    (ALIAS_ONBOARDING_STATUSES as readonly string[]).includes(
      data.aliasOnboardingStatus,
    )
      ? (data.aliasOnboardingStatus as AliasOnboardingStatus)
      : data.aliasOnboardingStatus === null
        ? null
        : undefined;

  return {
    uid: String(data.uid ?? uid),
    displayName: String(data.displayName ?? ''),
    email: String(data.email ?? ''),
    role: (data.role as UserRole) ?? 'reporter',
    createdAt: toIsoDateString(data.createdAt),
    updatedAt: toIsoDateString(data.updatedAt),
    ...(resolvedPhotoUrl !== undefined ? { photoUrl: resolvedPhotoUrl } : {}),
    ...(authSource !== undefined ? { authSource } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(data.nimNip !== undefined ? { nimNip: data.nimNip ?? null } : {}),
    ...(data.faculty !== undefined ? { faculty: data.faculty ?? null } : {}),
    ...(data.department !== undefined
      ? { department: data.department ?? null }
      : {}),
    ...(chatAlias !== undefined ? { chatAlias } : {}),
    ...(aliasOnboardingStatus !== undefined ? { aliasOnboardingStatus } : {}),
  };
}

// Ambil Profil Pengguna
export async function getMyProfile(
  caller: AuthenticatedCaller,
): Promise<SerializedUserProfile> {
  const authorized = requireAuthorizedUser(caller);

  return getOrSetCache<SerializedUserProfile>({
    key: redisKeys.profile(authorized.uid),
    ttlSeconds: CACHE_TTL_SECONDS.PROFILE,
    context: 'profile.get',
    fetcher: async () => {
      const db = getAdminDb();
      const userRef = db.collection('users').doc(authorized.uid);
      const snap = await userRef.get();

      if (!snap.exists) {
        throw ApiError.notFound(INDISTINGUISHABLE_NOT_FOUND_MESSAGE);
      }

      return serializeUserDoc(authorized.uid, snap.data() as DocumentData);
    },
  });
}

// Pembaruan Profil Pengguna
export async function updateMyProfile(
  caller: AuthenticatedCaller,
  input: UpdateProfileInput,
  requestId: string,
): Promise<SerializedUserProfile> {
  const authorized = requireAuthorizedUser(caller);
  if (authorized.authSource === 'mysuka') {
    throw ApiError.forbidden(
      'Profil akun institusi My-SUKA bersifat hanya-baca dan dikelola melalui portal My-SUKA.',
    );
  }

  const db = getAdminDb();
  const userRef = db.collection('users').doc(authorized.uid);
  const provider = resolveActiveStorageProvider();

  let uploadedAvatarPath: string | null = null;
  let uploadedPhotoUrl: string | null = null;

  if (input.avatar) {
    const ext = extensionForEvidenceType(input.avatar.contentType);
    uploadedAvatarPath = `users/${authorized.uid}/avatar_${Date.now()}.${ext}`;

    if (provider === 'cloudinary') {
      await uploadBytesToCloudinary({
        storagePath: uploadedAvatarPath,
        bytes: input.avatar.bytes,
        contentType: input.avatar.contentType,
        fileName: input.avatar.fileName,
        deliveryType: 'upload',
      });
      uploadedPhotoUrl = buildCloudinaryPublicImageUrl({
        storagePath: uploadedAvatarPath,
        preset: 'avatar',
      });
    } else {
      const bucket = getAdminBucket();
      await bucket.file(uploadedAvatarPath).save(Buffer.from(input.avatar.bytes), {
        resumable: false,
        contentType: input.avatar.contentType,
        metadata: {
          cacheControl: 'private, max-age=3600',
        },
      });
      if (isFirebaseEmulatorMode()) {
        const cfg = resolveAdminConfig();
        const host = cfg.storageHost || '127.0.0.1:9199';
        uploadedPhotoUrl = `http://${host}/v0/b/${cfg.storageBucket}/o/${encodeURIComponent(uploadedAvatarPath)}?alt=media`;
      }
    }
  }

  try {
    const updatedProfile = await db.runTransaction(async (tx) => {
      const snap = await tx.get(userRef);
      if (!snap.exists) {
        throw ApiError.notFound(INDISTINGUISHABLE_NOT_FOUND_MESSAGE);
      }

      const existingData = snap.data() as UserDocument;
      if (existingData.authSource === 'mysuka') {
        throw ApiError.forbidden(
          'Profil akun institusi My-SUKA bersifat hanya-baca dan dikelola melalui portal My-SUKA.',
        );
      }
      const now = new Date();

      const updateFields: Record<string, unknown> = {
        displayName: input.displayName,
        updatedAt: now,
        ...(uploadedAvatarPath
          ? {
              avatarPath: uploadedAvatarPath,
              ...(uploadedPhotoUrl ? { photoUrl: uploadedPhotoUrl } : {}),
            }
          : {}),
      };

      tx.update(userRef, updateFields);

      recordAuditEventInTransaction(tx, {
        actorUid: authorized.uid,
        action: 'user.profile_updated',
        targetType: 'user',
        targetId: authorized.uid,
        requestId,
        occurredAt: now,
      });

      return serializeUserDoc(authorized.uid, {
        ...existingData,
        ...updateFields,
      });
    });

    await invalidateCacheKeys([redisKeys.profile(authorized.uid)], 'profile.update');
    return updatedProfile;
  } catch (txError) {
    if (uploadedAvatarPath && input.avatar) {
      if (provider === 'cloudinary') {
        await deleteFromCloudinary({
          storagePath: uploadedAvatarPath,
          contentType: input.avatar.contentType,
          deliveryType: 'upload',
        }).catch(() => undefined);
      } else {
        await getAdminBucket()
          .file(uploadedAvatarPath)
          .delete({ ignoreNotFound: true })
          .catch(() => undefined);
      }
    }
    throw txError;
  }
}

// Inisialisasi Profil Reporter
export async function provisionReporterProfile(
  caller: AuthenticatedCaller,
  input: UpdateProfileInput,
  requestId: string,
): Promise<SerializedUserProfile> {
  const db = getAdminDb();
  const userRef = db.collection('users').doc(caller.uid);
  const existingSnap = await userRef.get();

  if (existingSnap.exists) {
    throw ApiError.conflict('Profil untuk akun ini sudah terdaftar.');
  }

  const now = new Date();
  const newProfile: UserDocument = {
    uid: caller.uid,
    displayName: input.displayName,
    email: caller.email ?? '',
    role: 'reporter',
    createdAt: now,
    updatedAt: now,
  };

  const batch = db.batch();
  batch.create(userRef, newProfile);
  recordAuditEventInBatch(batch, {
    actorUid: caller.uid,
    action: 'user.role_provisioned',
    targetType: 'user',
    targetId: caller.uid,
    requestId,
    occurredAt: now,
  });
  await batch.commit();

  await getAdminAuth()
    .setCustomUserClaims(caller.uid, { role: 'reporter' })
    .catch(() => undefined);

  await invalidateCacheKeys([redisKeys.profile(caller.uid)], 'profile.provision');

  return serializeUserDoc(caller.uid, newProfile);
}

// Pembaruan Nama Samaran
export async function updateMyChatAlias(
  caller: AuthenticatedCaller,
  input: UpdateProfileAliasInput,
  requestId: string,
): Promise<SerializedUserProfile> {
  const authorized = requireAuthorizedUser(caller);
  const db = getAdminDb();
  const userRef = db.collection('users').doc(authorized.uid);

  const updatedProfile = await db.runTransaction(async (tx) => {
    const snap = await tx.get(userRef);
    if (!snap.exists) {
      throw ApiError.notFound(INDISTINGUISHABLE_NOT_FOUND_MESSAGE);
    }

    const existingData = snap.data() as UserDocument;
    const now = new Date();

    if (input.action === 'set') {
      const updateFields: Record<string, unknown> = {
        chatAlias: input.chatAlias,
        aliasOnboardingStatus: 'completed',
        aliasUpdatedAt: now,
        updatedAt: now,
      };
      tx.update(userRef, updateFields);
      recordAuditEventInTransaction(tx, {
        actorUid: authorized.uid,
        action: 'user.alias_updated',
        targetType: 'user',
        targetId: authorized.uid,
        requestId,
        occurredAt: now,
      });
      return serializeUserDoc(authorized.uid, {
        ...existingData,
        ...updateFields,
      });
    }

    const hasExistingAlias =
      typeof existingData.chatAlias === 'string' &&
      existingData.chatAlias.trim().length > 0;
    if (hasExistingAlias) {
      if (existingData.aliasOnboardingStatus !== 'completed') {
        tx.update(userRef, {
          aliasOnboardingStatus: 'completed',
          updatedAt: now,
        });
      }
      return serializeUserDoc(authorized.uid, {
        ...existingData,
        aliasOnboardingStatus: 'completed',
      });
    }

    const updateFields: Record<string, unknown> = {
      aliasOnboardingStatus: 'skipped',
      updatedAt: now,
    };
    tx.update(userRef, updateFields);
    recordAuditEventInTransaction(tx, {
      actorUid: authorized.uid,
      action: 'user.alias_onboarding_skipped',
      targetType: 'user',
      targetId: authorized.uid,
      requestId,
      occurredAt: now,
    });
    return serializeUserDoc(authorized.uid, {
      ...existingData,
      ...updateFields,
    });
  });

  await invalidateCacheKeys([redisKeys.profile(authorized.uid)], 'profile.alias');
  return updatedProfile;
}
