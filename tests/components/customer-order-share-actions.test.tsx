import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CustomerOrderShareActions } from '@/features/qr/CustomerOrderShareActions';
import { customerOrderShareLinks } from '@/features/qr/customerOrderShareLinks';
import { QrManagement } from '@/features/qr/QrManagement';
import { customerOrderQrUrl } from '@/features/qr/customerOrderQrUrl';

const mocks = vi.hoisted(() => ({
  branchCode: vi.fn(), configure: vi.fn(), configuration: vi.fn(),
  order: vi.fn(), eq: vi.fn(), select: vi.fn(), from: vi.fn(), qrImage: vi.fn()
}));
vi.mock('@/api', () => ({ supabase: { from: mocks.from } }));
vi.mock('@/api/domains/qr', () => ({ qr: { branchCode: mocks.branchCode, configure: mocks.configure, configuration: mocks.configuration } }));
vi.mock('qrcode', () => ({ toDataURL: mocks.qrImage }));
const first = customerOrderQrUrl('first', 'public-fixture-one');
const second = customerOrderQrUrl('second', 'public-fixture-two');
const bunker = customerOrderQrUrl('d56aae83-f1b3-4153-9224-87594500368d', 'public-fixture');
const image = 'data:image/png;base64,YQ==';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.from.mockReturnValue({ select: mocks.select });
  mocks.select.mockReturnValue({ eq: mocks.eq });
  mocks.eq.mockReturnValue({ eq: mocks.eq, order: mocks.order });
  mocks.order.mockResolvedValue({ data: [], error: null });
  mocks.configuration.mockResolvedValue({ data: [], error: null });
  mocks.qrImage.mockResolvedValue(image);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('customer order share controls', () => {
  it('keeps the exact public link in all controls and copies only on explicit click', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    render(<CustomerOrderShareActions link={first} />);
    expect(screen.getByLabelText('رابط طلب العملاء')).toHaveValue(first);
    expect(screen.getByRole('link', { name: 'فتح المتجر' })).toHaveAttribute('href', first);
    expect(new URL(screen.getByRole('link', { name: 'مشاركة واتساب' }).getAttribute('href')!).searchParams.get('text')).toBe(first);
    expect(new URL(screen.getByRole('link', { name: 'مشاركة فيسبوك' }).getAttribute('href')!).searchParams.get('u')).toBe(first);
    expect(screen.getByRole('link', { name: 'مشاركة فيسبوك' })).toHaveAttribute('rel', 'noopener noreferrer');
    expect(writeText).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'نسخ الرابط' }));
    await screen.findByText('تم نسخ رابط طلب العملاء.');
    expect(writeText).toHaveBeenCalledExactlyOnceWith(first);
  });
  it('shows the exact selectable link and never claims success when clipboard access fails', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } });
    render(<CustomerOrderShareActions link={bunker} />);
    fireEvent.click(screen.getByRole('button', { name: 'نسخ الرابط' }));
    await screen.findByText('تعذر النسخ تلقائيًا. حدد الرابط وانسخه يدويًا.');
    expect(screen.getByLabelText('رابط طلب العملاء')).toHaveValue(bunker);
    expect(screen.queryByText('تم نسخ رابط طلب العملاء.')).toBeNull();
  });
  it('rejects staff/private/foreign links and retains BUNKER custom public origin', () => {
    expect(customerOrderShareLinks(bunker).whatsapp).toBe('https://wa.me/?text=' + encodeURIComponent(bunker));
    for (const unsafe of ['https://premieros.pages.dev/#/dashboard', 'https://premieros.pages.dev/#/login', 'https://evil.example/#/qr/test', 'http://premieros.pages.dev/#/qr/test', 'https://premieros.pages.dev/?access_token=secret#/qr/test']) {
      expect(() => customerOrderShareLinks(unsafe)).toThrow();
    }
  });
  it('does not surface a previous branch link after switching, even on a late response', async () => {
    let finish!: (value: { data: string; error: null }) => void;
    mocks.branchCode.mockImplementation(({ p_branch }) => p_branch === 'first'
      ? new Promise(resolve => { finish = resolve; })
      : Promise.resolve({ data: 'public-fixture-two', error: null }));
    const view = render(<QrManagement branchId="first" />);
    const generate = () => screen.getByRole('button', { name: 'إنشاء / عرض رمز الفرع الثابت', hidden: true });
    await waitFor(() => expect(generate()).toBeEnabled());
    fireEvent.click(generate());
    expect(mocks.branchCode).toHaveBeenCalledWith({ p_branch: 'first' });
    view.rerender(<QrManagement branchId="second" />);
    // The previous pending result must never become a shareable link.
    await act(async () => finish({ data: 'public-fixture-one', error: null }));
    expect(screen.queryByLabelText('رابط طلب العملاء')).toBeNull();
    await waitFor(() => expect(generate()).toBeEnabled());
    fireEvent.click(generate());
    await waitFor(() => expect(screen.getByLabelText('رابط طلب العملاء')).toHaveValue(second));
    expect(mocks.configure).not.toHaveBeenCalled();
  });
});
