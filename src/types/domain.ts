// Tipe Domain & Database

export const USER_ROLES = ['reporter', 'admin'] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const AUTH_SOURCES = ['mysuka', 'local'] as const;
export type AuthSource = (typeof AUTH_SOURCES)[number];

export const USER_ACCOUNT_STATUSES = ['active', 'disabled'] as const;
export type UserAccountStatus = (typeof USER_ACCOUNT_STATUSES)[number];

export const SSO_RECONCILIATION_STATUSES = ['pending', 'linked', 'rejected'] as const;
export type SsoReconciliationStatus = (typeof SSO_RECONCILIATION_STATUSES)[number];

export const IDENTITY_CHANNELS = ['institution', 'anonymous'] as const;
export type IdentityChannel = (typeof IDENTITY_CHANNELS)[number];

export const ALIAS_ONBOARDING_STATUSES = ['pending', 'completed', 'skipped'] as const;
export type AliasOnboardingStatus = (typeof ALIAS_ONBOARDING_STATUSES)[number];

export const REPORT_STATUSES = [
  'submitted',
  'under_review',
  'in_progress',
  'resolved',
  'rejected',
] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];

// Aturan Transisi Status
export const ALLOWED_STATUS_TRANSITIONS: Record<ReportStatus, readonly ReportStatus[]> = {
  submitted: ['under_review'],
  under_review: ['in_progress', 'resolved', 'rejected'],
  in_progress: ['resolved', 'under_review'],
  resolved: ['under_review'],
  rejected: ['under_review'],
};

// Cek Kewajiban Catatan
export function isStatusNoteRequired(from: ReportStatus, to: ReportStatus): boolean {
  return to === 'rejected' || (to === 'under_review' && from !== 'submitted');
}

export const ALLOWED_EVIDENCE_CONTENT_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
] as const;
export type EvidenceContentType = (typeof ALLOWED_EVIDENCE_CONTENT_TYPES)[number];

// Konstanta Bukti
export const EVIDENCE_MAX_BYTES = 5 * 1024 * 1024;
export const EVIDENCE_SIGNED_URL_EXPIRES_SECONDS = 300;

export const KB_DOCUMENT_STATUSES = ['processing', 'indexed', 'failed'] as const;
export type KBDocumentStatus = (typeof KB_DOCUMENT_STATUSES)[number];

export const CONVERSATION_STATUSES = ['open', 'closed'] as const;
export type ConversationStatus = (typeof CONVERSATION_STATUSES)[number];

export interface EncryptedPayload {
  ciphertext: string;
  iv: string;
  tag: string;
}

export interface EncryptedReportData {
  reporterId: string;
  category: string;
  incidentAt: Date | string | null;
  location: string | null;
  description: string;
  status: ReportStatus;
  createdAt: Date | string;
  updatedAt: Date | string;
  resolvedAt: Date | string | null;
}

// Dokumen Firestore
export interface UserDocument {
  uid: string;
  displayName: string;
  email: string;
  role: UserRole;
  createdAt: Date | string;
  updatedAt: Date | string;
  avatarPath?: string | null;
  photoUrl?: string | null;
  mysukaUserId?: string | null;
  authSource?: AuthSource;
  status?: UserAccountStatus;
  nimNip?: string | null;
  faculty?: string | null;
  department?: string | null;
  profileSyncedAt?: Date | string | null;
  isAnonymous?: boolean;
  identityChannel?: IdentityChannel;
  chatAlias?: string | null;
  aliasOnboardingStatus?: AliasOnboardingStatus | null;
  aliasUpdatedAt?: Date | string | null;
}

export interface MysukaIdentityMappingDocument {
  mysukaUserId: string;
  firebaseUid: string;
  createdAt: Date | string;
  updatedAt: Date | string;
  linkedBy?: string | null;
}

export interface SsoTransactionDocument {
  state: string;
  codeVerifier: string;
  codeChallenge: string;
  codeChallengeMethod: 'S256';
  browserBindingHash: string;
  redirectUri: string;
  returnTo: string;
  createdAt: Date | string;
  expiresAt: Date | string;
  consumedAt: Date | string | null;
}

export interface SsoJtiReplayDocument {
  jtiHash: string;
  purpose: 'mysuka_sso' | 'mysuka_backchannel_logout';
  sub: string;
  consumedAt: Date | string;
  expiresAt: Date | string;
}

export interface SiskaSessionDocument {
  sessionHash: string;
  uid: string;
  role: UserRole;
  authSource: AuthSource;
  mysukaUserId: string | null;
  mysukaSid: string | null;
  createdAt: Date | string;
  expiresAt: Date | string;
  lastActivityAt: Date | string;
  lastCentralCheckAt: Date | string | null;
  centralActivitySyncedAt: Date | string | null;
  revokedAt: Date | string | null;
  revokeReason: string | null;
  rotatedFrom: string | null;
  firebaseBridgeBoundAt: Date | string | null;
  identityChannel?: IdentityChannel;
}

export interface SsoReconciliationDocument {
  mysukaUserId: string;
  email: string;
  displayName: string;
  nimNip: string | null;
  candidateUids: string[];
  reason: 'email_conflict' | 'multiple_matches';
  status: SsoReconciliationStatus;
  resolvedBy: string | null;
  resolvedUid: string | null;
  resolvedAt: Date | string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface ReportDocument {
  reporterId?: string;
  category?: string;
  incidentAt?: Date | string | null;
  location?: string | null;
  description?: string;
  encryptedData?: EncryptedPayload;
  status?: ReportStatus;
  createdAt?: Date | string;
  updatedAt?: Date | string;
  resolvedAt?: Date | string | null;
  isAnonymous?: boolean;
  identityChannel?: IdentityChannel;
}

export interface EvidenceDocument {
  storagePath: string;
  originalName: string;
  contentType: EvidenceContentType;
  sizeBytes: number;
  sha256?: string;
  uploadedBy: string;
  createdAt: Date | string;
}

export interface StatusHistoryDocument {
  fromStatus: ReportStatus | null;
  toStatus: ReportStatus;
  actorUid: string;
  note?: string | null;
  createdAt: Date | string;
}

export interface ConversationDocument {
  type: 'report_admin';
  reporterId: string;
  assignedAdminId: string | null;
  reportId: string | null;
  status: ConversationStatus;
  createdAt: Date | string;
  updatedAt: Date | string;
  lastMessage?: string | EncryptedPayload | null;
  lastMessageSenderUid?: string;
  lastMessageAt?: Date | string;
}

export interface MessageDocument {
  senderUid: string;
  body: string | EncryptedPayload;
  createdAt: Date | string;
  attachmentPath?: string | null;
}

export interface KnowledgeDocument {
  title: string;
  sourceUrl?: string | null;
  storagePath: string;
  sha256: string;
  uploadedBy: string;
  status: KBDocumentStatus;
  chunkCount: number;
  version: number;
  errorCode?: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface KnowledgeChunkDocument {
  documentId: string;
  documentVersion: number;
  chunkIndex: number;
  page: number;
  section?: string | null;
  text: string;
  createdAt: Date | string;
}

export const EDUCATION_CATEGORIES = ['general', 'guide'] as const;
export type EducationCategory = (typeof EDUCATION_CATEGORIES)[number];

export const EDUCATION_ICONS = ['heart', 'alert', 'users', 'shield'] as const;
export type EducationIcon = (typeof EDUCATION_ICONS)[number];

export interface EducationDocument {
  slug: string;
  title: string;
  tag: string;
  category: EducationCategory;
  icon: EducationIcon;
  excerpt: string;
  content: string;
  readingTimeMinutes: number;
  isPublished: boolean;
  sortOrder: number;
  createdBy: string;
  createdAt: Date | string;
  updatedAt: Date | string;
  coverImageUrl?: string | null;
  coverStoragePath?: string | null;
}

export const NOTIFICATION_TYPES = [
  'report_status_changed',
  'new_report_submitted',
  'new_chat_message',
  'system_announcement',
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export const NOTIFICATION_TARGET_TYPES = [
  'report',
  'conversation',
  'education',
  'none',
] as const;
export type NotificationTargetType = (typeof NOTIFICATION_TARGET_TYPES)[number];

export interface NotificationDocument {
  recipientUid: string;
  type: NotificationType;
  title: string;
  body: string;
  targetType: NotificationTargetType;
  targetId: string | null;
  /**
   * UID pengirim peristiwa (mis. pelapor yang mengirim chat). Dipakai agar badge
   * menghitung jumlah PENGGUNA yang punya pesan belum dibaca, bukan jumlah pesan.
   */
  senderUid?: string | null;
  isRead: boolean;
  readAt: Date | string | null;
  createdAt: Date | string;
}

export interface AuditEventDocument {
  actorUid: string;
  action: string;
  targetType:
    | 'user'
    | 'report'
    | 'evidence'
    | 'conversation'
    | 'knowledgeDocument'
    | 'education'
    | 'notification'
    | 'sso_session'
    | 'sso_reconciliation';
  targetId: string;
  occurredAt: Date | string;
  requestId: string;
}
