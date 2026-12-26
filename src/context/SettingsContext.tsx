import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { supabase } from '../lib/supabase';
import { applyBrandColor, applyDefaultSurface, applySurfaceColor, brandFromSettingsValue } from '../lib/brandColor';
import { findUiTheme } from '../lib/themes';
import { hasLockedThemePreference, useTheme } from './ThemeContext';
import { hasLockedLanguagePreference, useLanguage } from './LanguageContext';
import { useAuth } from './AuthContext';
import type { Settings, BranchSettings } from '../lib/types';
import { nextCairoClockInstant } from '../lib/businessTime';
import { autoCloseReviewCode, autoCloseSettingsKey, autoCloseSessionId, clearAutoCloseReview,
  coalesceAutoCloseCheck, persistAutoCloseReview, readAutoCloseReview, sharedSessionAutoCloseChecks,
  validAutoCloseReview, type AutoCloseReview, type AutoCloseChecks } from '../lib/autoCloseReview';
import { SettingsRepository } from '@/core/repositories';

export type EffectiveSettings = Settings;

export function mergeEffectiveSettings(global: Settings, branch?: BranchSettings | null): Settings {
  if (!branch) return { ...global, receiptLogoSrc: null, customerReceiptWidthOverride: null,
    customerReceiptLayout: null, kitchenReceiptWidthOverride: null, kitchenReceiptHeading: null };
  return {
    ...global,
    currency: branch.currency ?? global.currency,
    tax_rate: branch.tax_rate ?? global.tax_rate,
    tax_enabled: branch.tax_enabled ?? global.tax_enabled,
    receipt_header: branch.receipt_header ?? global.receipt_header,
    receipt_footer: branch.receipt_footer ?? global.receipt_footer,
    logo_url: branch.logo_url ?? global.logo_url,
    receiptLogoSrc: branch.logo_url ?? null,
    customerReceiptWidthOverride: branch.customer_receipt_width_mm ?? null,
    customerReceiptLayout: branch.customer_receipt_layout ?? null,
    kitchenReceiptWidthOverride: branch.kitchen_receipt_width_mm ?? null,
    kitchenReceiptHeading: branch.kitchen_receipt_heading ?? null,
    low_stock_threshold: branch.low_stock_threshold ?? global.low_stock_threshold,
    allow_negative_stock: branch.allow_negative_stock ?? global.allow_negative_stock ?? false,
    manual_transfer_enabled: branch.manual_transfer_enabled ?? global.manual_transfer_enabled ?? false,
    instapay_handle: branch.instapay_handle ?? global.instapay_handle ?? null,
    bank_transfer_details: branch.bank_transfer_details ?? global.bank_transfer_details ?? null,
  };
}

interface SettingsContextValue {
  settings: Settings | null;
  loading: boolean;
  branchSettingsMap: Record<string, BranchSettings>;
  autoCloseReviews: Record<string, AutoCloseReview>;
  effectiveSettings: (branchId?: string | null) => Settings | null;
  refresh: () => Promise<void>;
  save: (patch: Partial<Settings>) => Promise<boolean>;
  saveBranchSettings: (branchId: string, patch: Partial<BranchSettings>) => Promise<boolean>;
}

const SettingsContext = createContext<SettingsContextValue | undefined>(undefined);

function getInitialCachedSettings(userId: string | null): { settings: Settings | null; branchMap: Record<string, BranchSettings> } {
  // Never show an unrelated operator's locally cached branch settings.
  if (!userId) return { settings: null, branchMap: {} };
  try {
    if (typeof localStorage !== 'undefined') {
      const s = localStorage.getItem(`premier:cached_settings:${userId}`);
      const b = localStorage.getItem(`premier:cached_branch_settings_map:${userId}`);
      return {
        settings: s ? (JSON.parse(s) as Settings) : null,
        branchMap: b ? (JSON.parse(b) as Record<string, BranchSettings>) : {},
      };
    }
  } catch {
    // ignore
  }
  return { settings: null, branchMap: {} };
}

export function SettingsProvider({ children }: { children: ReactNode }) {
  const { session } = useAuth();
  const sessionUserId = session?.user?.id ?? null;
  const sessionId = autoCloseSessionId(session?.access_token, sessionUserId);
  const sessionScope = JSON.stringify([sessionUserId, sessionId]);
  // Lazy initialization avoids expensive localStorage JSON parsing on every
  // provider re-render (settings updates, theme changes, timers, etc.).
  const [initialCache] = useState(() => getInitialCachedSettings(sessionUserId));
  const [settings, setSettings] = useState<Settings | null>(initialCache.settings);
  const [branchSettingsMap, setBranchSettingsMap] = useState<Record<string, BranchSettings>>(initialCache.branchMap);
  const [loading, setLoading] = useState(!initialCache.settings);
  const currentCacheUser = useRef(sessionUserId);
  const currentSessionScope = useRef(sessionScope);
  const localAutoCloseChecks = useRef<AutoCloseChecks>(new Map());
  const configGenerations = useRef(new Map<string, {key: string; generation: number}>());
  const refreshEpoch = useRef(0);
  const sessionEpoch = useRef(0);
  const [verifiedScope, setVerifiedScope] = useState<string | null>(null);
  const reviewCache = useRef(new Map<string, AutoCloseReview>());
  const [autoCloseReviews, setAutoCloseReviews] = useState<Record<string, AutoCloseReview>>({});
  const { applySystemTheme } = useTheme();
  const { applySystemLang } = useLanguage();

  useLayoutEffect(() => {
    if (currentCacheUser.current === sessionUserId && currentSessionScope.current === sessionScope) return;
    ++refreshEpoch.current;
    ++sessionEpoch.current;
    setVerifiedScope(null);
    reviewCache.current.clear();
    configGenerations.current.clear();
    setAutoCloseReviews({});
    currentCacheUser.current = sessionUserId;
    currentSessionScope.current = sessionScope;
    const next = getInitialCachedSettings(sessionUserId);
    setSettings(next.settings);
    setBranchSettingsMap(next.branchMap);
    setLoading(!next.settings);
  }, [sessionUserId, sessionScope]);

  const refresh = useCallback(async () => {
    if (currentCacheUser.current !== sessionUserId || currentSessionScope.current !== sessionScope) return;
    const epoch = ++refreshEpoch.current;
    if (!sessionUserId) {
      setSettings(null);
      setBranchSettingsMap({});
      setLoading(false);
      return;
    }
    try {
      const [sRes, bRes] = await Promise.all([
        supabase.from('settings').select('*').maybeSingle(),
        supabase.from('branch_settings').select('*'),
      ]);
      if (epoch !== refreshEpoch.current) return;
      if (currentCacheUser.current !== sessionUserId || currentSessionScope.current !== sessionScope) return;
      // Retain the scoped cache when either network read fails.
      if (sRes.error || bRes.error) throw sRes.error || bRes.error;
      const data = sRes.data as Settings | null;
      setSettings(data);
      if (data) {
        const uiPreset = findUiTheme(data.brand_color);
        if (uiPreset) {
          applyBrandColor(uiPreset.brandHue, uiPreset.brandSat);
          applySurfaceColor(uiPreset.surfaceHue, uiPreset.surfaceSat);
        } else {
          const brand = brandFromSettingsValue(data.brand_color);
          applyBrandColor(brand.hue, brand.sat);
          applyDefaultSurface();
        }
        if (data.theme && !hasLockedThemePreference()) applySystemTheme(data.theme as 'light' | 'dark');
        if (data.language && !hasLockedLanguagePreference()) applySystemLang(data.language as 'ar' | 'en');
      }
      const bMap: Record<string, BranchSettings> = {};
      for (const row of (bRes.data as BranchSettings[]) || []) {
        bMap[row.branch_id] = row;
      }
      setBranchSettingsMap(bMap);
      void SettingsRepository.replaceUserSnapshot(sessionUserId, data, bMap);
      setVerifiedScope(sessionScope);
    } catch {
      // offline: maintain current cached settings
    } finally {
      if (epoch === refreshEpoch.current) setLoading(false);
    }
  }, [sessionUserId, sessionScope, applySystemTheme, applySystemLang]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useLayoutEffect(() => {
    if (!sessionUserId || verifiedScope !== sessionScope || currentSessionScope.current !== sessionScope) return;

    const eligible = Object.values(branchSettingsMap).filter(
      (row) => row.auto_close_shift_at_day_end && row.business_day_mode === 'fixed_time',
    );
    // A changed/disabled branch configuration invalidates a review immediately.
    const eligibleIds = new Set(eligible.map(row => row.branch_id));
    for (const [branchId, prior] of configGenerations.current) {
      if (!eligibleIds.has(branchId) && prior.key !== '') {
        configGenerations.current.set(branchId, { key: '', generation: prior.generation + 1 });
        reviewCache.current.delete(branchId);
        clearAutoCloseReview(sessionUserId, branchId);
      }
    }
    for (const row of eligible) {
      const key = autoCloseSettingsKey(row);
      const prior = configGenerations.current.get(row.branch_id);
      if (!prior || prior.key !== key) configGenerations.current.set(row.branch_id, {key, generation: (prior?.generation ?? 0) + 1});
    }
    for (const branchId of Object.keys(branchSettingsMap)) {
      if (!eligibleIds.has(branchId)) {
        reviewCache.current.delete(branchId);
        clearAutoCloseReview(sessionUserId, branchId);
      }
    }
    setAutoCloseReviews(prev => Object.fromEntries(Object.entries(prev).filter(([branchId, review]) => {
      const row = branchSettingsMap[branchId];
      return !!row && eligibleIds.has(branchId) && validAutoCloseReview(review, row);
    })));
    if (eligible.length === 0) return;

    let cancelled = false;
    const epoch = sessionEpoch.current;
    const isCurrent = () => !cancelled && currentCacheUser.current === sessionUserId && currentSessionScope.current === sessionScope && sessionEpoch.current === epoch;
    const timers = new Map<string, number>();
    const errorRetries = new Map<string, number>();
    const RETRY_AFTER_BLOCK_MS = 5 * 60_000;
    const MAX_ERROR_RETRIES = 3;

    const clearBranchTimer = (branchId: string) => {
      const timer = timers.get(branchId);
      if (timer !== undefined) window.clearTimeout(timer);
      timers.delete(branchId);
    };

    const scheduleAt = (row: BranchSettings, when: Date) => {
      if (cancelled) return;
      clearBranchTimer(row.branch_id);
      const delay = Math.max(1_000, when.getTime() - Date.now() + 1_000);
      const timer = window.setTimeout(() => {
        timers.delete(row.branch_id);
        void run(row);
      }, delay);
      timers.set(row.branch_id, timer);
    };

    const scheduleConfiguredCutoff = (row: BranchSettings) => {
      scheduleAt(row, nextCairoClockInstant(row.business_day_end));
    };

    const scheduleRetry = (row: BranchSettings) => {
      scheduleAt(row, new Date(Date.now() + RETRY_AFTER_BLOCK_MS));
    };

    const run = async (row: BranchSettings) => {
      if (!isCurrent()) return;
      const settingsKey = autoCloseSettingsKey(row);
      const memory = reviewCache.current.get(row.branch_id);
      const cachedReview = validAutoCloseReview(memory, row) ? memory : readAutoCloseReview(sessionUserId, row);
      if (cachedReview) {
        reviewCache.current.set(row.branch_id, cachedReview);
        setAutoCloseReviews(prev => ({ ...prev, [row.branch_id]: cachedReview }));
        scheduleAt(row, new Date(cachedReview.retryAt));
        return;
      }
      reviewCache.current.delete(row.branch_id);
      clearAutoCloseReview(sessionUserId, row.branch_id);
      setAutoCloseReviews(prev => {
        if (!prev[row.branch_id]) return prev;
        const next = { ...prev }; delete next[row.branch_id]; return next;
      });
      const checks = sessionId ? sharedSessionAutoCloseChecks : localAutoCloseChecks.current;
      const key = JSON.stringify([sessionScope, sessionId ? null : epoch, row.branch_id, settingsKey, configGenerations.current.get(row.branch_id)?.generation]);
      const { data, error } = await coalesceAutoCloseCheck(checks, key, () => supabase.rpc('try_auto_close_branch_shift', {
        p_branch_id: row.branch_id,
      }));
      if (!isCurrent()) return;

      if (error) {
        const code = autoCloseReviewCode(error);
        if (code) {
          // The DB explicitly refused historical closure. Keep the warning,
          // do not retry each five minutes, and recheck at the next configured
          // cutoff (or earlier if the branch configuration itself changes).
          const retry = nextCairoClockInstant(row.business_day_end);
          const review: AutoCloseReview = { code, checkedAt: new Date().toISOString(), retryAt: retry.getTime(), settingsKey };
          reviewCache.current.set(row.branch_id, review);
          persistAutoCloseReview(sessionUserId, row, review);
          setAutoCloseReviews((prev) => ({ ...prev, [row.branch_id]: review }));
          errorRetries.delete(row.branch_id);
          scheduleAt(row, retry);
          return;
        }
        const retries = (errorRetries.get(row.branch_id) || 0) + 1;
        errorRetries.set(row.branch_id, retries);
        if (retries <= MAX_ERROR_RETRIES) scheduleRetry(row);
        else {
          errorRetries.set(row.branch_id, 0);
          scheduleConfiguredCutoff(row);
        }
        return;
      }

      errorRetries.set(row.branch_id, 0);
      const result = data as {
        success?: boolean;
        closed?: boolean;
        error?: string;
        reason?: string;
        window_end?: string;
      } | null;
      if (result?.success === true) {
        reviewCache.current.delete(row.branch_id);
        clearAutoCloseReview(sessionUserId, row.branch_id);
        setAutoCloseReviews((prev) => {
          const next = { ...prev };
          delete next[row.branch_id];
          return next;
        });
      }

      if (result?.closed && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('shift:auto-closed', { detail: { branchId: row.branch_id } }));
      }

      if (result?.reason === 'BUSINESS_DAY_NOT_FINISHED' && result.window_end) {
        const serverCutoff = new Date(result.window_end);
        if (!Number.isNaN(serverCutoff.getTime()) && serverCutoff.getTime() > Date.now()) {
          scheduleAt(row, serverCutoff);
          return;
        }
      }

      if (result?.error === 'OPEN_ORDERS_BLOCK_SHIFT_CLOSE') {
        scheduleRetry(row);
        return;
      }

      scheduleConfiguredCutoff(row);
    };

    // One catch-up check after settings/session bootstrap. After that, schedule
    // directly for the authoritative server cutoff instead of polling every minute.
    for (const row of eligible) void run(row);

    return () => {
      cancelled = true;
      for (const timer of timers.values()) window.clearTimeout(timer);
      timers.clear();
    };
  }, [sessionUserId, sessionScope, sessionId, verifiedScope, branchSettingsMap]);


  const effectiveSettings = useCallback(
    (branchId?: string | null): Settings | null => {
      if (!settings) return null;
      if (!branchId) return settings;
      return mergeEffectiveSettings(settings, branchSettingsMap[branchId] || null);
    },
    [settings, branchSettingsMap]
  );

  const save = useCallback(async (patch: Partial<Settings>): Promise<boolean> => {
    if (!settings?.id || !sessionUserId || currentCacheUser.current !== sessionUserId) return false;
    const ownerEpoch = sessionEpoch.current;

    const next = { ...settings, ...patch };
    const { error } = await supabase
      .from('settings')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', settings.id);

    if (error) {
      console.warn('Supabase settings update warning:', error);
      return false;
    }

    if (ownerEpoch !== sessionEpoch.current || currentCacheUser.current !== sessionUserId) return false;
    setSettings(next);
    await SettingsRepository.saveGlobalSettings(next, sessionUserId);
    if (ownerEpoch !== sessionEpoch.current) return false;
    await refresh();
    return true;
  }, [settings, refresh, sessionUserId]);

  const saveBranchSettings = useCallback(async (branchId: string, patch: Partial<BranchSettings>): Promise<boolean> => {
    if (!sessionUserId || currentCacheUser.current !== sessionUserId) return false;
    const ownerEpoch = sessionEpoch.current;
    const hasNegativeStockPatch = Object.prototype.hasOwnProperty.call(patch, 'allow_negative_stock');
    const requestedNegativeStock = patch.allow_negative_stock;

    const clean: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(patch)) {
      if (key === 'allow_negative_stock' || key === 'branch_id' || key === 'id' || key === 'created_at') continue;
      if (value !== undefined) clean[key] = value;
    }
    if (hasNegativeStockPatch) {
      clean.allow_negative_stock = typeof requestedNegativeStock === 'boolean'
        ? requestedNegativeStock
        : null;
    }

    const existing = branchSettingsMap[branchId];
    const payload = { ...clean, updated_at: new Date().toISOString() };

    const query = existing
      ? supabase.from('branch_settings').update(payload).eq('branch_id', branchId)
      : supabase.from('branch_settings').insert({ branch_id: branchId, ...payload });
    // Every scoped write must return the same branch row, including when RLS
    // silently drops an update after a permission or assignment is revoked.
    const result = await query.select('branch_id').maybeSingle();
    if (result.error || result.data?.branch_id !== branchId) {
      console.warn('Supabase branch_settings update warning:', result.error || 'BRANCH_SETTINGS_ROW_NOT_CONFIRMED');
      return false;
    }

    const updatedBranch = {
      ...(existing || ({ branch_id: branchId } as BranchSettings)),
      ...clean,
      branch_id: branchId,
      allow_negative_stock: hasNegativeStockPatch
        ? (typeof requestedNegativeStock === 'boolean' ? requestedNegativeStock : null)
        : existing?.allow_negative_stock,
    } as BranchSettings;

    if (ownerEpoch !== sessionEpoch.current || currentCacheUser.current !== sessionUserId) return false;
    setVerifiedScope(null); // Auto-close only from a freshly read branch settings snapshot.
    setBranchSettingsMap((prev) => ({ ...prev, [branchId]: updatedBranch }));
    await SettingsRepository.saveBranchSettings(branchId, updatedBranch, sessionUserId);
    if (ownerEpoch !== sessionEpoch.current) return false;
    await refresh();
    return true;
  }, [branchSettingsMap, refresh, sessionUserId]);

  return (
    <SettingsContext.Provider value={{ settings, loading, branchSettingsMap, autoCloseReviews: verifiedScope === sessionScope ? Object.fromEntries(Object.entries(autoCloseReviews).filter(([branchId, review]) => !!branchSettingsMap[branchId]?.auto_close_shift_at_day_end && branchSettingsMap[branchId].business_day_mode === 'fixed_time' && validAutoCloseReview(review, branchSettingsMap[branchId]))) : {}, effectiveSettings, refresh, save, saveBranchSettings }}>
      {children}
    </SettingsContext.Provider>
  );
}

export function useSettings() {
  const ctx = useContext(SettingsContext);
  if (!ctx) throw new Error('useSettings must be used within SettingsProvider');
  return ctx;
}
