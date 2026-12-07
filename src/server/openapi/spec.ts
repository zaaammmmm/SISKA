// Builder Spesifikasi OpenAPI 3.1.0 SISKA

import { getBasePath } from '@/lib/base-path';
import { OPENAPI_PATHS } from '@/server/openapi/paths';
import {
  OPENAPI_PARAMETERS,
  OPENAPI_RESPONSES,
  OPENAPI_SCHEMAS,
  OPENAPI_SECURITY_SCHEMES,
} from '@/server/openapi/schemas';

if (typeof window !== 'undefined') {
  throw new Error(
    '[SISKA Security Violation] src/server/openapi/spec.ts tidak boleh diimpor di sisi browser/client.',
  );
}

export interface BuildOpenApiSpecOptions {
  origin?: string;
}

export const OPENAPI_TAGS = [
  {
    name: 'Health',
    description: 'Pemeriksaan kesiapan backend, storage, AI engine, dan Upstash Redis.',
  },
  {
    name: 'Auth & SSO',
    description:
      'Autentikasi My-SUKA SSO v1.1.0 (PKCE S256, JWKS RS256, back-channel logout), sesi server-side Redis, dan sesi operasional lokal.',
  },
  {
    name: 'Profile',
    description: 'Profil pengguna dan pengaturan nama samaran chat lokal SISKA.',
  },
  {
    name: 'Reports',
    description:
      'Pelaporan kekerasan seksual terenkripsi AES-256-GCM, ringkasan dashboard, dan state machine pembaruan status.',
  },
  {
    name: 'Evidence',
    description:
      'Unggah dan pengunduhan bukti privat (Signed URL TTL <= 300 detik, validasi Magic Bytes & SHA-256).',
  },
  {
    name: 'Conversations',
    description:
      'Percakapan pelapor–admin terenkripsi AES-256-GCM beserta lampiran privat dan read receipts.',
  },
  {
    name: 'AI Assistant',
    description:
      'Asisten informasi umum SISKA AI (RAG dengan safety gate & prompt-injection filter).',
  },
  {
    name: 'Education',
    description: 'Materi edukasi kekerasan seksual publik dan pengelolaan admin.',
  },
  {
    name: 'Notifications',
    description: 'Notifikasi in-app terdeduplikasi dan broadcast admin.',
  },
  {
    name: 'Admin',
    description:
      'Operasi khusus admin: dokumen RAG/KB, audit log termasking, dan rekonsiliasi akun SSO.',
  },
] as const;

export function buildOpenApiSpec(options?: BuildOpenApiSpecOptions) {
  const basePath = getBasePath();
  const normalizedOrigin = options?.origin?.trim().replace(/\/+$/, '') || '';
  const serverUrl = normalizedOrigin
    ? `${normalizedOrigin}${basePath}`
    : basePath || '/';

  return {
    openapi: '3.1.0',
    info: {
      title: 'SISKA Backend API',
      version: '1.1.0',
      description:
        'Dokumentasi resmi REST API SISKA (Sistem Pengaduan Kekerasan Seksual) — Next.js App Router + Firebase Admin SDK + Upstash Redis + My-SUKA SSO v1.1.0. Seluruh payload laporan & pesan chat dienkripsi AES-256-GCM di server. Kontrak error seragam: `{ code, message, requestId }`.',
    },
    servers: [
      {
        url: serverUrl,
        description: normalizedOrigin
          ? 'Server aktif saat ini'
          : 'Server relatif dengan basePath SISKA',
      },
    ],
    tags: OPENAPI_TAGS,
    paths: OPENAPI_PATHS,
    components: {
      securitySchemes: OPENAPI_SECURITY_SCHEMES,
      parameters: OPENAPI_PARAMETERS,
      schemas: OPENAPI_SCHEMAS,
      responses: OPENAPI_RESPONSES,
    },
  };
}
