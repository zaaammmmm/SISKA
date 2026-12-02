/**
 * Node.js ESM Loader Hook untuk meresolusi alias `@/*` ke `./src/*`
 * serta menghubungkan `firebase-admin/*` dan `next/server` ke harness pengujian
 * saat menjalankan pengujian unit/integrasi TypeScript secara langsung di Node 22+/24+.
 */

import { existsSync, statSync } from 'node:fs';
import { dirname, resolve as resolvePath } from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolvePath(__dirname, '../..');
const firebaseMockUrl = pathToFileURL(
  resolvePath(__dirname, './firebase-admin-mock.mjs'),
).href;

function isFile(filePath) {
  try {
    return existsSync(filePath) && statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function resolveCandidateFile(basePath) {
  const candidates = [
    basePath,
    `${basePath}.ts`,
    `${basePath}.tsx`,
    `${basePath}.js`,
    `${basePath}.mjs`,
    resolvePath(basePath, 'index.ts'),
    resolvePath(basePath, 'index.js'),
  ];
  for (const candidate of candidates) {
    if (isFile(candidate)) {
      return pathToFileURL(candidate).href;
    }
  }
  return null;
}

const nextServerShimUrl =
  'data:text/javascript,' +
  encodeURIComponent(`
export class NextRequest extends Request {
  constructor(input, init) {
    super(input, init);
    this.nextUrl = new URL(this.url);
    const cookieHeader = this.headers.get('cookie') || '';
    const cookieMap = new Map();
    for (const part of cookieHeader.split(';')) {
      const idx = part.indexOf('=');
      if (idx <= 0) continue;
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      if (k) {
        try {
          cookieMap.set(k, decodeURIComponent(v));
        } catch {
          cookieMap.set(k, v);
        }
      }
    }
    this.cookies = {
      get(name) {
        const val = cookieMap.get(name);
        return val !== undefined ? { name, value: val } : undefined;
      },
      has(name) {
        return cookieMap.has(name);
      },
    };
  }
}

export class NextResponse extends Response {
  static next(init = {}) {
    const headers = new Headers(init?.headers || {});
    headers.set('x-middleware-next', '1');
    return new NextResponse(null, { status: 200, headers });
  }
  static json(body, init = {}) {
    const headers = new Headers(init.headers || {});
    if (!headers.has('content-type')) {
      headers.set('content-type', 'application/json');
    }
    return new NextResponse(JSON.stringify(body), {
      ...init,
      headers,
    });
  }
  static redirect(url, init = 302) {
    const status = typeof init === 'number' ? init : (init?.status ?? 302);
    const headers = new Headers(typeof init === 'object' && init?.headers ? init.headers : {});
    headers.set('location', String(url));
    return new NextResponse(null, { status, headers });
  }
}
`);

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('@/')) {
      const targetPath = resolvePath(projectRoot, 'src', specifier.slice(2));
      const resolvedUrl = resolveCandidateFile(targetPath);
      if (resolvedUrl) {
        return { url: resolvedUrl, shortCircuit: true };
      }
    }
    if (
      specifier === 'firebase-admin/app' ||
      specifier === 'firebase-admin/auth' ||
      specifier === 'firebase-admin/firestore' ||
      specifier === 'firebase-admin/storage'
    ) {
      return { url: firebaseMockUrl, shortCircuit: true };
    }
    if (
      specifier === 'next/server'
    ) {
      return { url: nextServerShimUrl, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

