import {render,screen,fireEvent,waitFor} from '@testing-library/react';
import {describe,it,expect,vi,beforeEach} from 'vitest';
import {OrganizationAddonSettings} from '@/features/admin/components/OrganizationAddonSettings';
const {load,save,notify}=vi.hoisted(()=>({load:vi.fn(),save:vi.fn(),notify:vi.fn()}));
vi.mock('@/core/modules/organizationAddons',()=>({getOrgAddons:load,setOrgAddon:save}));
vi.mock('@/core/modules/OrganizationModulesContext',()=>({notifyOrganizationRuntimeChanged:notify}));
const pilot={feature_key:'incoming_cheques',branch_id:'p',name_ar:'الشيكات',name_en:'Cheques',branch_name:'Pilot',admitted:true,active:true,enabled:false};
const foreign={...pilot,branch_id:'f',branch_name:'Other',admitted:false};
describe('organization branch feature settings',()=>{
 beforeEach(()=>{vi.resetAllMocks()});
 it('only toggles the admitted branch, with one write and verified fresh readback',async()=>{
   load.mockResolvedValueOnce([pilot,foreign]).mockResolvedValueOnce([{...pilot,enabled:true},foreign]);
   let finish!:()=>void;
   save.mockImplementation(()=>new Promise<void>(resolve=>finish=resolve));
   render(<OrganizationAddonSettings organizationId="test" ar={false}/>);
   const button=await screen.findByRole('button',{name:'Cheques — Pilot'});
   expect(screen.getByRole('button',{name:'Cheques — Other'})).toBeDisabled();
   fireEvent.click(button);fireEvent.click(button);
   expect(save).toHaveBeenCalledTimes(1);
   expect(save).toHaveBeenCalledWith('test',pilot,true);expect(button).toBeDisabled();
   finish();
   await waitFor(()=>expect(button).toHaveTextContent('Enabled'));
   expect(notify).toHaveBeenCalledTimes(1);
 });
 it('after ambiguous write requires a fresh read instead of another mutation',async()=>{
   load.mockResolvedValue([pilot,foreign]);save.mockRejectedValue(Error('timeout'));
   render(<OrganizationAddonSettings organizationId="test" ar={false}/>);
   fireEvent.click(await screen.findByRole('button',{name:'Cheques — Pilot'}));
   await screen.findByRole('alert');
   expect(screen.queryByRole('button',{name:'Cheques — Pilot'})).not.toBeInTheDocument();
   fireEvent.click(screen.getByRole('button',{name:'Refresh features'}));
   await screen.findByRole('button',{name:'Cheques — Pilot'});
   expect(save).toHaveBeenCalledTimes(1);
 });
});
