import type { KitchenQueueItem } from '@/lib/types';

export type KitchenTransferNotice = {
  event_id: string;
  created_at: string;
  product_name: string;
  quantity: number;
  station: string;
  split_bill: boolean;
  source_table: string;
  target_table: string;
  target_order_number: string;
};

/** One sent kitchen line may move between orders or be partially split,
 * but its original sent_at stays unchanged. New sends to an existing order
 * must still ring. Legacy rows without send time do not trigger false bells. */
function kitchenSends(items: KitchenQueueItem[]) {
  return items.flatMap(ticket => ticket.items.flatMap(line => {
    if (!line.order_item_id) return [];
    // New quantity sent on an existing line retains its original sent_at.
    // The queue's recorded send parts expose the additional sends individually.
    const parts = line.send_parts?.length ? line.send_parts : [line];
    return parts.filter(part => part.sent_at && part.quantity > 0).map(part => ({
      key: `${ticket.station}:${line.order_item_id}:${part.sent_at}`,
      sent: Date.parse(part.sent_at!),
    }));
  }));
}

export function kitchenSentLineKeys(items: KitchenQueueItem[]): Set<string> {
  return new Set(kitchenSends(items).filter(send => Number.isFinite(send.sent)).map(send => send.key));
}

export function hasGenuinelyNewKitchenSend(
  previous: ReadonlySet<string> | null,
  current: KitchenQueueItem[],
  previousReadAt: number | null,
): boolean {
  if (!previous || previousReadAt == null) return false;
  // A partial move can clone a send row with a fresh ID but retains its
  // earlier sent_at. It must not ring as a newly prepared kitchen order.
  return kitchenSends(current).some(send => Number.isFinite(send.sent)
    && send.sent > previousReadAt && !previous.has(send.key));
}
