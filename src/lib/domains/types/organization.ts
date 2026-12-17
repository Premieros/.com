export interface Organization {
  id: string;
  name: string;
  slug: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface Branch {
  id: string;
  name: string;
  name_en: string | null;
  address: string | null;
  phone: string | null;
  is_active: boolean;
  organization_id: string | null;
  created_at: string;
}

export type ThermalMediaWidth = 58 | 80;
export type CustomerReceiptLayout = 'standard' | 'compact';

export interface BranchSettings {
  receipt_commercial_registration?: string | null;
  receipt_tax_registration?: string | null;
  customer_receipt_width_mm?: ThermalMediaWidth | null;
  customer_receipt_layout?: CustomerReceiptLayout | null;
  kitchen_receipt_width_mm?: ThermalMediaWidth | null;
  kitchen_receipt_heading?: string | null;
  branch_id: string;
  receipt_header: string | null;
  receipt_footer: string | null;
  logo_url: string | null;
  tax_rate: number | null;
  tax_enabled: boolean | null;
  currency: string | null;
  low_stock_threshold: number | null;
  allow_negative_stock?: boolean | null;
  manual_transfer_enabled?: boolean;
  instapay_handle?: string | null;
  bank_transfer_details?: string | null;
  business_day_mode: 'fixed_time' | 'shift_span';
  business_day_start: string;
  business_day_end: string;
  auto_close_shift_at_day_end: boolean;
  main_area_table_count: number;
  created_at: string;
  updated_at: string;
}

export interface Settings {
  id: string;
  /** Runtime branch-only receipt branding; never written to global settings. */
  receiptLogoSrc?: string | null;
  receiptCommercialRegistration?: string | null;
  receiptTaxRegistration?: string | null;
  customerReceiptWidthOverride?: ThermalMediaWidth | null;
  customerReceiptLayout?: CustomerReceiptLayout | null;
  kitchenReceiptWidthOverride?: ThermalMediaWidth | null;
  kitchenReceiptHeading?: string | null;
  store_name: string;
  store_name_en: string | null;
  store_address: string | null;
  store_phone: string | null;
  currency: string;
  tax_rate: number;
  tax_enabled: boolean;
  allow_negative_stock?: boolean;
  manual_transfer_enabled?: boolean;
  instapay_handle?: string | null;
  bank_transfer_details?: string | null;
  receipt_footer: string | null;
  receipt_header: string | null;
  logo_url: string | null;
  language: string;
  theme: string;
  brand_color: string | null;
  pos_default_payment_method: string;
  pos_barcode_autofocus: boolean;
  pos_line_discount: boolean;
  invoice_prefix: string;
  invoice_next_number: number;
  invoice_decimal_places: number;
  receipt_width_mm: number;
  receipt_copies: number;
  receipt_auto_print: boolean;
  receipt_show_tax: boolean;
  receipt_show_qr: boolean;
  low_stock_threshold: number;
  created_at: string;
  updated_at: string;
}
