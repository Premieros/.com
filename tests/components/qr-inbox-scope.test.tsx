import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
const mocks = vi.hoisted(() => ({ inbox: vi.fn(), decide: vi.fn(), navigate: vi.fn(), can: () => true }));
vi.mock('@/lib/permissions', () => ({ useCan: () => mocks.can }));
vi.mock('react-router-dom', () => ({ useNavigate: () => mocks.navigate }));
vi.mock('@/features/qr/service', () => ({ qrInbox: mocks.inbox, qrDecide: mocks.decide, qrError: () => 'Unavailable' }));
vi.mock('@/api/domains/qr', () => ({ qr: {ratings: vi.fn(async()=>({data:{count:0,average:null,recent:[]},error:null})), visits: vi.fn(async()=>({data:[],error:null})), photo: vi.fn(async()=>({data:"data:image/jpeg;base64,/9j/AAA",error:null})), handleCall: vi.fn(async()=>({error:null})), calls: vi.fn(async()=>({data:[]})), routing: vi.fn(async () => ({data:{tables:[{id:'t1',name:'Table A',busy:false},{id:'t2',name:'Table B',busy:false}],can_review:true}}))} }));
import { QrInbox } from '@/features/qr/QrInbox';
import { qr } from '@/api/domains/qr';

describe('QR inbox branch scope', () => {
  beforeEach(() => { cleanup(); mocks.inbox.mockReset(); mocks.decide.mockReset(); mocks.navigate.mockReset(); });
  it('localizes the staff dialog and keeps the assigned table when switching language', async () => {
    mocks.inbox.mockResolvedValue([{ id: 'request', table_id: 't1', table_name: 'Table A', items: [], created_at: '2026-11-14T00:00:00Z' }]);
    mocks.decide.mockRejectedValue({ message: 'QR_TABLE_BUSY' });
    const view = render(<QrInbox branchId="a" header lang="ar" />);
    fireEvent.click(await screen.findByRole('button', { name: 'طلبات العملاء الجديدة: 1' }));
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 't2' } });
    view.rerender(<QrInbox branchId="a" header lang="en" />);
    expect(screen.getByRole('dialog', { name: 'Customer orders and service requests' })).toHaveAttribute('dir', 'ltr');
    expect(screen.getByRole('combobox', { name: 'Assigned table Table A' })).toHaveValue('t2');
    fireEvent.click(screen.getByRole('button', { name: 'Accept customer order' }));
    await screen.findByText('Choose an available table in this branch.');
    expect(mocks.decide).toHaveBeenCalledWith('request', true, 't2');
  });
  it('does not navigate back to an old branch when an acceptance finishes after switching', async () => {
    mocks.inbox.mockResolvedValue([{ id: 'request', table_id: 't1', table_name: 'Table A', items: [], created_at: '2026-11-14T00:00:00Z' }]);
    let done: (value: unknown) => void = () => undefined;
    mocks.decide.mockImplementation(() => new Promise(resolve => { done = resolve; }));
    const view = render(<QrInbox key="a" branchId="a" />);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('1'));
    fireEvent.click(screen.getByRole('button', { name: /طلبات QR/ }));
    fireEvent.click(screen.getByRole('button', { name: 'قبول وفتح الفاتورة' }));
    expect(mocks.decide).toHaveBeenCalledWith('request', true, 't1');
    mocks.inbox.mockResolvedValue([]);
    view.rerender(<QrInbox key="b" branchId="b" />);
    done({ order_id: 'old-order', status: 'accepted' });
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('0'));
    expect(mocks.navigate).not.toHaveBeenCalled();
  });
  it('allows a follow-up on the private visit bill even when its table is occupied', async () => {
    vi.mocked(qr.routing).mockResolvedValueOnce({data:{tables:[{id:'t1',name:'Table A',busy:true},{id:'t2',name:'Table B',busy:true}],can_review:true},error:null});
    mocks.inbox.mockResolvedValue([{id:'follow-up',table_id:'t1',own_active_table_id:'t2',table_name:'Table A',items:[],created_at:'2026-11-14T00:00:00Z'}]);
    mocks.decide.mockResolvedValue({order_id:null,status:'accepted'});
    render(<QrInbox branchId="a"/>);await waitFor(()=>expect(screen.getByRole('status')).toHaveTextContent('1'));
    fireEvent.click(screen.getByRole('button',{name:/طلبات QR/}));expect(screen.getByLabelText('الطاولة المعتمدة Table A')).toHaveValue('t2');
    fireEvent.click(screen.getByRole('button',{name:'قبول وفتح الفاتورة'}));expect(mocks.decide).toHaveBeenCalledWith('follow-up',true,'t2');
  });
  it('acknowledges and completes service without leaving an unsaved POS cart', async () => {
    mocks.inbox.mockResolvedValue([]);
    vi.mocked(qr.calls).mockResolvedValueOnce({data:[{id:'call',kind:'service',note:'مناديل',status:'open',table_name:'Table A',created_at:'2026-11-14T00:00:00Z'}],error:null});
    render(<QrInbox branchId="a" readOnly/>);await waitFor(()=>expect(screen.getByRole('status')).toHaveTextContent('1 شيك وخدمة'));
    fireEvent.click(screen.getByRole('button',{name:/طلبات QR/}));fireEvent.click(screen.getByRole('button',{name:'استلام طلب الخدمة'}));
    await waitFor(()=>expect(screen.getByRole('status')).toHaveTextContent('0 شيك وخدمة'));
    expect(qr.handleCall).toHaveBeenCalledWith({p_id:'call',p_status:'acknowledged'});
    expect(screen.queryByText('تم إبلاغ العميل باستلام الطلب')).not.toBeInTheDocument();
    expect(mocks.navigate).not.toHaveBeenCalled();
  });
  it('keeps eligible orders actionable when the service-call feed alone fails', async () => {
    mocks.inbox.mockResolvedValue([{ id: 'request', order_type: 'delivery', items: [], created_at: '2026-11-14T00:00:00Z' }]);
    vi.mocked(qr.calls).mockRejectedValueOnce(new TypeError('network'));
    render(<QrInbox branchId="a" header lang="en"/>);
    fireEvent.click(await screen.findByRole('button', { name: 'New customer orders: 1' }));
    await screen.findByText('Service calls are temporarily unavailable.');
    expect(screen.getByRole('button', { name: 'Accept customer order' })).toBeEnabled();
  });
  it('never opens approval when the permission/table feed fails', async () => {
    mocks.inbox.mockResolvedValue([{ id: 'request', order_type: 'delivery', items: [], created_at: '2026-11-14T00:00:00Z' }]);
    vi.mocked(qr.routing).mockRejectedValueOnce(new TypeError('network'));
    render(<QrInbox branchId="a" header lang="en"/>);
    fireEvent.click(await screen.findByRole('button', { name: 'New customer orders: 1' }));
    await screen.findByText('Order acceptance is temporarily unavailable until table and permission data returns.');
    expect(screen.queryByRole('button', { name: 'Accept customer order' })).not.toBeInTheDocument();
  });
  it('accepts from the POS header without discarding a cart and opens the bill only after the workspace is saved', async () => {
    mocks.inbox.mockResolvedValue([{id:'request',table_id:'t1',own_active_table_id:'t1',table_name:'Table A',items:[],created_at:'2026-11-14T00:00:00Z'}]);
    mocks.decide.mockResolvedValue({order_id:'accepted-order',status:'accepted'});
    const view=render(<QrInbox branchId="a" header navigationBlocked workspaceTableId="t1"/>);
    await waitFor(()=>expect(screen.getByRole('status')).toHaveTextContent('1'));
    fireEvent.click(screen.getByRole('button',{name:'طلبات العملاء الجديدة: 1'}));
    expect(screen.getByRole('button',{name:'قبول طلب العميل'})).toBeDisabled();
    view.rerender(<QrInbox branchId="a" header navigationBlocked workspaceTableId="t2"/>);
    fireEvent.click(screen.getByRole('button',{name:'قبول طلب العميل'}));await screen.findByText('تم قبول طلب العميل.');
    expect(mocks.navigate).not.toHaveBeenCalled();expect(screen.getByRole('button',{name:'فتح حساب العميل المقبول'})).toBeDisabled();
    view.rerender(<QrInbox branchId="a" header navigationBlocked={false}/>);
    fireEvent.click(screen.getByRole('button',{name:'فتح حساب العميل المقبول'}));expect(mocks.navigate).toHaveBeenCalledWith('/pos/accepted-order',{state:{branchId:'a'}});
  });
  it('requires viewing and confirming the table photo before acceptance', async () => {
    mocks.inbox.mockResolvedValue([{id:'request',visit_id:'visit',has_photo:true,photo_verified:false,table_id:'t1',table_name:'Table A',items:[],created_at:'2026-11-14T00:00:00Z'}]);
    mocks.decide.mockResolvedValue({order_id:'order',status:'accepted'});
    render(<QrInbox branchId="a" header/>);await screen.findByRole('button',{name:'طلبات العملاء الجديدة: 1'});
    fireEvent.click(screen.getByRole('button',{name:'طلبات العملاء الجديدة: 1'}));expect(screen.getByRole('button',{name:'قبول طلب العميل'})).toBeDisabled();
    fireEvent.click(screen.getByRole('button',{name:'عرض صورة رقم الطاولة'}));await screen.findByAltText('صورة رقم طاولة العميل');
    fireEvent.click(screen.getByRole('button',{name:'تأكيد صورة الطاولة'}));await screen.findByText('تم تأكيد الصورة');
    fireEvent.click(screen.getByRole('button',{name:'قبول طلب العميل'}));expect(mocks.decide).toHaveBeenCalledWith('request',true,'t1');
  });
  it('accepts delivery with no table and protects the currently edited delivery bill', async () => {
    mocks.inbox.mockResolvedValue([{id:'delivery',order_type:'delivery',own_active_order_id:'own',table_id:null,table_name:'توصيل',items:[],created_at:'2026-11-14T00:00:00Z'}]);
    mocks.decide.mockResolvedValue({order_id:'own',status:'accepted'});
    const view=render(<QrInbox branchId="a" header navigationBlocked workspaceOrderId="own"/>);
    fireEvent.click(await screen.findByRole('button',{name:'طلبات العملاء الجديدة: 1'}));expect(screen.getByRole('button',{name:'قبول طلب العميل'})).toBeDisabled();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    view.rerender(<QrInbox branchId="a" header navigationBlocked={false} workspaceOrderId="own"/>);
    fireEvent.click(screen.getByRole('button',{name:'قبول طلب العميل'}));expect(mocks.decide).toHaveBeenCalledWith('delivery',true,undefined);
  });
});

