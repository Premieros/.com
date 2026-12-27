import { ArrowDown, ArrowLeft, ArrowRight, BarChart3, Boxes, Calculator, ChefHat, Globe2, Network, ReceiptText, ShieldCheck, ShoppingCart, Store } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useEffect, useState } from 'react';
import { Logo } from '@/components/Logo';
import { useLanguage } from '@/context/LanguageContext';
import { APP_ROUTES } from '@/core/navigation/routes';
import { fetchLandingSnapshot, landingImage, landingText, type LandingContent, type LandingLanguage } from './landingContent';
import './company-landing.css';

const features = [
  { image: 'point-of-sale', Icon: ReceiptText },
  { image: 'restaurant-kitchen', Icon: ChefHat },
  { image: 'accounting', Icon: Calculator },
  { image: 'inventory', Icon: Boxes },
  { image: 'reports', Icon: BarChart3 },
  { image: 'branches', Icon: ShieldCheck },
  { image: 'digital-orders', Icon: ShoppingCart },
  { image: 'integrations', Icon: Network },
];
const sectors = [
  { Icon: Store },
  { Icon: ChefHat },
  { Icon: Boxes },
  { Icon: Globe2 },
];
const visuals = [
  { key:'retail' },
  { key:'restaurant' },
  { key:'inventory' },
  { key:'business' },
];

export function CompanyLandingPage({ contentOverride, previewLanguage }: {contentOverride?: LandingContent;previewLanguage?:LandingLanguage} = {}) {
  const { lang: appLang, setLang } = useLanguage();
  const lang = previewLanguage ?? appLang;
  const [loaded, setLoaded] = useState<LandingContent>({});
  useEffect(()=>{
    if (contentOverride !== undefined) return;
    let current=true;
    void fetchLandingSnapshot().then(snapshot=>{if(current)setLoaded(snapshot.content);}).catch(()=>{/* static defaults preserve the public entry point */});
    return ()=>{current=false;};
  },[contentOverride]);
  const content=contentOverride ?? loaded;
  const t=(key:string)=>landingText(content,lang,key);
  const photo=(key:string)=>landingImage(content,key);
  const isAr = lang === 'ar';
  const Arrow = isAr ? ArrowLeft : ArrowRight;
  const goTo = (id: string) => {
    const section = document.getElementById(id);
    if (!section) return;
    section.scrollIntoView({ block: 'start' });
    section.focus({ preventScroll: true });
  };
  return <div className="premier-landing" dir={isAr ? 'rtl' : 'ltr'} lang={lang} data-testid="premier-company-landing">
    <header className="pl-header">
      <div className="pl-header-inner">
        <Link to="/" className="pl-logo" aria-label={isAr?'بريمير الرئيسية':'Premier home'}><Logo variant="horizontal" size={46} tone="navy" showTagline={false}/></Link>
        <nav className="pl-nav" aria-label={isAr?'التنقل الرئيسي':'Main navigation'}>
          <button type="button" onClick={() => goTo('premier-solutions')}>{isAr?'الحلول والمميزات':'Solutions & features'}</button>
          <button type="button" onClick={() => goTo('premier-sectors')}>{isAr?'القطاعات':'Industries'}</button>
          <button type="button" onClick={() => goTo('premier-about')}>{isAr?'عن بريمير':'About Premier'}</button>
        </nav>
        <div className="pl-header-actions">
          <button type="button" className="pl-lang" onClick={() => setLang(isAr?'en':'ar')} aria-label={isAr?'Switch to English':'التبديل إلى العربية'}>{isAr?'English':'العربية'}</button>
          <Link to={APP_ROUTES.login} className="pl-button pl-outline" data-testid="landing-login">{isAr?'الدخول':'Sign in'}</Link>
          <Link to={APP_ROUTES.register} className="pl-button pl-primary pl-header-register">{isAr?'ابدأ الآن':'Get started'}</Link>
        </div>
      </div>
    </header>
    <main>
      <section className="pl-hero" aria-labelledby="premier-hero-title">
        <p className="pl-eyebrow">{t('hero.eyebrow')}</p>
        <h1 id="premier-hero-title"><span>{t('hero.line1')}</span><br/>{t('hero.line2')}</h1>
        <p className="pl-hero-copy">{t('hero.copy')}</p>
        <div className="pl-hero-actions">
          <Link to={APP_ROUTES.register} className="pl-button pl-primary" data-testid="landing-register">{isAr?'أنشئ مؤسستك':'Create your business'}<Arrow size={19}/></Link>
          <button type="button" className="pl-button pl-outline" onClick={() => goTo('premier-solutions')}>{isAr?'استكشف الحلول':'Explore solutions'}<ArrowDown size={17}/></button>
        </div>
      </section>
      <section className="pl-gallery pl-container" aria-label={isAr?'أمثلة توضيحية لاستخدامات بريمير':'Illustrative Premier use cases'} data-testid="landing-gallery">
        {visuals.map(({key})=><figure className={`pl-visual pl-visual-${key}`} key={key}>
          <img src={photo('gallery.'+key)} alt="" loading="eager" decoding="async" width={640} height={426}/>
          <figcaption>{t('gallery.'+key)}</figcaption>
        </figure>)}
      </section>
      <section id="premier-sectors" className="pl-container pl-section" tabIndex={-1} aria-labelledby="premier-sector-title">
        <div className="pl-section-head"><h2 id="premier-sector-title">{t('sectors.title')}</h2><p>{t('sectors.copy')}</p></div>
        <div className="pl-sector-grid">{sectors.map(({Icon},index)=>{const key=['retail','restaurants','factories','digital'][index];return <article key={key}><Icon size={28} aria-hidden="true"/><h3>{t('sector.'+key+'.title')}</h3><p>{t('sector.'+key+'.detail')}</p></article>;})}</div>
      </section>
      <section id="premier-solutions" className="pl-feature-section" tabIndex={-1} aria-labelledby="premier-feature-title">
        <div className="pl-container pl-section">
          <div className="pl-section-head"><h2 id="premier-feature-title">{t('features.title')}</h2><p>{t('features.copy')}</p></div>
          <div className="pl-feature-grid" data-testid="landing-features">{features.map(({image,Icon})=><article key={image}>
            <img className="pl-feature-photo" src={photo('feature.'+image)} alt="" width={640} height={426} loading="lazy" decoding="async"/>
            <div className="pl-feature-body"><span className="pl-feature-icon"><Icon size={24} aria-hidden="true"/></span><h3>{t('feature.'+image+'.title')}</h3><p>{t('feature.'+image+'.detail')}</p></div>
          </article>)}</div>
          <p className="pl-image-note">{t('features.imageNote')}</p>
        </div>
      </section>
      <section id="premier-about" tabIndex={-1} className="pl-container pl-about" aria-label={isAr?'عن بريمير':'About Premier'}>
        <div className="pl-about-image"><img src={photo('about')} alt="" width={640} height={426} loading="lazy" decoding="async"/></div>
        <div><p className="pl-eyebrow">{t('about.eyebrow')}</p><h2>{t('about.title')}</h2><p>{t('about.copy')}</p><Link to={APP_ROUTES.login} className="pl-button pl-primary">{isAr?'الدخول إلى النظام':'Sign in to Premier'}<Arrow size={19}/></Link></div>
      </section>
    </main>
    <footer className="pl-footer"><div className="pl-container"><Logo variant="horizontal" size={36} showTagline={false}/><span>{t('footer.copy')}</span><Link to={APP_ROUTES.login}>{isAr?'الدخول':'Sign in'}</Link></div></footer>
  </div>;
}
