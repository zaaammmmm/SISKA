import test from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';

import { BACKEND_API_MANIFEST } from '@/server/contracts/backend-api.manifest';
import { buildOpenApiSpec } from '@/server/openapi';
import { GET as getOpenApiJson } from '@/app/openapi.json/route';

function collectRefs(node, refs = []) {
  if (!node || typeof node !== 'object') {
    return refs;
  }
  if (Array.isArray(node)) {
    for (const item of node) collectRefs(item, refs);
    return refs;
  }
  for (const [key, value] of Object.entries(node)) {
    if (key === '$ref' && typeof value === 'string') {
      refs.push(value);
    } else {
      collectRefs(value, refs);
    }
  }
  return refs;
}

function resolveJsonPointer(root, ref) {
  assert.ok(ref.startsWith('#/'), `Ref harus internal JSON pointer: ${ref}`);
  const parts = ref.slice(2).split('/');
  let current = root;
  for (const part of parts) {
    assert.ok(
      current && typeof current === 'object' && part in current,
      `Referensi $ref tidak ditemukan: ${ref} (gagal di segmen '${part}')`,
    );
    current = current[part];
  }
  return current;
}

test('OpenAPI 3.1.0: struktur dokumen, securitySchemes, dan seluruh $ref valid tanpa broken reference', () => {
  const spec = buildOpenApiSpec({ origin: 'https://mysuka.web.id' });

  assert.equal(spec.openapi, '3.1.0');
  assert.equal(spec.info.title, 'SISKA Backend API');
  assert.ok(spec.servers[0].url.startsWith('https://mysuka.web.id'));
  assert.ok(Array.isArray(spec.tags) && spec.tags.length >= 10);

  assert.ok(spec.components.securitySchemes.SiskaSessionCookie);
  assert.ok(spec.components.securitySchemes.CsrfHeader);
  assert.ok(spec.components.securitySchemes.FirebaseBearer);

  const allRefs = collectRefs(spec);
  assert.ok(allRefs.length > 50, 'Harus memiliki referensi schema/response/parameter');
  for (const ref of allRefs) {
    resolveJsonPointer(spec, ref);
  }
});

test('OpenAPI 3.1.0 Anti-Drift: 100% endpoint di BACKEND_API_MANIFEST tercakup tanpa duplikat operationId', () => {
  const spec = buildOpenApiSpec();
  const missing = [];

  for (const entry of BACKEND_API_MANIFEST) {
    const pathItem = spec.paths[entry.path];
    const methodKey = entry.method.toLowerCase();
    if (!pathItem || !pathItem[methodKey]) {
      missing.push(`${entry.method} ${entry.path} (${entry.id})`);
    }
  }

  assert.deepEqual(
    missing,
    [],
    `Endpoint berikut ada di BACKEND_API_MANIFEST tetapi belum terdokumentasi di OpenAPI:\n${missing.join('\n')}`,
  );

  // Pastikan semua operationId unik
  const operationIds = new Set();
  for (const [pathKey, pathItem] of Object.entries(spec.paths)) {
    for (const [method, operation] of Object.entries(pathItem)) {
      if (!operation || typeof operation !== 'object') continue;
      const opId = operation.operationId;
      assert.ok(
        typeof opId === 'string' && opId.length > 0,
        `Operasi ${method.toUpperCase()} ${pathKey} wajib punya operationId`,
      );
      assert.ok(
        !operationIds.has(opId),
        `Duplikat operationId terdeteksi: ${opId}`,
      );
      operationIds.add(opId);
    }
  }
});

test('GET /openapi.json: merespons 200 JSON valid, server dinamis, CORS publik, dan bebas kebocoran secret', async () => {
  const req = new NextRequest('https://siska.vercel.app/siska/openapi.json', {
    method: 'GET',
    headers: {
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'mysuka.web.id',
    },
  });

  const res = await getOpenApiJson(req);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /application\/json/i);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');

  const rawText = await res.text();
  assert.ok(!rawText.includes('UPSTASH_REDIS_REST_TOKEN'));
  assert.ok(!rawText.includes('MYSUKA_CLIENT_SECRET'));
  assert.ok(!rawText.includes('DATA_ENCRYPTION_KEY'));

  const parsed = JSON.parse(rawText);
  assert.equal(parsed.openapi, '3.1.0');
  assert.equal(parsed.servers[0].url, 'https://mysuka.web.id/siska');
  assert.ok(parsed.paths['/api/v1/reports/{id}/status']?.patch);
  assert.ok(parsed.paths['/api/v1/health']?.get);
});
