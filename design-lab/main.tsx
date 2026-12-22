import React, { useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ConfigProvider, Button, Select, Input, Tag, Drawer, Dropdown, Pagination, Table, Empty, Segmented, Grid, Space } from 'antd';
import arEG from 'antd/locale/ar_EG';
import enUS from 'antd/locale/en_US';
import { ProTable } from '@ant-design/pro-components';
import { Receipt, Boxes, BarChart3, Building2, Search, Filter, Download, Menu, SlidersHorizontal, RotateCcw } from 'lucide-react';
import '@fontsource/cairo/400.css';
import '@fontsource/cairo/600.css';
import '@fontsource/cairo/700.css';
import '@fontsource/urbanist/400.css';
import '@fontsource/urbanist/600.css';
import '@fontsource/urbanist/700.css';
import 'antd/dist/reset.css';
import './styles.css';

type Page='sales'|'stock'|'reports';
type Lang='ar'|'en';
type Sale={id:string; date:string; branch:string; customer:string; payment:'cash'|'card'|'mixed'; status:'paid'|'returned'; amount:number; cashier:string};
type Item={id:string; title:string; branch:string; warehouse:string; category:string; qty:number; min:number; cost:number};
const branches=['فرع تجريبي أ','فرع تجريبي ب','فرع تجريبي ج'];
const englishBranches=['Demo branch A','Demo branch B','Demo branch C'];
const names=['عميل نقدي','مؤسسة النور','شركة الهدى','عميل مباشر','شركة المستقبل'];
const sales:Sale[]=Array.from({length:67},(_,i)=>({id:String(167-i),date:'2026-12-'+String(22-Math.floor(i/5)).padStart(2,'0'),branch:branches[i%3],customer:names[i%5],payment:['cash','card','mixed'][i%3] as Sale['payment'],status:i%13===5?'returned':'paid',amount:Math.round(120+(i*197)%2460),cashier:['أحمد','مريم','يوسف'][i%3]}));
const goods=['قهوة عربية','مياه معدنية','عصير برتقال','سكر أبيض','دقيق فاخر','أكواب ورقية','حليب كامل الدسم','أرز طويل الحبة','زيت نباتي','شاي أسود','طماطم','ملح طعام','شوكولاتة','مناديل ورقية','أكياس تغليف'];
const stock:Item[]=Array.from({length:57},(_,i)=>({id:'PR-'+String(1001+i),title:goods[i%goods.length]+' '+(i>=goods.length?Math.floor(i/goods.length)+1:''),branch:branches[i%3],warehouse:['المخزن الرئيسي','مخزن التشغيل'][i%2],category:['مواد خام','أصناف بيع','مستهلكات'][i%3],qty:i%9===0?0:i%7===0?3:15+(i*17)%160,min:10,cost:8+(i*11)%84}));
const fmt=(v:number)=>new Intl.NumberFormat('en-EG',{maximumFractionDigits:2}).format(v);
const sum=(a:Sale[])=>a.reduce((s,x)=>s+(x.status==='returned'?-x.amount:x.amount),0);
const payLabels={cash:['نقدي','Cash'],card:['بطاقة','Card'],mixed:['مختلط','Mixed']};
const title=(page:Page,lang:Lang)=>({sales:['المبيعات','Sales'],stock:['المخزون','Inventory'],reports:['التقارير','Reports']}[page][lang==='ar'?0:1]);
const icon=(page:Page)=>({sales:<Receipt size={19}/>,stock:<Boxes size={19}/>,reports:<BarChart3 size={19}/>}[page]);
function Brand(){return <div className="brand" dir="ltr"><span className="brand-mark"><svg width="18" height="18" viewBox="0 0 100 100" aria-hidden="true"><path fill="currentColor" fillRule="evenodd" d="M20 69V27C20 11.54 32.54 0 48 0H65C80.46 0 93 12.54 93 28V36C93 51.46 80.46 64 65 64H50C44.48 64 40 68.48 40 74V79C40 84.52 35.52 89 30 89C24.48 89 20 84.52 20 79V69ZM40 27V59C43.89 50.46 52.5 45 62 45H65C69.97 45 74 40.97 74 36V28C74 23.03 69.97 19 65 19H48C43.58 19 40 22.58 40 27Z"/><circle cx="84" cy="77" r="9" fill="currentColor" opacity=".85"/></svg></span><span className="brand-wordmark">premier<span className="brand-dot">.</span>os</span></div>}
function saveCsv(headers:string[], rows:(string|number)[][], title:string){
 const quote=(v:string|number)=>'"'+String(v).replace(/"/g,'""')+'"';
 const blob=new Blob(['\uFEFF'+[headers,...rows].map(r=>r.map(quote).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'});
 const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=title+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function App(){
 const [page,setPage]=useState<Page>('sales'),[lang,setLang]=useState<Lang>('ar'),[branch,setBranch]=useState('all'),[query,setQuery]=useState(''),[filter,setFilter]=useState('all'),[period,setPeriod]=useState('all'),[current,setCurrent]=useState(1),[navOpen,setNavOpen]=useState(false),[filterOpen,setFilterOpen]=useState(false),[detail,setDetail]=useState<Sale|Item|null>(null),[detailOpen,setDetailOpen]=useState(false),[detailGroup,setDetailGroup]=useState<{label:string,records:Sale[]}|null>(null),[group,setGroup]=useState<'branch'|'payment'>('branch'),[reportMode,setReportMode]=useState<'pivot'|'graph'>('pivot'),[reportType,setReportType]=useState<'net'|'count'>('net'),[hidden,setHidden]=useState<string[]>([]);
 const ar=lang==='ar',t=(a:string,b:string)=>ar?a:b,bLabel=(b:string)=>ar?b:englishBranches[branches.indexOf(b)]??b;
 const screen=Grid.useBreakpoint(),mobile=screen.md===false;
 const [filtersRun,setFiltersRun]=useState({branch:'all',period:'all',type:'net'});
 const fbranch=page==='reports'?filtersRun.branch:branch, fperiod=page==='reports'?filtersRun.period:period;
 const visibleSales=useMemo(()=>sales.filter(x=>(fbranch==='all'||x.branch===fbranch)&&(fperiod==='all'||x.date>=(fperiod==='week'?'2026-12-16':'2026-12-22'))&&(page==='reports'||filter==='all'||filter===x.status||filter===x.payment)&&(page==='reports'||!query.trim()||[x.id,x.customer,x.cashier].some(v=>v.toLowerCase().includes(query.trim().toLowerCase())))),[fbranch,fperiod,page,filter,query]);
 const visibleStock=useMemo(()=>stock.filter(x=>(branch==='all'||x.branch===branch)&&(filter==='all'||(filter==='low'?x.qty>0&&x.qty<x.min:filter==='out'?x.qty===0:x.qty>=x.min))&&(!query.trim()||[x.id,x.title,x.category,x.warehouse].some(v=>v.toLowerCase().includes(query.trim().toLowerCase())))),[branch,filter,query]);
 const total=page==='stock'?visibleStock.length:visibleSales.length;
 const rows=page==='stock'?visibleStock:visibleSales;
 const changePage=(p:Page)=>{setPage(p);setNavOpen(false);setQuery('');setFilter('all');setCurrent(1);setHidden([])};
 const updateBranch=(b:string)=>{setBranch(b);setCurrent(1)};
 const updateFilter=(v:string)=>{setFilter(v);setCurrent(1)};
 const updatePeriod=(v:string)=>{setPeriod(v);setCurrent(1)};
 const clear=()=>{setQuery('');setFilter('all');setBranch('all');setPeriod('all');setCurrent(1);if(page==='reports')setFiltersRun({branch:'all',period:'all',type:reportType});};
 const isSale=(x:Sale|Item):x is Sale=>'amount' in x;
 const show=(x:Sale|Item)=>{setDetailGroup(null);setDetail(x);setDetailOpen(true)};
 const showGroup=(k:string,label:string)=>{setDetail(null);setDetailGroup({label,records:visibleSales.filter(s=>(group==='branch'?s.branch:s.payment)===k)});setDetailOpen(true)};
 const branchOptions=[{label:t('كل الفروع','All branches'),value:'all'},...branches.map(b=>({label:bLabel(b),value:b}))];
 const periodOptions=[{label:t('كل الفترة','All dates'),value:'all'},{label:t('آخر 7 أيام','Last 7 days'),value:'week'},{label:t('اليوم','Today'),value:'today'}];
 const statusOptions=page==='stock'?[{label:t('كل الحالات','All statuses'),value:'all'},{label:t('متاح','In stock'),value:'available'},{label:t('مخزون منخفض','Low stock'),value:'low'},{label:t('نفد','Out of stock'),value:'out'}]:[{label:t('كل الحالات','All statuses'),value:'all'},{label:t('مدفوع','Paid'),value:'paid'},{label:t('مرتجع','Returned'),value:'returned'},...Object.entries(payLabels).map(([v,l])=>({label:l[ar?0:1],value:v}))];
 const pay=(v:Sale['payment'])=>payLabels[v][ar?0:1];
 const status=(v:Sale|Item)=>isSale(v)?<Tag color={v.status==='paid'?'success':'volcano'}>{v.status==='paid'?t('مدفوع','Paid'):t('مرتجع','Returned')}</Tag>:<Tag color={v.qty===0?'error':v.qty<v.min?'warning':'success'}>{v.qty===0?t('نفد','Out of stock'):v.qty<v.min?t('منخفض','Low'):t('متاح','Available')}</Tag>;
 const money=(v:number)=><span className="money"><bdi>{fmt(v)}</bdi> <small>{t('ج.م','EGP')}</small></span>;
 const columns=page==='stock'?[{title:t('كود الصنف','Item code'),dataIndex:'id',key:'id',width:126,render:(_:any,x:Item)=><button className="row-link" onClick={()=>show(x)}><bdi>{x.id}</bdi></button>},{title:t('الصنف','Item'),dataIndex:'title',key:'title',render:(_:any,x:Item)=><button className="row-link strong" onClick={()=>show(x)}>{x.title}</button>},{title:t('الفرع','Branch'),dataIndex:'branch',key:'branch',render:(_:any,x:Item)=>bLabel(x.branch)},{title:t('المخزن','Warehouse'),dataIndex:'warehouse',key:'warehouse'},{title:t('الرصيد','Quantity'),dataIndex:'qty',key:'qty',align:'end',sorter:(a:Item,b:Item)=>a.qty-b.qty,render:(_:any,x:Item)=><bdi>{fmt(x.qty)}</bdi>},{title:t('القيمة','Value'),key:'value',align:'end',render:(_:any,x:Item)=>money(x.qty*x.cost)},{title:t('الحالة','Status'),key:'status',render:(_:any,x:Item)=>status(x)}]:[{title:t('رقم الفاتورة','Invoice'),dataIndex:'id',key:'id',width:116,render:(_:any,x:Sale)=><button className="row-link strong" onClick={()=>show(x)}><bdi>#{x.id}</bdi></button>},{title:t('التاريخ','Date'),dataIndex:'date',key:'date',width:130,sorter:(a:Sale,b:Sale)=>a.date.localeCompare(b.date),render:(_:any,x:Sale)=><bdi>{x.date}</bdi>},{title:t('العميل','Customer'),dataIndex:'customer',key:'customer'},{title:t('الفرع','Branch'),dataIndex:'branch',key:'branch',render:(_:any,x:Sale)=>bLabel(x.branch)},{title:t('الدفع','Payment'),dataIndex:'payment',key:'payment',render:(_:any,x:Sale)=>pay(x.payment)},{title:t('الإجمالي','Total'),dataIndex:'amount',key:'amount',align:'end',sorter:(a:Sale,b:Sale)=>a.amount-b.amount,render:(_:any,x:Sale)=>money(x.status==='returned'?-x.amount:x.amount)},{title:t('الحالة','Status'),key:'status',render:(_:any,x:Sale)=>status(x)}];
 const filteredColumns=columns.filter(c=>!hidden.includes(c.key));
 const pivotRows=useMemo(()=>{const keys=group==='branch'?branches:['cash','card','mixed'];return keys.map(k=>{const matches=visibleSales.filter(x=>(group==='branch'?x.branch:x.payment)===k);return {key:k,label:group==='branch'?bLabel(k):pay(k as Sale['payment']),count:matches.length,net:sum(matches),returned:matches.filter(x=>x.status==='returned').length}})},[visibleSales,group,lang]);
 const exportRows=()=>{
  if(page==='stock')saveCsv([t('الكود','Code'),t('الصنف','Item'),t('الفرع','Branch'),t('المخزن','Warehouse'),t('الكمية','Qty'),t('القيمة','Value')],visibleStock.map(x=>[x.id,x.title,bLabel(x.branch),x.warehouse,x.qty,x.qty*x.cost]),'premier-inventory-demo');
  else if(page==='reports')saveCsv([t('المجموعة','Group'),t('العدد','Count'),t('صافي المبيعات','Net'),t('المرتجعات','Returns')],pivotRows.map(x=>[x.label,x.count,x.net,x.returned]),'premier-report-demo');
  else saveCsv([t('رقم الفاتورة','Invoice'),t('التاريخ','Date'),t('العميل','Customer'),t('الفرع','Branch'),t('الدفع','Payment'),t('المبلغ','Amount')],visibleSales.map(x=>[x.id,x.date,x.customer,bLabel(x.branch),pay(x.payment),x.status==='returned'?-x.amount:x.amount]),'premier-sales-demo');
 };
 const nav=<><div className="workspace-id"><span className="avatar"><Building2 size={18}/></span><div><b>{t('شركة تجريبية','Demo company')}</b><small>{t('مساحة اختبار الواجهة','Interface lab')}</small></div></div><div className="nav-label">{t('العمليات والتقارير','Operations & reports')}</div>{(['sales','stock','reports'] as Page[]).map(p=><button key={p} className={'nav-item '+(page===p?'active':'')} onClick={()=>changePage(p)}>{icon(p)}<span>{title(p,lang)}</span></button>)}<div className="nav-bottom"><span className="dot"></span>{t('بيانات صناعية فقط','Synthetic data only')}</div></>;
 const quickFilters=<><Select virtual={false} aria-label={t('الفرع','Branch')} value={branch} options={branchOptions} onChange={updateBranch} className="filter-select"/>{page!=='stock'&&<Select virtual={false} aria-label={t('الفترة','Date range')} value={period} options={periodOptions} onChange={updatePeriod} className="filter-select"/>}{page!=='reports'&&<Select virtual={false} aria-label={t('الحالة','Status')} value={filter} options={statusOptions} onChange={updateFilter} className="filter-select"/>}</>;
 const counts=page==='stock'?[[t('الأصناف المعروضة','Matching items'),fmt(visibleStock.length)],[t('إجمالي الرصيد','Total quantity'),fmt(visibleStock.reduce((a,x)=>a+x.qty,0))],[t('القيمة التقديرية','Stock value'),money(visibleStock.reduce((a,x)=>a+x.qty*x.cost,0))],[t('تحتاج إعادة طلب','Needs restock'),fmt(visibleStock.filter(x=>x.qty<x.min).length)]]:[[t('صافي المبيعات','Net sales'),money(sum(visibleSales))],[t('عدد الفواتير','Invoices'),fmt(visibleSales.length)],[t('المرتجعات','Returns'),fmt(visibleSales.filter(x=>x.status==='returned').length)],[t('متوسط الفاتورة','Average invoice'),money(visibleSales.length?sum(visibleSales)/visibleSales.length:0)]];
 const pivotMax=Math.max(1,...pivotRows.map(r=>Math.abs(filtersRun.type==='count'?r.count:r.net)));
 const pending=page==='reports'&&(branch!==filtersRun.branch||period!==filtersRun.period||reportType!==filtersRun.type);
 return <ConfigProvider direction={ar?'rtl':'ltr'} locale={ar?arEG:enUS} theme={{token:{colorPrimary:'#a8481c',colorText:'#18201b',colorTextSecondary:'#56615a',colorBgLayout:'#dce3eb',colorBgContainer:'#fcfdfc',colorBorder:'#dfe3dd',borderRadius:12,fontFamily:ar?'Cairo, Urbanist, system-ui, sans-serif':'Urbanist, Cairo, system-ui, sans-serif',fontSize:14,controlHeight:38},components:{Table:{headerBg:'#edf2f7',headerColor:'#182d56',rowHoverBg:'#f3f5f2',cellPaddingBlock:12},Button:{primaryShadow:'none'},Tag:{defaultBg:'#f3f5f2'}}}}>
  <div className="shell" dir={ar?'rtl':'ltr'}>
   <header className="top"><div className="top-brand"><button aria-label={t('القائمة','Menu')} className="mobile-nav" onClick={()=>setNavOpen(true)}><Menu size={20}/></button><Brand/></div><div className="crumb"><b>{title(page,lang)}</b></div><div className="top-actions"><span className="prototype-badge"><span className="dot"/>{t('معاينة','Preview')}</span><Button shape="round" onClick={()=>setLang(ar?'en':'ar')} aria-label={t('English','العربية')}>{ar?'EN':'عربي'}</Button></div></header>
   <div className="workspace-shell">
   <aside className="sidebar">{nav}</aside>
   <Drawer title={<Brand/>} placement={ar?'right':'left'} open={navOpen} onClose={()=>setNavOpen(false)} width={260}>{nav}</Drawer>
   <div className="content">
    <main className="workspace">
      <div className="heading"><div><p className="eyebrow">{t('إدارة الأعمال','BUSINESS WORKSPACE')}</p><h1>{title(page,lang)}</h1><p>{page==='sales'?t('تابع الفواتير والمدفوعات والمرتجعات من شاشة واحدة.','Review invoices, payments and returns in one place.'):page==='stock'?t('الرصيد حسب الفرع والمخزن، مع تنبيه لنقص الكمية.','Review stock by branch and warehouse, with low-stock indicators.'):t('اختر نطاق البيانات، ثم اعرض التقرير وراجع تفاصيل الأرقام.','Choose your data scope, run the report, and inspect the figures.')}</p></div><Button icon={<Download size={17}/>} onClick={exportRows}>{t('تصدير CSV','Export CSV')}</Button></div>
      <div className="metrics">{counts.map(([label,val],i)=><div key={String(label)} className={'metric '+(i===0?'metric-primary':'')}><div>{label}</div><b>{val}</b><small>{t('حسب نطاق العرض','Based on current scope')}</small></div>)}</div>
      <section className="panel">
       <div className="panel-head"><div><h2>{page==='reports'?t('إعداد التقرير','Report options'):page==='sales'?t('سجل الفواتير','Invoice register'):t('أرصدة الأصناف','Item balances')}</h2><span className="muted">{total} {t('نتيجة مطابقة','matching records')}</span></div>{page!=='reports'&&!mobile&&<Dropdown trigger={['click']} menu={{items:columns.filter(c=>!['id','title','amount','qty'].includes(c.key)).map(c=>({key:c.key,label:(hidden.includes(c.key)?'○ ':'✓ ')+c.title})),onClick:({key})=>setHidden(v=>v.includes(key)?v.filter(x=>x!==key):[...v,key])}}><Button icon={<SlidersHorizontal size={16}/>} aria-label={t('الأعمدة','Columns')}>{t('الأعمدة','Columns')}</Button></Dropdown>}</div>
       <div className="toolbar">
        {page!=='reports'&&<Input allowClear prefix={<Search size={16}/>} className="search" placeholder={page==='stock'?t('ابحث بالكود أو الصنف','Search code or item'):t('ابحث برقم الفاتورة أو العميل','Search invoice or customer')} value={query} onChange={e=>{setQuery(e.target.value);setCurrent(1)}}/>}
        <div className="desktop-filters">{quickFilters}</div><Button className="mobile-filter" icon={<Filter size={16}/>} onClick={()=>setFilterOpen(true)}>{t('فلاتر','Filters')}</Button>
        {page==='reports'&&<><Select virtual={false} value={reportType} options={[{value:'net',label:t('صافي المبيعات','Net sales')},{value:'count',label:t('عدد الفواتير','Invoice count')}]} onChange={setReportType} className="filter-select report-type"/><Button type="primary" onClick={()=>setFiltersRun({branch,period,type:reportType})}>{t('عرض التقرير','Run report')}</Button></>}
        <Button type="text" icon={<RotateCcw size={16}/>} onClick={clear}>{t('مسح الفلاتر','Reset')}</Button>
       </div>
       <div className="active-filters">
          {((page==='reports'?filtersRun.branch:branch)!=='all')&&<Tag>{bLabel(page==='reports'?filtersRun.branch:branch)}</Tag>}
          {page!=='stock'&&((page==='reports'?filtersRun.period:period)!=='all')&&<Tag>{periodOptions.find(x=>x.value===(page==='reports'?filtersRun.period:period))?.label}</Tag>}
          {page!=='reports'&&filter!=='all'&&<Tag closable onClose={()=>updateFilter('all')}>{statusOptions.find(x=>x.value===filter)?.label}</Tag>}
          {pending?<span className="pending">{t('تم تغيير الإعدادات، اضغط عرض التقرير لتطبيقها','Settings changed. Run the report to apply.')}</span>:<span className="muted">{t('تُعرض المجاميع لجميع النتائج المطابقة وليس الصفحة الحالية فقط','Totals cover all matching rows, not only the current page.')}</span>}
       </div>
       {page!=='reports'?<>
        {mobile?<div className="cards">{rows.slice((current-1)*20,current*20).map(x=><button className="record-card" key={x.id} onClick={()=>show(x)}><div className="record-head"><b>{isSale(x)?(t('فاتورة','Invoice')+' #'+x.id):x.title}</b>{status(x)}</div><div className="record-meta"><span>{isSale(x)?x.customer:x.warehouse}</span><span>{bLabel(x.branch)}</span></div><div className="record-head"><span>{isSale(x)?x.date:x.id}</span><b>{isSale(x)?money(x.status==='returned'?-x.amount:x.amount):fmt(x.qty)}</b></div></button>)}{!rows.length&&<Empty description={t('لا توجد نتائج','No results')}/>}</div>:<div className="table-wrap"><ProTable<any> key={page} rowKey="id" columns={filteredColumns as any} dataSource={rows} search={false} options={false} toolBarRender={false} pagination={{current,pageSize:20,total,showSizeChanger:false,onChange:setCurrent}} scroll={{x:'max-content'}} size="middle" locale={{emptyText:<Empty description={t('لا توجد نتائج','No results')}/>}} params={{}} tableRender={(_,dom)=>dom} /></div>}
        {mobile&&<div className="pagination"><span>{t('20 سجلًا لكل صفحة','20 rows per page')}</span><Pagination simple current={current} total={total} pageSize={20} onChange={setCurrent} showSizeChanger={false}/></div>}
       </>:<>
        <div className="report-toolbar"><div><b>{t('نتائج التقرير','Report results')}</b><div className="muted">{filtersRun.type==='net'?t('صافي المبيعات','Net sales'):t('عدد الفواتير','Invoice count')}</div></div><Space wrap><Select virtual={false} aria-label={t('التجميع','Group by')} value={group} onChange={setGroup} options={[{value:'branch',label:t('تجميع حسب الفرع','Group by branch')},{value:'payment',label:t('تجميع حسب الدفع','Group by payment')}]}/><Segmented value={reportMode} onChange={v=>setReportMode(v as any)} options={[{value:'pivot',label:t('جدول','Table')},{value:'graph',label:t('رسم','Chart')}]}/></Space></div>
        {reportMode==='graph'?<div className="chart">{pivotRows.map(x=><button key={x.key} className="chart-row" onClick={()=>showGroup(x.key,x.label)}><span>{x.label}</span><span className="bar-track"><span className="bar" style={{width:Math.abs(filtersRun.type==='count'?x.count:x.net)/pivotMax*100+'%'}}/></span><bdi>{fmt(filtersRun.type==='count'?x.count:x.net)}</bdi></button>)}</div>:<div className="table-wrap"><Table rowKey="key" pagination={false} size="middle" dataSource={pivotRows} columns={[{title:t('المجموعة','Group'),dataIndex:'label',render:(_:any,x:any)=><button className="row-link" onClick={()=>showGroup(x.key,x.label)}>{x.label}</button>},{title:t('عدد الفواتير','Invoices'),dataIndex:'count',align:'end'},{title:t('صافي المبيعات','Net sales'),dataIndex:'net',align:'end',render:money},{title:t('المرتجعات','Returns'),dataIndex:'returned',align:'end'}]} summary={()=> <Table.Summary.Row><Table.Summary.Cell index={0}><b>{t('الإجمالي','Total')}</b></Table.Summary.Cell><Table.Summary.Cell index={1}>{fmt(visibleSales.length)}</Table.Summary.Cell><Table.Summary.Cell index={2}>{money(sum(visibleSales))}</Table.Summary.Cell><Table.Summary.Cell index={3}>{visibleSales.filter(x=>x.status==='returned').length}</Table.Summary.Cell></Table.Summary.Row>}/></div>}
       </>}
      </section>
      <footer>{t('مختبر تصميم بريمير · الأرقام والأسماء تجريبية · لا اتصال بقاعدة البيانات','Premier interface lab · synthetic records · no database connection')}</footer>
    </main>
   </div>
   </div>
   <Drawer open={filterOpen} onClose={()=>setFilterOpen(false)} title={t('خيارات الفلاتر','Filter options')} placement={mobile?'bottom':ar?'right':'left'} size={mobile?'large':'default'}><div className="mobile-drawer">{quickFilters}<Button type="primary" onClick={()=>setFilterOpen(false)}>{t('إغلاق','Done')}</Button></div></Drawer>
   <Drawer open={detailOpen} onClose={()=>setDetailOpen(false)} title={detailGroup?detailGroup.label:detail?(isSale(detail)?t('تفاصيل الفاتورة','Invoice details')+' #'+detail.id:t('تفاصيل الصنف','Item details')):''} placement={mobile?'bottom':ar?'left':'right'} size={mobile?'large':'default'}>{detailGroup&&<div className="details"><p className="muted">{detailGroup.records.length} {t('فاتورة في المجموعة','invoices in group')}</p>{detailGroup.records.map(x=><button key={x.id} className="record-card" onClick={()=>show(x)}><div className="record-head"><bdi>#{x.id}</bdi><b>{money(x.status==='returned'?-x.amount:x.amount)}</b></div><div className="record-meta">{x.customer} · {x.date}</div></button>)}</div>}{detail&&<div className="details"><div className="detail-top">{status(detail)}<b>{isSale(detail)?money(detail.status==='returned'?-detail.amount:detail.amount):fmt(detail.qty)}</b></div>{Object.entries(detail).filter(([key])=>key!=='status'&&key!=='amount').map(([key,value])=><div className="detail-row" key={key}><span>{({id:t('الرقم','Number'),date:t('التاريخ','Date'),branch:t('الفرع','Branch'),customer:t('العميل','Customer'),payment:t('الدفع','Payment'),cashier:t('نفذ العملية','Operator'),title:t('الصنف','Item'),warehouse:t('المخزن','Warehouse'),category:t('التصنيف','Category'),qty:t('الكمية','Quantity'),min:t('حد الطلب','Reorder level'),cost:t('التكلفة','Cost')} as Record<string,string>)[key]??key}</span><bdi>{key==='branch'?bLabel(String(value)):key==='payment'?pay(value as Sale['payment']):String(value)}</bdi></div>)}<p className="muted">{t('عرض تجريبي فقط، لا توجد حركة مالية حقيقية.','Preview only; no real transaction.')}</p></div>}</Drawer>
  </div>
 </ConfigProvider>
}
createRoot(document.getElementById('root')!).render(<App/>);
