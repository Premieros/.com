import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useQrNotificationTone } from '@/features/qr/useQrNotificationTone';
const audio={oscillators:vi.fn(),ramp:vi.fn(),resume:vi.fn(),close:vi.fn(),start:vi.fn(),stop:vi.fn()};
class FakeAudio {
 state='suspended';currentTime=0;destination={};
 async resume(){this.state='running';audio.resume();}
 async close(){this.state='closed';audio.close();}
 createOscillator(){audio.oscillators();return {type:'sine',frequency:{value:0},connect:vi.fn(),start:audio.start,stop:audio.stop,disconnect:vi.fn(),onended:null};}
 createGain(){return {gain:{setValueAtTime:vi.fn(),linearRampToValueAtTime:audio.ramp,exponentialRampToValueAtTime:vi.fn()},connect:vi.fn(),disconnect:vi.fn()};}
}
function TestTone({count,mode='repeat'}:{count:number;mode?:'repeat'|'once'}){const tone=useQrNotificationTone(count,true,mode);return <><span>{tone.ready?'ready':'gesture needed'}</span><button type="button" onClick={()=>void tone.preview()}>Preview sound</button></>;}
describe('customer order notification audio',()=>{
 beforeEach(()=>{vi.useFakeTimers();vi.stubGlobal('AudioContext',FakeAudio);audio.oscillators.mockClear();audio.ramp.mockClear();audio.resume.mockClear();audio.close.mockClear();audio.start.mockClear();audio.stop.mockClear();});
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
  view.unmount();
 });
});
