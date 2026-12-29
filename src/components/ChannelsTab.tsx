import { Search, X } from 'lucide-react';
import { useMemo } from 'react';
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

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return channels.filter((ch) => {
      if (statusFilter !== 'ALL' && ch.status !== statusFilter) return false;
      if (countryFilter !== 'ALL' && ch.country !== countryFilter) return false;
      if (languageFilter !== 'ALL' && ch.language !== languageFilter) return false;
      if (categoryFilter !== 'ALL' && ch.category !== categoryFilter) return false;
      if (q) {
        const hay = `${ch.name} ${ch.tvgId} ${ch.country} ${ch.language} ${ch.category}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [channels, searchQuery, statusFilter, countryFilter, languageFilter, categoryFilter]);

  const hasFilters =
    Boolean(searchQuery.trim()) ||
    statusFilter !== 'ALL' ||
    countryFilter !== 'ALL' ||
    languageFilter !== 'ALL' ||
    categoryFilter !== 'ALL';

  const resetFilters = () => {
    onSearchChange('');
    onStatusFilterChange('ALL');
    onCountryFilterChange('ALL');
    onLanguageFilterChange('ALL');
    onCategoryFilterChange('ALL');
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Channel Explorer
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Showing <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">{filtered.length}</span> of{' '}
            <span className="font-mono tabular-nums">{channels.length}</span> monitored channels. Select any row to inspect preserved metadata and regional results.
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
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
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
            placeholder="Search channel name or ID..."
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
                  <th className="py-3 px-3">Country / Lang</th>
                  <th className="py-3 px-3">Category</th>
                  <th className="py-3 px-3">Status</th>
                  <th className="py-3 px-3 text-right">HTTP</th>
                  <th className="py-3 px-3 text-right">Latency</th>
                  <th className="py-3 px-4 text-right">Attempts</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-sm">
                {filtered.map((ch) => (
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
                      {ch.country} · {ch.language}
                    </td>
                    <td className="py-3 px-3 text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      {ch.category}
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
            {filtered.map((ch) => (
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
                      {ch.country} · {ch.language} · {ch.category}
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
        </>
      )}
    </div>
  );
}
