import { ArrowDown, ArrowLeft, ArrowRight, BarChart3, Boxes, Calculator, ChefHat, Globe2, Network, ReceiptText, ShieldCheck, ShoppingCart, Store } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Logo } from '@/components/Logo';
import { useLanguage } from '@/context/LanguageContext';
import { APP_ROUTES } from '@/core/navigation/routes';
import './company-landing.css';

const features = [
  { image: 'point-of-sale', Icon: ReceiptText, ar: 'نقاط البيع والفواتير', en: 'Point of sale & invoicing', detailAr: 'إدارة الطلبات والمبيعات والفواتير من واجهة واحدة.', detailEn: 'Manage orders, sales and invoices in one workspace.' },
  { image: 'restaurant-kitchen', Icon: ChefHat, ar: 'إدارة المطاعم والمطبخ', en: 'Restaurants & kitchens', detailAr: 'الطاولات والطلبات وشاشات تجهيز المطبخ.', detailEn: 'Tables, orders and kitchen preparation screens.' },
  { image: 'accounting', Icon: Calculator, ar: 'الحسابات والمالية', en: 'Accounting & finance', detailAr: 'القيود والخزينة والتحصيل والموردون والتقارير المالية.', detailEn: 'Journals, treasury, collections, suppliers and financial reports.' },
  { image: 'inventory', Icon: Boxes, ar: 'المخزون والمشتريات', en: 'Inventory & purchasing', detailAr: 'الأصناف والوحدات والجرد والتحويلات والمشتريات.', detailEn: 'Products, units, counts, transfers and purchasing.' },
  { image: 'reports', Icon: BarChart3, ar: 'التقارير ومؤشرات الأداء', en: 'Reports & performance', detailAr: 'متابعة المبيعات والمخزون والعمليات في تقارير واضحة.', detailEn: 'Understand sales, stock and operations through clear reports.' },
  { image: 'branches', Icon: ShieldCheck, ar: 'الفروع والأدوار والصلاحيات', en: 'Branches, roles & permissions', detailAr: 'إدارة المستخدمين وصلاحيات العمل وفق نطاق كل فرع.', detailEn: 'Manage users and permissions within authorized branch scope.' },
  { image: 'digital-orders', Icon: ShoppingCart, ar: 'طلبات العملاء الرقمية', en: 'Digital customer orders', detailAr: 'صفحات طلبات العملاء وتكاملها مع عمليات المنشأة.', detailEn: 'Customer ordering pages connected to business operations.' },
  { image: 'integrations', Icon: Network, ar: 'ربط الأنظمة وتطوير التطبيقات', en: 'Integrations & applications', detailAr: 'حلول برمجية وتطبيقات إلكترونية ملائمة لطبيعة العمل.', detailEn: 'Software and applications tailored to business workflows.' },
];
const sectors = [
  { Icon: Store, ar: 'المتاجر والتجزئة', en: 'Retail', detailAr: 'المبيعات والأصناف والمخازن.', detailEn: 'Sales, products and stock.' },
  { Icon: ChefHat, ar: 'المطاعم والكافيهات', en: 'Restaurants & cafés', detailAr: 'الطلبات والطاولات والمطبخ.', detailEn: 'Orders, tables and kitchens.' },
  { Icon: Boxes, ar: 'الشركات والمصانع', en: 'Businesses & factories', detailAr: 'المالية والمشتريات ومتابعة المخزون.', detailEn: 'Finance, purchasing and inventory.' },
  { Icon: Globe2, ar: 'المشروعات الرقمية', en: 'Digital businesses', detailAr: 'التطبيقات والمتاجر وتجارب العملاء.', detailEn: 'Applications, storefronts and customer experiences.' },
];
const visuals = [
  { key:'retail', image:'point-of-sale', ar:'تجربة البيع', en:'Retail experience' },
  { key:'restaurant', image:'restaurant-kitchen', ar:'إدارة المطاعم', en:'Restaurant operations' },
  { key:'inventory', image:'inventory', ar:'إدارة المخزون', en:'Inventory operations' },
  { key:'business', image:'integrations', ar:'إدارة الأعمال الرقمية', en:'Digital business management' },
];

const featureImage = (image: string) => `${import.meta.env.BASE_URL}auth/feature-scenes/${image}.webp`;

export function CompanyLandingPage() {
  const { lang, setLang } = useLanguage();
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
        <p className="pl-eyebrow">{isAr?'Premier OS · برمجيات للأعمال':'Premier OS · Business software'}</p>
        <h1 id="premier-hero-title">{isAr?<><span>أعمالك تستحق نظامًا</span><br/>يجمع كل التفاصيل.</>:<><span>Your business deserves</span><br/>one connected workspace.</>}</h1>
        <p className="pl-hero-copy">{isAr?'من المبيعات والحسابات إلى المخزون وإدارة الفروع والتطبيقات الإلكترونية. حلول بريمير لتنظيم أعمالك اليومية وتطويرها.':'From sales and accounting to inventory, branches and digital applications. Premier helps organize and grow your everyday business.'}</p>
        <div className="pl-hero-actions">
          <Link to={APP_ROUTES.register} className="pl-button pl-primary" data-testid="landing-register">{isAr?'أنشئ مؤسستك':'Create your business'}<Arrow size={19}/></Link>
          <button type="button" className="pl-button pl-outline" onClick={() => goTo('premier-solutions')}>{isAr?'استكشف الحلول':'Explore solutions'}<ArrowDown size={17}/></button>
        </div>
      </section>
      <section className="pl-gallery pl-container" aria-label={isAr?'أمثلة توضيحية لاستخدامات بريمير':'Illustrative Premier use cases'} data-testid="landing-gallery">
        {visuals.map(({key,image,ar,en})=><figure className={`pl-visual pl-visual-${key}`} key={key}>
          <img src={featureImage(image)} alt="" loading="eager" decoding="async" width={640} height={426}/>
          <figcaption>{isAr?ar:en}</figcaption>
        </figure>)}
      </section>
      <section id="premier-sectors" className="pl-container pl-section" tabIndex={-1} aria-labelledby="premier-sector-title">
        <div className="pl-section-head"><h2 id="premier-sector-title">{isAr?'حلول تناسب طبيعة نشاطك':'Solutions for the way you work'}</h2><p>{isAr?'منشآت مختلفة، واحتياجات مختلفة. اختر ما يناسب طريقة عملك.':'Different businesses have different needs. Find the tools that fit yours.'}</p></div>
        <div className="pl-sector-grid">{sectors.map(({Icon,ar,en,detailAr,detailEn})=><article key={en}><Icon size={28} aria-hidden="true"/><h3>{isAr?ar:en}</h3><p>{isAr?detailAr:detailEn}</p></article>)}</div>
      </section>
      <section id="premier-solutions" className="pl-feature-section" tabIndex={-1} aria-labelledby="premier-feature-title">
        <div className="pl-container pl-section">
          <div className="pl-section-head"><h2 id="premier-feature-title">{isAr?'كل ما تحتاجه لإدارة أعمالك':'Everything you need to manage your business'}</h2><p>{isAr?'ميزات واضحة ومترابطة، من التشغيل اليومي إلى التقارير والإدارة.':'Connected capabilities from everyday operations to reporting and administration.'}</p></div>
          <div className="pl-feature-grid" data-testid="landing-features">{features.map(({image,Icon,ar,en,detailAr,detailEn})=><article key={en}>
            <img className="pl-feature-photo" src={featureImage(image)} alt="" width={640} height={426} loading="lazy" decoding="async"/>
            <div className="pl-feature-body"><span className="pl-feature-icon"><Icon size={24} aria-hidden="true"/></span><h3>{isAr?ar:en}</h3><p>{isAr?detailAr:detailEn}</p></div>
          </article>)}</div>
          <p className="pl-image-note">{isAr?'الصور توضيحية لاستخدامات النظام.':'Illustrative images of system use cases.'}</p>
        </div>
      </section>
      <section id="premier-about" tabIndex={-1} className="pl-container pl-about" aria-label={isAr?'عن بريمير':'About Premier'}>
        <div className="pl-about-image"><img src={featureImage('integrations')} alt="" width={640} height={426} loading="lazy" decoding="async"/></div>
        <div><p className="pl-eyebrow">{isAr?'عن الشركة':'About the company'}</p><h2>{isAr?'نطوّر البرمجيات لواقع أعمالك.':'We build software for real businesses.'}</h2><p>{isAr?'بريمير شركة لتطوير البرمجيات والتطبيقات الإلكترونية والحلول الرقمية. نعمل على تنظيم العمليات وتقديم تجربة استخدام واضحة للشركات ومختلف الأنشطة.':'Premier develops software, digital applications and business solutions, with an emphasis on clear workflows across different industries.'}</p><Link to={APP_ROUTES.login} className="pl-button pl-primary">{isAr?'الدخول إلى النظام':'Sign in to Premier'}<Arrow size={19}/></Link></div>
      </section>
    </main>
    <footer className="pl-footer"><div className="pl-container"><Logo variant="horizontal" size={36} showTagline={false}/><span>{isAr?'بريمير · حلول البرمجيات والأعمال':'Premier · Business software solutions'}</span><Link to={APP_ROUTES.login}>{isAr?'الدخول':'Sign in'}</Link></div></footer>
  </div>;
}
