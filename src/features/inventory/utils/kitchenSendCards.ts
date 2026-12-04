import type { KitchenQueueItem } from '@/lib/types';

type KitchenLine = KitchenQueueItem['items'][number];

export function kitchenSendCards(queue: KitchenQueueItem[]) {
  return queue.flatMap(order => {
    const firstSend = timestampKey(order.created_at);
    const batches = new Map<string, KitchenLine[]>();
    for (const line of order.items) {
      const parts = line.send_parts?.length ? line.send_parts : [line];
      for (const part of parts) {
        const sentAt = timestampKey(part.sent_at) || firstSend;
        const batch = batches.get(sentAt) ?? [];
        batch.push({ ...line, quantity: part.quantity });
        batches.set(sentAt, batch);
      }
    }
    if (!batches.size) batches.set(firstSend, []);
    const ordered = [...batches.entries()].sort(([a], [b]) => a.localeCompare(b));
    return ordered.map(([sentAt, items], index) => ({
      ...order,
      items,
      key: JSON.stringify([order.order_id, order.station, sentAt]),
      sentAt,
      later: sentAt > firstSend,
      latest: index === ordered.length - 1,
      elapsed_seconds: Number.isFinite(Date.parse(sentAt) - Date.parse(order.created_at))
        ? Math.max(0, order.elapsed_seconds - Math.floor((Date.parse(sentAt) - Date.parse(order.created_at)) / 1000))
        : order.elapsed_seconds,
    }));
  }).sort((a, b) => a.sentAt.localeCompare(b.sentAt) || a.key.localeCompare(b.key));
}

function timestampKey(value?: string | null) {
  const milliseconds = Date.parse(value ?? '');
  if (!Number.isFinite(milliseconds)) return '';
  const microseconds = (value?.match(/\.(\d+)/)?.[1] ?? '').padEnd(6, '0').slice(3, 6);
  return new Date(milliseconds).toISOString().replace('Z', `${microseconds}Z`);
}
