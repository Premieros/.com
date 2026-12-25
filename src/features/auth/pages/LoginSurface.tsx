import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Loader2 } from 'lucide-react';
import { useLanguage } from '@/context/LanguageContext';
import { Button } from '@/components/Button';
import { Input } from '@/components/Input';
import { Logo } from '@/components/Logo';
import { useToast } from '@/components/Toast';
import { DesignSurface } from '@/components/design/DesignSurface';
import { APP_ROUTES } from '@/core/navigation/routes';
import { AntigravityLoginHero } from '@/features/auth/components/AntigravityLoginHero';

type SignInResult = Promise<{ error: { code: string; message: string } | null }>;
type LoginSurfaceProps = {
  signIn?: (email: string, password: string) => SignInResult;
  signInWithUsername?: (username: string, pin: string) => SignInResult;
  previewOnly?: boolean;
};

// The same layout is used by the cloud login and by the isolated local preview.
// The preview never mounts AuthProvider, calls an authentication endpoint, or
// accepts credentials. Real local authentication is a distinct acceptance gate.
export function LoginSurface({ signIn, signInWithUsername, previewOnly = false }: LoginSurfaceProps) {
  const { t, lang, setLang } = useLanguage();
  const { show } = useToast();
  const [mode, setMode] = useState<'pin' | 'password'>('pin');
  const [username, setUsername] = useState('');
  const [pin, setPin] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const isAr = lang === 'ar';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (previewOnly || !signIn || !signInWithUsername) return;
    if (mode === 'pin' && !/^\d{4}$/.test(pin)) { show(t('pinInvalid'), 'error'); return; }
    setLoading(true);
    try {
      const result = mode === 'pin' ? await signInWithUsername(username, pin) : await signIn(email, password);
      if (result.error) {
        const code = result.error.code;
        let msg: string;
        if (code === 'invalid_credentials') msg = t('invalidCredentials');
        else if (code === 'email_not_confirmed') msg = t('emailNotConfirmed');
        else if (code === 'user_not_found') msg = mode === 'pin' ? t('usernameNotFound') : t('userNotFound');
        else if (code === 'user_inactive') msg = t('userInactive');
        else if (code === 'user_locked') msg = t('userLocked');
        else if (code === 'over_request_rate_limit') msg = t('rateLimited');
        else if (code === 'email_address_invalid') msg = t('invalidCredentials');
        else msg = t('loginFailed') + ' ' + result.error.message;
        show(msg, 'error');
      }
    } finally { setLoading(false); }
  };

  const focusClass = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#ffa77a]';
  const inputClass = '!border-white/20 !bg-white/10 !text-white !rounded-2xl !min-h-12 placeholder:!text-slate-400';

  return (
    <DesignSurface testId="login-surface" className="min-h-[100dvh] !space-y-0">
      <div className="grid min-h-[100dvh] bg-[#0f1412] text-[#ecf2ee] lg:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]" dir={isAr ? 'rtl' : 'ltr'}>
        <main className="flex min-w-0 flex-col px-4 py-4 sm:px-8 sm:py-6">
          <header className="flex items-center justify-between gap-4">
            <Logo variant="horizontal" size={44} tone="white" showTagline={false} />
            <button data-testid="login-language-toggle" type="button" onClick={() => setLang(isAr ? 'en' : 'ar')}
              className={`min-h-11 rounded-full border border-white/20 px-4 py-2 text-sm font-semibold text-white hover:bg-white/10 ${focusClass}`}>
              {isAr ? 'English' : 'العربية'}
            </button>
          </header>
          <section aria-labelledby="premier-login-title" className="mx-auto my-auto w-full max-w-sm py-7 sm:py-10">
            <h1 id="premier-login-title" className="mb-5 text-2xl font-bold leading-snug sm:text-3xl">
              {isAr ? 'تسجيل الدخول إلى Premier' : 'Sign in to Premier'}
            </h1>
            <div data-testid="login-mode-toggle" className="mb-4 grid grid-cols-2 gap-1 rounded-2xl bg-white/10 p-1">
              <button type="button" aria-pressed={mode === 'pin'} onClick={() => setMode('pin')}
                className={`min-h-11 rounded-xl px-2 py-2.5 text-sm font-semibold ${focusClass} ` + (mode === 'pin' ? 'bg-white text-[#18201b]' : 'text-[#a8b4ad] hover:text-white')}>
                {t('loginWithPin')}
              </button>
              <button type="button" aria-pressed={mode === 'password'} onClick={() => setMode('password')}
                className={`min-h-11 rounded-xl px-2 py-2.5 text-sm font-semibold ${focusClass} ` + (mode === 'password' ? 'bg-white text-[#18201b]' : 'text-[#a8b4ad] hover:text-white')}>
                {t('loginWithEmail')}
              </button>
            </div>
            {previewOnly && (
              <p data-testid="local-preview-notice" role="status" className="mb-4 rounded-xl border border-amber-300/40 bg-amber-300/10 p-3 text-sm text-amber-100">
                {isAr ? 'معاينة محلية تجريبية — تسجيل الدخول والبيع والدفع والطباعة غير مفعّلة. لا تدخل بيانات حقيقية.' : 'Isolated local preview — sign-in, sales, payments and printing are disabled. Do not enter real data.'}
              </p>
            )}
            <form data-testid="login-form" onSubmit={handleSubmit} className="space-y-3">
              <fieldset disabled={previewOnly} className="min-w-0 space-y-3">
              {mode === 'pin' ? (
                <>
                  <div className="[&_label]:!text-slate-200"><Input id="login-username" className={inputClass} label={t('username')}
                    value={username} onChange={(e) => setUsername(e.target.value)} required autoComplete="username" /></div>
                  <div className="[&_label]:!text-slate-200"><Input id="login-pin" className={inputClass} label={t('pin')} type="password"
                    value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                    required inputMode="numeric" dir="ltr" maxLength={4} placeholder="••••" /></div>
                </>
              ) : (
                <>
                  <div className="[&_label]:!text-slate-200"><Input id="login-email" className={inputClass} label={t('email')}
                    type="email" dir="ltr" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" /></div>
                  <div className="[&_label]:!text-slate-200"><Input id="login-password" className={inputClass} label={t('password')}
                    type="password" value={password} onChange={(e) => setPassword(e.target.value)}
                    required minLength={6} autoComplete="current-password" /></div>
                </>
              )}
              <Button data-testid="login-submit" type="submit" size="lg"
                className="!mt-4 !min-h-14 w-full !rounded-full !bg-[#a8481c] hover:!bg-[#b9531f] !text-base !font-bold !text-[#fff7f2]"
                disabled={loading || previewOnly} aria-busy={loading}>
                {loading ? <Loader2 aria-label={isAr ? 'جارٍ تسجيل الدخول' : 'Signing in'} className="h-5 w-5 animate-spin" /> :
                  <span className="inline-flex items-center gap-2">{t('signIn')}
                    {isAr ? <ArrowLeft className="h-5 w-5" /> : <ArrowRight className="h-5 w-5" />}
                  </span>}
              </Button>
              </fieldset>
            </form>
            {!previewOnly && <Link data-testid="login-register-link" to={APP_ROUTES.register}
              className="mt-4 inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-[#ffd4be] underline-offset-4 hover:underline">
              {isAr ? 'أنشئ مؤسستك الآن — 14 يومًا مجانًا' : 'Create your business — 14 days free'}
              {isAr ? <ArrowLeft aria-hidden="true" className="h-4 w-4" /> : <ArrowRight aria-hidden="true" className="h-4 w-4" />}
            </Link>}
          </section>
        </main>
        <div className="hidden min-w-0 lg:block">
          <AntigravityLoginHero isAr={isAr} previewOnly={previewOnly} />
        </div>
      </div>
    </DesignSurface>
  );
}
