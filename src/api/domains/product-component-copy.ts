import { rpc } from '../rpc';
import type { ApiResult } from '../types';

export type ComponentCopyKind = 'raw' | 'group' | 'product';

export interface ComponentCopyRow {
  key: string;
  kind: ComponentCopyKind;
  ref_id: string;
  name: string;
  unit_name: string;
  quantity: number;
  wastage_percent: number;
  available: boolean;
}

export interface ComponentCopyChange {
  key: string;
  kind: ComponentCopyKind;
  name: string;
  unit_name: string;
  old_quantity: number | null;
  old_wastage_percent: number | null;
  quantity: number;
  wastage_percent: number;
  operation: 'add' | 'replace' | 'unchanged';
}

interface ComponentCopyProduct {
  id: string;
  name: string;
  yield_quantity: number;
  rows: ComponentCopyRow[];
}

export interface ComponentCopyState {
  source?: ComponentCopyProduct;
  target?: ComponentCopyProduct;
  changes?: ComponentCopyChange[];
  proof?: { target_yield: number };
  success?: boolean;
  target_id?: string;
  changed_rows?: number;
}

export const productComponentCopy = {
  run(p: {
    p_branch_id: string;
    p_source_id: string;
    p_target_id: string | null;
    p_selection: string[] | null;
    p_expected_preview: unknown;
  }): ApiResult<ComponentCopyState> {
    return rpc('copy_product_components', p);
  },
};
