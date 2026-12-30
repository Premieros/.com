import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useQrNotificationTone } from '@/features/qr/useQrNotificationTone';
const audio={oscillators:vi.fn(),ramp:vi.fn(),resume:vi.fn(),close:vi.fn(),start:vi.fn(),stop:vi.fn()};
let allowResume=true;
let hangWhileBlocked=false;
class FakeAudio {
 state='suspended';currentTime=0;destination={};
 async resume(){audio.resume();if(allowResume)this.state='running';else if(hangWhileBlocked)await new Promise<void>(()=>{});}
 async close(){this.state='closed';audio.close();}
 createOscillator(){audio.oscillators();return {type:'sine',frequency:{value:0},connect:vi.fn(),start:audio.start,stop:audio.stop,disconnect:vi.fn(),onended:null};}
 createGain(){return {gain:{setValueAtTime:vi.fn(),linearRampToValueAtTime:audio.ramp,exponentialRampToValueAtTime:vi.fn()},connect:vi.fn(),disconnect:vi.fn()};}
}
function TestTone({count,mode='repeat',enabled=true,scope=''}:{count:number;mode?:'repeat'|'once';enabled?:boolean;scope?:string}){const tone=useQrNotificationTone(count,enabled,mode,scope);return <><span>{tone.ready?'ready':'gesture needed'}</span><button type="button" data-kds-bell-control onClick={()=>void tone.preview()}>Preview sound</button></>;}
describe('customer order notification audio',()=>{
 beforeEach(()=>{allowResume=true;hangWhileBlocked=false;vi.useFakeTimers();vi.stubGlobal('AudioContext',FakeAudio);audio.oscillators.mockClear();audio.ramp.mockClear();audio.resume.mockClear();audio.close.mockClear();audio.start.mockClear();audio.stop.mockClear();});
 afterEach(()=>{cleanup();vi.useRealTimers();vi.unstubAllGlobals();});
 it('waits for a gesture, repeats while pending and stops after processing or unmount',async()=>{
  const view=render(<TestTone count={1}/>);expect(audio.oscillators).not.toHaveBeenCalled();
  await act(async()=>{fireEvent.pointerDown(window);});expect(screen.getByText('ready')).toBeInTheDocument();expect(audio.oscillators).toHaveBeenCalledTimes(2);
  expect(audio.ramp).toHaveBeenCalledWith(0.2, expect.any(Number));
  act(()=>vi.advanceTimersByTime(7000));expect(audio.oscillators).toHaveBeenCalledTimes(4);
  view.rerender(<TestTone count={0}/>);act(()=>vi.advanceTimersByTime(20000));expect(audio.oscillators).toHaveBeenCalledTimes(4);
  view.unmount();expect(audio.close).toHaveBeenCalledTimes(1);
 });
 it('plays one sample only on explicit preview without a pending order or later repeat',async()=>{
  render(<TestTone count={0}/>);
  await act(async()=>{fireEvent.pointerDown(window);});
  expect(audio.oscillators).not.toHaveBeenCalled();
  await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Preview sound'}));});
  expect(audio.oscillators).toHaveBeenCalledTimes(2);
  act(()=>vi.advanceTimersByTime(21000));
  expect(audio.oscillators).toHaveBeenCalledTimes(2);
 });
 it('rings three nonoverlapping times for a new kitchen order and never repeats on polls',async()=>{
  const view=render(<TestTone count={0} mode="once"/>);
  await act(async()=>{fireEvent.pointerDown(window);});
  expect(audio.oscillators).toHaveBeenCalledTimes(0);
  view.rerender(<TestTone count={1} mode="once"/>);
  expect(audio.oscillators).toHaveBeenCalledTimes(3);
  expect(audio.ramp).toHaveBeenCalledTimes(3);
  const starts=audio.start.mock.calls.map(([at])=>at as number);
  const stops=audio.stop.mock.calls.map(([at])=>at as number);
  expect(starts).toEqual([0,0.48,0.96]);
  stops.forEach((stop,index)=>{
   expect(stop-starts[index]).toBeCloseTo(0.33);
   if(index<2) expect(stop).toBeLessThan(starts[index+1]);
  });
  expect(audio.ramp).toHaveBeenCalledWith(0.5, expect.any(Number));
  view.rerender(<TestTone count={1} mode="once"/>);
  act(()=>vi.advanceTimersByTime(21000));
  expect(audio.oscillators).toHaveBeenCalledTimes(3);
  view.rerender(<TestTone count={2} mode="once"/>);
  expect(audio.oscillators).toHaveBeenCalledTimes(6);
  expect(audio.start.mock.calls[3][0]).toBeGreaterThan(stops[2]);
  view.unmount();
 });
 it('uses the actual click gesture even when touch pointerdown and autoplay do not unlock audio',async()=>{
  allowResume=false;
  const view=render(<TestTone count={0} mode="once"/>);
  await act(async()=>{fireEvent.pointerDown(window,{pointerType:'touch'});});
  expect(screen.getByText('gesture needed')).toBeInTheDocument();
  view.rerender(<TestTone count={1} mode="once"/>);
  expect(audio.oscillators).not.toHaveBeenCalled();
  allowResume=true;
  await act(async()=>{fireEvent.click(window);});
  expect(screen.getByText('ready')).toBeInTheDocument();
  expect(audio.oscillators).toHaveBeenCalledTimes(3);
  view.rerender(<TestTone count={1} mode="once"/>);
  expect(audio.oscillators).toHaveBeenCalledTimes(3);
 });
 it('explicit first preview acknowledges a pending kitchen batch without a second overlapping ring',async()=>{
  allowResume=false;
  const view=render(<TestTone count={0} mode="once"/>);
  await act(async()=>{});
  view.rerender(<TestTone count={1} mode="once"/>);
  expect(audio.oscillators).not.toHaveBeenCalled();
  allowResume=true;
  await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Preview sound'}));});
  expect(audio.oscillators).toHaveBeenCalledTimes(3);
  view.rerender(<TestTone count={1} mode="once"/>);
  expect(audio.oscillators).toHaveBeenCalledTimes(3);
 });
 it('never replays muted or retired station signals on enabling or switching station',async()=>{
  const view=render(<TestTone count={0} mode="once" enabled={false} scope="a"/>);
  view.rerender(<TestTone count={1} mode="once" enabled={false} scope="a"/>);
  view.rerender(<TestTone count={1} mode="once" enabled scope="a"/>);
  await act(async()=>{fireEvent.pointerDown(window);});
  expect(audio.oscillators).not.toHaveBeenCalled();
  view.rerender(<TestTone count={2} mode="once" enabled scope="a"/>);
  expect(audio.oscillators).toHaveBeenCalledTimes(3);
  view.rerender(<TestTone count={2} mode="once" enabled scope="b"/>);
  expect(audio.oscillators).toHaveBeenCalledTimes(3);
  view.rerender(<TestTone count={3} mode="once" enabled scope="b"/>);
  expect(audio.oscillators).toHaveBeenCalledTimes(6);
 });
 it('allows a new deliberate retry when the earlier blocked resume never settles',async()=>{
  allowResume=false;hangWhileBlocked=true;
  render(<TestTone count={1} mode="once"/>);
  await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Preview sound'}));});
  expect(audio.oscillators).not.toHaveBeenCalled();
  allowResume=true;
  await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Preview sound'}));});
  expect(audio.oscillators).toHaveBeenCalledTimes(3);
 });
});
