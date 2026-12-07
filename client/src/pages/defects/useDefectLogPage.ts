import { useState, useEffect } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Defect } from '@shared/schema';
import type { PeriodValue } from '@/components/filters/PeriodPicker';

export interface DefectLogScope {
  vesselId?: string;
  selectedVessel: string;
  selectedVesselName: string;
  selectedVesselNames: string[];
  search?: string;
  periodValue?: PeriodValue | null;
  dueOverdue?: string;
  // These affected legacy request/reset identity but were not applied as filters.
  type?: string;
  fleet?: string;
  addGroup?: string;
}
export interface DefectLogPage {
  items: Defect[]; total: number; page: number; pageSize: number; totalPages: number;
}

export const DEFECT_LOG_PAGE_SIZES = [10, 25, 50, 100] as const;
export type DefectLogPageSize = typeof DEFECT_LOG_PAGE_SIZES[number];

export async function fetchDefectLog(
  scope: DefectLogScope, page: number, exporting = false, signal?: AbortSignal,
  pageSize?: DefectLogPageSize,
): Promise<DefectLogPage> {
  const { vesselId, ...match } = scope;
  const browser = new Intl.DateTimeFormat().resolvedOptions();
  const params = new URLSearchParams({
    page: String(page),
    match: JSON.stringify({ ...match, timeZone: browser.timeZone, locale: browser.locale, now: new Date().toISOString() }),
  });
  if (vesselId) params.set('vesselId', vesselId);
  if (exporting) params.set('export', 'true');
  else if (pageSize !== undefined) params.set('pageSize', String(pageSize));
  let response: Response;
  try {
    response = await fetch(`/technical/api/defects/log-page?${params}`, { signal });
  } catch (error) {
    if (exporting || signal?.aborted || (error instanceof Error && error.name === 'AbortError')) throw error;
    throw new Error('Could not connect to load Defect Log records. Check your connection and retry.');
  }
  if (!response.ok) {
    if (exporting) throw new Error('Failed to fetch complete Defect Log export');
    // Never display arbitrary error bodies/statusText from a proxy or backend.
    throw new Error(`Failed to fetch defects (HTTP ${response.status}). Please retry.`);
  }
  let data: DefectLogPage;
  try {
    data = await response.json();
  } catch (error) {
    if (exporting || signal?.aborted || (error instanceof Error && error.name === 'AbortError')) throw error;
    throw new Error('Invalid Defect Log response');
  }
  if (!exporting && (data === null || typeof data !== 'object')) {
    throw new Error('Invalid Defect Log response');
  }
  if (!Array.isArray(data.items) || !Number.isInteger(data.total) || !Number.isInteger(data.page)) {
    throw new Error('Invalid Defect Log response');
  }
  if (!exporting && (!Number.isInteger(data.pageSize) || data.pageSize < 1 ||
    data.pageSize > 100 || (pageSize !== undefined && data.pageSize !== pageSize) ||
    data.total < 0 || data.page < 1 ||
    !Number.isInteger(data.totalPages) || data.totalPages !== Math.max(1, Math.ceil(data.total / data.pageSize)) ||
    data.page > data.totalPages || data.items.length !== Math.min(data.pageSize, Math.max(0, data.total - (data.page - 1) * data.pageSize)))) {
    throw new Error('Invalid Defect Log response');
  }
  return data;
}

export function useDefectLogPage(scope: DefectLogScope, pageSize: DefectLogPageSize = 100) {
  const queryClient = useQueryClient();
  const scopeKey = JSON.stringify(scope);
  const navigationKey = JSON.stringify([scopeKey, pageSize]);
  const [navigation, setNavigation] = useState({ navigationKey, page: 1 });
  // Derive the reset before requesting data, not in an effect reacting to every
  // new result array. A filter change must never issue a later-page request.
  const requestedPage = navigation.navigationKey === navigationKey ? navigation.page : 1;
  useEffect(() => {
    setNavigation(previous => previous.navigationKey === navigationKey ? previous : { navigationKey, page: 1 });
  }, [navigationKey]);
  const query = useQuery({
    queryKey: ['defects', 'log-page', scopeKey, pageSize, requestedPage],
    queryFn: ({ signal }) => fetchDefectLog(scope, requestedPage, false, signal, pageSize),
    placeholderData: keepPreviousData,
  });
  const currentPage = !query.isPlaceholderData && query.data ? query.data.page : requestedPage;
  useEffect(() => {
    if (!query.isPlaceholderData && query.data && query.data.page !== requestedPage) {
      // Reuse the clamped response instead of briefly showing an old cached
      // final page/count or issuing a duplicate read under the corrected key.
      queryClient.setQueryData(['defects', 'log-page', scopeKey, pageSize, query.data.page], query.data);
      setNavigation({ navigationKey, page: query.data.page });
    }
  }, [query.data, query.isPlaceholderData, requestedPage, scopeKey, pageSize, navigationKey, queryClient]);
  const setCurrentPage = (update: number | ((page: number) => number)) => {
    setNavigation({ navigationKey, page: typeof update === 'function' ? update(currentPage) : update });
  };
  return { ...query, currentPage, setCurrentPage };
}
