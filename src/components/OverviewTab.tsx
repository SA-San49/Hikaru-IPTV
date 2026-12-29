import { ArrowUpRight, Check, Copy, Download } from 'lucide-react';
import { useState } from 'react';
import type { HealthReport, HealthStatus, HistoryStore } from '../core/types.ts';
import { formatMs, formatTimestamp, STATUS_META, type DashboardTab } from '../dashboardTypes.ts';
import { StatusIndicator } from './ChannelPrimitives.tsx';

interface OverviewTabProps {
  report: HealthReport;
  history: HistoryStore | null;
  onFilterStatus: (status: HealthStatus) => void;
  onNavigate: (tab: DashboardTab) => void;
  staticPagesMode: boolean;
}

function getCopyableFileUrl(filename: string, staticPagesMode: boolean): string {
  if (staticPagesMode && typeof window !== 'undefined') {
    const match = window.location.hostname.match(/^([^.]+)\.github\.io$/i);
    if (match) {
      const owner = match[1];
      const repo = window.location.pathname.split('/').filter(Boolean)[0] || 'Hikaru-IPTV';
      return `https://raw.githubusercontent.com/${owner}/${repo}/main/generated/${filename}`;
    }
    return `${window.location.origin}/generated/${filename}`;
  }
  if (typeof window !== 'undefined') {
    return `${window.location.origin}/generated/${filename}`;
  }
  return `./generated/${filename}`;
}

export function OverviewTab({
  report,
  history,
  onFilterStatus,
  onNavigate,
  staticPagesMode,
}: OverviewTabProps) {
  const [copiedFile, setCopiedFile] = useState<string | null>(null);
  const s = report.summary;
  const pct = (value: number) => (s.total > 0 ? ((value / s.total) * 100).toFixed(1) : '0.0');

  const workingCount = s.workingPlaylistCount ?? s.working + s.slow;
  const inconsistentCount = s.inconsistentPlaylistCount ?? s.inconclusive + s.unstable;
  const unavailableCount = s.unavailablePlaylistCount ?? s.unavailable;
  const allCount = s.allPlaylistCount ?? s.total;

  const kpis: Array<{ label: string; value: number; status?: HealthStatus; hint: string }> = [
    { label: 'Total Channels', value: s.total, hint: 'All parsed entries' },
    { label: 'Working', value: s.working, status: 'WORKING', hint: `${pct(s.working)}% verified` },
    { label: 'Slow', value: s.slow, status: 'SLOW', hint: `>${report.config.slowThresholdMs} ms` },
    { label: 'Unstable', value: s.unstable, status: 'UNSTABLE', hint: 'Retry / history variance' },
    {
      label: 'Region Restricted',
      value: s.regionRestricted,
      status: 'REGION_RESTRICTED',
      hint: 'Available elsewhere',
    },
    { label: 'Unavailable', value: s.unavailable, status: 'UNAVAILABLE', hint: 'Failed media check' },
  ];

  const barSegments: Array<{ status: HealthStatus; count: number }> = [
    { status: 'WORKING', count: s.working },
    { status: 'SLOW', count: s.slow },
    { status: 'UNSTABLE', count: s.unstable },
    { status: 'REGION_RESTRICTED', count: s.regionRestricted },
    { status: 'UNAVAILABLE', count: s.unavailable },
    { status: 'INCONCLUSIVE', count: s.inconclusive },
  ];

  const latencyRows = report.channels
    .filter((c) => c.responseTimeMs !== null && (c.status === 'WORKING' || c.status === 'SLOW'))
    .sort((a, b) => (a.responseTimeMs ?? 0) - (b.responseTimeMs ?? 0))
    .slice(0, 6);

  const maxLatency = Math.max(
    report.config.slowThresholdMs,
    ...latencyRows.map((c) => c.responseTimeMs ?? 0),
    100
  );

  const downloads = [
    {
      name: 'Hikaru-IPTV(Working).m3u',
      label: 'Hikaru-IPTV(Working)',
      detail: `${workingCount.toLocaleString('en-US')} channels · WORKING + SLOW`,
      href: staticPagesMode
        ? './generated/Hikaru-IPTV(Working).m3u'
        : `/api/files/${encodeURIComponent('Hikaru-IPTV(Working).m3u')}?download=1`,
    },
    {
      name: 'Hikaru-IPTV(All).m3u',
      label: 'Hikaru-IPTV(All)',
      detail: `${allCount.toLocaleString('en-US')} channels · all entries, lossless metadata`,
      href: staticPagesMode
        ? './generated/Hikaru-IPTV(All).m3u'
        : `/api/files/${encodeURIComponent('Hikaru-IPTV(All).m3u')}?download=1`,
    },
    {
      name: 'Hikaru-IPTV(Inconsistent).m3u',
      label: 'Hikaru-IPTV(Inconsistent)',
      detail: `${inconsistentCount.toLocaleString('en-US')} channels · INCONCLUSIVE + UNSTABLE`,
      href: staticPagesMode
        ? './generated/Hikaru-IPTV(Inconsistent).m3u'
        : `/api/files/${encodeURIComponent('Hikaru-IPTV(Inconsistent).m3u')}?download=1`,
    },
    {
      name: 'Hikaru-IPTV(Unavailable).m3u',
      label: 'Hikaru-IPTV(Unavailable)',
      detail: `${unavailableCount.toLocaleString('en-US')} channels · failed media check`,
      href: staticPagesMode
        ? './generated/Hikaru-IPTV(Unavailable).m3u'
        : `/api/files/${encodeURIComponent('Hikaru-IPTV(Unavailable).m3u')}?download=1`,
    },
    {
      name: 'health.json',
      label: 'health.json',
      detail: 'Structured channel metrics & probe codecs',
      href: staticPagesMode ? './generated/health.json' : '/api/files/health.json?download=1',
    },
    {
      name: 'report.csv',
      label: 'report.csv',
      detail: 'RFC-4180 spreadsheet export',
      href: staticPagesMode ? './generated/report.csv' : '/api/files/report.csv?download=1',
    },
  ];

  const handleCopyUrl = async (filename: string) => {
    try {
      await navigator.clipboard.writeText(getCopyableFileUrl(filename, staticPagesMode));
      setCopiedFile(filename);
      setTimeout(() => {
        setCopiedFile((prev) => (prev === filename ? null : prev));
      }, 1800);
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  };

  return (
    <div className="space-y-8">
      {/* Intro summary header */}
      <section className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-6">
        <div className="space-y-2 max-w-2xl">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            {report.sourceKind === 'fixture' ? 'Local Verification Fixture' : 'Remote Playlist Scan'}
            <span className="mx-2" aria-hidden="true">·</span>
            <span>{report.sourceLabel}</span>
            <span className="mx-2" aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">Hash {report.contentHash}</span>
          </p>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 dark:text-slate-100 text-balance">
            Global Playlist Health Overview
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Last completed scan {formatTimestamp(report.completedAt)} in{' '}
            <span className="font-mono tabular-nums">{(report.durationMs / 1000).toFixed(2)}s</span>.
            All source metadata attributes and directives are preserved without modification.
          </p>
        </div>

        <div className="flex items-center gap-6 text-xs text-slate-600 dark:text-slate-400 shrink-0">
          <div>
            <div className="text-slate-500 dark:text-slate-400">Avg Latency</div>
            <div className="text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {formatMs(s.avgResponseTimeMs)}
            </div>
          </div>
          <div className="h-8 w-px bg-slate-200 dark:bg-slate-800" aria-hidden="true" />
          <div>
            <div className="text-slate-500 dark:text-slate-400">Inconclusive</div>
            <div className="text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {s.inconclusive}
            </div>
          </div>
          <div className="h-8 w-px bg-slate-200 dark:bg-slate-800" aria-hidden="true" />
          <div>
            <div className="text-slate-500 dark:text-slate-400">Redacted URLs</div>
            <div className="text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {s.redactedUrlCount}
            </div>
          </div>
        </div>
      </section>

      {/* Primary KPI strip */}
      <section aria-label="Channel status summary">
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-px bg-slate-200 dark:bg-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
          {kpis.map((item) => {
            const isInteractive = Boolean(item.status);
            return (
              <button
                key={item.label}
                type="button"
                onClick={() => {
                  if (item.status) onFilterStatus(item.status);
                  else onNavigate('channels');
                }}
                className={`text-left bg-white dark:bg-slate-900 p-4 transition-colors ${
                  isInteractive
                    ? 'hover:bg-slate-50 dark:hover:bg-slate-800/70 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-blue-600'
                    : 'hover:bg-slate-50 dark:hover:bg-slate-800/70'
                }`}
              >
                <div className="text-xs font-medium text-slate-500 dark:text-slate-400 truncate">
                  {item.label}
                </div>
                <div className="mt-2 text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {item.value}
                </div>
                <div
                  className={`mt-1 text-xs truncate ${
                    item.status
                      ? STATUS_META[item.status].textClass
                      : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {item.hint}
                </div>
              </button>
            );
          })}
        </div>

        {/* Distribution bar */}
        <div className="mt-4">
          <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
            {barSegments.map((seg) => {
              if (seg.count === 0 || s.total === 0) return null;
              const width = `${(seg.count / s.total) * 100}%`;
              return (
                <div
                  key={seg.status}
                  className={`${STATUS_META[seg.status].barClass} transition-opacity hover:opacity-85`}
                  style={{ width }}
                  title={`${STATUS_META[seg.status].label}: ${seg.count}`}
                />
              );
            })}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-600 dark:text-slate-400">
            {barSegments.map((seg) => (
              <button
                key={seg.status}
                type="button"
                onClick={() => onFilterStatus(seg.status)}
                className="inline-flex items-center gap-2 hover:text-slate-900 dark:hover:text-slate-100 transition-colors"
              >
                <span className={`w-2.5 h-2.5 rounded-xs ${STATUS_META[seg.status].barClass}`} aria-hidden="true" />
                <span>{STATUS_META[seg.status].label}</span>
                <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">{seg.count}</span>
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Two-column body: Latency profile + Generated Outputs */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        <div className="lg:col-span-7 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900">
          <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Verified Stream Response Times
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Fastest to slowest working streams · Slow threshold {report.config.slowThresholdMs} ms
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('channels')}
              className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap shrink-0"
            >
              View all
              <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
            {latencyRows.length === 0 ? (
              <div className="p-6 text-sm text-slate-500 dark:text-slate-400">
                No verified working streams in this scan.
              </div>
            ) : (
              latencyRows.map((ch) => {
                const widthPct = Math.min(100, Math.max(4, ((ch.responseTimeMs ?? 0) / maxLatency) * 100));
                return (
                  <div key={ch.id} className="px-5 py-3.5 space-y-2">
                    <div className="flex items-center justify-between gap-4">
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                          {ch.name}
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400">
                          {ch.country} · {ch.category} · {ch.probeMethod}
                        </div>
                      </div>
                      <div className="flex items-center gap-4 shrink-0">
                        <StatusIndicator status={ch.status} />
                        <span className="font-mono tabular-nums text-xs font-medium text-slate-700 dark:text-slate-200 w-16 text-right">
                          {formatMs(ch.responseTimeMs)}
                        </span>
                      </div>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                      <div
                        className={`h-full rounded-full ${STATUS_META[ch.status].barClass}`}
                        style={{ width: `${widthPct}%` }}
                      />
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        <div className="lg:col-span-5 space-y-6">
          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Generated Repository Outputs
              </h2>
              <button
                type="button"
                onClick={() => onNavigate('files')}
                className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap shrink-0"
              >
                Inspect files
              </button>
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {downloads.map((item) => {
                const isCopied = copiedFile === item.name;
                return (
                  <div
                    key={item.name}
                    className="flex items-center justify-between gap-3 px-5 py-3 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-mono font-medium text-slate-900 dark:text-slate-100 truncate">
                        {item.label}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                        {item.detail}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleCopyUrl(item.name)}
                        title={`Copy URL for ${item.name}`}
                        aria-label={`Copy URL for ${item.name}`}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
                      >
                        {isCopied ? (
                          <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                        <span>{isCopied ? 'Copied' : 'Copy'}</span>
                      </button>
                      <a
                        href={item.href}
                        download={item.name}
                        title={`Download ${item.name}`}
                        aria-label={`Download ${item.name}`}
                        className="inline-flex items-center justify-center p-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                      >
                        <Download className="w-3.5 h-3.5" aria-hidden="true" />
                      </a>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 px-5 py-4">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Scan Configuration & History
            </h2>
            <dl className="mt-3 grid grid-cols-2 gap-y-2.5 gap-x-4 text-xs">
              <div>
                <dt className="text-slate-500 dark:text-slate-400">Concurrency</dt>
                <dd className="font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100">
                  {report.config.concurrency} workers
                </dd>
              </div>
              <div>
                <dt className="text-slate-500 dark:text-slate-400">Retries / Rate Limit</dt>
                <dd className="font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100">
                  {report.config.retries} / {report.config.rateLimitMs} ms
                </dd>
              </div>
              <div>
                <dt className="text-slate-500 dark:text-slate-400">Connect / Stream Timeout</dt>
                <dd className="font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100">
                  {formatMs(report.config.connectTimeoutMs)} / {formatMs(report.config.streamTimeoutMs)}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500 dark:text-slate-400">Historical Snapshots</dt>
                <dd className="font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100">
                  {history?.snapshots.length ?? 1} recorded
                </dd>
              </div>
            </dl>
          </div>
        </div>
      </section>
    </div>
  );
}
