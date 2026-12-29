/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { Moon, RefreshCw, Sun } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { AutomationTab } from './components/AutomationTab.tsx';
import { ChannelDrawer } from './components/ChannelDrawer.tsx';
import { ChannelsTab } from './components/ChannelsTab.tsx';
import { FilesTab } from './components/FilesTab.tsx';
import { OverviewTab } from './components/OverviewTab.tsx';
import { RegionsTab } from './components/RegionsTab.tsx';
import type {
  ChannelHealthResult,
  HealthReport,
  HealthStatus,
  HistoryStore,
  ScanProgress,
} from './core/types.ts';
import type { DashboardTab, GithubStatusInfo } from './dashboardTypes.ts';

const NAV_ITEMS: Array<{ id: DashboardTab; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'channels', label: 'Channels' },
  { id: 'regions', label: 'Regions' },
  { id: 'files', label: 'Files' },
  { id: 'automation', label: 'Automation' },
];

const INITIAL_PROGRESS: ScanProgress = {
  active: false,
  scanId: null,
  phase: 'idle',
  totalChannels: 0,
  checkedChannels: 0,
  workingCount: 0,
  failedCount: 0,
  startedAt: null,
  error: null,
};

export default function App() {
  const staticPagesEnv = import.meta.env.VITE_STATIC_PAGES === 'true';

  const [tab, setTab] = useState<DashboardTab>('overview');
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem('hikaru-theme') === 'dark';
    } catch {
      return false;
    }
  });

  const [report, setReport] = useState<HealthReport | null>(null);
  const [history, setHistory] = useState<HistoryStore | null>(null);
  const [githubStatus, setGithubStatus] = useState<GithubStatusInfo | null>(null);
  const [staticPagesMode, setStaticPagesMode] = useState<boolean>(staticPagesEnv);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [scanProgress, setScanProgress] = useState<ScanProgress>(INITIAL_PROGRESS);
  const [selectedChannel, setSelectedChannel] = useState<ChannelHealthResult | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<HealthStatus | 'ALL'>('ALL');
  const [countryFilter, setCountryFilter] = useState('ALL');
  const [languageFilter, setLanguageFilter] = useState('ALL');
  const [categoryFilter, setCategoryFilter] = useState('ALL');

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) root.classList.add('dark');
    else root.classList.remove('dark');
    try {
      localStorage.setItem('hikaru-theme', darkMode ? 'dark' : 'light');
    } catch {
      // Ignore storage errors.
    }
  }, [darkMode]);

  const loadData = useCallback(async () => {
    setLoadError(null);
    try {
      let nextReport: HealthReport | null = null;
      let usedStatic = staticPagesEnv;

      if (!staticPagesEnv) {
        const apiResp = await fetch('/api/health', { cache: 'no-store' });
        if (apiResp.ok) {
          nextReport = (await apiResp.json()) as HealthReport;
          usedStatic = false;
        } else if (apiResp.status !== 404) {
          usedStatic = true;
        }
      }

      if (!nextReport) {
        const staticResp = await fetch('./generated/health.json', { cache: 'no-store' });
        if (staticResp.ok) {
          nextReport = (await staticResp.json()) as HealthReport;
          if (staticPagesEnv) usedStatic = true;
        }
      }

      setStaticPagesMode(usedStatic);
      setReport(nextReport);

      if (!usedStatic) {
        const [histResp, ghResp] = await Promise.all([
          fetch('/api/history').catch(() => null),
          fetch('/api/github/status').catch(() => null),
        ]);
        if (histResp?.ok) {
          setHistory((await histResp.json()) as HistoryStore);
        }
        if (ghResp?.ok) {
          setGithubStatus((await ghResp.json()) as GithubStatusInfo);
        }
      }

      if (!nextReport) {
        setLoadError('No health report is available yet. Run a scan to generate outputs.');
      }
    } catch {
      setLoadError('Failed to load health report data.');
    } finally {
      setLoading(false);
    }
  }, [staticPagesEnv]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Poll active scan status smoothly until completion.
  useEffect(() => {
    if (staticPagesMode) return;
    let timer: number | undefined;
    let cancelled = false;

    const poll = async () => {
      try {
        const resp = await fetch('/api/scan/status', { cache: 'no-store' });
        if (!resp.ok || cancelled) return;
        const status = (await resp.json()) as ScanProgress;
        setScanProgress((prev) => {
          if (prev.active && !status.active && status.phase === 'completed') {
            void loadData();
          }
          return status;
        });
        if (status.active && !cancelled) {
          timer = window.setTimeout(poll, 700);
        }
      } catch {
        // Ignore transient poll errors.
      }
    };

    if (scanProgress.active) {
      timer = window.setTimeout(poll, 500);
    }

    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [scanProgress.active, staticPagesMode, loadData]);

  const handleStartScan = async (options?: {
    mode: 'fixture' | 'remote';
    sourceUrl?: string;
    concurrency: number;
    maxChannels: number;
    useFfprobe: boolean;
    includeSlowInHealthyPlaylist: boolean;
  }) => {
    if (staticPagesMode || scanProgress.active) return;
    setLoadError(null);
    try {
      const resp = await fetch('/api/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          options ?? {
            mode: 'fixture',
            concurrency: 6,
            maxChannels: 0,
            useFfprobe: false,
            includeSlowInHealthyPlaylist: false,
          }
        ),
      });
      if (!resp.ok) {
        const err = (await resp.json().catch(() => null)) as { error?: string } | null;
        setLoadError(err?.error ?? 'Could not start health scan.');
        return;
      }
      setScanProgress({
        active: true,
        scanId: null,
        phase: 'fetching',
        totalChannels: 0,
        checkedChannels: 0,
        workingCount: 0,
        failedCount: 0,
        startedAt: new Date().toISOString(),
        error: null,
      });
    } catch {
      setLoadError('Network error while starting scan.');
    }
  };

  const handleCancelScan = async () => {
    try {
      await fetch('/api/scan/cancel', { method: 'POST' });
    } catch {
      // Ignore cancel errors.
    }
  };

  const handleFilterStatus = (status: HealthStatus) => {
    setStatusFilter(status);
    setTab('channels');
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Top Bar Contract: strictly 3 zones separated by gap-8 */}
      <header className="sticky top-0 z-30 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm border-b border-slate-200 dark:border-slate-800">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
          <button
            type="button"
            onClick={() => setTab('overview')}
            className="text-lg font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0"
          >
            Hikaru IPTV
          </button>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium" aria-label="Primary navigation">
            {NAV_ITEMS.map((item) => {
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'border-blue-600 text-slate-900 dark:text-white'
                      : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={() => {
                if (staticPagesMode) {
                  setTab('files');
                } else {
                  void handleStartScan();
                }
              }}
              disabled={scanProgress.active}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-md bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${scanProgress.active ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              {staticPagesMode
                ? 'Export M3U'
                : scanProgress.active
                  ? 'Scanning...'
                  : 'Run Scan'}
            </button>
          </div>
        </div>
      </header>

      {/* Mobile navigation strip */}
      <nav
        className="md:hidden border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto"
        aria-label="Mobile navigation"
      >
        <div className="flex items-center gap-1 px-3 py-1.5 min-w-max">
          {NAV_ITEMS.map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`px-3 py-2 text-xs font-medium rounded-md whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </nav>

      {/* Main viewport */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-8">
        {scanProgress.active && (
          <div className="mb-6 border border-blue-200 dark:border-blue-900/60 bg-blue-50 dark:bg-blue-950/30 rounded-lg px-4 py-3 flex items-center justify-between gap-4 text-xs">
            <div className="text-blue-800 dark:text-blue-200">
              <span className="font-semibold">Scan in progress:</span>{' '}
              {scanProgress.phase === 'probing'
                ? `Checked ${scanProgress.checkedChannels} of ${scanProgress.totalChannels} channels`
                : `Stage: ${scanProgress.phase}`}
            </div>
            <button
              type="button"
              onClick={handleCancelScan}
              className="font-medium text-blue-700 dark:text-blue-300 hover:underline whitespace-nowrap shrink-0"
            >
              Cancel
            </button>
          </div>
        )}

        {loadError && (
          <div className="mb-6 border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 rounded-lg px-4 py-3 text-xs text-rose-800 dark:text-rose-200">
            {loadError}
          </div>
        )}

        {loading ? (
          <div className="space-y-6 animate-pulse">
            <div className="h-20 rounded-lg bg-slate-200/70 dark:bg-slate-800/70" />
            <div className="grid grid-cols-2 md:grid-cols-6 gap-4">
              {Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className="h-24 rounded-lg bg-slate-200/70 dark:bg-slate-800/70" />
              ))}
            </div>
            <div className="h-80 rounded-lg bg-slate-200/70 dark:bg-slate-800/70" />
          </div>
        ) : !report ? (
          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-10 text-center space-y-3">
            <h1 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              No Health Report Generated Yet
            </h1>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              Start a scan to fetch a playlist, verify channels, and generate M3U, JSON, and CSV outputs.
            </p>
            {!staticPagesMode && (
              <button
                type="button"
                onClick={() => void handleStartScan()}
                className="px-4 py-2 text-xs font-medium rounded-md bg-blue-600 text-white hover:bg-blue-700"
              >
                Run Verification Scan
              </button>
            )}
          </div>
        ) : tab === 'overview' ? (
          <OverviewTab
            report={report}
            history={history}
            onFilterStatus={handleFilterStatus}
            onNavigate={setTab}
            staticPagesMode={staticPagesMode}
          />
        ) : tab === 'channels' ? (
          <ChannelsTab
            channels={report.channels}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            statusFilter={statusFilter}
            onStatusFilterChange={setStatusFilter}
            countryFilter={countryFilter}
            onCountryFilterChange={setCountryFilter}
            languageFilter={languageFilter}
            onLanguageFilterChange={setLanguageFilter}
            categoryFilter={categoryFilter}
            onCategoryFilterChange={setCategoryFilter}
            onSelectChannel={setSelectedChannel}
          />
        ) : tab === 'regions' ? (
          <RegionsTab report={report} onSelectChannel={setSelectedChannel} />
        ) : tab === 'files' ? (
          <FilesTab staticPagesMode={staticPagesMode} />
        ) : (
          <AutomationTab
            staticPagesMode={staticPagesMode}
            scanProgress={scanProgress}
            githubStatus={githubStatus}
            onStartScan={(opts) => void handleStartScan(opts)}
            onCancelScan={() => void handleCancelScan()}
          />
        )}
      </main>

      {/* Quiet footer with light/dark theme toggle */}
      <footer className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-slate-500 dark:text-slate-400">
          <div>
            Hikaru-IPTV · Metadata-preserving playlist health monitor · Does not host or proxy streams
          </div>
          <div className="flex items-center gap-4">
            <a
              href={staticPagesMode ? './generated/playlist.m3u' : '/generated/playlist.m3u'}
              className="hover:text-slate-900 dark:hover:text-slate-100"
            >
              playlist.m3u
            </a>
            <a
              href={staticPagesMode ? './generated/health.json' : '/generated/health.json'}
              className="hover:text-slate-900 dark:hover:text-slate-100"
            >
              health.json
            </a>
            <button
              type="button"
              onClick={() => setDarkMode((prev) => !prev)}
              aria-label={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
              className="inline-flex items-center gap-1.5 hover:text-slate-900 dark:hover:text-slate-100 transition-colors"
            >
              {darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              <span>{darkMode ? 'Light' : 'Dark'}</span>
            </button>
          </div>
        </div>
      </footer>

      <ChannelDrawer
        channel={selectedChannel}
        onClose={() => setSelectedChannel(null)}
      />
    </div>
  );
}
