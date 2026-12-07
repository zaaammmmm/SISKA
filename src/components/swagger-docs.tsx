'use client';

import { useEffect, useRef } from 'react';
import 'swagger-ui-dist/swagger-ui.css';
import { withBasePath } from '@/lib/base-path';

export function SwaggerDocs() {
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let active = true;
    const node = containerRef.current;
    if (!node) {
      return;
    }

    const specUrl = withBasePath('/openapi.json');

    import('swagger-ui-dist/swagger-ui-bundle')
      .then((mod) => {
        if (!active || !containerRef.current) {
          return;
        }
        const SwaggerUIBundle = mod.default;
        SwaggerUIBundle({
          domNode: containerRef.current,
          url: specUrl,
          deepLinking: true,
          docExpansion: 'list',
          defaultModelsExpandDepth: 1,
          filter: true,
          persistAuthorization: true,
          tryItOutEnabled: true,
          requestInterceptor: (req) => {
            const method = String(req.method ?? 'GET').toUpperCase();
            req.credentials = 'include';
            if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
              req.headers = {
                ...(req.headers ?? {}),
                'X-Requested-With': 'XMLHttpRequest',
              };
            }
            return req;
          },
        });
      })
      .catch((err) => {
        console.error('[SISKA Docs] Gagal memuat Swagger UI:', err);
      });

    return () => {
      active = false;
      if (node) {
        node.innerHTML = '';
      }
    };
  }, []);

  return (
    <main className="min-h-screen bg-white text-slate-900">
      <div className="mx-auto max-w-7xl px-4 py-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-4">
          <div>
            <h1 className="text-xl font-semibold text-slate-900">
              SISKA Backend API — Swagger UI
            </h1>
            <p className="text-sm text-slate-600">
              OpenAPI 3.1.0 • My-SUKA SSO v1.1.0 • Upstash Redis • Firebase Admin SDK
            </p>
          </div>
          <a
            href={withBasePath('/openapi.json')}
            target="_blank"
            rel="noopener noreferrer"
            className="rounded-md border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            Buka Raw openapi.json
          </a>
        </div>
        <div ref={containerRef} />
      </div>
    </main>
  );
}
