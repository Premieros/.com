import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { QrManagement } from '@/features/qr/QrManagement';

const mocks = vi.hoisted(() => ({
  branchCode: vi.fn(),
  toDataURL: vi.fn(),
  print: vi.fn(),
}));
vi.mock('@/api', () => {
  const query = {
    select: () => query,
    eq: () => query,
    order: async () => ({ data: [], error: null }),
  };
  return { supabase: { from: () => query } };
});
vi.mock('@/api/domains/qr', () => ({
  qr: { branchCode: mocks.branchCode, configuration: async () => ({ data: [], error: null }) },
}));
vi.mock('qrcode', () => ({ toDataURL: mocks.toDataURL }));
vi.mock('@/features/qr/printCustomerOrderQr', () => ({ printCustomerOrderQr: mocks.print }));

const firstToken = 'a'.repeat(64);
const secondToken = 'b'.repeat(64);
const orderOrigin = 'https://com.sayedalaa82285.workers.dev';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.branchCode.mockImplementation(async ({ p_branch }) => ({
    data: p_branch === 'branch-one' ? firstToken : secondToken,
    error: null,
  }));
  mocks.toDataURL.mockResolvedValue('data:image/png;base64,aGVsbG8=');
  mocks.print.mockReturnValue(true);
});

it('prints and downloads the same customer QR without requesting or rendering it again', async () => {
  render(<QrManagement branchId="branch-one" />);
  fireEvent.click(screen.getByText('إعداد المنيو ورمز طلب العملاء'));
  fireEvent.click(screen.getByRole('button', { name: 'عرض رمز الفرع' }));
  const link = await screen.findByRole('link', { name: 'فتح رابط طلب العملاء' });
  const href = `${orderOrigin}/#/qr/${firstToken}`;
  expect(link).toHaveAttribute('href', href);
  expect(mocks.toDataURL).toHaveBeenCalledWith(href, { width: 400, margin: 3 });
  expect(screen.getByRole('link', { name: 'تحميل الرمز PNG' })).toHaveAttribute('download', 'premier-branch-branch-one.png');
  fireEvent.click(screen.getByRole('button', { name: 'طباعة رمز QR' }));
  fireEvent.click(screen.getByRole('button', { name: 'طباعة رمز QR' }));
  expect(mocks.print.mock.calls.map(([args]) => args.link)).toEqual([href, href]);
  expect(mocks.branchCode.mock.calls).toEqual([[{ p_branch: 'branch-one' }]]);
  expect(mocks.toDataURL).toHaveBeenCalledOnce();
  expect(screen.queryByRole('button', { name: 'عرض رمز الفرع' })).not.toBeInTheDocument();
});

it('clears the previous branch QR when switching branches and restores its permanent link on return', async () => {
  const { rerender } = render(<QrManagement branchId="branch-one" />);
  fireEvent.click(screen.getByText('إعداد المنيو ورمز طلب العملاء'));
  fireEvent.click(screen.getByRole('button', { name: 'عرض رمز الفرع' }));
  const firstLink = await screen.findByRole('link', { name: 'فتح رابط طلب العملاء' });
  expect(firstLink).toHaveAttribute('href', `${orderOrigin}/#/qr/${firstToken}`);

  rerender(<QrManagement branchId="branch-two" />);
  expect(screen.queryByRole('link', { name: 'فتح رابط طلب العملاء' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'عرض رمز الفرع' }));
  expect(await screen.findByRole('link', { name: 'فتح رابط طلب العملاء' })).toHaveAttribute('href', `${orderOrigin}/#/qr/${secondToken}`);

  rerender(<QrManagement branchId="branch-one" />);
  fireEvent.click(screen.getByRole('button', { name: 'عرض رمز الفرع' }));
  expect(await screen.findByRole('link', { name: 'فتح رابط طلب العملاء' })).toHaveAttribute('href', `${orderOrigin}/#/qr/${firstToken}`);
});
