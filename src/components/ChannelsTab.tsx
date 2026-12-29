import { ChevronLeft, ChevronRight, Search, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { ChannelHealthResult, HealthStatus } from '../core/types.ts';
import { formatMs } from '../dashboardTypes.ts';
import { ChannelLogo, StatusIndicator } from './ChannelPrimitives.tsx';

interface ChannelsTabProps {
  channels: ChannelHealthResult[];
  searchQuery: string;
  onSearchChange: (q: string) => void;
  statusFilter: HealthStatus | 'ALL';
  onStatusFilterChange: (s: HealthStatus | 'ALL') => void;
  countryFilter: string;
  onCountryFilterChange: (c: string) => void;
  languageFilter: string;
  onLanguageFilterChange: (l: string) => void;
  categoryFilter: string;
  onCategoryFilterChange: (cat: string) => void;
  onSelectChannel: (channel: ChannelHealthResult) => void;
}

const STATUS_OPTIONS: Array<HealthStatus | 'ALL'> = [
  'ALL',
  'WORKING',
  'SLOW',
  'UNSTABLE',
  'REGION_RESTRICTED',
  'UNAVAILABLE',
  'INCONCLUSIVE',
];

const PAGE_SIZE = 100;

export function ChannelsTab({
  channels,
  searchQuery,
  onSearchChange,
  statusFilter,
  onStatusFilterChange,
  countryFilter,
  onCountryFilterChange,
  languageFilter,
  onLanguageFilterChange,
  categoryFilter,
  onCategoryFilterChange,
  onSelectChannel,
}: ChannelsTabProps) {
  const [qualityFilter, setQualityFilter] = useState<string>('ALL');
  const [page, setPage] = useState<number>(1);

  const countries = useMemo(
    () => Array.from(new Set(channels.map((c) => c.country))).sort(),
    [channels]
  );
  const languages = useMemo(
    () => Array.from(new Set(channels.map((c) => c.language))).sort(),
    [channels]
  );
  const categories = useMemo(
    () => Array.from(new Set(channels.map((c) => c.category))).sort(),
    [channels]
  );
  const qualities = useMemo(() => {
    const order = ['4K', '1440p', '1080p', '720p', '576p', '480p', '360p', '240p', 'Audio'];
    const found = Array.from(
      new Set(channels.map((c) => c.videoQuality).filter((q): q is string => Boolean(q)))
    );
    return found.sort((a, b) => {
      const ia = order.indexOf(a);
      const ib = order.indexOf(b);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return b.localeCompare(a, undefined, { numeric: true });
    });
  }, [channels]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return channels.filter((ch) => {
      if (statusFilter !== 'ALL' && ch.status !== statusFilter) return false;
      if (countryFilter !== 'ALL' && ch.country !== countryFilter) return false;
      if (languageFilter !== 'ALL' && ch.language !== languageFilter) return false;
      if (categoryFilter !== 'ALL' && ch.category !== categoryFilter) return false;
      if (qualityFilter !== 'ALL') {
        if (qualityFilter === 'UNMEASURED' && ch.videoQuality) return false;
        if (qualityFilter !== 'UNMEASURED' && ch.videoQuality !== qualityFilter) return false;
      }
      if (q) {
        const hay = `${ch.name} ${ch.tvgId} ${ch.country} ${ch.countryCode ?? ''} ${ch.language} ${ch.category} ${ch.videoQuality ?? ''} ${ch.resolution ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [channels, searchQuery, statusFilter, countryFilter, languageFilter, categoryFilter, qualityFilter]);

  useEffect(() => {
    setPage(1);
  }, [searchQuery, statusFilter, countryFilter, languageFilter, categoryFilter, qualityFilter]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const visible = useMemo(
    () => filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE),
    [filtered, safePage]
  );

  const hasFilters =
    Boolean(searchQuery.trim()) ||
    statusFilter !== 'ALL' ||
    countryFilter !== 'ALL' ||
    languageFilter !== 'ALL' ||
    categoryFilter !== 'ALL' ||
    qualityFilter !== 'ALL';

  const resetFilters = () => {
    onSearchChange('');
    onStatusFilterChange('ALL');
    onCountryFilterChange('ALL');
    onLanguageFilterChange('ALL');
    onCategoryFilterChange('ALL');
    setQualityFilter('ALL');
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Channel Explorer
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Showing{' '}
            <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {filtered.length.toLocaleString('en-US')}
            </span>{' '}
            of{' '}
            <span className="font-mono tabular-nums">{channels.length.toLocaleString('en-US')}</span>{' '}
            monitored channels. Select any row to inspect real video quality, country, and preserved metadata.
          </p>
        </div>
        {hasFilters && (
          <button
            type="button"
            onClick={resetFilters}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white self-start sm:self-auto"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
            Reset filters
          </button>
        )}
      </div>

      {/* Filter toolbar */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-3">
        <label className="relative sm:col-span-2 lg:col-span-2 block">
          <span className="sr-only">Search channels</span>
          <Search
            className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search name, ID, country, or quality..."
            className="w-full h-10 pl-9 pr-3 text-sm rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
          />
        </label>

        <select
          aria-label="Filter by health status"
          value={statusFilter}
          onChange={(e) => onStatusFilterChange(e.target.value as HealthStatus | 'ALL')}
          className="h-10 px-3 text-sm rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
        >
          {STATUS_OPTIONS.map((opt) => (
            <option key={opt} value={opt}>
              {opt === 'ALL' ? 'All statuses' : opt.replace('_', ' ')}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter by quality"
          value={qualityFilter}
          onChange={(e) => setQualityFilter(e.target.value)}
          className="h-10 px-3 text-sm rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
        >
          <option value="ALL">All qualities</option>
          {qualities.map((q) => (
            <option key={q} value={q}>
              {q}
            </option>
          ))}
          <option value="UNMEASURED">Unmeasured</option>
        </select>

        <select
          aria-label="Filter by country"
          value={countryFilter}
          onChange={(e) => onCountryFilterChange(e.target.value)}
          className="h-10 px-3 text-sm rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
        >
          <option value="ALL">All countries</option>
          {countries.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter by language"
          value={languageFilter}
          onChange={(e) => onLanguageFilterChange(e.target.value)}
          className="h-10 px-3 text-sm rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
        >
          <option value="ALL">All languages</option>
          {languages.map((l) => (
            <option key={l} value={l}>
              {l}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter by category"
          value={categoryFilter}
          onChange={(e) => onCategoryFilterChange(e.target.value)}
          className="h-10 px-3 text-sm rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
        >
          <option value="ALL">All categories</option>
          {categories.map((cat) => (
            <option key={cat} value={cat}>
              {cat}
            </option>
          ))}
        </select>
      </div>

      {/* Results table (desktop) & card list (mobile) */}
      {filtered.length === 0 ? (
        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-10 text-center">
          <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
            No channels match your current filters.
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Adjust search criteria or clear active filters to view all records.
          </p>
          <button
            type="button"
            onClick={resetFilters}
            className="mt-4 px-4 py-2 text-xs font-medium rounded-md bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 hover:opacity-90"
          >
            Clear Filters
          </button>
        </div>
      ) : (
        <>
          <div className="hidden md:block overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400">
                  <th className="py-3 px-4">Channel</th>
                  <th className="py-3 px-3">Country</th>
                  <th className="py-3 px-3">Category</th>
                  <th className="py-3 px-3">Quality</th>
                  <th className="py-3 px-3">Status</th>
                  <th className="py-3 px-3 text-right">HTTP</th>
                  <th className="py-3 px-3 text-right">Latency</th>
                  <th className="py-3 px-4 text-right">Attempts</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-sm">
                {visible.map((ch) => (
                  <tr
                    key={ch.id}
                    onClick={() => onSelectChannel(ch)}
                    className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
                  >
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-3 min-w-0">
                        <ChannelLogo name={ch.name} src={ch.logo} />
                        <div className="min-w-0">
                          <div className="font-medium text-slate-900 dark:text-slate-100 truncate">
                            {ch.name}
                          </div>
                          <div className="text-xs text-slate-500 dark:text-slate-400 font-mono truncate">
                            {ch.tvgId || ch.id}
                            {ch.hasSensitiveUrl ? ' · URL redacted' : ''}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="py-3 px-3 text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      {ch.country}
                      {ch.countryCode ? (
                        <span className="ml-1 font-mono text-slate-400">({ch.countryCode})</span>
                      ) : null}
                    </td>
                    <td className="py-3 px-3 text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      {ch.category}
                    </td>
                    <td className="py-3 px-3 text-xs whitespace-nowrap" title={ch.resolution ?? undefined}>
                      {ch.videoQuality ? (
                        <div className="font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100">
                          {ch.videoQuality}
                          {ch.resolution ? (
                            <span className="block text-[11px] font-normal text-slate-500 dark:text-slate-400">
                              {ch.resolution}
                            </span>
                          ) : null}
                        </div>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      <StatusIndicator status={ch.status} />
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-xs text-slate-600 dark:text-slate-300">
                      {ch.httpStatus ?? '—'}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-xs text-slate-900 dark:text-slate-100">
                      {formatMs(ch.responseTimeMs)}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-xs text-slate-600 dark:text-slate-300">
                      {ch.successfulAttempts}/{ch.attemptsCount}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="md:hidden divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
            {visible.map((ch) => (
              <button
                key={ch.id}
                type="button"
                onClick={() => onSelectChannel(ch)}
                className="w-full text-left p-4 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
              >
                <div className="flex items-start gap-3">
                  <ChannelLogo name={ch.name} src={ch.logo} />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <div className="font-medium text-sm text-slate-900 dark:text-slate-100 truncate">
                        {ch.name}
                      </div>
                      <span className="font-mono tabular-nums text-xs text-slate-700 dark:text-slate-300 shrink-0">
                        {formatMs(ch.responseTimeMs)}
                      </span>
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                      {ch.country}
                      {ch.countryCode ? ` (${ch.countryCode})` : ''} · {ch.category}
                      {ch.videoQuality ? ` · ${ch.videoQuality}` : ''}
                    </div>
                    <div className="mt-2 flex items-center justify-between gap-2">
                      <StatusIndicator status={ch.status} />
                      <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                        HTTP {ch.httpStatus ?? '—'} · {ch.successfulAttempts}/{ch.attemptsCount}
                      </span>
                    </div>
                  </div>
                </div>
              </button>
            ))}
          </div>

          {totalPages > 1 && (
            <div className="flex items-center justify-between gap-4 text-xs text-slate-600 dark:text-slate-400">
              <span className="font-mono tabular-nums">
                Page {safePage} of {totalPages} ({(safePage - 1) * PAGE_SIZE + 1}–
                {Math.min(safePage * PAGE_SIZE, filtered.length)} of{' '}
                {filtered.length.toLocaleString('en-US')})
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 disabled:opacity-40 hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
                  Prev
                </button>
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 disabled:opacity-40 hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  Next
                  <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
