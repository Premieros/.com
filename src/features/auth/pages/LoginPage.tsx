import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Loader2 } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useLanguage } from '@/context/LanguageContext';
import { Button } from '@/components/Button';
import { Input } from '@/components/Input';
import { Logo } from '@/components/Logo';
import { useToast } from '@/components/Toast';
import { DesignSurface } from '@/components/design/DesignSurface';
import { APP_ROUTES } from '@/core/navigation/routes';
import { AntigravityLoginHero } from '@/features/auth/components/AntigravityLoginHero';

export function LoginPage() {
  const { signIn, signInWithUsername } = useAuth();
  const { t, lang, setLang } = useLanguage();
  const { show } = useToast();
  const [mode, setMode] = useState<'pin' | 'password'>('pin');
  const [username, setUsername] = useState('');
  const [pin, setPin] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const submitting = useRef(false);
  const isAr = lang === 'ar';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting.current) return;
    if (mode === 'pin' && !/^\d{4}$/.test(pin)) { show(t('pinInvalid'), 'error'); return; }
    submitting.current = true;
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
    } catch {
      show(isAr ? 'تعذر الاتصال لتسجيل الدخول. تحقق من الشبكة وحاول مرة أخرى.' : 'Could not connect to sign in. Check the network and try again.', 'error');
    } finally { submitting.current = false; setLoading(false); }
  };

  const focusClass = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2747c4]';
  const inputClass = '!border-[#c7cec5] !bg-white !text-[#18201b] !rounded-lg !min-h-12 placeholder:!text-[#657169]';

  return (
    <DesignSurface testId="login-surface" className="min-h-screen supports-[height:100dvh]:min-h-[100dvh] !space-y-0">
      <div className="premier-company-login" dir={isAr ? 'rtl' : 'ltr'} lang={lang}>
        <header className="premier-company-header">
            <div className="premier-company-brand"><Link to="/" aria-label={isAr ? 'صفحة بريمير الرئيسية' : 'Premier home'}><Logo variant="horizontal" size={44} tone="navy" showTagline={false} /></Link>
              <span>{isAr ? 'حلول تقنية للأعمال' : 'Business technology solutions'}</span>
            </div>
            <button data-testid="login-language-toggle" type="button" onClick={() => setLang(isAr ? 'en' : 'ar')}
              className={`premier-company-language ${focusClass}`}>
              {isAr ? 'English' : 'العربية'}
            </button>
        </header>
        <div className="premier-company-workspace">
          <main className="premier-company-auth">
          <section aria-labelledby="premier-login-title" className="premier-company-form">
            <p className="premier-company-kicker">{isAr ? 'منصة إدارة الأعمال' : 'Business management platform'}</p>
            <h1 id="premier-login-title">
              {isAr ? 'تسجيل الدخول إلى Premier' : 'Sign in to Premier'}
            </h1>
            <p className="premier-company-description">{isAr ? 'ادخل إلى مساحة عمل مؤسستك بالطريقة المناسبة لك.' : 'Access your business workspace using your preferred sign-in method.'}</p>
            <div data-testid="login-mode-toggle" className="premier-company-login-modes">
              <button type="button" aria-pressed={mode === 'pin'} onClick={() => setMode('pin')}
                className={`premier-company-mode ${focusClass}`}>
                {t('loginWithPin')}
              </button>
              <button type="button" aria-pressed={mode === 'password'} onClick={() => setMode('password')}
                className={`premier-company-mode ${focusClass}`}>
                {t('loginWithEmail')}
              </button>
            </div>
            <form data-testid="login-form" onSubmit={handleSubmit} className="space-y-3">
              {mode === 'pin' ? (
                <>
                  <div className="[&_label]:!text-[#36403a]"><Input id="login-username" className={inputClass} label={t('username')}
                    value={username} onChange={(e) => setUsername(e.target.value)} required autoComplete="username" /></div>
                  <div className="[&_label]:!text-[#36403a]"><Input id="login-pin" className={inputClass} label={t('pin')} type="password"
                    value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                    required inputMode="numeric" dir="ltr" maxLength={4} placeholder="••••" /></div>
                </>
              ) : (
                <>
                  <div className="[&_label]:!text-[#36403a]"><Input id="login-email" className={inputClass} label={t('email')}
                    type="email" dir="ltr" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" /></div>
                  <div className="[&_label]:!text-[#36403a]"><Input id="login-password" className={inputClass} label={t('password')}
                    type="password" value={password} onChange={(e) => setPassword(e.target.value)}
                    required minLength={6} autoComplete="current-password" /></div>
                </>
              )}
              <Button data-testid="login-submit" type="submit" size="lg"
                className="premier-company-submit !mt-4 !min-h-12 w-full !rounded-lg !bg-[#2747c4] hover:!bg-[#203ba6] !text-base !font-semibold !text-white"
                disabled={loading} aria-busy={loading}>
                {loading ? <Loader2 aria-label={isAr ? 'جارٍ تسجيل الدخول' : 'Signing in'} className="h-5 w-5 animate-spin" /> :
                  <span className="inline-flex items-center gap-2">{t('signIn')}
                    {isAr ? <ArrowLeft className="h-5 w-5" /> : <ArrowRight className="h-5 w-5" />}
                  </span>}
              </Button>
            </form>
            <Link data-testid="login-register-link" to={APP_ROUTES.register}
              className="premier-company-register">
              {isAr ? 'أنشئ مؤسستك الآن — 14 يومًا مجانًا' : 'Create your business — 14 days free'}
              {isAr ? <ArrowLeft aria-hidden="true" className="h-4 w-4" /> : <ArrowRight aria-hidden="true" className="h-4 w-4" />}
            </Link>
          </section>
          </main>
          <AntigravityLoginHero isAr={isAr} />
        </div>
      </div>
    </DesignSurface>
  );
}
