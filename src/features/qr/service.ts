import { qr } from '@/api/domains/qr';

export interface QrModifierOption { id: string; name: string; name_en?: string | null; price_delta: number; is_default?: boolean }
export interface QrModifierGroup { id: string; name: string; name_en?: string | null; min_selections: number; max_selections: number; options: QrModifierOption[] }
export interface QrModifierSnapshot { group_id: string; group_name: string; group_name_en?: string | null; option_id: string; option_name: string; option_name_en?: string | null; price_delta: number }
export interface QrProduct { id: string; name: string; description?: string; price: number; image_url?: string; category_id?: string; category_name?: string; modifier_groups?: QrModifierGroup[] }
export interface QrTable { id: string; name: string; busy: boolean }
export interface QrAppearance { brand_name?: string; subtitle?: string; logo_url?: string; banner_image_url?: string; banner_text?: string }
export interface QrSettings { enabled: boolean; checkin_enabled?: boolean; recovery_pin_enabled?: boolean; appearance: QrAppearance; reviewer_roles: string[] }
export interface QrItem { product_id: string; quantity: number; price: number; notes: string; name?: string; modifier_option_ids?: string[]; modifiers_snapshot?: QrModifierSnapshot[] }
export type GuestOrderType = 'dine_in' | 'delivery' | 'pickup';
export interface GuestIdentity { has_delivery_address?: boolean; id: string; order_type: GuestOrderType; table_id: string | null; table_name: string; has_request: boolean; status: string; pin_set: boolean }
export interface StaffVisit { id: string; order_type: string; status: string; order_id?: string; name: string; phone: string; table_name: string; pin_locked: boolean }
export interface QrRequest { visit_id?: string; order_type?: string; customer_name?: string; customer_phone?: string; delivery_address?: string; has_photo?: boolean; photo_verified?: boolean; own_active_order_id?: string; own_active_table_id?: string; id: string; table_id: string | null; table_name: string; items: QrItem[]; created_at: string }
export interface GuestRequest { id: string; status: string; items: QrItem[]; created_at: string; requested_table: string; assigned_table?: string }
export interface GuestBill { delivery_fee_amount?: number | null; bill_confirmed?: boolean; dispatch_status?: string | null; has_unsent?: boolean; id: string; order_number: string; status: string; kitchen_status: string; payment_status: string; table_id: string; table_name: string; subtotal: number; discount_amount: number; discount_type: string; tax_amount: number; total: number; paid_amount: number; refunded_amount: number; balance: number; items: { name: string; quantity: number; unit_price: number; total: number; modifiers_snapshot?: QrModifierSnapshot[] }[] }
export interface ServiceCall { customer_name?: string; order_id?: string; id: string; kind: 'service' | 'check'; note: string; status: 'open' | 'acknowledged' | 'done'; table_name: string; created_at: string }
export interface GuestTracking { visit?: GuestIdentity & { closed?: boolean }; requests: GuestRequest[]; bills: GuestBill[]; calls: ServiceCall[] }

export async function qrInbox(branch: string): Promise<QrRequest[]> {
  const { data, error } = await qr.inbox({ p_branch: branch });
  if (error) throw error;
  return data as QrRequest[];
}
export async function qrDecide(id: string, accept: boolean, table?: string): Promise<{ status: string; order_id: string | null }> {
  const { data, error } = await qr.review({ p_id: id, p_accept: accept, p_table: table || null });
  if (error) throw error;
  if (!data) throw new Error('QR_EMPTY_RESPONSE');
  return data;
}
export { qrError } from './errors';

export interface GuestRating {
  eligible: boolean; submitted: boolean;
  overall?: number | null; food?: number | null; service?: number | null; note?: string | null;
}
export interface BranchRatingSummary {
  count: number; average: number | null;
  recent: { overall: number; food: number; service: number; note: string; created_at: string }[];
}

export interface QrCustomerOrderItem {
  name: string; quantity: string; price: string; notes: string;
  modifiers_snapshot?: Pick<QrModifierSnapshot, 'group_name' | 'group_name_en' | 'option_name' | 'option_name_en'>[];
}
export interface QrCustomerOrderHistory {
  id: string;
  created_at: string;
  status: string;
  order_type: string | null;
  table_name: string;
  order_number: string | null;
  order_status: string | null;
  paid_value: number | null;
  items: QrCustomerOrderItem[];
  items_truncated: boolean;
}
export interface QrCustomerRatingHistory {
  overall: number; food: number; service: number;
  note: string; created_at: string;
}
export interface QrCustomerServiceHistory {
  id: string; kind: 'service' | 'check'; status: string;
  note: string; table_name: string; created_at: string;
}
export interface QrCustomerPurchase {
  id: string; invoice_number: string; source_order_id: string;
  created_at: string; net_paid: number;
}
export interface QrCustomerHistory {
  id: string; branch_id: string; name: string; phone: string;
  total_spent: number; purchase_count: number;
  rating_count: number; average_rating: number | null;
  orders: QrCustomerOrderHistory[];
  purchases: QrCustomerPurchase[];
  ratings: QrCustomerRatingHistory[];
  service_history: QrCustomerServiceHistory[];
}
