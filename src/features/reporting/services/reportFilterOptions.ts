import { supabase } from '@/api';

type ReportFilterOptionFlags = {
  warehouse: boolean;
  cashier: boolean;
  customer: boolean;
  supplier: boolean;
  product: boolean;
  category: boolean;
  table: boolean;
};

type ReportFilterOptions = {
  warehouses: { id: string; name: string }[];
  cashiers: { id: string; full_name: string | null; email: string | null }[];
  customers: { id: string; name: string; name_en: string | null }[];
  suppliers: { id: string; name: string; name_en: string | null }[];
  products: { id: string; name: string; name_en: string | null }[];
  categories: { id: string; name: string; name_en: string | null }[];
  tables: { id: string; name: string }[];
};

export async function loadReportFilterOptions(branchIds: string[], flags: ReportFilterOptionFlags): Promise<ReportFilterOptions> {
  const [warehouses, cashiers, customers, suppliers, products, categories, tables] = await Promise.all([
    flags.warehouse
      ? supabase.from('warehouses').select('id, name').in('branch_id', branchIds)
      : Promise.resolve({ data: [], error: null }),
    flags.cashier
      ? supabase.from('users').select('id, full_name, email').in('branch_id', branchIds)
      : Promise.resolve({ data: [], error: null }),
    flags.customer
      ? supabase.from('customers').select('id, name, name_en').in('branch_id', branchIds)
      : Promise.resolve({ data: [], error: null }),
    flags.supplier
      ? supabase.from('suppliers').select('id, name, name_en').in('branch_id', branchIds)
      : Promise.resolve({ data: [], error: null }),
    flags.product
      ? supabase.from('products').select('id, name, name_en').in('branch_id', branchIds)
      : Promise.resolve({ data: [], error: null }),
    flags.category
      ? supabase.from('categories').select('id, name, name_en').in('branch_id', branchIds)
      : Promise.resolve({ data: [], error: null }),
    flags.table
      ? supabase.from('dining_tables').select('id, name').in('branch_id', branchIds)
      : Promise.resolve({ data: [], error: null }),
  ]);

  const failure = [warehouses, cashiers, customers, suppliers, products, categories, tables]
    .find(result => result.error)?.error;
  if (failure) throw failure;

  return {
    warehouses: (warehouses.data || []) as ReportFilterOptions['warehouses'],
    cashiers: (cashiers.data || []) as ReportFilterOptions['cashiers'],
    customers: (customers.data || []) as ReportFilterOptions['customers'],
    suppliers: (suppliers.data || []) as ReportFilterOptions['suppliers'],
    products: (products.data || []) as ReportFilterOptions['products'],
    categories: (categories.data || []) as ReportFilterOptions['categories'],
    tables: (tables.data || []) as ReportFilterOptions['tables'],
  };
}

export async function loadExpenseCategoryOptions(branchIds: string[]): Promise<string[]> {
  const { data, error } = await supabase.from('expenses').select('category').in('branch_id', branchIds);
  if (error) throw error;
  return Array.from(
    new Set((data || []).map((row) => String((row as Record<string, unknown>).category || '')).filter(Boolean)),
  );
}
