'use client';

/**
 * SISKA — Modular Authentication Views (`LoginPage`, `RegisterPage`, `ForgotPage`)
 * Sumber otoritas:
 * - docs/01-SRS.md FR-001
 * - docs/07-FRONTEND-ARCHITECTURE.md §5
 * - docs/09-TEST-PLAN.md AUTH-01, AUTH-02
 */

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import {
  browserLocalPersistence,
  browserSessionPersistence,
  createUserWithEmailAndPassword,
  sendPasswordResetEmail,
  signOut,
  setPersistence,
  signInWithEmailAndPassword,
  updateProfile,
} from 'firebase/auth';
import {
  ArrowLeft,
  KeyRound,
  LogIn,
  Mail,
  MailCheck,
  ShieldCheck,
  User,
} from 'lucide-react';
import { Logo } from '@/components/logo';
import { QuickExit } from '@/components/quick-exit';
import { Note, PasswordField, TextField } from '@/components/ui';
import { withBasePath } from '@/lib/base-path';
import { auth } from '@/lib/firebase';
import {
  SiskaApiClientError,
  createLocalAuthSession,
  provisionInitialReporterProfile,
} from '@/lib/api-client';
import { applyServerSessionInfo } from '@/lib/use-current-user';

const GENERIC_LOGIN_ERROR =
  'Email atau password belum sesuai. Silakan periksa kembali.';

const SSO_ERROR_MESSAGES: Record<string, string> = {
  session_revoked:
    'Sesi My-SUKA Anda telah berakhir atau dicabut dari portal pusat. Silakan masuk kembali.',
  session_idle_expired:
    'Sesi Anda berakhir karena tidak ada aktivitas. Silakan masuk kembali melalui My-SUKA.',
  session_absolute_expired:
    'Batas waktu maksimum sesi telah berakhir. Silakan masuk kembali melalui My-SUKA.',
  session_expired:
    'Sesi Anda telah berakhir. Silakan masuk kembali melalui My-SUKA.',
  account_reconciliation_required:
    'Email akun ini sudah terdaftar secara lokal di SISKA dan memerlukan penautan manual oleh administrator.',
  access_denied: 'Akses ditolak atau dibatalkan melalui portal My-SUKA.',
  sso_invalid_state:
    'Permintaan autentikasi SSO tidak valid atau kedaluwarsa. Silakan coba masuk kembali.',
  sso_unauthorized:
    'Kredensial SSO tidak valid. Silakan ulangi login melalui My-SUKA.',
  central_check_unavailable:
    'Status sesi pusat My-SUKA belum dapat diverifikasi sementara waktu. Silakan coba masuk kembali.',
  sso_invalid_request:
    'Permintaan autentikasi SSO tidak lengkap atau tidak valid. Silakan coba masuk kembali.',
  sso_failed:
    'Proses autentikasi My-SUKA belum dapat diselesaikan. Silakan coba kembali.',
  rate_limited:
    'Terlalu banyak percobaan login. Silakan tunggu beberapa saat lalu coba lagi.',
};

function resolveSsoNoticeText(ssoError: string | null, ssoNotice: string | null): {
  errorText: string;
  infoText: string;
} {
  let errorText = '';
  if (ssoError) {
    errorText =
      SSO_ERROR_MESSAGES[ssoError] ??
      'Autentikasi SSO My-SUKA belum berhasil. Silakan coba kembali.';
  }

  let infoText = '';
  if (ssoNotice === 'registration_disabled') {
    infoText =
      'Pendaftaran akun mandiri dinonaktifkan. Silakan masuk menggunakan akun institusi My-SUKA.';
  }

  return { errorText, infoText };
}

const AUTH_HIGHLIGHTS = [
  'Didengar tanpa dihakimi',
  'Kamu memilih informasi yang dibagikan',
  'Akses ke petugas dan informasi awal',
] as const;

function AuthLayout({
  crumb,
  children,
}: {
  crumb: string;
  children: React.ReactNode;
}) {
  return (
    <div className="auth">
      <aside className="auth-aside">
        <Logo size={40} tone="white" />
        <div>
          <h1>Langkah kecilmu, berarti.</h1>
          <p className="lead">
            Ruang untuk menyampaikan laporan dan mencari informasi dukungan,
            sesuai kenyamananmu.
          </p>
          <ul className="auth-points">
            {AUTH_HIGHLIGHTS.map((point) => (
              <li key={point}>{point}</li>
            ))}
          </ul>
        </div>
        <p className="auth-aside-foot">
          SISKA bukan layanan darurat. Jika kamu dalam bahaya sekarang,
          hubungi layanan darurat setempat.
        </p>
      </aside>
      <main id="isi" className="auth-main">
        <div className="auth-top">
          <Link href="/" className="back">
            <ArrowLeft size={16} aria-hidden /> Kembali ke beranda
          </Link>
          <div className="auth-top-right">
            <span className="where">{crumb}</span>
            <QuickExit />
          </div>
        </div>
        <div className="auth-center">{children}</div>
        <p className="auth-foot">
          Jangan bagikan kata sandi atau informasi sensitif yang tidak
          diperlukan.
        </p>
      </main>
    </div>
  );
}

/* ------------------------------ Login ------------------------------ */

export function LoginPage({
  allowLocalReporterRegistration = false,
  allowLocalReporterLogin = false,
}: {
  allowLocalReporterRegistration?: boolean;
  allowLocalReporterLogin?: boolean;
} = {}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const requiresLogin = searchParams.get('status') === 'login-required';
  const { errorText: ssoErrorBanner, infoText: ssoInfoBanner } =
    resolveSsoNoticeText(
      searchParams.get('sso_error'),
      searchParams.get('sso_notice'),
    );
  const returnTo = searchParams.get('return_to');
  const ssoLaunchHref = returnTo
    ? withBasePath(`/api/v1/auth/sso/launch?return_to=${encodeURIComponent(returnTo)}`)
    : withBasePath('/api/v1/auth/sso/launch');

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setBusy(true);

    try {
      const normalizedEmail = email.trim();
      if (!auth) {
        setError('Firebase belum dikonfigurasi. Isi variabel NEXT_PUBLIC_FIREBASE_* sebelum login.');
        return;
      }

      await setPersistence(
        auth,
        remember ? browserLocalPersistence : browserSessionPersistence,
      );
      await signInWithEmailAndPassword(auth, normalizedEmail, password);

      const sessionInfo = await createLocalAuthSession();
      applyServerSessionInfo(sessionInfo);

      const resolvedRole = sessionInfo.profile?.role;
      if (resolvedRole !== 'admin' && resolvedRole !== 'reporter') {
        await signOut(auth);
        setError('Akun belum memiliki profil atau peran SISKA yang valid. Hubungi administrator.');
        return;
      }
      router.push(resolvedRole === 'admin' ? '/admin' : '/dashboard');
    } catch (err) {
      if (err instanceof SiskaApiClientError) {
        await auth?.signOut().catch(() => undefined);
        if (err.status === 401 || err.status === 403 || err.status === 429) {
          setError(err.message);
          return;
        }
      }
      const code = (err as { code?: string })?.code ?? '';
      setError(
        code.includes('network')
          ? 'Koneksi bermasalah. Periksa jaringanmu lalu coba lagi.'
          : code.includes('too-many')
            ? 'Terlalu banyak percobaan. Coba lagi beberapa saat lagi.'
            : GENERIC_LOGIN_ERROR,
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout crumb="Masuk">
      <div className="auth-form">
        {requiresLogin && (
          <p className="alert" role="alert">
            Status: Anda harus login untuk membuat laporan.
          </p>
        )}
        {ssoErrorBanner && (
          <p className="alert" role="alert">
            {ssoErrorBanner}
          </p>
        )}
        {ssoInfoBanner && (
          <p className="auth-feedback" role="status">
            {ssoInfoBanner}
          </p>
        )}
        <h2>Selamat datang kembali</h2>
        <p className="sub">Masuk melalui portal institusi My-SUKA untuk mengakses layanan SISKA.</p>
        <a href={ssoLaunchHref} className="btn btn-primary sso-cta-btn">
          <LogIn size={18} aria-hidden /> Masuk dengan My-SUKA
        </a>

        <div className="sso-divider">
          <span>
            {allowLocalReporterLogin
              ? 'Atau login lokal (pengembangan / petugas)'
              : 'Login lokal khusus petugas / admin operasional'}
          </span>
        </div>

        <form onSubmit={handleSubmit} noValidate={false}>
          <TextField
            label="Email"
            icon={Mail}
            type="email"
            required
            autoComplete="email"
            placeholder="petugas@siska.test"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
          <PasswordField
            label="Password"
            required
            autoComplete="current-password"
            placeholder="Masukkan password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            error={error}
          />
          <div className="auth-row">
            <label className="check">
              <input
                type="checkbox"
                checked={remember}
                onChange={(event) => setRemember(event.target.checked)}
              />{' '}
              Ingat saya di perangkat ini
            </label>
            <Link href="/login/forget" className="link-teal">
              Lupa password?
            </Link>
          </div>
          <button
            type="submit"
            className="btn btn-outline"
            disabled={busy}
            style={{ width: '100%' }}
          >
            {busy ? 'Memproses…' : 'Masuk lokal'}
          </button>
          {allowLocalReporterRegistration && (
            <p className="auth-alt">
              Belum punya akun? <Link href="/register">Daftar</Link>
            </p>
          )}
        </form>
      </div>
    </AuthLayout>
  );
}

/* ----------------------------- Register ---------------------------- */

interface RegisterFormState {
  username: string;
  email: string;
  password: string;
  confirm: string;
}

export function RegisterPage({
  allowLocalReporterRegistration = false,
}: {
  allowLocalReporterRegistration?: boolean;
} = {}) {
  const router = useRouter();
  const [form, setForm] = useState<RegisterFormState>({
    username: '',
    email: '',
    password: '',
    confirm: '',
  });
  const [agree, setAgree] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  if (!allowLocalReporterRegistration) {
    return (
      <AuthLayout crumb="Daftar">
        <div className="auth-form">
          <h2>Pendaftaran melalui My-SUKA</h2>
          <p className="sub">
            Pendaftaran akun pelapor mandiri di SISKA dinonaktifkan. Gunakan akun
            institusi melalui portal My-SUKA untuk masuk ke layanan SISKA.
          </p>
          <a
            href={withBasePath('/api/v1/auth/sso/launch')}
            className="btn btn-primary sso-cta-btn"
          >
            <LogIn size={18} aria-hidden /> Masuk dengan My-SUKA
          </a>
          <p className="auth-alt">
            Sudah memiliki akses lokal? <Link href="/login">Masuk di sini</Link>
          </p>
        </div>
      </AuthLayout>
    );
  }

  const handleFieldChange =
    (field: keyof RegisterFormState) =>
    (event: React.ChangeEvent<HTMLInputElement>) => {
      setForm((prev) => ({ ...prev, [field]: event.target.value }));
    };

  function validateForm(): Record<string, string> {
    const validationErrors: Record<string, string> = {};
    if (form.username.trim().length < 3) {
      validationErrors.username = 'Username minimal 3 karakter.';
    }
    if (form.password.length < 6) {
      validationErrors.password = 'Password minimal 6 karakter.';
    }
    if (form.confirm !== form.password) {
      validationErrors.confirm = 'Konfirmasi password belum sama.';
    }
    if (!agree) {
      validationErrors.agree =
        'Centang persetujuan Syarat dan Ketentuan terlebih dahulu.';
    }
    return validationErrors;
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const validationErrors = validateForm();
    setErrors(validationErrors);
    if (Object.keys(validationErrors).length > 0) {
      return;
    }

    setBusy(true);
    try {
      if (!auth) {
        setErrors({ form: 'Firebase belum dikonfigurasi. Isi variabel NEXT_PUBLIC_FIREBASE_* sebelum mendaftar.' });
        return;
      }

      const trimmedUsername = form.username.trim();
      const normalizedEmail = form.email.trim().toLowerCase();
      // Jika provisioning profil gagal setelah akun Auth dibuat, izinkan retry
      // tanpa mencoba membuat akun Firebase kedua dengan email yang sama.
      const existingUser = auth.currentUser?.email?.toLowerCase() === normalizedEmail
        ? auth.currentUser
        : null;
      const credential = existingUser
        ? { user: existingUser }
        : await createUserWithEmailAndPassword(auth, normalizedEmail, form.password);
      await updateProfile(credential.user, { displayName: trimmedUsername });

      // Provisioning profil reporter dilakukan backend; kegagalan tidak disembunyikan.
      await provisionInitialReporterProfile(trimmedUsername);
      const sessionInfo = await createLocalAuthSession();
      applyServerSessionInfo(sessionInfo);
      router.push('/dashboard');
    } catch (err) {
      if (err instanceof SiskaApiClientError && err.status === 403) {
        await auth?.signOut().catch(() => undefined);
        setErrors({ form: err.message });
        return;
      }
      const code = (err as { code?: string })?.code ?? '';
      setErrors({
        form: code.includes('email-already')
          ? 'Email ini sudah terdaftar. Coba login.'
          : code.includes('weak')
            ? 'Password terlalu lemah. Gunakan kombinasi yang lebih panjang.'
            : 'Pendaftaran belum berhasil. Coba kembali.',
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout crumb="Daftar">
      <form className="auth-form" onSubmit={handleSubmit}>
        <h2>Buat akun SISKA</h2>
        <p className="sub">Gunakan username yang nyaman untukmu.</p>
        <TextField
          label="Username"
          icon={User}
          required
          autoComplete="username"
          placeholder="Masukkan username"
          value={form.username}
          onChange={handleFieldChange('username')}
          error={errors.username}
        />
        <TextField
          label="Email"
          icon={Mail}
          type="email"
          required
          autoComplete="email"
          placeholder="nama@contoh.test"
          value={form.email}
          onChange={handleFieldChange('email')}
        />
        <PasswordField
          label="Password"
          required
          autoComplete="new-password"
          placeholder="Buat password"
          value={form.password}
          onChange={handleFieldChange('password')}
          error={errors.password}
          help="Gunakan password unik. Jangan gunakan data pribadi."
        />
        <PasswordField
          label="Konfirmasi Password"
          required
          autoComplete="new-password"
          placeholder="Ulangi password"
          value={form.confirm}
          onChange={handleFieldChange('confirm')}
          error={errors.confirm}
        />
        <div style={{ margin: '24px 0' }}>
          <label className="check">
            <input
              type="checkbox"
              checked={agree}
              onChange={(event) => setAgree(event.target.checked)}
            />
            <span>
              Saya telah membaca{' '}
              <Link href="/register/terms" className="link-teal">
                Syarat dan Ketentuan
              </Link>.
            </span>
          </label>
          {errors.agree && (
            <p className="error-text" role="alert">
              {errors.agree}
            </p>
          )}
        </div>
        {errors.form && (
          <p
            className="error-text"
            role="alert"
            style={{ margin: '12px 0 0' }}
          >
            {errors.form}
          </p>
        )}
        <button
          className="btn btn-primary"
          disabled={busy}
          
        >
          {busy ? 'Memproses…' : 'Daftar'}
        </button>
        <p className="auth-alt">
          Sudah punya akun? <Link href="/login">Masuk</Link>
        </p>
      </form>
    </AuthLayout>
  );
}

/* ------------------------- Lupa password ------------------------- */

export function ForgotPage() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      if (!auth) {
        setError('Firebase belum dikonfigurasi. Pemulihan password belum dapat dijalankan.');
        return;
      }
      await sendPasswordResetEmail(auth, email.trim());
      setSent(true);
    } catch (err) {
      const code = (err as { code?: string })?.code ?? '';
      if (code.includes('user-not-found')) {
        setSent(true);
      } else {
        setError('Permintaan belum berhasil. Coba kembali.');
      }
    } finally {
      setBusy(false);
    }
  }

  if (sent) {
    return (
      <AuthLayout crumb="Konfirmasi">
        <div className="auth-form">
          <MailCheck className="auth-icon auth-icon-lg" aria-hidden />
          <h2>Periksa kotak masukmu</h2>
          <p className="sub">
            Jika email terdaftar, instruksi reset akan dikirim ke alamat
            tersebut. Ikuti petunjuk pada email untuk mengatur password baru.
          </p>
          <Note title="Belum menemukan email?">
            Periksa folder spam dan pastikan alamat email sudah benar.
          </Note>
          <div className="auth-actions">
            <Link href="/login" className="btn btn-primary">
              Kembali ke halaman masuk
            </Link>
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => setSent(false)}
            >
              Gunakan email lain
            </button>
          </div>
        </div>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout crumb="Lupa password">
      <form className="auth-form" onSubmit={handleSubmit}>
        <KeyRound className="auth-icon" aria-hidden />
        <h2>Lupa password?</h2>
        <p className="sub">
          Masukkan email yang kamu gunakan untuk akun SISKA. Instruksi
          pengaturan ulang akan ditampilkan pada langkah berikutnya.
        </p>
        <TextField
          label="Email"
          icon={Mail}
          type="email"
          required
          autoComplete="email"
          placeholder="nama@contoh.test"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          error={error}
        />
        <Note className="" icon={ShieldCheck}>
          Demi keamanan, kami tidak menampilkan apakah email terdaftar atau tidak.
        </Note>
        <div className="auth-actions">
          <button className="btn btn-primary" disabled={busy}>
            {busy ? 'Memproses…' : 'Kirim instruksi'}
          </button>
          <Link
            href="/login"
            className="link-arrow"
          >
            <ArrowLeft aria-hidden /> Kembali ke halaman masuk
          </Link>
        </div>
      </form>
    </AuthLayout>
  );
}
