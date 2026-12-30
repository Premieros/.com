import type { KitchenSendItem, KitchenSendResult, KitchenStationDispatchSummary } from '../types';
import { rpc } from '@/api/rpc';
import type { KitchenPrintDesign } from './localPrintAgent';
import { dispatchKitchenStations } from './kitchenDispatch';
import { portableBridge } from './portablePrint';
import { getActiveBranchId } from '@/lib/activeBranch';

const activeSendLocks = new Set<string>();

function withKitchenInstructions(item: KitchenSendItem): KitchenSendItem {
  const parts: string[] = [];
  for (const modifier of item.modifiers || []) {
    const name = modifier.option_name || modifier.option_name_en;
    if (name) parts.push(name);
  }
  if (item.notes?.trim()) parts.push(item.notes.trim());
  if (parts.length === 0) return item;
  return { ...item, product_name: `${item.product_name || '—'} • ${parts.join(' • ')}` };
}

export async function sendOrderToKitchen(p: { p_order_id: string; p_sent_by?: string | null; p_branch_id?: string | null; branchName?: string | null; kitchenDesign?: KitchenPrintDesign }): Promise<KitchenSendResult> {
  const orderId = p.p_order_id;
  // Capture the selected branch label with the same request scope before awaiting the send.
  const requestBranchId = p.p_branch_id;
  const requestBranchName = requestBranchId && p.branchName !== requestBranchId ? p.branchName : undefined;
  if (!orderId) return { success: false, error: 'NO_ORDER_ID', detail: 'Order ID is required' };
  if (activeSendLocks.has(orderId)) return { success: false, error: 'SEND_IN_PROGRESS', detail: 'Kitchen send is already in progress for this order' };

  activeSendLocks.add(orderId);
  try {
    const isAr = typeof document === 'undefined' || document.documentElement.dir === 'rtl' || document.documentElement.lang.startsWith('ar');
    // Windows Chrome is not the portable print application.
    const portable = Boolean(portableBridge());
    const activeBranch = portable ? getActiveBranchId() : null;
    if (portable && (!activeBranch || (requestBranchId && requestBranchId !== activeBranch))) {
      return { success: false, error: 'PRINT_BRANCH_MISMATCH', detail: 'Select the active branch in Premier' };
    }
    const rpcRes = await rpc<{
      success: boolean; error?: string; detail?: string; permission?: string; order_id?: string; order_number?: string | null;
      table_name?: string | null; order_type?: string | null; guest_count?: number | null; warehouse_id?: string | null;
      sent?: KitchenSendItem[]; items_sent_count?: number; items_processed?: number; all_sent?: boolean;
      inventory_deducted?: boolean; product_id?: string | null; product_name?: string | null;
      branch_print_handled?: boolean; branch_print_stations?: KitchenStationDispatchSummary['stations'];
     }>(portable ? 'send_to_kitchen_portable' : 'send_to_kitchen_with_branch_print', portable
      ? { p_order_id: orderId, p_branch_id: activeBranch, p_sent_by: p.p_sent_by || null }
      : { p_order_id: orderId, p_sent_by: p.p_sent_by || null, p_is_ar: isAr });

    if (rpcRes.error) return { success: false, error: rpcRes.error.code || 'KITCHEN_SEND_FAILED', detail: rpcRes.error.message };
    const result = rpcRes.data;
    if (!result?.success) return { success: false, error: result?.error || 'KITCHEN_SEND_FAILED', permission: result?.permission, detail: result?.detail || result?.error || 'Kitchen send failed' };

    const rawSentItems = result.sent || [];
    let dispatch: KitchenStationDispatchSummary | undefined;
    if (result.branch_print_handled) {
      const stations = result.branch_print_stations || [];
      dispatch = { status: stations.length ? 'complete' : 'not_needed', stations, failed_stations: [], missing_station_items: 0 };
      // A confirmed exact queue write on this Windows renderer can wake its
      // existing authorized consumer. It must never submit a second print.
      if (portable && activeBranch && getActiveBranchId() === activeBranch &&
          rawSentItems.length > 0 && stations.some(s => s.state === 'queued' && s.item_count > 0) &&
          typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('premier-exact-print-local-queued', {
          detail: { branchId: activeBranch },
        }));
      }
    } else if (rawSentItems.length > 0 && typeof window !== 'undefined') {
      const context = {
        orderNumber: result.order_number || result.order_id || orderId,
        tableName: result.table_name || null,
        orderType: result.order_type || null,
        guestCount: result.guest_count || null,
        isAr,
        branchName: requestBranchName,
        kitchenDesign: p.kitchenDesign,
      };
      try {
        dispatch = await dispatchKitchenStations({
          orderId,
          branchId: portable ? activeBranch : requestBranchId,
          items: rawSentItems,
          context,
        });
      } catch {
        dispatch = { status: 'failed', stations: [], failed_stations: [], missing_station_items: 0, outcome_unconfirmed: true };
      }
    }

    const sentItems = rawSentItems.map(withKitchenInstructions);
    return {
      success: true,
      order_id: result.order_id || orderId,
      order_number: result.order_number || null,
      table_name: result.table_name || null,
      order_type: result.order_type || null,
      guest_count: result.guest_count || null,
      sent: sentItems,
      items_sent_count: result.items_sent_count ?? result.items_processed ?? sentItems.length,
      all_sent: result.all_sent ?? true,
      dispatch,
    };
  } catch (err) {
    return { success: false, error: 'KITCHEN_SEND_FAILED', detail: err instanceof Error ? err.message : 'Unknown error during kitchen send' };
  } finally {
    activeSendLocks.delete(orderId);
  }
}

export async function reverseOrderKitchenConsumption(orderId: string, reason?: string): Promise<{ success: boolean; error?: string }> {
  try {
    const res = await rpc<{ success: boolean; error?: string; detail?: string }>('reverse_order_kitchen_consumption', { p_order_id: orderId, p_reason: reason || null });
    if (res.error) return { success: false, error: res.error.message };
    if (res.data?.success) return { success: true };
    return { success: false, error: res.data?.detail || res.data?.error || 'KITCHEN_REVERSAL_NOT_AVAILABLE' };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'KITCHEN_REVERSAL_NOT_AVAILABLE' };
  }
}
