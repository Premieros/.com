import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';

type Geometry={left:number;top:number;width:number;maxHeight:number};
/** A viewport-clamped, portaled report dropdown; scroll rail ancestors cannot clip it. */
export function ReportAnchoredPopover({open,anchor,onClose,title,children,width=320,rtl=false}:{
  open:boolean; anchor:RefObject<HTMLElement | null>; onClose:()=>void; title:string; children:ReactNode; width?:number; rtl?:boolean;
}){
  const panel=useRef<HTMLDivElement>(null);
  const dismiss=useRef(onClose);
  dismiss.current=onClose;
  const [geometry,setGeometry]=useState<Geometry|null>(null);
  useLayoutEffect(()=>{
    if(!open||!anchor.current||!panel.current)return;
    const trigger=anchor.current,node=panel.current;
    let frame=0;
    function position(){
      const rect=trigger.getBoundingClientRect(),view=window.visualViewport;
      const leftBound=view?.offsetLeft??0,topBound=view?.offsetTop??0;
      const viewportWidth=view?.width??window.innerWidth,viewportHeight=view?.height??window.innerHeight;
      const gap=6,margin=8;
      const actualWidth=Math.min(width,Math.max(1,viewportWidth-margin*2));
      const rawLeft=rtl?rect.right-actualWidth:rect.left;
      const left=Math.max(leftBound+margin,Math.min(rawLeft,leftBound+viewportWidth-actualWidth-margin));
      const below=Math.max(0,topBound+viewportHeight-rect.bottom-gap-margin);
      const above=Math.max(0,rect.top-topBound-gap-margin);
      const desired=Math.min(Math.max(120,node.scrollHeight),viewportHeight-margin*2);
      const placeBelow=below>=Math.min(desired,300)||below>=above;
      const available=placeBelow?below:above;
      const maxHeight=Math.min(viewportHeight-margin*2,Math.max(available,Math.min(desired,viewportHeight-margin*2)));
      const height=Math.min(desired,maxHeight);
      const candidate=placeBelow?rect.bottom+gap:rect.top-gap-height;
      const top=Math.max(topBound+margin,Math.min(candidate,topBound+viewportHeight-height-margin));
      setGeometry(old=>old?.left===left&&old.top===top&&old.width===actualWidth&&old.maxHeight===maxHeight?old:{left,top,width:actualWidth,maxHeight});
    }
    const schedule=()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(position);};
    position();
    const focusFrame=requestAnimationFrame(()=>node.focus({preventScroll:true}));
    const onOutside=(event:PointerEvent)=>{
      if(event.target instanceof Node&&!node.contains(event.target)&&!trigger.contains(event.target))dismiss.current();
    };
    const onKeyboard=(event:KeyboardEvent)=>{
      if(event.key==='Escape'){
        event.preventDefault();event.stopPropagation();dismiss.current();return;
      }
      if(event.key!=='Tab')return;
      const controls=[...node.querySelectorAll<HTMLElement>('button,input,select,textarea,a[href],summary,[tabindex]')]
        .filter(element=>element.tabIndex>=0&&!element.matches(':disabled')&&element.getClientRects().length>0);
      const first=controls[0],last=controls[controls.length-1],focused=document.activeElement;
      if(!first||!last){event.preventDefault();return;}
      if(focused===node||!node.contains(focused)||focused===(event.shiftKey?first:last)){
        event.preventDefault();(event.shiftKey?last:first).focus();
      }
    };
    const observer=typeof ResizeObserver==='undefined'?null:new ResizeObserver(schedule);
    observer?.observe(node);observer?.observe(trigger);
    document.addEventListener('pointerdown',onOutside,true);
    document.addEventListener('keydown',onKeyboard,true);
    document.addEventListener('scroll',schedule,true);
    window.addEventListener('resize',schedule);
    window.visualViewport?.addEventListener('resize',schedule);
    window.visualViewport?.addEventListener('scroll',schedule);
    return ()=>{
      cancelAnimationFrame(frame);cancelAnimationFrame(focusFrame);observer?.disconnect();
      document.removeEventListener('pointerdown',onOutside,true);
      document.removeEventListener('keydown',onKeyboard,true);
      document.removeEventListener('scroll',schedule,true);
      window.removeEventListener('resize',schedule);
      window.visualViewport?.removeEventListener('resize',schedule);
      window.visualViewport?.removeEventListener('scroll',schedule);
      if(trigger.isConnected)trigger.focus({preventScroll:true});
    };
  },[open,anchor,width,rtl]);
  if(!open)return null;
  return createPortal(<div ref={panel} role="dialog" aria-label={title} tabIndex={-1} dir={rtl?'rtl':'ltr'}
    className="report-anchored-popover"
    style={{position:'fixed',left:geometry?.left??8,top:geometry?.top??8,width:geometry?.width??width,
      maxHeight:geometry?.maxHeight??'calc(100dvh - 16px)',visibility:geometry?'visible':'hidden'}}>
    {children}
  </div>,document.body);
}
