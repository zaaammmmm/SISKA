// Definisi Seluruh Paths OpenAPI 3.1.0 SISKA (Selaras dengan BACKEND_API_MANIFEST)

if (typeof window !== 'undefined') {
  throw new Error(
    '[SISKA Security Violation] src/server/openapi/paths.ts tidak boleh diimpor di sisi browser/client.',
  );
}

const AUTH_READ_SECURITY = [
  { SiskaSessionCookie: [] },
  { FirebaseBearer: [] },
];

const AUTH_MUTATE_SECURITY = [
  { SiskaSessionCookie: [], CsrfHeader: [] },
  { FirebaseBearer: [] },
];

const COOKIE_MUTATE_SECURITY = [{ SiskaSessionCookie: [], CsrfHeader: [] }];

function jsonOk(schemaRef: string, description = 'Berhasil') {
  return {
    description,
    content: {
      'application/json': {
        schema: {
          type: 'object',
          required: ['data', 'requestId'],
          properties: {
            data: { $ref: schemaRef },
            requestId: { type: 'string' },
          },
        },
      },
    },
  };
}

function jsonObjectOk(
  dataSchema: Record<string, unknown>,
  description = 'Berhasil',
) {
  return {
    description,
    content: {
      'application/json': {
        schema: {
          type: 'object',
          required: ['data', 'requestId'],
          properties: {
            data: dataSchema,
            requestId: { type: 'string' },
          },
        },
      },
    },
  };
}

export const OPENAPI_PATHS: Record<string, Record<string, unknown>> = {
  // ── 1. Health ─────────────────────────────────────────────────────────────
  '/api/v1/health': {
    get: {
      operationId: 'health.readiness',
      tags: ['Health'],
      summary: 'Cek kesiapan backend SISKA',
      description:
        'Memeriksa status layanan backend, mode AI RAG, provider penyimpanan bukti, dan status koneksi Upstash Redis tanpa mengekspos kredensial.',
      security: [],
      responses: {
        '200': jsonOk('#/components/schemas/HealthResponse', 'Layanan siap'),
      },
    },
  },

  // ── 2. Auth & SSO ─────────────────────────────────────────────────────────
  '/sso-start': {
    get: {
      operationId: 'auth.sso.start',
      tags: ['Auth & SSO'],
      summary: 'Alias entry point untuk memulai login SSO My-SUKA',
      description:
        'Mengarahkan pengguna ke alur `/api/v1/auth/sso/launch` sambil mempertahankan parameter `returnTo`.',
      security: [],
      parameters: [
        {
          in: 'query',
          name: 'returnTo',
          required: false,
          schema: { type: 'string' },
        },
      ],
      responses: {
        '307': { description: 'Redirect ke `/api/v1/auth/sso/launch`.' },
      },
    },
  },
  '/api/v1/auth/sso/launch': {
    get: {
      operationId: 'auth.sso.launch',
      tags: ['Auth & SSO'],
      summary: 'Memulai alur Authorization Code + PKCE S256 My-SUKA SSO',
      description:
        'Membuat transaksi PKCE S256 dan state terikat cookie browser (disimpan di Upstash Redis TTL 300 dtk) lalu mengarahkan ke launch endpoint My-SUKA IdP.',
      security: [],
      'x-rate-limit': 'SSO_LAUNCH (20 req/menit)',
      parameters: [
        {
          in: 'query',
          name: 'returnTo',
          required: false,
          description: 'Path internal tujuan setelah login berhasil.',
          schema: { type: 'string', example: '/siska/dashboard' },
        },
      ],
      responses: {
        '302': { description: 'Redirect ke portal launch My-SUKA IdP.' },
        '400': { $ref: '#/components/responses/BadRequest' },
        '429': { $ref: '#/components/responses/RateLimited' },
      },
    },
  },
  '/sso-callback': {
    get: {
      operationId: 'auth.sso.callback',
      tags: ['Auth & SSO'],
      summary: 'Callback kanonis My-SUKA SSO v1.1.0',
      description:
        'Memvalidasi state/browser binding (GETDEL sekali pakai), melakukan exchange code server-to-server, verifikasi JWT RS256/JWKS & anti-replay JTI, JIT provisioning/mapping, lalu menerbitkan cookie HttpOnly `siska_session`.',
      security: [],
      'x-rate-limit': 'SSO_CALLBACK (20 req/menit)',
      parameters: [
        { in: 'query', name: 'code', required: false, schema: { type: 'string' } },
        { in: 'query', name: 'state', required: false, schema: { type: 'string' } },
        { in: 'query', name: 'error', required: false, schema: { type: 'string' } },
      ],
      responses: {
        '302': { description: 'Redirect ke halaman tujuan internal dengan cookie sesi.' },
        '400': { $ref: '#/components/responses/BadRequest' },
        '401': { $ref: '#/components/responses/Unauthorized' },
        '429': { $ref: '#/components/responses/RateLimited' },
      },
    },
  },
  '/api/v1/auth/session': {
    get: {
      operationId: 'auth.session.info',
      tags: ['Auth & SSO'],
      summary: 'Status sesi autentikasi aktif',
      description:
        'Membaca status sesi server-side dari cookie `siska_session` tanpa memperpanjang idle timer.',
      security: [{ SiskaSessionCookie: [] }, {}],
      responses: {
        '200': jsonOk('#/components/schemas/SessionInfo', 'Informasi status sesi'),
      },
    },
  },
  '/api/v1/auth/activity': {
    post: {
      operationId: 'auth.activity',
      tags: ['Auth & SSO'],
      summary: 'Konfirmasi aktivitas manusia untuk memperpanjang idle timer',
      description:
        'Memperbarui `lastActivityAt` di Redis/sesi server dan menyinkronkan aktivitas ke pusat My-SUKA dengan throttling.',
      security: COOKIE_MUTATE_SECURITY,
      'x-rate-limit': 'AUTH_ACTIVITY (30 req/menit)',
      responses: {
        '200': jsonObjectOk(
          {
            type: 'object',
            properties: {
              active: { type: 'boolean' },
              authSource: { $ref: '#/components/schemas/AuthSource' },
              idleTimeoutSeconds: { type: 'integer' },
              warningBeforeSeconds: { type: 'integer' },
              remainingIdleSeconds: { type: ['integer', 'null'] },
              expiresAt: { type: 'string', format: 'date-time' },
              centralSynced: { type: 'boolean' },
            },
          },
          'Aktivitas sesi diperbarui',
        ),
        '401': { $ref: '#/components/responses/Unauthorized' },
        '403': { $ref: '#/components/responses/Forbidden' },
        '429': { $ref: '#/components/responses/RateLimited' },
      },
    },
  },
  '/api/v1/auth/sso/backchannel-logout': {
    post: {
      operationId: 'auth.sso.backchannelLogout',
      tags: ['Auth & SSO'],
      summary: 'Back-channel global logout dari My-SUKA IdP',
      description:
        'Endpoint server-to-server yang menerima JWT RS256 (`typ=mysuka_backchannel_logout`), menegakkan idempotensi JTI, dan mencabut seluruh sesi `mysuka` terkait via secondary index Redis tanpa menyentuh sesi lokal/anonim.',
      security: [],
      'x-rate-limit': 'SSO_BACKCHANNEL_LOGOUT (60 req/menit)',
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: { logout_token: { type: 'string' } },
            },
          },
          'application/x-www-form-urlencoded': {
            schema: {
              type: 'object',
              properties: { logout_token: { type: 'string' } },
            },
          },
        },
      },
      responses: {
        '200': jsonObjectOk(
          {
            type: 'object',
            required: ['status', 'idempotent', 'revokedCount'],
            properties: {
              status: { type: 'string', enum: ['processed', 'already_processed'] },
              idempotent: { type: 'boolean' },
              revokedCount: { type: 'integer' },
            },
          },
          'Logout global diproses',
        ),
        '400': { $ref: '#/components/responses/BadRequest' },
        '401': { $ref: '#/components/responses/Unauthorized' },
        '429': { $ref: '#/components/responses/RateLimited' },
      },
    },
  },
  '/api/v1/auth/local/session': {
    post: {
      operationId: 'auth.local.session',
      tags: ['Auth & SSO'],
      summary: 'Menerbitkan cookie sesi lokal operasional',
      description:
        'Menukar Firebase ID Token akun operasional lokal (`admin`, atau `reporter` bila rollout flag aktif) menjadi cookie HttpOnly `siska_session` (`authSource=local`). Akun My-SUKA dilarang bypass IdP.',
      security: [{ FirebaseBearer: [] }],
      'x-required-role': ['admin', 'reporter'],
      'x-rate-limit': 'LOCAL_LOGIN (10 req/menit)',
      responses: {
        '200': jsonObjectOk(
          {
            type: 'object',
            properties: {
              authenticated: { type: 'boolean' },
              authSource: { type: 'string', enum: ['local'] },
              expiresAt: { type: 'string', format: 'date-time' },
            },
          },
          'Sesi lokal berhasil diterbitkan',
        ),
        '401': { $ref: '#/components/responses/Unauthorized' },
        '403': { $ref: '#/components/responses/Forbidden' },
        '429': { $ref: '#/components/responses/RateLimited' },
      },
    },
  },
  '/api/v1/auth/local/logout': {
    post: {
      operationId: 'auth.local.logout',
      tags: ['Auth & SSO'],
      summary: 'Mengakhiri sesi operasional lokal',
      description:
        'Mencabut sesi `authSource=local` dan refresh token Firebase. Menolak dengan 403 bila dipanggil pada sesi `authSource=mysuka`.',
      security: COOKIE_MUTATE_SECURITY,
      responses: {
        '200': jsonObjectOk(
          { type: 'object', properties: { loggedOut: { type: 'boolean' } } },
          'Berhasil keluar dari sesi lokal',
        ),
        '403': { $ref: '#/components/responses/Forbidden' },
      },
    },
  },
  '/api/v1/auth/firebase-bridge': {
    post: {
      operationId: 'auth.firebaseBridge',
      tags: ['Auth & SSO'],
      summary: 'Menerbitkan custom token bridge untuk Firebase Client SDK',
      description:
        'Mengotorisasi Firebase Client SDK (`onSnapshot` chat real-time) yang terikat langsung pada sesi server `siska_session` aktif.',
      security: COOKIE_MUTATE_SECURITY,
      'x-required-role': ['reporter', 'admin'],
      'x-rate-limit': 'FIREBASE_BRIDGE (20 req/menit)',
      responses: {
        '200': jsonObjectOk(
          {
            type: 'object',
            required: ['customToken', 'uid', 'role', 'expiresAt'],
            properties: {
              customToken: { type: 'string' },
              uid: { type: 'string' },
              role: { $ref: '#/components/schemas/UserRole' },
              expiresAt: { type: 'string', format: 'date-time' },
            },
          },
          'Token bridge berhasil diterbitkan',
        ),
        '401': { $ref: '#/components/responses/Unauthorized' },
        '403': { $ref: '#/components/responses/Forbidden' },
        '429': { $ref: '#/components/responses/RateLimited' },
      },
    },
  },

  // ── 3. Profile ────────────────────────────────────────────────────────────
  '/api/v1/profile': {
    get: {
      operationId: 'profile.get',
      tags: ['Profile'],
      summary: 'Mengambil profil pengguna aktif',
      description:
        'Mengembalikan profil pengguna yang sedang login (didukung read-through cache Redis TTL 120 detik).',
      security: AUTH_READ_SECURITY,
      'x-required-role': ['reporter', 'admin'],
      responses: {
        '200': jsonOk('#/components/schemas/UserProfile', 'Profil pengguna'),
        '401': { $ref: '#/components/responses/Unauthorized' },
        '404': { $ref: '#/components/responses/NotFound' },
      },
    },
    post: {
      operationId: 'profile.provision',
      tags: ['Profile'],
      summary: 'Inisialisasi profil reporter lokal saat registrasi',
      security: AUTH_MUTATE_SECURITY,
      'x-required-role': ['reporter', 'admin'],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['displayName'],
              properties: {
                displayName: { type: 'string', minLength: 1, maxLength: 120 },
              },
            },
          },
        },
      },
      responses: {
        '201': jsonOk('#/components/schemas/UserProfile', 'Profil berhasil dibuat'),
        '400': { $ref: '#/components/responses/BadRequest' },
        '401': { $ref: '#/components/responses/Unauthorized' },
        '409': { $ref: '#/components/responses/Conflict' },
      },
    },
    patch: {
      operationId: 'profile.update',
      tags: ['Profile'],
      summary: 'Memperbarui profil akun lokal',
      description:
        'Memperbarui `displayName` dan/atau avatar untuk akun lokal. Akun `authSource=mysuka` bersifat read-only (403). Field `role`, `uid`, `email` ditolak.',
      security: AUTH_MUTATE_SECURITY,
      'x-required-role': ['reporter', 'admin'],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['displayName'],
              properties: {
                displayName: { type: 'string', minLength: 1, maxLength: 120 },
              },
            },
          },
          'multipart/form-data': {
            schema: {
              type: 'object',
              properties: {
                displayName: { type: 'string', maxLength: 120 },
                avatar: { type: 'string', format: 'binary' },
              },
            },
          },
        },
      },
      responses: {
        '200': jsonOk('#/components/schemas/UserProfile', 'Profil diperbarui'),
        '400': { $ref: '#/components/responses/BadRequest' },
        '401': { $ref: '#/components/responses/Unauthorized' },
        '403': { $ref: '#/components/responses/Forbidden' },
      },
    },
  },
  '/api/v1/users/me': {
    get: {
      operationId: 'profile.usersMe',
      tags: ['Profile'],
      summary: 'Alias untuk mengambil profil pengguna aktif',
      security: AUTH_READ_SECURITY,
      'x-required-role': ['reporter', 'admin'],
      responses: {
        '200': jsonOk('#/components/schemas/UserProfile', 'Profil pengguna'),
        '401': { $ref: '#/components/responses/Unauthorized' },
      },
    },
  },
  '/api/v1/profile/alias': {
    patch: {
      operationId: 'profile.alias.update',
      tags: ['Profile'],
      summary: 'Mengatur nama samaran chat lokal SISKA atau melewati onboarding',
      security: AUTH_MUTATE_SECURITY,
      'x-required-role': ['reporter', 'admin'],
      'x-rate-limit': 'PROFILE_ALIAS (20 req/menit)',
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['action'],
              properties: {
                action: { type: 'string', enum: ['set', 'skip'] },
                chatAlias: { type: 'string', minLength: 2, maxLength: 60 },
              },
            },
          },
        },
      },
      responses: {
        '200': jsonOk('#/components/schemas/UserProfile', 'Alias diperbarui'),
        '400': { $ref: '#/components/responses/BadRequest' },
        '401': { $ref: '#/components/responses/Unauthorized' },
        '429': { $ref: '#/components/responses/RateLimited' },
      },
    },
  },

  // ── 4. Reports ────────────────────────────────────────────────────────────
  '/api/v1/reports': {
    get: {
      operationId: 'reports.list',
      tags: ['Reports'],
      summary: 'Daftar laporan berpaginasi',
      description:
        'Reporter hanya menerima laporan miliknya; Admin melihat seluruh laporan.',
      security: AUTH_READ_SECURITY,
      'x-required-role': ['reporter', 'admin'],
      parameters: [
        { $ref: '#/components/parameters/PaginationCursor' },
        { $ref: '#/components/parameters/PaginationLimit' },
        {
          in: 'query',
          name: 'status',
          required: false,
          schema: { $ref: '#/components/schemas/ReportStatus' },
        },
      ],
      responses: {
        '200': jsonOk('#/components/schemas/PaginatedReports', 'Daftar laporan'),
        '401': { $ref: '#/components/responses/Unauthorized' },
        '403': { $ref: '#/components/responses/Forbidden' },
      },
    },
    post: {
      operationId: 'reports.create',
      tags: ['Reports'],
      summary: 'Membuat laporan pengaduan baru',
      description:
        'Payload laporan dienkripsi AES-256-GCM di server. `reporterId` selalu diturunkan dari sesi/token server, status awal `submitted`, beserta `statusHistory`, notifikasi admin, dan `auditEvents`.',
      security: AUTH_MUTATE_SECURITY,
      'x-required-role': ['reporter'],
      'x-rate-limit': 'CREATE_REPORT (10 req/menit)',
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['category', 'description'],
              properties: {
                category: { type: 'string', minLength: 1, maxLength: 100 },
                incidentAt: { type: ['string', 'null'], format: 'date-time' },
                location: { type: ['string', 'null'], maxLength: 500 },
                description: { type: 'string', minLength: 1, maxLength: 20000 },
              },
            },
          },
        },
      },
      responses: {
        '201': jsonOk('#/components/schemas/Report', 'Laporan berhasil dibuat'),
        '400': { $ref: '#/components/responses/BadRequest' },
        '401': { $ref: '#/components/responses/Unauthorized' },
        '403': { $ref: '#/components/responses/Forbidden' },
        '429': { $ref: '#/components/responses/RateLimited' },
      },
    },
  },
  '/api/v1/reports/summary': {
    get: {
      operationId: 'reports.summary',
      tags: ['Reports'],
      summary: 'Ringkasan statistik laporan per status',
      description:
        'Didukung read-through cache Redis terpisah per `uid` (reporter, TTL 60 dtk) dan global (admin, TTL 30 dtk).',
      security: AUTH_READ_SECURITY,
      'x-required-role': ['reporter', 'admin'],
      responses: {
        '200': jsonOk('#/components/schemas/ReportsSummary', 'Ringkasan laporan'),
        '401': { $ref: '#/components/responses/Unauthorized' },
      },
    },
  },
  '/api/v1/reports/{id}': {
    get: {
      operationId: 'reports.detail',
      tags: ['Reports'],
      summary: 'Detail lengkap laporan beserta bukti dan riwayat status',
      description:
        'Hanya owner reporter atau admin. Mengembalikan 403/404 seragam untuk mencegah kebocoran keberadaan data (Anti-IDOR).',
      security: AUTH_READ_SECURITY,
      'x-required-role': ['reporter', 'admin'],
      parameters: [{ $ref: '#/components/parameters/ReportId' }],
      responses: {
        '200': jsonOk('#/components/schemas/ReportDetail', 'Detail laporan'),
        '401': { $ref: '#/components/responses/Unauthorized' },
        '403': { $ref: '#/components/responses/Forbidden' },
        '404': { $ref: '#/components/responses/NotFound' },
      },
    },
  },
  '/api/v1/reports/{id}/status': {
    patch: {
      operationId: 'reports.updateStatus',
      tags: ['Reports'],
      summary: 'Memperbarui status laporan (Admin only)',
      description:
        'Memvalidasi state machine status (`ALLOWED_STATUS_TRANSITIONS`), mewajibkan `note` saat `rejected` atau reopen ke `under_review`, serta memperbarui laporan, `statusHistory`, notifikasi pelapor, dan `auditEvents` dalam 1 transaksi atomik.',
      security: AUTH_MUTATE_SECURITY,
      'x-required-role': ['admin'],
      'x-rate-limit': 'ADMIN_MUTATION (30 req/menit)',
      parameters: [{ $ref: '#/components/parameters/ReportId' }],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['status'],
              properties: {
                status: { $ref: '#/components/schemas/ReportStatus' },
                note: { type: ['string', 'null'], maxLength: 2000 },
              },
            },
          },
        },
      },
      responses: {
        '200': jsonOk('#/components/schemas/Report', 'Status laporan diperbarui'),
        '400': { $ref: '#/components/responses/BadRequest' },
        '401': { $ref: '#/components/responses/Unauthorized' },
        '403': { $ref: '#/components/responses/Forbidden' },
        '404': { $ref: '#/components/responses/NotFound' },
        '429': { $ref: '#/components/responses/RateLimited' },
      },
    },
  },

  // ── 5. Evidence ───────────────────────────────────────────────────────────
  '/api/v1/reports/{id}/evidence': {
    post: {
      operationId: 'evidence.upload',
      tags: ['Evidence'],
      summary: 'Mengunggah bukti privat laporan',
      description:
        'Mendukung multipart/form-data maupun JSON 2-fase. Memvalidasi MIME allowlist (`pdf`, `jpeg`, `png`), ukuran <= 5 MiB, Magic Bytes, dan checksum SHA-256.',
      security: AUTH_MUTATE_SECURITY,
      'x-required-role': ['reporter', 'admin'],
      'x-rate-limit': 'UPLOAD_EVIDENCE (15 req/menit)',
      parameters: [{ $ref: '#/components/parameters/ReportId' }],
      requestBody: {
        required: true,
        content: {
          'multipart/form-data': {
            schema: {
              type: 'object',
              required: ['file'],
              properties: {
                file: { type: 'string', format: 'binary' },
              },
            },
          },
          'application/json': {
            schema: {
              type: 'object',
              required: ['fileName', 'contentType', 'sizeBytes'],
              properties: {
                fileName: { type: 'string', maxLength: 255 },
                contentType: {
                  type: 'string',
                  enum: ['application/pdf', 'image/jpeg', 'image/png'],
                },
                sizeBytes: { type: 'integer', minimum: 1, maximum: 5242880 },
                sha256: { type: 'string' },
              },
            },
          },
        },
      },
      responses: {
        '201': jsonOk('#/components/schemas/EvidenceItem', 'Bukti berhasil diunggah'),
        '400': { $ref: '#/components/responses/BadRequest' },
        '401': { $ref: '#/components/responses/Unauthorized' },
        '403': { $ref: '#/components/responses/Forbidden' },
        '413': { $ref: '#/components/responses/PayloadTooLarge' },
        '429': { $ref: '#/components/responses/RateLimited' },
      },
    },
  },
  '/api/v1/reports/{id}/evidence/{evidenceId}/download': {
    get: {
      operationId: 'evidence.download',
      tags: ['Evidence'],
      summary: 'Menerbitkan Signed URL jangka pendek untuk mengunduh bukti privat',
      description:
        'Hanya owner reporter atau admin. Menerbitkan Signed URL TTL <= 300 detik (beserta preview EXIF-stripped/blurred bila memakai Cloudinary) dan mencatat audit log.',
      security: AUTH_READ_SECURITY,
      'x-required-role': ['reporter', 'admin'],
      parameters: [
        { $ref: '#/components/parameters/ReportId' },
        { $ref: '#/components/parameters/EvidenceId' },
      ],
      responses: {
        '200': jsonOk('#/components/schemas/SignedDownloadUrl', 'Signed URL diterbitkan'),
        '401': { $ref: '#/components/responses/Unauthorized' },
        '403': { $ref: '#/components/responses/Forbidden' },
        '404': { $ref: '#/components/responses/NotFound' },
      },
    },
  },

  // ── 6. Conversations ──────────────────────────────────────────────────────
  '/api/v1/conversations': {
    get: {
      operationId: 'conversations.list',
      tags: ['Conversations'],
      summary: 'Daftar ruang percakapan pelapor/admin',
      security: AUTH_READ_SECURITY,
      'x-required-role': ['reporter', 'admin'],
      responses: {
        '200': jsonObjectOk(
          {
            type: 'object',
            required: ['items', 'nextCursor'],
            properties: {
              items: {
                type: 'array',
                items: { $ref: '#/components/schemas/Conversation' },
              },
              nextCursor: { type: ['string', 'null'] },
            },
          },
          'Daftar percakapan',
        ),
        '401': { $ref: '#/components/responses/Unauthorized' },
      },
    },
    post: {
      operationId: 'conversations.createOrOpen',
      tags: ['Conversations'],
      summary: 'Membuka atau membuat ruang percakapan secara idempoten',
      security: AUTH_MUTATE_SECURITY,
      'x-required-role': ['reporter', 'admin'],
      'x-rate-limit': 'SEND_MESSAGE (30 req/menit)',
      requestBody: {
        required: false,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: {
                reportId: { type: ['string', 'null'] },
                reporterId: { type: 'string' },
              },
            },
          },
        },
      },
      responses: {
        '201': jsonOk('#/components/schemas/Conversation', 'Percakapan dibuka/dibuat'),
        '400': { $ref: '#/components/responses/BadRequest' },
        '401': { $ref: '#/components/responses/Unauthorized' },
        '403': { $ref: '#/components/responses/Forbidden' },
        '429': { $ref: '#/components/responses/RateLimited' },
      },
    },
  },
  '/api/v1/conversations/{id}': {
    get: {
      operationId: 'conversations.detail',
      tags: ['Conversations'],
      summary: 'Detail metadata percakapan',
      security: AUTH_READ_SECURITY,
      'x-required-role': ['reporter', 'admin'],
      parameters: [{ $ref: '#/components/parameters/ConversationId' }],
      responses: {
        '200': jsonOk('#/components/schemas/Conversation', 'Detail percakapan'),
        '401': { $ref: '#/components/responses/Unauthorized' },
        '403': { $ref: '#/components/responses/Forbidden' },
      },
    },
    patch: {
      operationId: 'conversations.updateAdmin',
      tags: ['Conversations'],
      summary: 'Menugaskan admin atau menutup/membuka percakapan (Admin only)',
      security: AUTH_MUTATE_SECURITY,
      'x-required-role': ['admin'],
      'x-rate-limit': 'ADMIN_MUTATION (30 req/menit)',
      parameters: [{ $ref: '#/components/parameters/ConversationId' }],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: {
                status: { type: 'string', enum: ['open', 'closed'] },
                assignedAdminId: { type: ['string', 'null'] },
              },
            },
          },
        },
      },
      responses: {
        '200': jsonOk('#/components/schemas/Conversation', 'Percakapan diperbarui'),
        '400': { $ref: '#/components/responses/BadRequest' },
        '403': { $ref: '#/components/responses/Forbidden' },
      },
    },
    delete: {
      operationId: 'conversations.deleteAdmin',
      tags: ['Conversations'],
      summary: 'Menghapus ruang percakapan beserta pesan & lampirannya (Admin only)',
      security: AUTH_MUTATE_SECURITY,
      'x-required-role': ['admin'],
      'x-rate-limit': 'ADMIN_MUTATION (30 req/menit)',
      parameters: [{ $ref: '#/components/parameters/ConversationId' }],
      responses: {
        '200': jsonObjectOk(
          {
            type: 'object',
            properties: { id: { type: 'string' }, deleted: { type: 'boolean' } },
          },
          'Percakapan dihapus',
        ),
        '403': { $ref: '#/components/responses/Forbidden' },
        '404': { $ref: '#/components/responses/NotFound' },
      },
    },
  },
  '/api/v1/conversations/{id}/read': {
    post: {
      operationId: 'conversations.markRead',
      tags: ['Conversations'],
      summary: 'Menandai percakapan sebagai sudah dibaca',
      security: AUTH_MUTATE_SECURITY,
      'x-required-role': ['reporter', 'admin'],
      parameters: [{ $ref: '#/components/parameters/ConversationId' }],
      responses: {
        '200': jsonObjectOk(
          {
            type: 'object',
            properties: {
              conversationId: { type: 'string' },
              readAt: { type: 'string', format: 'date-time' },
            },
          },
          'Read receipt diperbarui',
        ),
        '401': { $ref: '#/components/responses/Unauthorized' },
        '403': { $ref: '#/components/responses/Forbidden' },
      },
    },
  },
  '/api/v1/conversations/{id}/messages': {
    get: {
      operationId: 'messages.list',
      tags: ['Conversations'],
      summary: 'Daftar pesan kronologis pada percakapan',
      security: AUTH_READ_SECURITY,
      'x-required-role': ['reporter', 'admin'],
      parameters: [
        { $ref: '#/components/parameters/ConversationId' },
        { $ref: '#/components/parameters/PaginationCursor' },
        { $ref: '#/components/parameters/PaginationLimit' },
      ],
      responses: {
        '200': jsonObjectOk(
          {
            type: 'object',
            required: ['items', 'nextCursor'],
            properties: {
              items: {
                type: 'array',
                items: { $ref: '#/components/schemas/Message' },
              },
              nextCursor: { type: ['string', 'null'] },
            },
          },
          'Daftar pesan',
        ),
        '401': { $ref: '#/components/responses/Unauthorized' },
        '403': { $ref: '#/components/responses/Forbidden' },
      },
    },
    post: {
      operationId: 'messages.send',
      tags: ['Conversations'],
      summary: 'Mengirim pesan baru (teks terenkripsi + lampiran opsional)',
      security: AUTH_MUTATE_SECURITY,
      'x-required-role': ['reporter', 'admin'],
      'x-rate-limit': 'SEND_MESSAGE (30 req/menit)',
      parameters: [{ $ref: '#/components/parameters/ConversationId' }],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['body'],
              properties: {
                body: { type: 'string', minLength: 1, maxLength: 10000 },
              },
            },
          },
          'multipart/form-data': {
            schema: {
              type: 'object',
              properties: {
                body: { type: 'string', maxLength: 10000 },
                attachment: { type: 'string', format: 'binary' },
              },
            },
          },
        },
      },
      responses: {
        '201': jsonOk('#/components/schemas/Message', 'Pesan terkirim'),
        '400': { $ref: '#/components/responses/BadRequest' },
        '401': { $ref: '#/components/responses/Unauthorized' },
        '403': { $ref: '#/components/responses/Forbidden' },
        '409': { $ref: '#/components/responses/Conflict' },
        '429': { $ref: '#/components/responses/RateLimited' },
      },
    },
  },
  '/api/v1/conversations/{id}/messages/{messageId}/attachment': {
    get: {
      operationId: 'messages.attachmentDownload',
      tags: ['Conversations'],
      summary: 'Menerbitkan Signed URL untuk lampiran pesan percakapan',
      security: AUTH_READ_SECURITY,
      'x-required-role': ['reporter', 'admin'],
      parameters: [
        { $ref: '#/components/parameters/ConversationId' },
        { $ref: '#/components/parameters/MessageId' },
      ],
      responses: {
        '200': jsonOk('#/components/schemas/SignedDownloadUrl', 'Signed URL lampiran'),
        '401': { $ref: '#/components/responses/Unauthorized' },
        '403': { $ref: '#/components/responses/Forbidden' },
        '404': { $ref: '#/components/responses/NotFound' },
      },
    },
  },

  // ── 7. AI Assistant ───────────────────────────────────────────────────────
  '/api/v1/ai/chat': {
    post: {
      operationId: 'ai.chat',
      tags: ['AI Assistant'],
      summary: 'Tanya jawab informasi umum melalui SISKA AI (RAG)',
      description:
        'Menerapkan filter prompt-injection, pemblokiran akses data kasus pribadi, deteksi darurat, serta retrieval grounded ke layanan RAG AI dengan fallback Firestore `knowledgeChunks`.',
      security: AUTH_MUTATE_SECURITY,
      'x-required-role': ['reporter', 'admin'],
      'x-rate-limit': 'AI_CHAT (20 req/menit)',
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['message'],
              properties: {
                message: { type: 'string', minLength: 1, maxLength: 4000 },
                conversationId: { type: 'string' },
              },
            },
          },
        },
      },
      responses: {
        '200': jsonOk('#/components/schemas/AiChatResponse', 'Jawaban SISKA AI'),
        '400': { $ref: '#/components/responses/BadRequest' },
        '401': { $ref: '#/components/responses/Unauthorized' },
        '429': { $ref: '#/components/responses/RateLimited' },
      },
    },
  },

  // ── 8. Education ──────────────────────────────────────────────────────────
  '/api/v1/education': {
    get: {
      operationId: 'education.list',
      tags: ['Education'],
      summary: 'Daftar materi edukasi publik',
      description:
        'Pengunjung/pelapor hanya melihat artikel `isPublished=true` (didukung versioned Redis cache TTL 300 dtk). Admin dapat menyertakan draft.',
      security: [{ SiskaSessionCookie: [] }, { FirebaseBearer: [] }, {}],
      parameters: [
        { $ref: '#/components/parameters/PaginationCursor' },
        { $ref: '#/components/parameters/PaginationLimit' },
        {
          in: 'query',
          name: 'category',
          required: false,
          schema: { type: 'string', enum: ['all', 'general', 'guide'] },
        },
        { in: 'query', name: 'tag', required: false, schema: { type: 'string' } },
        { in: 'query', name: 'search', required: false, schema: { type: 'string' } },
        {
          in: 'query',
          name: 'includeDrafts',
          required: false,
          schema: { type: 'boolean' },
        },
      ],
      responses: {
        '200': jsonObjectOk(
          {
            type: 'object',
            required: ['items', 'nextCursor'],
            properties: {
              items: {
                type: 'array',
                items: { $ref: '#/components/schemas/EducationItem' },
              },
              nextCursor: { type: ['string', 'null'] },
            },
          },
          'Daftar materi edukasi',
        ),
      },
    },
  },
  '/api/v1/education/{id}': {
    get: {
      operationId: 'education.detail',
      tags: ['Education'],
      summary: 'Detail artikel edukasi berdasarkan ID atau slug',
      security: [{ SiskaSessionCookie: [] }, { FirebaseBearer: [] }, {}],
      parameters: [{ $ref: '#/components/parameters/EducationIdOrSlug' }],
      responses: {
        '200': jsonOk('#/components/schemas/EducationItem', 'Detail materi edukasi'),
        '404': { $ref: '#/components/responses/NotFound' },
      },
    },
  },
  '/api/v1/admin/education': {
    post: {
      operationId: 'admin.education.create',
      tags: ['Education'],
      summary: 'Membuat materi edukasi baru (Admin only)',
      security: AUTH_MUTATE_SECURITY,
      'x-required-role': ['admin'],
      'x-rate-limit': 'ADMIN_MUTATION (30 req/menit)',
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['title', 'tag', 'category', 'icon', 'excerpt', 'content'],
              properties: {
                title: { type: 'string' },
                slug: { type: 'string' },
                tag: { type: 'string' },
                category: { type: 'string', enum: ['general', 'guide'] },
                icon: { type: 'string', enum: ['heart', 'alert', 'users', 'shield'] },
                excerpt: { type: 'string' },
                content: { type: 'string' },
                readingTimeMinutes: { type: 'integer' },
                isPublished: { type: 'boolean' },
                sortOrder: { type: 'integer' },
              },
            },
          },
        },
      },
      responses: {
        '201': jsonOk('#/components/schemas/EducationItem', 'Materi edukasi dibuat'),
        '400': { $ref: '#/components/responses/BadRequest' },
        '403': { $ref: '#/components/responses/Forbidden' },
      },
    },
  },
  '/api/v1/admin/education/{id}': {
    patch: {
      operationId: 'admin.education.update',
      tags: ['Education'],
      summary: 'Memperbarui materi edukasi (Admin only)',
      security: AUTH_MUTATE_SECURITY,
      'x-required-role': ['admin'],
      'x-rate-limit': 'ADMIN_MUTATION (30 req/menit)',
      parameters: [{ $ref: '#/components/parameters/EducationIdOrSlug' }],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: {
                title: { type: 'string' },
                slug: { type: 'string' },
                tag: { type: 'string' },
                category: { type: 'string', enum: ['general', 'guide'] },
                icon: { type: 'string', enum: ['heart', 'alert', 'users', 'shield'] },
                excerpt: { type: 'string' },
                content: { type: 'string' },
                readingTimeMinutes: { type: 'integer' },
                isPublished: { type: 'boolean' },
                sortOrder: { type: 'integer' },
              },
            },
          },
        },
      },
      responses: {
        '200': jsonOk('#/components/schemas/EducationItem', 'Materi edukasi diperbarui'),
        '403': { $ref: '#/components/responses/Forbidden' },
        '404': { $ref: '#/components/responses/NotFound' },
      },
    },
    delete: {
      operationId: 'admin.education.delete',
      tags: ['Education'],
      summary: 'Menghapus materi edukasi (Admin only)',
      security: AUTH_MUTATE_SECURITY,
      'x-required-role': ['admin'],
      'x-rate-limit': 'ADMIN_MUTATION (30 req/menit)',
      parameters: [{ $ref: '#/components/parameters/EducationIdOrSlug' }],
      responses: {
        '200': jsonObjectOk(
          {
            type: 'object',
            properties: { id: { type: 'string' }, deleted: { type: 'boolean' } },
          },
          'Materi edukasi dihapus',
        ),
        '403': { $ref: '#/components/responses/Forbidden' },
        '404': { $ref: '#/components/responses/NotFound' },
      },
    },
  },

  // ── 9. Notifications ──────────────────────────────────────────────────────
  '/api/v1/notifications': {
    get: {
      operationId: 'notifications.list',
      tags: ['Notifications'],
      summary: 'Daftar notifikasi in-app pengguna aktif',
      security: AUTH_READ_SECURITY,
      'x-required-role': ['reporter', 'admin'],
      parameters: [
        { $ref: '#/components/parameters/PaginationCursor' },
        { $ref: '#/components/parameters/PaginationLimit' },
        {
          in: 'query',
          name: 'unreadOnly',
          required: false,
          schema: { type: 'boolean' },
        },
      ],
      responses: {
        '200': jsonObjectOk(
          {
            type: 'object',
            required: ['items', 'nextCursor'],
            properties: {
              items: {
                type: 'array',
                items: { $ref: '#/components/schemas/NotificationItem' },
              },
              nextCursor: { type: ['string', 'null'] },
            },
          },
          'Daftar notifikasi',
        ),
        '401': { $ref: '#/components/responses/Unauthorized' },
      },
    },
  },
  '/api/v1/notifications/unread-count': {
    get: {
      operationId: 'notifications.unreadCount',
      tags: ['Notifications'],
      summary: 'Jumlah badge notifikasi belum dibaca (terdeduplikasi)',
      description:
        'Didukung read-through cache Redis per `uid` (TTL 30 detik). Permintaan polling dengan `X-Siska-Background: 1` tidak memperpanjang idle timer sesi.',
      security: AUTH_READ_SECURITY,
      'x-required-role': ['reporter', 'admin'],
      responses: {
        '200': jsonOk('#/components/schemas/UnreadNotificationCount', 'Jumlah notifikasi belum dibaca'),
        '401': { $ref: '#/components/responses/Unauthorized' },
      },
    },
  },
  '/api/v1/notifications/{id}/read': {
    patch: {
      operationId: 'notifications.markRead',
      tags: ['Notifications'],
      summary: 'Menandai satu notifikasi sebagai sudah dibaca',
      security: AUTH_MUTATE_SECURITY,
      'x-required-role': ['reporter', 'admin'],
      parameters: [{ $ref: '#/components/parameters/NotificationId' }],
      responses: {
        '200': jsonOk('#/components/schemas/NotificationItem', 'Notifikasi ditandai terbaca'),
        '401': { $ref: '#/components/responses/Unauthorized' },
        '404': { $ref: '#/components/responses/NotFound' },
      },
    },
  },
  '/api/v1/notifications/read-all': {
    patch: {
      operationId: 'notifications.markAllRead',
      tags: ['Notifications'],
      summary: 'Menandai seluruh notifikasi pengguna sebagai sudah dibaca',
      security: AUTH_MUTATE_SECURITY,
      'x-required-role': ['reporter', 'admin'],
      responses: {
        '200': jsonObjectOk(
          { type: 'object', properties: { markedCount: { type: 'integer' } } },
          'Seluruh notifikasi ditandai terbaca',
        ),
        '401': { $ref: '#/components/responses/Unauthorized' },
      },
    },
  },
  '/api/v1/notifications/read-by-target': {
    patch: {
      operationId: 'notifications.markReadByTarget',
      tags: ['Notifications'],
      summary: 'Menandai notifikasi berdasarkan targetType dan targetId',
      security: AUTH_MUTATE_SECURITY,
      'x-required-role': ['reporter', 'admin'],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['targetType', 'targetId'],
              properties: {
                targetType: {
                  type: 'string',
                  enum: ['report', 'conversation', 'education'],
                },
                targetId: { type: 'string' },
              },
            },
          },
        },
      },
      responses: {
        '200': jsonObjectOk(
          { type: 'object', properties: { markedCount: { type: 'integer' } } },
          'Notifikasi target ditandai terbaca',
        ),
        '400': { $ref: '#/components/responses/BadRequest' },
        '401': { $ref: '#/components/responses/Unauthorized' },
      },
    },
  },
  '/api/v1/admin/notifications/broadcast': {
    post: {
      operationId: 'admin.notifications.broadcast',
      tags: ['Notifications'],
      summary: 'Mengirim notifikasi serentak (broadcast) ke pengguna (Admin only)',
      security: AUTH_MUTATE_SECURITY,
      'x-required-role': ['admin'],
      'x-rate-limit': 'ADMIN_MUTATION (30 req/menit)',
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['title', 'body'],
              properties: {
                title: { type: 'string', maxLength: 150 },
                body: { type: 'string', maxLength: 1000 },
                targetRole: { type: 'string', enum: ['reporter', 'all'] },
                targetType: {
                  type: 'string',
                  enum: ['report', 'conversation', 'education', 'none'],
                },
                targetId: { type: ['string', 'null'] },
              },
            },
          },
        },
      },
      responses: {
        '201': jsonObjectOk(
          {
            type: 'object',
            properties: {
              sentCount: { type: 'integer' },
              targetRole: { type: 'string' },
            },
          },
          'Broadcast terkirim',
        ),
        '400': { $ref: '#/components/responses/BadRequest' },
        '403': { $ref: '#/components/responses/Forbidden' },
      },
    },
  },

  // ── 10. Admin (AI Docs, KB, Audit, SSO Reconciliation) ───────────────────
  '/api/v1/admin/ai-documents': {
    get: {
      operationId: 'admin.aiDocs.list',
      tags: ['Admin'],
      summary: 'Daftar dokumen sumber RAG pada AI Service (Admin only)',
      security: AUTH_READ_SECURITY,
      'x-required-role': ['admin'],
      responses: {
        '200': jsonObjectOk(
          { type: 'object', properties: { docs: { type: 'array', items: { type: 'object' } } } },
          'Daftar dokumen RAG',
        ),
        '403': { $ref: '#/components/responses/Forbidden' },
      },
    },
    post: {
      operationId: 'admin.aiDocs.upload',
      tags: ['Admin'],
      summary: 'Menambahkan dan mengindeks dokumen sumber RAG (.pdf/.md/.txt) (Admin only)',
      security: AUTH_MUTATE_SECURITY,
      'x-required-role': ['admin'],
      'x-rate-limit': 'ADMIN_MUTATION (30 req/menit)',
      requestBody: {
        required: true,
        content: {
          'multipart/form-data': {
            schema: {
              type: 'object',
              required: ['file', 'cite'],
              properties: {
                file: { type: 'string', format: 'binary' },
                cite: { type: 'string' },
              },
            },
          },
        },
      },
      responses: {
        '201': jsonObjectOk({ type: 'object' }, 'Dokumen RAG diindeks'),
        '400': { $ref: '#/components/responses/BadRequest' },
        '403': { $ref: '#/components/responses/Forbidden' },
        '429': { $ref: '#/components/responses/RateLimited' },
      },
    },
    delete: {
      operationId: 'admin.aiDocs.delete',
      tags: ['Admin'],
      summary: 'Menghapus dokumen RAG unggahan admin atau reset runtime (Admin only)',
      security: AUTH_MUTATE_SECURITY,
      'x-required-role': ['admin'],
      'x-rate-limit': 'ADMIN_MUTATION (30 req/menit)',
      parameters: [
        { in: 'query', name: 'file', required: false, schema: { type: 'string' } },
        { in: 'query', name: 'reset', required: false, schema: { type: 'string', enum: ['1'] } },
      ],
      responses: {
        '200': jsonObjectOk({ type: 'object' }, 'Dokumen RAG dihapus'),
        '400': { $ref: '#/components/responses/BadRequest' },
        '403': { $ref: '#/components/responses/Forbidden' },
      },
    },
  },
  '/api/v1/admin/knowledge-documents': {
    get: {
      operationId: 'admin.kb.list',
      tags: ['Admin'],
      summary: 'Daftar dokumen Knowledge Base PDF Firestore (Admin only)',
      security: AUTH_READ_SECURITY,
      'x-required-role': ['admin'],
      responses: {
        '200': jsonObjectOk(
          {
            type: 'object',
            properties: {
              items: {
                type: 'array',
                items: { $ref: '#/components/schemas/KnowledgeDocument' },
              },
            },
          },
          'Daftar dokumen Knowledge Base',
        ),
        '403': { $ref: '#/components/responses/Forbidden' },
      },
    },
    post: {
      operationId: 'admin.kb.upload',
      tags: ['Admin'],
      summary: 'Mengunggah dan mengindeks dokumen PDF Knowledge Base (Admin only)',
      security: AUTH_MUTATE_SECURITY,
      'x-required-role': ['admin'],
      'x-rate-limit': 'ADMIN_MUTATION (30 req/menit)',
      requestBody: {
        required: true,
        content: {
          'multipart/form-data': {
            schema: {
              type: 'object',
              required: ['file'],
              properties: {
                file: { type: 'string', format: 'binary' },
                title: { type: 'string', maxLength: 250 },
              },
            },
          },
        },
      },
      responses: {
        '201': jsonOk('#/components/schemas/KnowledgeDocument', 'Dokumen KB diindeks'),
        '400': { $ref: '#/components/responses/BadRequest' },
        '403': { $ref: '#/components/responses/Forbidden' },
        '413': { $ref: '#/components/responses/PayloadTooLarge' },
      },
    },
  },
  '/api/v1/admin/knowledge-documents/{documentId}': {
    delete: {
      operationId: 'admin.kb.delete',
      tags: ['Admin'],
      summary: 'Menghapus dokumen Knowledge Base beserta seluruh chunk-nya (Admin only)',
      security: AUTH_MUTATE_SECURITY,
      'x-required-role': ['admin'],
      'x-rate-limit': 'ADMIN_MUTATION (30 req/menit)',
      parameters: [{ $ref: '#/components/parameters/KnowledgeDocumentId' }],
      responses: {
        '200': jsonObjectOk(
          {
            type: 'object',
            properties: { id: { type: 'string' }, deleted: { type: 'boolean' } },
          },
          'Dokumen KB dihapus',
        ),
        '403': { $ref: '#/components/responses/Forbidden' },
        '404': { $ref: '#/components/responses/NotFound' },
      },
    },
  },
  '/api/v1/admin/knowledge-documents/reindex': {
    post: {
      operationId: 'admin.kb.reindex',
      tags: ['Admin'],
      summary: 'Memicu pengindeksan ulang Knowledge Base (Admin only)',
      security: AUTH_MUTATE_SECURITY,
      'x-required-role': ['admin'],
      'x-rate-limit': 'ADMIN_MUTATION (30 req/menit)',
      responses: {
        '200': jsonObjectOk({ type: 'object' }, 'Reindex diterima'),
        '403': { $ref: '#/components/responses/Forbidden' },
        '429': { $ref: '#/components/responses/RateLimited' },
      },
    },
  },
  '/api/v1/admin/audit-events': {
    get: {
      operationId: 'admin.audit.list',
      tags: ['Admin'],
      summary: 'Daftar riwayat audit keamanan sistem (identifier disamarkan, Admin only)',
      security: AUTH_READ_SECURITY,
      'x-required-role': ['admin'],
      parameters: [
        { $ref: '#/components/parameters/PaginationCursor' },
        { $ref: '#/components/parameters/PaginationLimit' },
      ],
      responses: {
        '200': jsonObjectOk(
          {
            type: 'object',
            required: ['items', 'nextCursor'],
            properties: {
              items: {
                type: 'array',
                items: { $ref: '#/components/schemas/AuditEvent' },
              },
              nextCursor: { type: ['string', 'null'] },
            },
          },
          'Daftar audit log',
        ),
        '403': { $ref: '#/components/responses/Forbidden' },
      },
    },
  },
  '/api/v1/admin/audit': {
    get: {
      operationId: 'admin.audit.listAlias',
      tags: ['Admin'],
      summary: 'Alias daftar riwayat audit keamanan sistem (Admin only)',
      security: AUTH_READ_SECURITY,
      'x-required-role': ['admin'],
      parameters: [
        { $ref: '#/components/parameters/PaginationCursor' },
        { $ref: '#/components/parameters/PaginationLimit' },
      ],
      responses: {
        '200': jsonObjectOk(
          {
            type: 'object',
            required: ['items', 'nextCursor'],
            properties: {
              items: {
                type: 'array',
                items: { $ref: '#/components/schemas/AuditEvent' },
              },
              nextCursor: { type: ['string', 'null'] },
            },
          },
          'Daftar audit log',
        ),
        '403': { $ref: '#/components/responses/Forbidden' },
      },
    },
  },
  '/api/v1/admin/sso/reconciliation': {
    get: {
      operationId: 'admin.sso.reconciliation.list',
      tags: ['Admin'],
      summary: 'Daftar antrean rekonsiliasi konflik email My-SUKA SSO (Admin only)',
      security: AUTH_READ_SECURITY,
      'x-required-role': ['admin'],
      responses: {
        '200': jsonObjectOk(
          {
            type: 'object',
            properties: {
              items: {
                type: 'array',
                items: { $ref: '#/components/schemas/SsoReconciliationItem' },
              },
            },
          },
          'Antrean rekonsiliasi SSO',
        ),
        '403': { $ref: '#/components/responses/Forbidden' },
      },
    },
  },
  '/api/v1/admin/sso/reconciliation/{id}/link': {
    post: {
      operationId: 'admin.sso.reconciliation.link',
      tags: ['Admin'],
      summary: 'Menautkan akun SISKA lama ke identitas sub My-SUKA secara 1-to-1 (Admin only)',
      security: AUTH_MUTATE_SECURITY,
      'x-required-role': ['admin'],
      'x-rate-limit': 'ADMIN_MUTATION (30 req/menit)',
      parameters: [{ $ref: '#/components/parameters/ReconciliationId' }],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['targetUid'],
              properties: {
                targetUid: { type: 'string' },
              },
            },
          },
        },
      },
      responses: {
        '200': jsonOk('#/components/schemas/SsoReconciliationItem', 'Akun berhasil ditautkan'),
        '400': { $ref: '#/components/responses/BadRequest' },
        '403': { $ref: '#/components/responses/Forbidden' },
        '404': { $ref: '#/components/responses/NotFound' },
        '409': { $ref: '#/components/responses/Conflict' },
      },
    },
  },
};
