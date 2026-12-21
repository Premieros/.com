// Supabase OAuth redirect lands at a real pathname, not the normal hash router.
// Use the original login screen and authorization server's verified request.
import { useState, useEffect } from 'react';
import { HashRouter } from 'react-router-dom';
import type { OAuthAuthorizationDetails } from '@supabase/supabase-js';
import { AuthProvider, useAuth } from '@/context/AuthContext';
import { LanguageProvider, useLanguage } from '@/context/LanguageContext';
import { ThemeProvider } from '@/context/ThemeContext';
import { ToastProvider } from '@/components/Toast';
import { LoginPage } from '@/features/auth/pages/LoginPage';
import { Logo } from '@/components/Logo';
import { Button } from '@/components/Button';
import { supabase } from '@/api';

function Consent() {
  const {session,user,loading,signOut}=useAuth();
  const {lang}=useLanguage();
  const ar=lang==='ar';
  const authorizationId=new URLSearchParams(window.location.search).get('authorization_id');
  const [details,setDetails]=useState<OAuthAuthorizationDetails|null>(null);
  const [failure,setFailure]=useState(false);
  const [busy,setBusy]=useState(false);
  useEffect(()=>{
    if(!authorizationId||!session?.user.id||!user?.id)return;
    let active=true;
    setDetails(null);setFailure(false);
    void supabase.auth.oauth.getAuthorizationDetails(authorizationId).then(({data,error})=>{
      if(!active)return;
      if(error||!data){setFailure(true);return;}
      if('authorization_id' in data) {
        if(data.user.id!==user.id){setFailure(true);return;}
        setDetails(data);
      } else {
        // Previously granted authorization is returned by the trusted auth server.
        window.location.assign(data.redirect_url);
      }
    }).catch(()=>{if(active)setFailure(true);});
    return ()=>{active=false;};
  },[session?.user.id,user?.id,authorizationId]);
  async function decide(allow:boolean){
    if(!details||details.user.id!==user?.id||busy)return;
    setBusy(true);setFailure(false);
    try{
      if(allow){
        const {data,error}=await supabase.rpc('premier_mcp_connections',{p_action:'enable',p_client_id:details.client.id});
        if(error||!data?.success)throw Error();
      }
      const response=allow?await supabase.auth.oauth.approveAuthorization(details.authorization_id,{skipBrowserRedirect:true})
        :await supabase.auth.oauth.denyAuthorization(details.authorization_id,{skipBrowserRedirect:true});
      if(response.error||!response.data?.redirect_url)throw Error();
      window.location.assign(response.data.redirect_url);
    }catch{setFailure(true);setBusy(false);}
  }
  if(!authorizationId)return <p className="p-8">{ar?'طلب ربط غير صالح.':'Invalid connection request.'}</p>;
  if(loading)return <p className="p-8">{ar?'جاري التحقق من الحساب…':'Checking account…'}</p>;
  if(!session||!user)return <LoginPage/>;
  return <main dir={ar?'rtl':'ltr'} className="flex min-h-screen items-center justify-center bg-ui-page p-4">
    <section className="w-full max-w-md space-y-4 rounded-2xl border border-ui-border bg-ui-surface p-5 text-ui-text shadow-sm">
      <Logo variant="horizontal" showTagline={false}/>
      <h1 className="text-xl font-bold">{ar?'السماح بالربط مع Premier':'Authorize Premier connection'}</h1>
      {failure&&<p role="alert" className="text-ui-danger">{ar?'تعذر تأكيد الربط. راجع الاتصال وحاول مجددًا من التطبيق.':'Authorization could not be confirmed. Restart from the client.'}</p>}
      {details?<><p className="break-all font-medium">{details.client.name}</p>
        <p className="break-all text-xs text-ui-muted" dir="ltr">{details.redirect_uri}</p>
        <p className="text-xs text-ui-muted">{ar?'صلاحيات تسجيل الدخول المطلوبة: ':'Requested sign-in scopes: '}<span dir="ltr">{details.scope}</span></p>
        <p>{ar?'سيستطيع التطبيق استخدام أدوات بريمير ضمن صلاحيات حسابك الحالية، بما فيها تسجيل الحركات المالية إن كانت مسموحة لك.':'This client can use Premier tools with your existing account permissions, including recording authorized financial transactions.'}</p>
        <p className="text-sm font-medium">{user.full_name||user.email} · {user.role==='super_admin'?(ar?'مدير النظام — صلاحيات متقدمة':'Super Admin — advanced permissions'):user.role}</p>
        <p className="text-sm">{ar?'اعتمد فقط تطبيقًا تعرفه وتثق به. يمكنك إلغاء الربط من إعدادات الحساب.':'Authorize only a client you know and trust. Revoke access in account settings.'}</p>
        <div className="flex gap-2"><Button disabled={busy} onClick={()=>void decide(true)}>{ar?'اعتماد الربط':'Authorize'}</Button><Button variant="secondary" disabled={busy} onClick={()=>void decide(false)}>{ar?'رفض':'Deny'}</Button></div>
      </>:!failure?<p>{ar?'جاري تحميل طلب الربط…':'Loading authorization request…'}</p>:null}
      <Button variant="secondary" disabled={busy} onClick={()=>void signOut()}>{ar?'تغيير الحساب':'Change account'}</Button>
    </section>
  </main>;
}
export function AiOAuthConsent(){
  return <ThemeProvider><LanguageProvider><AuthProvider><ToastProvider><HashRouter><Consent/></HashRouter></ToastProvider></AuthProvider></LanguageProvider></ThemeProvider>;
}
