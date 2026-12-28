import type { NextConfig } from 'next';

function resolveBasePath(): string {
  const raw =
    process.env.NEXT_PUBLIC_BASE_PATH ?? process.env.BASE_PATH ?? '/siska';
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '/') {
    return '';
  }
  const withLeading = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return withLeading.replace(/\/+$/, '');
}

function resolveTrustedMysukaOrigins(): string[] {
  const origins = new Set<string>(['https://mysuka.web.id']);
  const rawIssuer = process.env.MYSUKA_ISSUER?.trim();
  if (rawIssuer) {
    try {
      const parsed = new URL(rawIssuer);
      const isHttps = parsed.protocol === 'https:';
      const isLocalHttp =
        process.env.NODE_ENV !== 'production' &&
        parsed.protocol === 'http:' &&
        (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
      if (isHttps || isLocalHttp) {
        origins.add(parsed.origin);
      }
    } catch {
      // Abaikan MYSUKA_ISSUER yang tidak valid saat build/test
    }
  }
  return Array.from(origins);
}

const normalizedBasePath = resolveBasePath();
const trustedMysukaOrigins = resolveTrustedMysukaOrigins();
const trustedMysukaOriginList = trustedMysukaOrigins.join(' ');

const devScriptEval = process.env.NODE_ENV !== 'production' ? " 'unsafe-eval'" : '';

const cspDirectives = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${devScriptEval} ${trustedMysukaOriginList} https://apis.google.com`,
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: blob: ${trustedMysukaOriginList} https://res.cloudinary.com https://*.googleapis.com https://*.firebasestorage.app http://127.0.0.1:9199 http://localhost:9199`,
  "font-src 'self' data:",
  "connect-src 'self' https://api.cloudinary.com https://res.cloudinary.com https://*.googleapis.com https://*.firebaseio.com https://*.firebasestorage.app wss://*.firebaseio.com http://127.0.0.1:8085 http://127.0.0.1:9099 http://127.0.0.1:9199 http://localhost:8085 http://localhost:9099 http://localhost:9199",
  "frame-src 'self' https://*.firebaseapp.com http://127.0.0.1:9099 http://localhost:9099",
  "object-src 'none'",
  "base-uri 'self'",
  `form-action 'self' ${trustedMysukaOriginList}`,
  "frame-ancestors 'none'",
].join('; ');

const NO_STORE_HEADERS = [
  {
    key: 'Cache-Control',
    value: 'no-store, max-age=0',
  },
  {
    key: 'Pragma',
    value: 'no-cache',
  },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  basePath: normalizedBasePath,
  assetPrefix: normalizedBasePath,
  images: {
    unoptimized: true,
  },
  serverExternalPackages: ['pdfjs-dist'],
  // PDF.js memuat worker melalui dynamic import saat berjalan di Node.js.
  // File ini harus ikut dalam output tracing agar tersedia pada Vercel Function.
  outputFileTracingIncludes: {
    '/api/v1/admin/ai-documents': [
      './node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs',
    ],
  },
  async redirects() {
    if (!normalizedBasePath) {
      return [];
    }
    return [
      {
        source: '/',
        destination: normalizedBasePath,
        basePath: false,
        permanent: false,
      },
    ];
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          {
            key: 'X-Content-Type-Options',
            value: 'nosniff',
          },
          {
            key: 'X-Frame-Options',
            value: 'DENY',
          },
          {
            key: 'Referrer-Policy',
            value: 'strict-origin-when-cross-origin',
          },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(), geolocation=(), browsing-topics=()',
          },
          {
            key: 'X-DNS-Prefetch-Control',
            value: 'off',
          },
          {
            key: 'Content-Security-Policy',
            value: cspDirectives,
          },
        ],
      },
      {
        source: '/sso-callback',
        headers: [
          ...NO_STORE_HEADERS,
          {
            key: 'Referrer-Policy',
            value: 'no-referrer',
          },
        ],
      },
      {
        source: '/dashboard',
        headers: NO_STORE_HEADERS,
      },
      {
        source: '/dashboard/:path*',
        headers: NO_STORE_HEADERS,
      },
      {
        source: '/user',
        headers: NO_STORE_HEADERS,
      },
      {
        source: '/user/:path*',
        headers: NO_STORE_HEADERS,
      },
      {
        source: '/admin',
        headers: NO_STORE_HEADERS,
      },
      {
        source: '/admin/:path*',
        headers: NO_STORE_HEADERS,
      },
      {
        source: '/api/:path*',
        headers: [
          ...NO_STORE_HEADERS,
          {
            key: 'Vary',
            value: 'Origin, Cookie',
          },
        ],
      },
    ];
  },
};

export default nextConfig;