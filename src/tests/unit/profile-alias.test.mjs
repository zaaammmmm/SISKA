import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { NextRequest } from 'next/server';

import {
  resetMockFirebaseAdmin,
  getMockDoc,
  listMockCollectionDocs,
} from '../firebase-admin-mock.mjs';

import { resolveOrProvisionMysukaUser } from '@/server/services/sso-identity.service';
import { createSiskaSession } from '@/server/sso/session.service';
import { GET as authSessionGet } from '@/app/api/v1/auth/session/route';
import { GET as profileGet, PATCH as profilePatch } from '@/app/api/v1/profile/route';
import { PATCH as profileAliasPatch } from '@/app/api/v1/profile/alias/route';

process.env.FIRESTORE_EMULATOR_HOST ||= '127.0.0.1:8085';
process.env.FIREBASE_AUTH_EMULATOR_HOST ||= '127.0.0.1:9099';
process.env.FIREBASE_STORAGE_EMULATOR_HOST ||= '127.0.0.1:9199';
process.env.FIREBASE_PROJECT_ID ||= 'demo-siska';
process.env.DATA_ENCRYPTION_KEY ||=
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
process.env.MYSUKA_CLIENT_SECRET ||= 'test-mysuka-secret-alias';

function makeVerifiedHandoffJwt(overrides = {}) {
  const profileOverrides = overrides.profile ?? {};
  return {
    iss: 'https://mysuka.web.id',
    aud: 'siska',
    sub: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    iat: 1796227200,
    exp: 1796227260,
    jti: 'jti-alias-001',
    typ: 'mysuka_sso',
    service_id: 'siska',
    sid: 'sid-alias-001',
    ...overrides,
    profile: {
      nim_nip: '22106050123',
      email: 'rina@student.uin-suka.ac.id',
      name: 'Rina Asli',
      role: 'MAHASISWA',
      faculty: 'Sains dan Teknologi',
      department: 'Informatika',
      status: 'active',
      photo_url: null,
      ...profileOverrides,
    },
  };
}

function makeCookiePatchRequest(path, rawCookie, body) {
  return new NextRequest(`https://mysuka.web.id/siska${path}`, {
    method: 'PATCH',
    headers: {
      Cookie: `siska_session=${encodeURIComponent(rawCookie)}`,
      Origin: 'https://mysuka.web.id',
      'X-Requested-With': 'XMLHttpRequest',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
}

function makeCookieGetRequest(path, rawCookie) {
  return new NextRequest(`https://mysuka.web.id/siska${path}`, {
    method: 'GET',
    headers: {
      Cookie: `siska_session=${encodeURIComponent(rawCookie)}`,
    },
  });
}

test('JIT provisioning menyetel onboarding alias pending, PATCH /profile/alias bekerja, & login ulang menjaga alias', async () => {
  resetMockFirebaseAdmin();

  // 1. JIT user baru menyetel aliasOnboardingStatus=pending & chatAlias=null
  const provisioned = await resolveOrProvisionMysukaUser(
    makeVerifiedHandoffJwt(),
    'req_alias_jit_1',
  );
  assert.equal(provisioned.provisioned, true);
  assert.equal(provisioned.profile.chatAlias, null);
  assert.equal(provisioned.profile.aliasOnboardingStatus, 'pending');

  const userDocBefore = getMockDoc(`users/${provisioned.uid}`);
  assert.equal(userDocBefore.chatAlias, null);
  assert.equal(userDocBefore.aliasOnboardingStatus, 'pending');

  const session = await createSiskaSession({
    uid: provisioned.uid,
    role: provisioned.role,
    authSource: 'mysuka',
    mysukaUserId: provisioned.mysukaUserId,
    mysukaSid: 'sid-alias-001',
  });

  // 2. PATCH /api/v1/profile/alias (action: set) berhasil untuk akun mysuka
  const setRes = await profileAliasPatch(
    makeCookiePatchRequest('/api/v1/profile/alias', session.rawToken, {
      action: 'set',
      chatAlias: '  Melati Senja  ',
    }),
    { params: Promise.resolve({}) },
  );
  assert.equal(setRes.status, 200);
  const setJson = await setRes.json();
  assert.equal(setJson.displayName, 'Rina Asli');
  assert.equal(setJson.chatAlias, 'Melati Senja');
  assert.equal(setJson.aliasOnboardingStatus, 'completed');

  const auditsAfterSet = listMockCollectionDocs('auditEvents').map((d) => d.data);
  assert.ok(
    auditsAfterSet.some(
      (a) => a.action === 'user.alias_updated' && a.targetId === provisioned.uid,
    ),
  );

  // 3. Login SSO ulang tidak menimpa chatAlias maupun aliasOnboardingStatus
  const relogin = await resolveOrProvisionMysukaUser(
    makeVerifiedHandoffJwt({
      jti: 'jti-alias-002',
      profile: { name: 'Rina Asli Diperbarui' },
    }),
    'req_alias_relogin_1',
  );
  assert.equal(relogin.provisioned, false);
  assert.equal(relogin.profile.displayName, 'Rina Asli Diperbarui');
  assert.equal(relogin.profile.chatAlias, 'Melati Senja');
  assert.equal(relogin.profile.aliasOnboardingStatus, 'completed');

  // 4. GET /api/v1/auth/session & GET /api/v1/profile mengembalikan chatAlias & aliasOnboardingStatus
  const sessionRes = await authSessionGet(
    makeCookieGetRequest('/api/v1/auth/session', session.rawToken),
  );
  assert.equal(sessionRes.status, 200);
  const sessionJson = await sessionRes.json();
  assert.equal(sessionJson.profile.chatAlias, 'Melati Senja');
  assert.equal(sessionJson.profile.aliasOnboardingStatus, 'completed');

  const profileRes = await profileGet(
    makeCookieGetRequest('/api/v1/profile', session.rawToken),
    { params: Promise.resolve({}) },
  );
  assert.equal(profileRes.status, 200);
  const profileJson = await profileRes.json();
  assert.equal(profileJson.chatAlias, 'Melati Senja');
  assert.equal(profileJson.aliasOnboardingStatus, 'completed');

  // 5. Regresi: PATCH /api/v1/profile tetap menolak 403 untuk akun mysuka
  const legacyProfilePatchRes = await profilePatch(
    makeCookiePatchRequest('/api/v1/profile', session.rawToken, {
      displayName: 'Coba Ubah Nama Asli',
    }),
    { params: Promise.resolve({}) },
  );
  assert.equal(legacyProfilePatchRes.status, 403);
});

test('PATCH /api/v1/profile/alias mendukung skip, menjaga alias yang sudah ada, & memvalidasi input', async () => {
  resetMockFirebaseAdmin();

  const provisioned = await resolveOrProvisionMysukaUser(
    makeVerifiedHandoffJwt({
      sub: 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff',
      jti: 'jti-alias-skip-1',
      profile: {
        email: 'dani@student.uin-suka.ac.id',
        name: 'Dani Asli',
      },
    }),
    'req_alias_jit_2',
  );

  const session = await createSiskaSession({
    uid: provisioned.uid,
    role: provisioned.role,
    authSource: 'mysuka',
    mysukaUserId: provisioned.mysukaUserId,
    mysukaSid: 'sid-alias-002',
  });

  // Skip saat belum ada alias -> aliasOnboardingStatus='skipped' & chatAlias tetap null
  const skipRes = await profileAliasPatch(
    makeCookiePatchRequest('/api/v1/profile/alias', session.rawToken, {
      action: 'skip',
    }),
    { params: Promise.resolve({}) },
  );
  assert.equal(skipRes.status, 200);
  const skipJson = await skipRes.json();
  assert.equal(skipJson.chatAlias, null);
  assert.equal(skipJson.aliasOnboardingStatus, 'skipped');

  const audits = listMockCollectionDocs('auditEvents').map((d) => d.data);
  assert.ok(
    audits.some(
      (a) =>
        a.action === 'user.alias_onboarding_skipped' &&
        a.targetId === provisioned.uid,
    ),
  );

  // Validasi input salah ditolak 400
  const invalidCases = [
    { action: 'set', chatAlias: 'A' },
    { action: 'set', chatAlias: 'x'.repeat(51) },
    { action: 'set', chatAlias: 'Nama\nBaris' },
    { action: 'unknown' },
    { action: 'skip', chatAlias: 'Isi' },
    { action: 'set', chatAlias: 'Budi', extra: 'forbidden' },
  ];
  for (const invalidBody of invalidCases) {
    const res = await profileAliasPatch(
      makeCookiePatchRequest('/api/v1/profile/alias', session.rawToken, invalidBody),
      { params: Promise.resolve({}) },
    );
    assert.equal(res.status, 400);
  }

  // Setelah alias dibuat, pemanggilan skip tidak menghapus alias atau menurunkan status completed
  const setAfterSkip = await profileAliasPatch(
    makeCookiePatchRequest('/api/v1/profile/alias', session.rawToken, {
      action: 'set',
      chatAlias: 'Bintang',
    }),
    { params: Promise.resolve({}) },
  );
  assert.equal(setAfterSkip.status, 200);

  const skipAfterSet = await profileAliasPatch(
    makeCookiePatchRequest('/api/v1/profile/alias', session.rawToken, {
      action: 'skip',
    }),
    { params: Promise.resolve({}) },
  );
  assert.equal(skipAfterSet.status, 200);
  const skipAfterSetJson = await skipAfterSet.json();
  assert.equal(skipAfterSetJson.chatAlias, 'Bintang');
  assert.equal(skipAfterSetJson.aliasOnboardingStatus, 'completed');
});

test('Frontend wiring: modal fokus Varian B, reminder dismissible per sesi login, kartu profil, & chat admin memakai chatAlias', () => {
  const modalSrc = readFileSync(
    new URL('../../components/alias-onboarding.tsx', import.meta.url),
    'utf8',
  );
  assert.match(modalSrc, /aliasOnboardingStatus === "pending"/);
  assert.match(modalSrc, /aria-modal="true"/);
  assert.match(modalSrc, /event\.key === "Escape"/);
  assert.match(modalSrc, /saveMyChatAlias/);
  assert.match(modalSrc, /skipChatAliasOnboarding/);
  assert.match(modalSrc, /aliasOnboardingStatus === "skipped"/);
  assert.match(modalSrc, /siska-alias-reminder-dismissed:/);
  assert.match(modalSrc, /Tutup pengingat nama samaran/);

  const shellSrc = readFileSync(
    new URL('../../components/shell.tsx', import.meta.url),
    'utf8',
  );
  assert.match(shellSrc, /<AliasOnboardingModal/);
  assert.match(shellSrc, /<AliasStatusNotice/);

  const livePagesSrc = readFileSync(
    new URL('../../components/live-pages.tsx', import.meta.url),
    'utf8',
  );
  const convServiceSrc = readFileSync(
    new URL('../../server/services/conversation.service.ts', import.meta.url),
    'utf8',
  );
  assert.match(convServiceSrc, /chatAlias \|\| displayName \|\| 'Pengguna SISKA'/);
  assert.match(livePagesSrc, /item\.reporterDisplayName/);
  assert.match(livePagesSrc, /Nama samaran chat/);
  assert.match(livePagesSrc, /saveMyChatAlias/);
  assert.match(livePagesSrc, /applyUpdatedUserProfile/);
});
