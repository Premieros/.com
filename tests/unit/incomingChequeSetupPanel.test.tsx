import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {IncomingChequeSetupPanel} from '@/features/accounting/components/IncomingChequeSetupPanel';
import {parseChequeSetupPage,parseChequePilotState} from '@/features/accounting/services/incomingChequeSetup';

const branch='10000000-0000-4000-8000-000000000001',party='10000000-0000-4000-8000-000000000002',holding='10000000-0000-4000-8000-000000000003',other='10000000-0000-4000-8000-000000000004';
const initial={branch_id:branch,party_account_id:party,holding_account_id:null,ready:false,locked:false,has_more:false,next_id:null,rows:[{id:holding,branch_id:branch,code:'1234',name:'Dedicated holding'}]};
const configured={...initial,ready:true,holding_account_id:holding};
const ack={configured:true,branch_id:branch,party_account_id:party,holding_account_id:holding};
afterEach(cleanup);
it('rejects foreign account, invalid pagination and a locked choice list',()=>{
  expect(parseChequeSetupPage(initial,branch,null)).toEqual(initial);
  expect(parseChequeSetupPage({...initial,rows:[{...initial.rows[0],branch_id:other}]},branch,null)).toBeNull();
  expect(parseChequeSetupPage({...initial,has_more:true,next_id:holding},branch,null)).toBeNull();
  expect(parseChequeSetupPage({...initial,locked:true},branch,null)).toBeNull();
});
it('requires explicit selection, locks duplicate save and waits for exact readback',async()=>{
  let finish!:(v:unknown)=>void;
  const loaders={load:vi.fn().mockResolvedValueOnce(initial).mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve})),configure:vi.fn().mockResolvedValue(ack)};
  const ready=vi.fn();
  render(<IncomingChequeSetupPanel branch={branch} ar={false} loaders={loaders} onReady={ready}/>);
  const select=await screen.findByRole('combobox',{name:'Dedicated cheque account'});
  const button=screen.getByRole('button',{name:'Save cheque account'});
  expect(button).toBeDisabled();
  fireEvent.change(select,{target:{value:holding}});
  fireEvent.click(button);fireEvent.click(button);
  expect(loaders.configure).toHaveBeenCalledTimes(1);
  expect(loaders.configure).toHaveBeenCalledWith(branch,holding);
  await waitFor(()=>expect(loaders.load).toHaveBeenCalledTimes(2));
  expect(screen.queryByText('Cheque account verified and saved')).not.toBeInTheDocument();
  await act(async()=>finish(configured));
  expect(await screen.findByText('Cheque account verified and saved')).toBeInTheDocument();
  expect(ready).toHaveBeenLastCalledWith(true);
});
it('does not allow automatic repeat on unknown result; fresh read can resolve saved state',async()=>{
  const loaders={load:vi.fn().mockResolvedValueOnce(initial).mockResolvedValueOnce(configured),configure:vi.fn().mockRejectedValue(Error('timeout'))};
  const ready=vi.fn();
  render(<IncomingChequeSetupPanel branch={branch} ar={false} loaders={loaders} onReady={ready}/>);
  fireEvent.change(await screen.findByRole('combobox'),{target:{value:holding}});
  fireEvent.click(screen.getByRole('button',{name:'Save cheque account'}));
  expect(await screen.findByRole('alert')).toHaveTextContent('Configuration not confirmed');
  expect(ready).toHaveBeenLastCalledWith(false);
  expect(loaders.configure).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button',{name:'Check configuration'}));
  expect(await screen.findByText('Cheque account configured')).toBeInTheDocument();
  expect(loaders.configure).toHaveBeenCalledTimes(1);
  expect(ready).toHaveBeenLastCalledWith(true);
});

it('pilot state accepts only booleans for the exact branch and no account details',()=>{
  const state={branch_id:branch,enabled:false,configured:true};
  expect(parseChequePilotState(state,branch)).toEqual(state);
  expect(parseChequePilotState({...state,branch_id:other},branch)).toBeNull();
  expect(parseChequePilotState({...state,enabled:'false'},branch)).toBeNull();
  expect(parseChequePilotState({...state,holding_account_id:holding},branch)).toBeNull();
});
