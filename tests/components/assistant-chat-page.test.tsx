import {render,screen,fireEvent,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {MemoryRouter} from 'react-router-dom';
vi.mock('@/context/AuthContext',()=>({useAuth:()=>({user:{id:'actor-a'},session:{access_token:'synthetic.token.value'}})}));
vi.mock('@/context/LanguageContext',()=>({useLanguage:()=>({lang:'en'})}));
vi.mock('@/hooks/useBranches',()=>({useBranches:()=>({branches:[{id:'branch-a',name:'Branch A',is_active:true},{id:'branch-b',name:'Branch B',is_active:true}]})}));
import {AssistantChatPage} from '@/features/ai/AssistantChatPage';
afterEach(()=>{vi.unstubAllGlobals();sessionStorage.clear();});
it('requires consent, confirms explicitly once, and recovers an uncertain operation after remount',async()=>{
  const f=vi.fn()
    .mockResolvedValueOnce(Response.json({success:true,kind:'proposal',tool:'open_shift',args:{},proposal:'signed-fixture',operation_id:'op-fixture'}))
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(Response.json({success:true,kind:'outcome',operation_id:'op-fixture',result:{success:true,id:'saved-fixture'}}));
  vi.stubGlobal('fetch',f);
  const mount=()=>render(<MemoryRouter><AssistantChatPage/></MemoryRouter>);
  const initial=mount();
  fireEvent.change(screen.getByTestId('assistant-branch'),{target:{value:'branch-a'}});
  fireEvent.change(screen.getByLabelText('Your request'),{target:{value:'Open a shift'}});
  expect(screen.getByRole('button',{name:'Send request'})).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button',{name:'Send request'}));
  await screen.findByText('Review the exact proposed operation');
  expect(f).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button',{name:'Execute operation'}));
  await screen.findByText('Result not confirmed. Check the operation status; do not submit again.');
  expect(f).toHaveBeenCalledTimes(2);
  expect(JSON.parse(f.mock.calls[1][1].body)).toEqual({action:'confirm',branch_id:'branch-a',proposal:'signed-fixture'});
  initial.unmount();
  mount();
  fireEvent.change(screen.getByTestId('assistant-branch'),{target:{value:'branch-b'}});
  expect(screen.queryByRole('button',{name:'Check operation status'})).not.toBeInTheDocument();
  fireEvent.change(screen.getByTestId('assistant-branch'),{target:{value:'branch-a'}});
  fireEvent.click(screen.getByRole('button',{name:'Check operation status'}));
  await screen.findByText('Confirmed system result');
  expect(JSON.parse(f.mock.calls[2][1].body)).toEqual({action:'status',branch_id:'branch-a',operation_id:'op-fixture'});
  await waitFor(()=>expect(screen.queryByRole('button',{name:'Check operation status'})).not.toBeInTheDocument());
  expect(f).toHaveBeenCalledTimes(3);
});
