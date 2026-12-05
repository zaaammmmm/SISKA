// Layanan Domain Audit

import { createHash } from 'node:crypto';
import type {
  DocumentData,
  Query,
  Transaction,
  WriteBatch,
} from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase/admin';
import { toIsoDateString } from '@/lib/firebase/firestore';
import { requireAdmin } from '@/server/authz/permissions';
import type { AuthenticatedCaller } from '@/server/authz/verify-token';
import { ApiError } from '@/server/errors/api-error';
import type { PaginationParams } from '@/server/validators/common';
import type {
  PaginatedAuditEventsResult,
  SerializedAuditEvent,
} from '@/types/api';
import type { AuditEventDocument } from '@/types/domain';

export type { PaginatedAuditEventsResult, SerializedAuditEvent };

export type AuditAction =
  | 'user.role_provisioned'
  | 'user.profile_updated'
  | 'user.alias_updated'
  | 'user.alias_onboarding_skipped'
  | 'report.created'
  | 'report.status_changed'
  | 'evidence.uploaded'
  | 'evidence.downloaded'
  | 'conversation.updated'
  | 'conversation.deleted'
  | 'kb.document_uploaded'
  | 'kb.document_deleted'
  | 'kb.documents_reset'
  | 'kb.reindex_requested'
  | 'education.created'
  | 'education.updated'
  | 'education.deleted'
  | 'notification.broadcast'
  | 'sso.login_succeeded'
  | 'sso.login_failed'
  | 'sso.jit_provisioned'
  | 'sso.account_reconciled'
  | 'sso.backchannel_logout'
  | 'sso.session_revoked_central'
  | 'sso.session_idle_expired'
  | 'local.login_succeeded'
  | 'local.logout';

export interface CreateAuditEventInput {
  actorUid: string;
  action: AuditAction;
  targetType: AuditEventDocument['targetType'];
  targetId: string;
  requestId: string;
  occurredAt?: Date;
}

function shortAuditDigest(value: string): string {
  const salt = process.env.DATA_ENCRYPTION_KEY?.trim() || 'siska-audit-mask';
  return createHash('sha256')
    .update(`${salt}:${value}`)
    .digest('hex')
    .slice(0, 10);
}

function maskAuditActor(raw: string): string {
  if (!raw || raw.startsWith('system:')) {
    return raw;
  }
  return `usr_${shortAuditDigest(raw)}`;
}

function maskAuditTargetId(
  targetType: AuditEventDocument['targetType'],
  raw: string,
): string {
  if (!raw) return '';
  if (targetType === 'sso_session') {
    // Pertahankan kode status error (mis. access_denied), samarkan hash/sub/sid sesi.
    return /^[a-f0-9]{16,}$/i.test(raw) || raw.includes(':')
      ? `sess_${shortAuditDigest(raw)}`
      : raw;
  }
  if (targetType === 'user') return `usr_${shortAuditDigest(raw)}`;
  if (targetType === 'conversation') return `conv_${shortAuditDigest(raw)}`;
  if (targetType === 'sso_reconciliation') return `rec_${shortAuditDigest(raw)}`;
  return raw;
}

// Serialisasi Dokumen Audit (menyamarkan pengenal sensitif untuk tampilan admin)
function serializeAuditDoc(
  id: string,
  data: DocumentData,
): SerializedAuditEvent {
  const targetType = data.targetType as AuditEventDocument['targetType'];
  return {
    id,
    actorUid: maskAuditActor(String(data.actorUid ?? '')),
    action: String(data.action ?? ''),
    targetType,
    targetId: maskAuditTargetId(targetType, String(data.targetId ?? '')),
    occurredAt: toIsoDateString(data.occurredAt),
    requestId: String(data.requestId ?? ''),
  };
}

// Pembentukan Objek Audit
export function buildAuditEventData(
  input: CreateAuditEventInput,
): AuditEventDocument {
  return {
    actorUid: input.actorUid,
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId,
    occurredAt: input.occurredAt ?? new Date(),
    requestId: input.requestId,
  };
}

// Audit dalam Transaksi
export function recordAuditEventInTransaction(
  tx: Transaction,
  input: CreateAuditEventInput,
): string {
  const db = getAdminDb();
  const auditRef = db.collection('auditEvents').doc();
  tx.create(auditRef, buildAuditEventData(input));
  return auditRef.id;
}

// Audit dalam Batch
export function recordAuditEventInBatch(
  batch: WriteBatch,
  input: CreateAuditEventInput,
): string {
  const db = getAdminDb();
  const auditRef = db.collection('auditEvents').doc();
  batch.create(auditRef, buildAuditEventData(input));
  return auditRef.id;
}

// Pencatatan Audit Mandiri
export async function recordAuditEvent(
  input: CreateAuditEventInput,
): Promise<string> {
  const db = getAdminDb();
  const auditRef = db.collection('auditEvents').doc();
  await auditRef.create(buildAuditEventData(input));
  return auditRef.id;
}

// Daftar Riwayat Audit
export async function listAuditEvents(
  caller: AuthenticatedCaller,
  pagination: PaginationParams,
): Promise<PaginatedAuditEventsResult> {
  requireAdmin(caller);
  const db = getAdminDb();

  let fsQuery: Query = db
    .collection('auditEvents')
    .orderBy('occurredAt', 'desc');

  if (pagination.cursor) {
    const cursorSnap = await db
      .collection('auditEvents')
      .doc(pagination.cursor)
      .get();
    if (!cursorSnap.exists) {
      const msg = "Parameter 'cursor' audit tidak valid.";
      throw ApiError.validation(msg, { cursor: msg });
    }
    fsQuery = fsQuery.startAfter(cursorSnap);
  }

  const snap = await fsQuery.limit(pagination.limit + 1).get();
  const hasMore = snap.docs.length > pagination.limit;
  const pageDocs = hasMore
    ? snap.docs.slice(0, pagination.limit)
    : snap.docs;

  const items = pageDocs.map((doc) => serializeAuditDoc(doc.id, doc.data()));
  const nextCursor =
    hasMore && pageDocs.length > 0 ? pageDocs[pageDocs.length - 1].id : null;

  return {
    items,
    nextCursor,
  };
}
