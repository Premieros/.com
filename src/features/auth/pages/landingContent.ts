import { rpc } from '@/api/rpc';

export type LandingLanguage = 'ar' | 'en';
export type LandingContent = Record<string, string>;
export type LandingField = { key: string; group: string; labelAr: string; labelEn: string; ar: string; en: string };

export const landingFields: LandingField[] = [
  {key:'hero.eyebrow',group:'hero',labelAr:'النص العلوي',labelEn:'Eyebrow',ar:'Premier OS · برمجيات للأعمال',en:'Premier OS · Business software'},
  {key:'hero.line1',group:'hero',labelAr:'العنوان الرئيسي الأول',labelEn:'Headline line one',ar:'أعمالك تستحق نظامًا',en:'Your business deserves'},
  {key:'hero.line2',group:'hero',labelAr:'العنوان الرئيسي الثاني',labelEn:'Headline line two',ar:'يجمع كل التفاصيل.',en:'one connected workspace.'},
  {key:'hero.copy',group:'hero',labelAr:'الوصف الرئيسي',labelEn:'Description',ar:'من المبيعات والحسابات إلى المخزون وإدارة الفروع والتطبيقات الإلكترونية. حلول بريمير لتنظيم أعمالك اليومية وتطويرها.',en:'From sales and accounting to inventory, branches and digital applications. Premier helps organize and grow your everyday business.'},
  {key:'gallery.retail',group:'gallery',labelAr:'صورة البيع',labelEn:'Retail caption',ar:'تجربة البيع',en:'Retail experience'},
  {key:'gallery.restaurant',group:'gallery',labelAr:'صورة المطاعم',labelEn:'Restaurant caption',ar:'إدارة المطاعم',en:'Restaurant operations'},
  {key:'gallery.inventory',group:'gallery',labelAr:'صورة المخزون',labelEn:'Inventory caption',ar:'إدارة المخزون',en:'Inventory operations'},
  {key:'gallery.business',group:'gallery',labelAr:'صورة الأعمال',labelEn:'Business caption',ar:'إدارة الأعمال الرقمية',en:'Digital business management'},
  {key:'sectors.title',group:'sectors',labelAr:'عنوان القطاعات',labelEn:'Industries heading',ar:'حلول تناسب طبيعة نشاطك',en:'Solutions for the way you work'},
  {key:'sectors.copy',group:'sectors',labelAr:'وصف القطاعات',labelEn:'Industries description',ar:'منشآت مختلفة، واحتياجات مختلفة. اختر ما يناسب طريقة عملك.',en:'Different businesses have different needs. Find the tools that fit yours.'},
  {key:'sector.retail.title',group:'sectors',labelAr:'التجزئة',labelEn:'Retail title',ar:'المتاجر والتجزئة',en:'Retail'},
  {key:'sector.retail.detail',group:'sectors',labelAr:'وصف التجزئة',labelEn:'Retail details',ar:'المبيعات والأصناف والمخازن.',en:'Sales, products and stock.'},
  {key:'sector.restaurants.title',group:'sectors',labelAr:'المطاعم',labelEn:'Restaurants title',ar:'المطاعم والكافيهات',en:'Restaurants & cafés'},
  {key:'sector.restaurants.detail',group:'sectors',labelAr:'وصف المطاعم',labelEn:'Restaurants details',ar:'الطلبات والطاولات والمطبخ.',en:'Orders, tables and kitchens.'},
  {key:'sector.factories.title',group:'sectors',labelAr:'المصانع',labelEn:'Factories title',ar:'الشركات والمصانع',en:'Businesses & factories'},
  {key:'sector.factories.detail',group:'sectors',labelAr:'وصف المصانع',labelEn:'Factories details',ar:'المالية والمشتريات ومتابعة المخزون.',en:'Finance, purchasing and inventory.'},
  {key:'sector.digital.title',group:'sectors',labelAr:'المشروعات الرقمية',labelEn:'Digital title',ar:'المشروعات الرقمية',en:'Digital businesses'},
  {key:'sector.digital.detail',group:'sectors',labelAr:'وصف المشروعات الرقمية',labelEn:'Digital details',ar:'التطبيقات والمتاجر وتجارب العملاء.',en:'Applications, storefronts and customer experiences.'},
  {key:'features.title',group:'features',labelAr:'عنوان المميزات',labelEn:'Features heading',ar:'كل ما تحتاجه لإدارة أعمالك',en:'Everything you need to manage your business'},
  {key:'features.copy',group:'features',labelAr:'وصف المميزات',labelEn:'Features description',ar:'ميزات واضحة ومترابطة، من التشغيل اليومي إلى التقارير والإدارة.',en:'Connected capabilities from everyday operations to reporting and administration.'},
  {key:'feature.point-of-sale.title',group:'point-of-sale',labelAr:'العنوان',labelEn:'Title',ar:'نقاط البيع والفواتير',en:'Point of sale & invoicing'},
  {key:'feature.point-of-sale.detail',group:'point-of-sale',labelAr:'الوصف',labelEn:'Description',ar:'إدارة الطلبات والمبيعات والفواتير من واجهة واحدة.',en:'Manage orders, sales and invoices in one workspace.'},
  {key:'feature.restaurant-kitchen.title',group:'restaurant-kitchen',labelAr:'العنوان',labelEn:'Title',ar:'إدارة المطاعم والمطبخ',en:'Restaurants & kitchens'},
  {key:'feature.restaurant-kitchen.detail',group:'restaurant-kitchen',labelAr:'الوصف',labelEn:'Description',ar:'الطاولات والطلبات وشاشات تجهيز المطبخ.',en:'Tables, orders and kitchen preparation screens.'},
  {key:'feature.accounting.title',group:'accounting',labelAr:'العنوان',labelEn:'Title',ar:'الحسابات والمالية',en:'Accounting & finance'},
  {key:'feature.accounting.detail',group:'accounting',labelAr:'الوصف',labelEn:'Description',ar:'القيود والخزينة والتحصيل والموردون والتقارير المالية.',en:'Journals, treasury, collections, suppliers and financial reports.'},
  {key:'feature.inventory.title',group:'inventory',labelAr:'العنوان',labelEn:'Title',ar:'المخزون والمشتريات',en:'Inventory & purchasing'},
  {key:'feature.inventory.detail',group:'inventory',labelAr:'الوصف',labelEn:'Description',ar:'الأصناف والوحدات والجرد والتحويلات والمشتريات.',en:'Products, units, counts, transfers and purchasing.'},
  {key:'feature.reports.title',group:'reports',labelAr:'العنوان',labelEn:'Title',ar:'التقارير ومؤشرات الأداء',en:'Reports & performance'},
  {key:'feature.reports.detail',group:'reports',labelAr:'الوصف',labelEn:'Description',ar:'متابعة المبيعات والمخزون والعمليات في تقارير واضحة.',en:'Understand sales, stock and operations through clear reports.'},
  {key:'feature.branches.title',group:'branches',labelAr:'العنوان',labelEn:'Title',ar:'الفروع والأدوار والصلاحيات',en:'Branches, roles & permissions'},
  {key:'feature.branches.detail',group:'branches',labelAr:'الوصف',labelEn:'Description',ar:'إدارة المستخدمين وصلاحيات العمل وفق نطاق كل فرع.',en:'Manage users and permissions within authorized branch scope.'},
  {key:'feature.digital-orders.title',group:'digital-orders',labelAr:'العنوان',labelEn:'Title',ar:'طلبات العملاء الرقمية',en:'Digital customer orders'},
  {key:'feature.digital-orders.detail',group:'digital-orders',labelAr:'الوصف',labelEn:'Description',ar:'صفحات طلبات العملاء وتكاملها مع عمليات المنشأة.',en:'Customer ordering pages connected to business operations.'},
  {key:'feature.integrations.title',group:'integrations',labelAr:'العنوان',labelEn:'Title',ar:'ربط الأنظمة وتطوير التطبيقات',en:'Integrations & applications'},
  {key:'feature.integrations.detail',group:'integrations',labelAr:'الوصف',labelEn:'Description',ar:'حلول برمجية وتطبيقات إلكترونية ملائمة لطبيعة العمل.',en:'Software and applications tailored to business workflows.'},
  {key:'features.imageNote',group:'features',labelAr:'توضيح الصور',labelEn:'Image description',ar:'الصور توضيحية لاستخدامات النظام.',en:'Illustrative images of system use cases.'},
  {key:'about.eyebrow',group:'about',labelAr:'نص علوي',labelEn:'Eyebrow',ar:'عن الشركة',en:'About the company'},
  {key:'about.title',group:'about',labelAr:'عنوان الشركة',labelEn:'About title',ar:'نطوّر البرمجيات لواقع أعمالك.',en:'We build software for real businesses.'},
  {key:'about.copy',group:'about',labelAr:'نبذة عن الشركة',labelEn:'About description',ar:'بريمير شركة لتطوير البرمجيات والتطبيقات الإلكترونية والحلول الرقمية. نعمل على تنظيم العمليات وتقديم تجربة استخدام واضحة للشركات ومختلف الأنشطة.',en:'Premier develops software, digital applications and business solutions, with an emphasis on clear workflows across different industries.'},
  {key:'footer.copy',group:'about',labelAr:'نص أسفل الصفحة',labelEn:'Footer text',ar:'بريمير · حلول البرمجيات والأعمال',en:'Premier · Business software solutions'},
];

export const landingImages = [
  {key:'gallery.retail',group:'gallery',asset:'point-of-sale',ar:'صورة البيع',en:'Retail'},
  {key:'gallery.restaurant',group:'gallery',asset:'restaurant-kitchen',ar:'صورة المطعم',en:'Restaurant'},
  {key:'gallery.inventory',group:'gallery',asset:'inventory',ar:'صورة المخزون',en:'Inventory'},
  {key:'gallery.business',group:'gallery',asset:'integrations',ar:'صورة الأعمال',en:'Business'},
  ...['point-of-sale','restaurant-kitchen','accounting','inventory','reports','branches','digital-orders','integrations'].map(key=>({key:'feature.'+key,group:key,asset:key,ar:'صورة الميزة',en:'Feature photograph'})),
  {key:'about',group:'about',asset:'integrations',ar:'صورة الشركة',en:'Company photograph'},
];
export const landingGroups = [
  ['hero','المقدمة','Hero'],['gallery','الصور الرئيسية','Gallery'],['sectors','القطاعات','Industries'],
  ['features','عنوان المميزات','Features'],['point-of-sale','نقاط البيع','Point of sale'],
  ['restaurant-kitchen','المطاعم','Restaurants'],['accounting','الحسابات','Accounting'],
  ['inventory','المخزون','Inventory'],['reports','التقارير','Reporting'],['branches','الفروع والصلاحيات','Branches & roles'],
  ['digital-orders','الطلبات الرقمية','Digital orders'],['integrations','التطبيقات','Integrations'],['about','عن الشركة','About'],
] as const;

export const LANDING_MAX_TEXT = 600;
export const LANDING_MAX_IMAGE = 90000;
export const LANDING_MAX_CONTENT = 1250000;
const textFields = new Map(landingFields.map(field=>[field.key,field]));
const imageFields = new Map(landingImages.map(field=>[field.key,field]));
const imagePattern = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/;

export function validLandingImage(value: string): boolean {
  if (value.length > LANDING_MAX_IMAGE || !imagePattern.test(value)) return false;
  const payload = value.slice('data:image/jpeg;base64,'.length);
  if (payload.length % 4 !== 0 || !payload.startsWith('/9j/')) return false;
  try {
    const bytes=atob(payload);
    return bytes.length>=5 && bytes.charCodeAt(bytes.length-2)===255 && bytes.charCodeAt(bytes.length-1)===217;
  } catch {return false;}
}

export function parseLandingContent(value: unknown): LandingContent | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const result: LandingContent = {};
  for (const [key,text] of Object.entries(value)) {
    if (typeof text !== 'string') return null;
    if (key.startsWith('image.')) {
      if (!imageFields.has(key.slice(6)) || !validLandingImage(text)) return null;
    } else {
      if (!/^(ar|en)\./.test(key) || !textFields.has(key.slice(3)) || !text.trim() || text.length > LANDING_MAX_TEXT) return null;
    }
    result[key] = text;
  }
  if (new TextEncoder().encode(JSON.stringify(result)).length > LANDING_MAX_CONTENT) return null;
  return result;
}
export function landingText(content: LandingContent, lang: LandingLanguage, key: string): string {
  return content[lang+'.'+key] ?? textFields.get(key)?.[lang] ?? '';
}
export function landingImage(content: LandingContent, key: string): string {
  const override = content['image.'+key];
  if (override && validLandingImage(override)) return override;
  return `${import.meta.env.BASE_URL}auth/feature-scenes/${imageFields.get(key)?.asset ?? 'integrations'}.webp`;
}

export interface LandingSnapshot { revision: number; content: LandingContent }
export async function fetchLandingSnapshot(): Promise<LandingSnapshot> {
  const {data,error} = await rpc<{revision:unknown;content:unknown}>('get_company_landing_content',{});
  if (error || !data || !Number.isSafeInteger(data.revision) || (data.revision as number) < 0) throw new Error('LANDING_READ_FAILED');
  const content = parseLandingContent(data.content);
  if (!content) throw new Error('LANDING_READ_FAILED');
  return {revision:data.revision as number,content};
}
export async function publishLandingSnapshot(content: LandingContent, revision: number): Promise<number> {
  if (!parseLandingContent(content)) throw new Error('INVALID_LANDING_CONTENT');
  const {data,error} = await rpc<number>('publish_company_landing_content',{p_content:content,p_revision:revision});
  if (error || data !== revision + 1) throw new Error(error?.message?.includes('LANDING_CONFLICT')?'LANDING_CONFLICT':'LANDING_PUBLISH_UNKNOWN');
  return data;
}

/** Rasterize an explicitly chosen local image. No metadata or external URLs are retained. */
export async function encodeLandingImage(file: File): Promise<string> {
  if (!['image/jpeg','image/png','image/webp'].includes(file.type) || file.size > 5*1024*1024) throw new Error('INVALID_IMAGE');
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    await new Promise<void>((resolve,reject)=>{img.onload=()=>resolve();img.onerror=()=>reject(new Error('INVALID_IMAGE'));img.src=url;});
    const w=img.naturalWidth,h=img.naturalHeight;
    if (!w || !h || w>8192 || h>8192) throw new Error('INVALID_IMAGE');
    const canvas=document.createElement('canvas');
    canvas.width=640;canvas.height=426;
    const ctx=canvas.getContext('2d');
    if (!ctx) throw new Error('INVALID_IMAGE');
    const scale=Math.max(640/w,426/h);
    ctx.fillStyle='#ffffff';ctx.fillRect(0,0,640,426);
    ctx.drawImage(img,(640-w*scale)/2,(426-h*scale)/2,w*scale,h*scale);
    for (const quality of [0.82,0.68,0.54,0.40]) {
      const result=canvas.toDataURL('image/jpeg',quality);
      if (validLandingImage(result)) return result;
    }
    throw new Error('INVALID_IMAGE');
  } finally {URL.revokeObjectURL(url);}
}
