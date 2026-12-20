import type { KitchenSendItem, KitchenStationDispatchSummary } from '../types';
import { enqueueCloudKitchenPrintJobs } from './cloudPrint';
import { isCloudPrintConfiguredForBranch } from './printMode';
import { isPortableDesktop, printPortableDocument } from './portablePrint';
import { resolveNativeStationForTest, snapshotTicketId } from './desktopPrint';
import {
  groupKitchenItemsByStation,
  printKitchenStationsLocally,
  buildKitchenFixedTemplate,
  buildFixedThermalTemplateHtml,
  type LocalKitchenPrintContext,
} from './localPrintAgent';

export async function dispatchKitchenStations(params: {
  orderId: string;
  branchId?: string | null;
  items: KitchenSendItem[];
  context: LocalKitchenPrintContext;
}): Promise<KitchenStationDispatchSummary> {
  const stationGroups = groupKitchenItemsByStation(params.items);
  const allStations = Object.keys(stationGroups);
  const groupedItemCount = Object.values(stationGroups).reduce((count, items) => count + items.length, 0);
  const missingStationItems = Math.max(0, params.items.length - groupedItemCount);

  if (params.items.length === 0) {
    return { status: 'not_needed', stations: [], failed_stations: [], missing_station_items: 0 };
  }

  if (isPortableDesktop()) {
    const branchId=String(params.branchId||'');
    const results=await Promise.all(allStations.map(async station=>{
      const items=stationGroups[station]||[];
      const nativeStation=resolveNativeStationForTest(station);
      const identities=items.map(i=>[i.send_id||i.order_item_id,i.current_quantity]);
      if(!branchId||!nativeStation||identities.some(i=>!i[0]||i[1]==null)) {
        return {station_code:station,item_count:items.length,state:'failed' as const,detail:'PRINT_SCOPE_OR_IDENTITY_MISSING'};
      }
      const key=await snapshotTicketId(params.orderId,{station,events:identities.sort((a,b)=>String(a[0]).localeCompare(String(b[0])))});
      const template=buildKitchenFixedTemplate(station,items,params.context);
      const result=await printPortableDocument({branchId,station:nativeStation,key,html:buildFixedThermalTemplateHtml(template),allowManualPreview:false});
      return {station_code:station,item_count:items.length,
        state:result.success?(result.state==='manual_requested'?'browser_requested' as const:'local_printed' as const):'failed' as const,
        detail:result.success?undefined:result.error,uncertain:result.state==='unknown'};
    }));
    const failed=results.filter(r=>r.state==='failed').map(r=>r.station_code);
    return {status:failed.length?(failed.length===results.length?'failed':'partial'):'complete',
      stations:results,failed_stations:failed,missing_station_items:missingStationItems,outcome_unconfirmed:results.some(r=>'uncertain' in r && r.uncertain)};
  }

  const cloudQueuedStations = new Set<string>();
  const unconfirmedStations = new Set<string>();
  const branchId = String(params.branchId || '').trim();

  const cloudMode = isCloudPrintConfiguredForBranch(branchId);
  if (cloudMode && branchId && allStations.length > 0) {
    try {
      const cloud = await enqueueCloudKitchenPrintJobs({
        branchId,
        items: params.items,
        context: params.context,
      });
      for (const station of cloud.queuedStations) cloudQueuedStations.add(station);
      for (const station of cloud.unconfirmedStations ?? []) unconfirmedStations.add(station);
    } catch (error) {
      for (const station of allStations) unconfirmedStations.add(station);
      console.warn('[kitchen-dispatch] cloud queue outcome unknown; not sending a second copy', {
        orderId: params.orderId,
        error,
      });
    }
  } else if (!branchId) {
    console.error('[kitchen-dispatch] branch id missing', { orderId: params.orderId });
  }

  const results = await Promise.all(allStations.map(async (station) => {
    const items = stationGroups[station] || [];
    if (cloudQueuedStations.has(station)) {
      return {
        station_code: station,
        item_count: items.length,
        state: 'queued' as const,
      };
    }

    const electron = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (electron?.isElectron && electron.supportsReceiptHtml !== true && !cloudMode) {
      return { station_code: station, item_count: items.length, state: 'failed' as const, detail: 'NATIVE_PRINT_UPGRADE_REQUIRED' };
    }

    if (unconfirmedStations.has(station)) {
      return { station_code: station, item_count: items.length, state: 'failed' as const, detail: 'PRINT_OUTCOME_UNKNOWN' };
    }
    if (!cloudMode && !electron?.isElectron) {
      return { station_code: station, item_count: items.length, state: 'failed' as const, detail: 'EXPLICIT_PRINT_REQUIRED' };
    }
    const localPrinted = await printKitchenStationsLocally(items, params.context);
    return {
      station_code: station,
      item_count: items.length,
      state: localPrinted ? ('local_printed' as const) : ('failed' as const),
      detail: localPrinted ? undefined : 'STATION_DISPATCH_FAILED',
    };
  }));

  const successfulStations = results.filter((entry) => entry.state !== 'failed').length;
  const failedStations = results.filter((entry) => entry.state === 'failed').map((entry) => entry.station_code);

  // The caller uses the per-station dispatch result; never monkey-patch window.open.

  let status: KitchenStationDispatchSummary['status'] = 'complete';
  if (failedStations.length > 0 || missingStationItems > 0) {
    status = successfulStations > 0 ? 'partial' : 'failed';
  }

  if (missingStationItems > 0) {
    console.error('[kitchen-dispatch] sent items missing station assignment', {
      orderId: params.orderId,
      missingStationItems,
    });
  }
  if (failedStations.length > 0) {
    console.error('[kitchen-dispatch] stations failed', {
      orderId: params.orderId,
      failedStations,
    });
  }

  return {
    status,
    stations: results,
    failed_stations: failedStations,
    missing_station_items: missingStationItems,
    ...(unconfirmedStations.size ? { outcome_unconfirmed: true } : {}),
  };
}
