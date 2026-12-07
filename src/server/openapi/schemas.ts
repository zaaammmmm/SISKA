// Komponen Skema, Parameter, Respons, & Keamanan OpenAPI 3.1.0 SISKA

if (typeof window !== 'undefined') {
  throw new Error(
    '[SISKA Security Violation] src/server/openapi/schemas.ts tidak boleh diimpor di sisi browser/client.',
  );
}

export const OPENAPI_SECURITY_SCHEMES = {
  SiskaSessionCookie: {
    type: 'apiKey',
    in: 'cookie',
    name: 'siska_session',
    description:
      'Cookie sesi HttpOnly server-side (SSO My-SUKA atau sesi lokal operasional). Wajib disertai header CSRF pada request mutasi.',
  },
  CsrfHeader: {
    type: 'apiKey',
    in: 'header',
    name: 'X-Requested-With',
    description:
      'Header anti-CSRF wajib untuk request mutasi berbasis cookie (nilai: XMLHttpRequest).',
  },
  FirebaseBearer: {
    type: 'http',
    scheme: 'bearer',
    bearerFormat: 'Firebase ID Token',
    description:
      'Firebase ID Token yang diverifikasi melalui Firebase Admin SDK (digunakan untuk jalur bridge/operasional lokal).',
  },
} as const;

export const OPENAPI_PARAMETERS = {
  ReportId: {
    in: 'path',
    name: 'id',
    required: true,
    description: 'ID unik laporan (format SK-YYMM-DDNN).',
    schema: { type: 'string', example: 'SK-2612-0701' },
  },
  EvidenceId: {
    in: 'path',
    name: 'evidenceId',
    required: true,
    description: 'ID dokumen bukti pada subkoleksi laporan.',
    schema: { type: 'string' },
  },
  ConversationId: {
    in: 'path',
    name: 'id',
    required: true,
    description: 'ID ruang percakapan.',
    schema: { type: 'string' },
  },
  MessageId: {
    in: 'path',
    name: 'messageId',
    required: true,
    description: 'ID pesan dalam percakapan.',
    schema: { type: 'string' },
  },
  KnowledgeDocumentId: {
    in: 'path',
    name: 'documentId',
    required: true,
    description: 'ID dokumen Knowledge Base.',
    schema: { type: 'string' },
  },
  EducationIdOrSlug: {
    in: 'path',
    name: 'id',
    required: true,
    description: 'ID dokumen atau slug artikel edukasi.',
    schema: { type: 'string' },
  },
  NotificationId: {
    in: 'path',
    name: 'id',
    required: true,
    description: 'ID notifikasi pengguna.',
    schema: { type: 'string' },
  },
  ReconciliationId: {
    in: 'path',
    name: 'id',
    required: true,
    description: 'ID item antrean rekonsiliasi SSO.',
    schema: { type: 'string' },
  },
  PaginationCursor: {
    in: 'query',
    name: 'cursor',
    required: false,
    description: 'Cursor ID dokumen untuk halaman berikutnya.',
    schema: { type: 'string' },
  },
  PaginationLimit: {
    in: 'query',
    name: 'limit',
    required: false,
    description: 'Jumlah maksimum item per halaman (1–50).',
    schema: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
  },
} as const;

export const OPENAPI_SCHEMAS = {
  ErrorBody: {
    type: 'object',
    required: ['code', 'message', 'requestId'],
    properties: {
      code: {
        type: 'string',
        enum: [
          'VALIDATION_ERROR',
          'UNAUTHENTICATED',
          'FORBIDDEN',
          'NOT_FOUND',
          'RATE_LIMITED',
          'UPLOAD_REJECTED',
          'CONFLICT',
          'INTERNAL_ERROR',
        ],
      },
      message: { type: 'string' },
      requestId: { type: 'string' },
      reason: { type: 'string' },
      fields: {
        type: 'object',
        additionalProperties: { type: 'string' },
      },
    },
  },
  HealthResponse: {
    type: 'object',
    required: [
      'status',
      'service',
      'apiVersion',
      'aiEngineMode',
      'storageProvider',
      'cacheBackend',
      'timestamp',
    ],
    properties: {
      status: { type: 'string', enum: ['ok'] },
      service: { type: 'string', example: 'siska-backend' },
      apiVersion: { type: 'string', example: 'v1' },
      aiEngineMode: {
        type: 'string',
        enum: ['remote_ai_service_rag', 'local_firestore_rag'],
      },
      storageProvider: {
        type: 'string',
        enum: ['cloudinary', 'firebase_emulator', 'firebase_storage'],
      },
      cacheBackend: {
        type: 'string',
        enum: [
          'upstash_redis_ok',
          'upstash_redis_degraded',
          'in_memory_fallback',
        ],
      },
      timestamp: { type: 'string', format: 'date-time' },
    },
  },
  UserRole: {
    type: 'string',
    enum: ['reporter', 'admin'],
  },
  AuthSource: {
    type: 'string',
    enum: ['mysuka', 'local'],
  },
  AliasOnboardingStatus: {
    type: 'string',
    enum: ['pending', 'completed', 'skipped'],
  },
  UserProfile: {
    type: 'object',
    required: ['uid', 'displayName', 'email', 'role', 'createdAt', 'updatedAt'],
    properties: {
      uid: { type: 'string' },
      displayName: { type: 'string' },
      email: { type: 'string', format: 'email' },
      role: { $ref: '#/components/schemas/UserRole' },
      photoUrl: { type: ['string', 'null'] },
      authSource: { $ref: '#/components/schemas/AuthSource' },
      status: { type: 'string', enum: ['active', 'disabled'] },
      nimNip: { type: ['string', 'null'] },
      faculty: { type: ['string', 'null'] },
      department: { type: ['string', 'null'] },
      chatAlias: { type: ['string', 'null'] },
      aliasOnboardingStatus: {
        oneOf: [
          { $ref: '#/components/schemas/AliasOnboardingStatus' },
          { type: 'null' },
        ],
      },
      createdAt: { type: 'string', format: 'date-time' },
      updatedAt: { type: 'string', format: 'date-time' },
    },
  },
  SessionInfo: {
    type: 'object',
    required: [
      'authenticated',
      'authSource',
      'profile',
      'idleTimeoutSeconds',
      'warningBeforeSeconds',
      'remainingIdleSeconds',
      'expiresAt',
      'portalDashboardUrl',
    ],
    properties: {
      authenticated: { type: 'boolean' },
      authSource: {
        oneOf: [{ $ref: '#/components/schemas/AuthSource' }, { type: 'null' }],
      },
      profile: {
        oneOf: [{ $ref: '#/components/schemas/UserProfile' }, { type: 'null' }],
      },
      idleTimeoutSeconds: { type: 'integer' },
      warningBeforeSeconds: { type: 'integer' },
      remainingIdleSeconds: { type: ['integer', 'null'] },
      expiresAt: { type: ['string', 'null'], format: 'date-time' },
      portalDashboardUrl: { type: 'string', format: 'uri' },
      sessionStatus: { type: ['string', 'null'] },
      rollout: {
        type: 'object',
        properties: {
          allowLocalReporterRegistration: { type: 'boolean' },
          allowLocalReporterLogin: { type: 'boolean' },
        },
      },
    },
  },
  ReportStatus: {
    type: 'string',
    enum: ['submitted', 'under_review', 'in_progress', 'resolved', 'rejected'],
  },
  Report: {
    type: 'object',
    required: [
      'id',
      'reporterId',
      'category',
      'description',
      'status',
      'createdAt',
      'updatedAt',
    ],
    properties: {
      id: { type: 'string', example: 'SK-2612-0701' },
      reporterId: { type: 'string' },
      category: { type: 'string' },
      incidentAt: { type: ['string', 'null'], format: 'date-time' },
      location: { type: ['string', 'null'] },
      description: { type: 'string' },
      status: { $ref: '#/components/schemas/ReportStatus' },
      createdAt: { type: 'string', format: 'date-time' },
      updatedAt: { type: 'string', format: 'date-time' },
      resolvedAt: { type: ['string', 'null'], format: 'date-time' },
    },
  },
  EvidenceItem: {
    type: 'object',
    required: ['id', 'originalName', 'contentType', 'sizeBytes', 'uploadedBy', 'createdAt'],
    properties: {
      id: { type: 'string' },
      originalName: { type: 'string' },
      contentType: {
        type: 'string',
        enum: ['application/pdf', 'image/jpeg', 'image/png'],
      },
      sizeBytes: { type: 'integer', minimum: 1, maximum: 5242880 },
      sha256: { type: ['string', 'null'] },
      uploadedBy: { type: 'string' },
      createdAt: { type: 'string', format: 'date-time' },
    },
  },
  StatusHistoryItem: {
    type: 'object',
    required: ['id', 'fromStatus', 'toStatus', 'actorUid', 'createdAt'],
    properties: {
      id: { type: 'string' },
      fromStatus: {
        oneOf: [{ $ref: '#/components/schemas/ReportStatus' }, { type: 'null' }],
      },
      toStatus: { $ref: '#/components/schemas/ReportStatus' },
      actorUid: { type: 'string' },
      note: { type: ['string', 'null'] },
      createdAt: { type: 'string', format: 'date-time' },
    },
  },
  ReportDetail: {
    allOf: [
      { $ref: '#/components/schemas/Report' },
      {
        type: 'object',
        required: ['evidence', 'statusHistory'],
        properties: {
          evidence: {
            type: 'array',
            items: { $ref: '#/components/schemas/EvidenceItem' },
          },
          statusHistory: {
            type: 'array',
            items: { $ref: '#/components/schemas/StatusHistoryItem' },
          },
        },
      },
    ],
  },
  PaginatedReports: {
    type: 'object',
    required: ['items', 'nextCursor'],
    properties: {
      items: {
        type: 'array',
        items: { $ref: '#/components/schemas/Report' },
      },
      nextCursor: { type: ['string', 'null'] },
    },
  },
  ReportsSummary: {
    type: 'object',
    required: ['scope', 'total', 'byStatus'],
    properties: {
      scope: { type: 'string', enum: ['reporter_own', 'admin_global'] },
      total: { type: 'integer' },
      byStatus: {
        type: 'object',
        required: ['submitted', 'under_review', 'in_progress', 'resolved', 'rejected'],
        properties: {
          submitted: { type: 'integer' },
          under_review: { type: 'integer' },
          in_progress: { type: 'integer' },
          resolved: { type: 'integer' },
          rejected: { type: 'integer' },
        },
      },
    },
  },
  SignedDownloadUrl: {
    type: 'object',
    required: ['url', 'expiresInSeconds'],
    properties: {
      url: { type: 'string', format: 'uri' },
      expiresInSeconds: { type: 'integer', maximum: 300 },
      previewUrl: { type: 'string', format: 'uri' },
      blurredPreviewUrl: { type: 'string', format: 'uri' },
    },
  },
  Conversation: {
    type: 'object',
    required: [
      'id',
      'type',
      'reporterId',
      'assignedAdminId',
      'reportId',
      'status',
      'createdAt',
      'updatedAt',
    ],
    properties: {
      id: { type: 'string' },
      type: { type: 'string', enum: ['report_admin'] },
      reporterId: { type: 'string' },
      assignedAdminId: { type: ['string', 'null'] },
      reportId: { type: ['string', 'null'] },
      status: { type: 'string', enum: ['open', 'closed'] },
      lastMessage: { type: ['string', 'null'] },
      lastMessageSenderUid: { type: ['string', 'null'] },
      lastMessageAt: { type: ['string', 'null'], format: 'date-time' },
      unreadCount: { type: 'integer' },
      createdAt: { type: 'string', format: 'date-time' },
      updatedAt: { type: 'string', format: 'date-time' },
    },
  },
  Message: {
    type: 'object',
    required: ['id', 'senderUid', 'body', 'createdAt'],
    properties: {
      id: { type: 'string' },
      senderUid: { type: 'string' },
      body: { type: 'string' },
      attachmentPath: { type: ['string', 'null'] },
      readByRecipient: { type: 'boolean' },
      createdAt: { type: 'string', format: 'date-time' },
    },
  },
  AiChatResponse: {
    type: 'object',
    required: ['answer', 'grounded', 'sources', 'escalationMessage'],
    properties: {
      answer: { type: 'string' },
      grounded: { type: 'boolean' },
      sources: {
        type: 'array',
        items: {
          type: 'object',
          required: ['documentId', 'title', 'page'],
          properties: {
            documentId: { type: 'string' },
            title: { type: 'string' },
            page: { type: 'integer' },
            section: { type: ['string', 'null'] },
          },
        },
      },
      escalationMessage: { type: ['string', 'null'] },
    },
  },
  EducationItem: {
    type: 'object',
    required: [
      'id',
      'slug',
      'title',
      'tag',
      'category',
      'icon',
      'excerpt',
      'content',
      'readingTimeMinutes',
      'isPublished',
      'sortOrder',
      'createdBy',
      'createdAt',
      'updatedAt',
    ],
    properties: {
      id: { type: 'string' },
      slug: { type: 'string' },
      title: { type: 'string' },
      tag: { type: 'string' },
      category: { type: 'string', enum: ['general', 'guide'] },
      icon: { type: 'string', enum: ['heart', 'alert', 'users', 'shield'] },
      excerpt: { type: 'string' },
      content: { type: 'string' },
      readingTimeMinutes: { type: 'integer' },
      isPublished: { type: 'boolean' },
      sortOrder: { type: 'integer' },
      coverImageUrl: { type: ['string', 'null'] },
      createdBy: { type: 'string' },
      createdAt: { type: 'string', format: 'date-time' },
      updatedAt: { type: 'string', format: 'date-time' },
    },
  },
  NotificationItem: {
    type: 'object',
    required: [
      'id',
      'recipientUid',
      'type',
      'title',
      'body',
      'targetType',
      'targetId',
      'isRead',
      'readAt',
      'createdAt',
    ],
    properties: {
      id: { type: 'string' },
      recipientUid: { type: 'string' },
      type: {
        type: 'string',
        enum: [
          'report_status_changed',
          'new_report_submitted',
          'new_chat_message',
          'system_announcement',
        ],
      },
      title: { type: 'string' },
      body: { type: 'string' },
      targetType: {
        type: 'string',
        enum: ['report', 'conversation', 'education', 'none'],
      },
      targetId: { type: ['string', 'null'] },
      isRead: { type: 'boolean' },
      readAt: { type: ['string', 'null'], format: 'date-time' },
      createdAt: { type: 'string', format: 'date-time' },
    },
  },
  UnreadNotificationCount: {
    type: 'object',
    required: ['unreadCount', 'unreadReportCount', 'unreadConversationCount'],
    properties: {
      unreadCount: { type: 'integer' },
      unreadReportCount: { type: 'integer' },
      unreadConversationCount: { type: 'integer' },
    },
  },
  KnowledgeDocument: {
    type: 'object',
    required: ['id', 'title', 'status', 'chunkCount', 'version', 'createdAt', 'updatedAt'],
    properties: {
      id: { type: 'string' },
      title: { type: 'string' },
      sourceUrl: { type: ['string', 'null'] },
      sha256: { type: 'string' },
      uploadedBy: { type: 'string' },
      status: { type: 'string', enum: ['processing', 'indexed', 'failed'] },
      chunkCount: { type: 'integer' },
      version: { type: 'integer' },
      errorCode: { type: ['string', 'null'] },
      createdAt: { type: 'string', format: 'date-time' },
      updatedAt: { type: 'string', format: 'date-time' },
    },
  },
  AuditEvent: {
    type: 'object',
    required: ['id', 'actorUid', 'action', 'targetType', 'targetId', 'occurredAt', 'requestId'],
    properties: {
      id: { type: 'string' },
      actorUid: {
        type: 'string',
        description: 'Identitas aktor yang telah disamarkan (usr_<hash>).',
      },
      action: { type: 'string' },
      targetType: {
        type: 'string',
        enum: [
          'user',
          'report',
          'evidence',
          'conversation',
          'knowledgeDocument',
          'education',
          'notification',
          'sso_session',
          'sso_reconciliation',
        ],
      },
      targetId: { type: 'string' },
      occurredAt: { type: 'string', format: 'date-time' },
      requestId: { type: 'string' },
    },
  },
  SsoReconciliationItem: {
    type: 'object',
    required: ['id', 'mysukaUserId', 'email', 'displayName', 'candidateUids', 'reason', 'status', 'createdAt'],
    properties: {
      id: { type: 'string' },
      mysukaUserId: { type: 'string' },
      email: { type: 'string', format: 'email' },
      displayName: { type: 'string' },
      nimNip: { type: ['string', 'null'] },
      candidateUids: { type: 'array', items: { type: 'string' } },
      reason: { type: 'string', enum: ['email_conflict', 'multiple_matches'] },
      status: { type: 'string', enum: ['pending', 'linked', 'rejected'] },
      resolvedBy: { type: ['string', 'null'] },
      resolvedUid: { type: ['string', 'null'] },
      resolvedAt: { type: ['string', 'null'], format: 'date-time' },
      createdAt: { type: 'string', format: 'date-time' },
      updatedAt: { type: 'string', format: 'date-time' },
    },
  },
} as const;

export const OPENAPI_RESPONSES = {
  BadRequest: {
    description: 'Input tidak valid atau melanggar aturan validasi.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ErrorBody' },
      },
    },
  },
  Unauthorized: {
    description: 'Sesi atau token autentikasi tidak ada, tidak valid, atau kedaluwarsa.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ErrorBody' },
      },
    },
  },
  Forbidden: {
    description: 'Pengguna tidak memiliki hak akses (RBAC / Anti-IDOR / CSRF).',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ErrorBody' },
      },
    },
  },
  NotFound: {
    description: 'Resource tidak ditemukan atau tidak dapat diakses oleh pemanggil.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ErrorBody' },
      },
    },
  },
  Conflict: {
    description: 'Konflik status resource atau data duplikat.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ErrorBody' },
      },
    },
  },
  PayloadTooLarge: {
    description: 'Ukuran berkas atau body melebihi batas maksimum.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ErrorBody' },
      },
    },
  },
  RateLimited: {
    description: 'Melebihi batas kuota permintaan (sliding window Upstash Redis).',
    headers: {
      'Retry-After': {
        description: 'Jumlah detik tunggu sebelum mencoba ulang.',
        schema: { type: 'integer' },
      },
    },
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ErrorBody' },
      },
    },
  },
  InternalError: {
    description: 'Kesalahan internal server.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ErrorBody' },
      },
    },
  },
} as const;
