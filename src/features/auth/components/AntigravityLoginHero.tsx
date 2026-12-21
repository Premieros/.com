import { useState } from 'react';
import { BarChart3, ClipboardList, Play, X } from 'lucide-react';
import './premier-login-motion.css';

export function AntigravityLoginHero({ isAr, previewOnly = false }: { isAr: boolean; previewOnly?: boolean }) {
  const [showVideo, setShowVideo] = useState(false);
  const [videoError, setVideoError] = useState(false);
  const playLabel = isAr ? 'شاهد جولة في بريمير' : 'Watch the Premier tour';

  return (
    <section className="premier-login-showcase" aria-labelledby="premier-showcase-title">
      <div className="premier-login-showcase-inner">
        <p className="premier-login-eyebrow">Premier OS</p>
        <h2 id="premier-showcase-title">{isAr ? 'شغلك كله في مكان واحد' : 'Your operations, in one place'}</h2>
        <p className="premier-login-intro">
          {isAr ? 'تابع المبيعات والمخزون وأداء فروعك من مساحة عمل واحدة.' : 'Manage sales, stock and branch performance from one workspace.'}
        </p>
        <div className="premier-login-preview" data-testid="login-video-frame">
          {showVideo ? (
            <video className="premier-login-video" controls autoPlay muted playsInline
                aria-label={playLabel} onError={() => { setShowVideo(false); setVideoError(true); }}
                src={`${import.meta.env.BASE_URL}auth/premier-login-motion.mp4`} />
          ) : (
            <>
              <div className="premier-login-preview-heading">
                <BarChart3 size={19} aria-hidden="true" />
                <span>{isAr ? 'ملخص التشغيل' : 'Operations overview'}</span>
                <small>{isAr ? 'مثال توضيحي' : 'Illustrative data'}</small>
              </div>
              <div className="premier-login-stats">
                <div><span>{isAr ? 'طلبات اليوم' : 'Orders today'}</span><strong>128</strong></div>
                <div><span>{isAr ? 'الفروع' : 'Branches'}</span><strong>4</strong></div>
              </div>
              <div className="premier-login-register">
                <ClipboardList size={18} aria-hidden="true" />
                <span>{isAr ? 'المبيعات والمخزون والتقارير' : 'Sales, stock and reports'}</span>
              </div>
            </>
          )}
          {!previewOnly && <button type="button" className="premier-login-tour" aria-expanded={showVideo}
            onClick={() => { setVideoError(false); setShowVideo(open => !open); }}>
            {showVideo ? <><X size={16} aria-hidden="true" /> {isAr ? 'إغلاق الجولة' : 'Close tour'}</>
              : <><Play size={16} aria-hidden="true" /> {playLabel}</>}
          </button>}
          {videoError && <p className="premier-login-video-error" role="status">
            {isAr ? 'تعذّر تحميل الجولة. تقدر تسجّل الدخول بشكل طبيعي.' : 'The tour could not load. You can still sign in.'}
          </p>}
        </div>
      </div>
    </section>
  );
}
