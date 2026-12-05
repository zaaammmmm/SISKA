/**
 * SISKA — T8.1 Hardening Verification Suite (Fase 8)
 * Menguji CSP, Cache-Control: no-store, Referrer-Policy, CORS allowlist tanpa wildcard,
 * basePath/assetPrefix env override, & kelengkapan BACKEND_API_MANIFEST.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest, NextResponse } from 'next/server';

import {
  applyCorsHeaders,
  buildCorsHeaders,
  resolveAllowedOrigins,
} from '@/server/sso/csrf';
import { BACKEND_API_MANIFEST } from '@/server/contracts/backend-api.manifest';
import { GET as authSessionGet } from '@/app/api/v1/auth/session/route';

process.env.FIRESTORE_EMULATOR_HOST ||= '127.0.0.1:8085';
process.env.FIREBASE_AUTH_EMULATOR_HOST ||= '127.0.0.1:9099';
process.env.FIREBASE_STORAGE_EMULATOR_HOST ||= '127.0.0.1:9199';
process.env.FIREBASE_PROJECT_ID ||= 'demo-siska';
process.env.DATA_ENCRYPTION_KEY ||=
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

function withEnv(overrides, fn) {
  const keys = Object.keys(overrides);
  const previous = new Map();
  for (const key of keys) {
    previous.set(key, process.env[key]);
    if (overrides[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = overrides[key];
    }
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [key, val] of previous.entries()) {
        if (val === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = val;
        }
      }
    });
}

async function loadNextConfigFresh() {
  const cacheBuster = `${Date.now()}_${Math.random()}`;
  const mod = await import(`../../../next.config.ts?t81=${cacheBuster}`);
  return mod.default;
}

function headerValue(headersList, key) {
  return headersList.find((h) => h.key.toLowerCase() === key.toLowerCase())?.value;
}

test('T8.1: next.config.ts menetapkan CSP My-SUKA, Referrer-Policy no-referrer di /sso-callback, & Cache-Control no-store di rute privat/API', async () => {
  await withEnv(
    {
      NEXT_PUBLIC_BASE_PATH: '/siska',
      MYSUKA_ISSUER: 'https://mysuka.web.id',
    },
    async () => {
      const cfg = await loadNextConfigFresh();
      assert.equal(cfg.basePath, '/siska');
      assert.equal(cfg.assetPrefix, '/siska');

      const rules = await cfg.headers();
      const bySource = new Map(rules.map((rule) => [rule.source, rule.headers]));

      const globalHeaders = bySource.get('/:path*');
      assert.ok(globalHeaders, 'Header global /:path* harus ada');
      assert.equal(headerValue(globalHeaders, 'x-frame-options'), 'DENY');
      assert.equal(
        headerValue(globalHeaders, 'x-content-type-options'),
        'nosniff',
      );
      const csp = headerValue(globalHeaders, 'content-security-policy');
      assert.ok(csp, 'CSP wajib ada');
      assert.match(csp, /img-src[^;]*https:\/\/mysuka\.web\.id/);
      assert.match(csp, /form-action[^;]*https:\/\/mysuka\.web\.id/);
      assert.match(csp, /object-src 'none'/);
      assert.match(csp, /base-uri 'self'/);
      assert.match(csp, /frame-ancestors 'none'/);

      const callbackHeaders = bySource.get('/sso-callback');
      assert.ok(callbackHeaders, 'Aturan header /sso-callback wajib ada');
      assert.equal(
        headerValue(callbackHeaders, 'cache-control'),
        'no-store, max-age=0',
      );
      assert.equal(
        headerValue(callbackHeaders, 'referrer-policy'),
        'no-referrer',
      );

      for (const routePattern of [
        '/dashboard',
        '/dashboard/:path*',
        '/user',
        '/user/:path*',
        '/admin',
        '/admin/:path*',
        '/api/:path*',
      ]) {
        const routeHeaders = bySource.get(routePattern);
        assert.ok(routeHeaders, `Aturan header ${routePattern} wajib ada`);
        assert.equal(
          headerValue(routeHeaders, 'cache-control'),
          'no-store, max-age=0',
        );
        assert.equal(headerValue(routeHeaders, 'pragma'), 'no-cache');
      }

      const apiHeaders = bySource.get('/api/:path*');
      assert.equal(headerValue(apiHeaders, 'vary'), 'Origin, Cookie');
    },
  );

  await withEnv(
    {
      NODE_ENV: 'production',
      MYSUKA_ISSUER: 'http://insecure.example',
      NEXT_PUBLIC_BASE_PATH: '/siska',
    },
    async () => {
      const prodCfg = await loadNextConfigFresh();
      const prodRules = await prodCfg.headers();
      const csp = headerValue(
        prodRules.find((r) => r.source === '/:path*').headers,
        'content-security-policy',
      );
      assert.doesNotMatch(csp, /http:\/\/insecure\.example/);
    },
  );
});

test('T8.1: CORS allowlist eksplisit menolak wildcard/origin asing & hanya memberi credentials pada origin terdaftar', async () => {
  await withEnv(
    {
      NODE_ENV: 'production',
      MYSUKA_ISSUER: 'https://mysuka.web.id',
      MYSUKA_CALLBACK_URL: 'https://siska.mysuka.web.id/siska/sso-callback',
      VERCEL_PROJECT_PRODUCTION_URL: 'siska-theta.vercel.app',
      SISKA_CORS_ALLOWED_ORIGINS:
        'https://portal.mysuka.web.id,*,http://plain.example,https://bad.example/path,null',
    },
    async () => {
      const reqAllowedCallback = new NextRequest(
        'https://siska.mysuka.web.id/siska/api/v1/auth/session',
        {
          headers: { Origin: 'https://siska.mysuka.web.id' },
        },
      );
      const allowedSet = resolveAllowedOrigins(reqAllowedCallback);
      assert.equal(allowedSet.has('https://siska.mysuka.web.id'), true);
      assert.equal(allowedSet.has('https://siska-theta.vercel.app'), true);
      assert.equal(allowedSet.has('https://portal.mysuka.web.id'), true);
      assert.equal(allowedSet.has('*'), false);
      assert.equal(allowedSet.has('http://plain.example'), false);
      assert.equal(allowedSet.has('https://bad.example'), false);

      const allowedHeaders = buildCorsHeaders(reqAllowedCallback);
      assert.equal(
        allowedHeaders['Access-Control-Allow-Origin'],
        'https://siska.mysuka.web.id',
      );
      assert.equal(allowedHeaders['Access-Control-Allow-Credentials'], 'true');
      assert.equal(allowedHeaders.Vary, 'Origin');

      const extraAllowedReq = new NextRequest(
        'https://siska.mysuka.web.id/siska/api/v1/auth/session',
        {
          headers: { Origin: 'https://portal.mysuka.web.id' },
        },
      );
      const extraHeaders = buildCorsHeaders(extraAllowedReq);
      assert.equal(
        extraHeaders['Access-Control-Allow-Origin'],
        'https://portal.mysuka.web.id',
      );
      assert.equal(extraHeaders['Access-Control-Allow-Credentials'], 'true');

      for (const badOrigin of [
        'https://evil.example',
        'https://mysuka.web.id',
        'null',
        '*',
      ]) {
        const reqBad = new NextRequest(
          'https://siska.mysuka.web.id/siska/api/v1/auth/session',
          {
            headers: { Origin: badOrigin },
          },
        );
        const h = buildCorsHeaders(reqBad);
        assert.equal(h['Access-Control-Allow-Origin'], undefined);
        assert.equal(h['Access-Control-Allow-Credentials'], undefined);
        assert.equal(h.Vary, 'Origin');

        const sessRes = await authSessionGet(reqBad);
        assert.equal(
          sessRes.headers.get('access-control-allow-origin'),
          null,
        );
        assert.match(sessRes.headers.get('vary') || '', /\bOrigin\b/);
      }

      const emptyRes = new NextResponse(null, {
        status: 204,
        headers: { Vary: 'Cookie' },
      });
      applyCorsHeaders(reqAllowedCallback, emptyRes);
      assert.equal(
        emptyRes.headers.get('access-control-allow-origin'),
        'https://siska.mysuka.web.id',
      );
      assert.match(emptyRes.headers.get('vary') || '', /Cookie/);
      assert.match(emptyRes.headers.get('vary') || '', /Origin/);
    },
  );
});

test('T8.1: BACKEND_API_MANIFEST memuat seluruh endpoint SSO v1.1.0 & endpoint aplikasi tanpa duplikat ID', () => {
  const ids = BACKEND_API_MANIFEST.map((d) => d.id);
  assert.equal(new Set(ids).size, ids.length, 'ID manifest tidak boleh duplikat');

  const expectedSsoIds = [
    'auth.sso.launch',
    'auth.sso.callback',
    'auth.session.info',
    'auth.sso.backchannelLogout',
    'auth.activity',
    'auth.local.session',
    'auth.local.logout',
    'auth.firebaseBridge',
    'admin.sso.reconciliation.list',
    'admin.sso.reconciliation.link',
    'conversations.markRead',
  ];

  for (const id of expectedSsoIds) {
    assert.ok(
      BACKEND_API_MANIFEST.some((entry) => entry.id === id),
      `Manifest harus memuat endpoint ${id}`,
    );
  }
});
