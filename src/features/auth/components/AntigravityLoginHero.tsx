import { useState } from 'react';
import { Bot, Calculator, Globe, Play, Store, X } from 'lucide-react';
import './premier-login-motion.css';

const solutions = [
  { Icon: Calculator, ar: 'إدارة الأعمال والمالية', en: 'Business & finance', detailAr: 'أنظمة ERP، حسابات، مخزون وتقارير', detailEn: 'ERP, accounting, inventory and reporting' },
  { Icon: Store, ar: 'المبيعات وإدارة المطاعم', en: 'Retail & restaurants', detailAr: 'نقاط البيع، الطلبات وإدارة الفروع', detailEn: 'Point of sale, orders and branch operations' },
  { Icon: Globe, ar: 'التطبيقات والمتاجر الإلكترونية', en: 'Apps & storefronts', detailAr: 'تطوير البرمجيات وتجارب العملاء الرقمية', detailEn: 'Software development and digital customer experiences' },
  { Icon: Bot, ar: 'الذكاء الاصطناعي والأتمتة', en: 'AI & automation', detailAr: 'حلول ذكية لربط الأعمال وتبسيط العمل', detailEn: 'Intelligent solutions for connected workflows' },
];

export function AntigravityLoginHero({ isAr }: { isAr: boolean }) {
  const [showVideo, setShowVideo] = useState(false);
  const [videoError, setVideoError] = useState(false);
  const playLabel = isAr ? 'شاهد جولة في بريمير' : 'Watch the Premier tour';

  return (
    <section className="premier-login-showcase" aria-labelledby="premier-showcase-title" data-testid="login-company-showcase">
      <div className="premier-login-showcase-inner">
        <p className="premier-login-eyebrow">{isAr ? 'شركة لتطوير البرمجيات والحلول الرقمية' : 'Software development & digital solutions'}</p>
        <h2 id="premier-showcase-title">{isAr ? 'تقنية تُطوّر أعمالك' : 'Technology that moves your business forward'}</h2>
        <p className="premier-login-intro">
          {isAr ? 'نطوّر أنظمة وتطبيقات إلكترونية وحلولًا ذكية تساعد الشركات على إدارة عملياتها وتقديم خدماتها الرقمية.' : 'We develop business software, digital applications and intelligent solutions for how companies operate and serve their customers.'}
        </p>
        <ul className="premier-login-solutions" aria-label={isAr ? 'مجالات حلول بريمير' : 'Premier solution areas'}>
          {solutions.map(({ Icon, ar, en, detailAr, detailEn }) => (
            <li className="premier-login-solution" key={en}>
              <span className="premier-login-solution-icon"><Icon size={21} strokeWidth={1.7} aria-hidden="true" /></span>
              <div><h3>{isAr ? ar : en}</h3><p>{isAr ? detailAr : detailEn}</p></div>
            </li>
          ))}
        </ul>
        <div className="premier-login-preview" data-testid="login-video-frame">
          {showVideo && (
            <video className="premier-login-video" controls autoPlay muted playsInline
                aria-label={playLabel} onError={() => { setShowVideo(false); setVideoError(true); }}
                src={`${import.meta.env.BASE_URL}auth/premier-login-motion.mp4`} />
          )}
          <div className="premier-login-tour-row">
            <div><strong>{isAr ? 'منصة Premier OS' : 'Premier OS platform'}</strong><p>{isAr ? 'تعرّف على تجربة إدارة الأعمال.' : 'Explore the business management experience.'}</p></div>
            <button type="button" className="premier-login-tour" aria-expanded={showVideo}
              onClick={() => { setVideoError(false); setShowVideo(open => !open); }}>
              {showVideo ? <><X size={18} aria-hidden="true" /> {isAr ? 'إغلاق الجولة' : 'Close tour'}</>
                : <><Play size={18} aria-hidden="true" /> {playLabel}</>}
            </button>
          </div>
          {videoError && <p className="premier-login-video-error" role="status">
            {isAr ? 'تعذّر تحميل الجولة. يمكنك تسجيل الدخول بشكل طبيعي.' : 'The tour could not load. You can still sign in.'}
          </p>}
        </div>
      </div>
    </section>
  );
}
