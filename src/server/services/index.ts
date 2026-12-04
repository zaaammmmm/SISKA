// Ekspor Layanan Domain

export * as ReportService from '@/server/services/report.service';
export * as EvidenceService from '@/server/services/evidence.service';
export * as ConversationService from '@/server/services/conversation.service';
export * as KnowledgeBaseService from '@/server/services/knowledge.service';
export * as AiGatewayService from '@/server/services/ai.service';
export * as AuditService from '@/server/services/audit.service';
export * as ProfileService from '@/server/services/profile.service';
export * as EducationService from '@/server/services/education.service';
export * as NotificationService from '@/server/services/notification.service';
export * as SsoIdentityService from '@/server/services/sso-identity.service';

export {
  createReport,
  listReports,
  getReportDetail,
  updateReportStatus,
  getReportsSummary,
} from '@/server/services/report.service';

export {
  registerEvidenceUpload,
  uploadEvidenceBinary,
  authorizeEvidenceDownload,
} from '@/server/services/evidence.service';

export {
  listConversations,
  createOrOpenConversation,
  listMessages,
  sendMessage,
  getConversationById,
  updateConversationByAdmin,
} from '@/server/services/conversation.service';

export {
  extractAndChunkPdfBytes,
  ingestKnowledgeDocumentBytes,
  listKnowledgeDocuments,
  uploadKnowledgeDocument,
  deleteKnowledgeDocument,
  requestKnowledgeReindex,
} from '@/server/services/knowledge.service';

export {
  type AiCitationSource,
  type AiChatResponse,
  answerGeneralQuestion,
} from '@/server/services/ai.service';

export {
  getMyProfile,
  updateMyProfile,
  updateMyChatAlias,
  provisionReporterProfile,
  serializeUserDoc,
} from '@/server/services/profile.service';

export {
  SsoReconciliationRequiredError,
  resolveOrProvisionMysukaUser,
  listSsoReconciliations,
  validateLinkSsoReconciliationInput,
  linkSsoReconciliationAccount,
} from '@/server/services/sso-identity.service';

export {
  recordAuditEvent,
  recordAuditEventInTransaction,
  recordAuditEventInBatch,
  listAuditEvents,
} from '@/server/services/audit.service';

export {
  listEducationMaterials,
  getEducationDetail,
  createEducationMaterial,
  updateEducationMaterial,
  deleteEducationMaterial,
} from '@/server/services/education.service';

export {
  createNotification,
  listUserNotifications,
  getUnreadNotificationCount,
  markNotificationAsRead,
  markAllNotificationsAsRead,
  broadcastNotificationByAdmin,
} from '@/server/services/notification.service';
