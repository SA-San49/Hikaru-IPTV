import { Play, Square } from 'lucide-react';
import { useState } from 'react';
import type { ScanProgress } from '../core/types.ts';
import type { GithubStatusInfo } from '../dashboardTypes.ts';

interface AutomationTabProps {
  staticPagesMode: boolean;
  scanProgress: ScanProgress;
  githubStatus: GithubStatusInfo | null;
  onStartScan: (options: {
    mode: 'fixture' | 'remote';
    sourceUrl?: string;
    concurrency: number;
    maxChannels: number;
    useFfprobe: boolean;
    includeSlowInHealthyPlaylist: boolean;
  }) => void;
  onCancelScan: () => void;
}

const RESEARCH_ROWS = [
  {
    name: 'zhimin-dev/iptv-checker',
    license: 'MIT',
    ffmpeg: 'Yes (--ffmpeg_check)',
    metadata: 'Rebuilds / normalizes tags',
    role: 'Pattern reference for FFmpeg validation',
  },
  {
    name: 'kristofferR/IPTVChecker',
    license: 'MIT',
    ffmpeg: 'Yes (codecs & thumbnails)',
    metadata: 'Export focused, not byte-exact',
    role: 'Reference for multi-format reports & CLI',
  },
  {
    name: 'iptv-org/iptv',
    license: 'The Unlicense',
    ffmpeg: 'Runner-level scripts',
    metadata: 'Clean categorized M3U files',
    role: 'Default global playlist source',
  },
];

export function AutomationTab({
  staticPagesMode,
  scanProgress,
  githubStatus,
  onStartScan,
  onCancelScan,
}: AutomationTabProps) {
  const [mode, setMode] = useState<'fixture' | 'remote'>('fixture');
  const [sourceUrl, setSourceUrl] = useState('https://iptv-org.github.io/iptv/index.m3u');
  const [concurrency, setConcurrency] = useState(6);
  const [maxChannels, setMaxChannels] = useState(25);
  const [useFfprobe, setUseFfprobe] = useState(true);
  const [includeSlow, setIncludeSlow] = useState(false);

  const [publishing, setPublishing] = useState(false);
  const [publishResult, setPublishResult] = useState<{
    ok?: boolean;
    error?: string;
    repositoryUrl?: string;
    uploadedCount?: number;
    pagesEnabled?: boolean;
    actionsWriteEnabled?: boolean;
    scanDispatched?: boolean;
  } | null>(null);

  const handlePublishGithub = async () => {
    setPublishing(true);
    setPublishResult(null);
    try {
      const resp = await fetch('/api/github/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ triggerScan: false }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setPublishResult({ ok: false, error: data?.error || 'Publish failed.' });
      } else {
        setPublishResult({ ok: true, ...data });
      }
    } catch {
      setPublishResult({ ok: false, error: 'Network error while publishing to GitHub.' });
    } finally {
      setPublishing(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onStartScan({
      mode,
      sourceUrl: mode === 'remote' ? sourceUrl.trim() : undefined,
      concurrency,
      maxChannels: mode === 'remote' ? maxChannels : 0,
      useFfprobe,
      includeSlowInHealthyPlaylist: includeSlow,
    });
  };

  return (
    <div className="space-y-8">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
          Automation & Repository Setup
        </h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Trigger on-demand scans, review GitHub Actions schedule and PR reviewer configs, and check server-side GitHub publishing readiness.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        <section className="lg:col-span-7 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-6 space-y-5">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Run Health Check Scan
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              {staticPagesMode
                ? 'Live server scans are disabled on static GitHub Pages. Trigger scans from GitHub Actions.'
                : 'Executes the lossless M3U health engine and updates playlist.m3u, full-playlist.m3u, health.json, report.csv, and README.md.'}
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="inline-flex p-1 rounded-md bg-slate-100 dark:bg-slate-800 text-xs font-medium">
              <button
                type="button"
                onClick={() => setMode('fixture')}
                className={`px-3 py-1.5 rounded-sm transition-colors ${
                  mode === 'fixture'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Verification Fixture
              </button>
              <button
                type="button"
                onClick={() => setMode('remote')}
                className={`px-3 py-1.5 rounded-sm transition-colors ${
                  mode === 'remote'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Public M3U URL
              </button>
            </div>

            {mode === 'remote' && (
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  Playlist Source URL (HTTP/HTTPS)
                </span>
                <input
                  type="url"
                  required
                  value={sourceUrl}
                  onChange={(e) => setSourceUrl(e.target.value)}
                  className="w-full h-10 px-3 text-sm font-mono rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
                />
              </label>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  Concurrency Workers
                </span>
                <input
                  type="number"
                  min={1}
                  max={24}
                  value={concurrency}
                  onChange={(e) => setConcurrency(Number(e.target.value) || 6)}
                  className="w-full h-10 px-3 text-sm font-mono tabular-nums rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                />
              </label>

              {mode === 'remote' && (
                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    Channel Cap (Remote)
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={250}
                    value={maxChannels}
                    onChange={(e) => setMaxChannels(Number(e.target.value) || 25)}
                    className="w-full h-10 px-3 text-sm font-mono tabular-nums rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  />
                </label>
              )}
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center gap-4 text-xs text-slate-700 dark:text-slate-300">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={useFfprobe}
                  onChange={(e) => setUseFfprobe(e.target.checked)}
                  disabled={mode === 'fixture'}
                  className="rounded border-slate-300"
                />
                <span>Use ffprobe deep inspection (remote streams)</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeSlow}
                  onChange={(e) => setIncludeSlow(e.target.checked)}
                  className="rounded border-slate-300"
                />
                <span>Include SLOW channels in playlist.m3u</span>
              </label>
            </div>

            <div className="flex items-center gap-3 pt-2">
              {scanProgress.active ? (
                <button
                  type="button"
                  onClick={onCancelScan}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-md bg-rose-600 text-white hover:bg-rose-700"
                >
                  <Square className="w-3.5 h-3.5" />
                  Cancel Scan
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={staticPagesMode}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-md bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  <Play className="w-3.5 h-3.5" />
                  Start Scan
                </button>
              )}
              {scanProgress.phase !== 'idle' && (
                <span className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-400">
                  {scanProgress.phase === 'probing'
                    ? `Probing ${scanProgress.checkedChannels}/${scanProgress.totalChannels}`
                    : scanProgress.phase === 'completed'
                      ? 'Last scan completed'
                      : scanProgress.error
                        ? scanProgress.error
                        : scanProgress.phase}
                </span>
              )}
            </div>
          </form>
        </section>

        <section className="lg:col-span-5 space-y-5">
          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-5 space-y-3">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              GitHub Repository & Automated Reviews
            </h2>
            <dl className="space-y-2.5 text-xs">
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500 dark:text-slate-400">Target Repository</dt>
                <dd className="font-mono text-slate-900 dark:text-slate-100">
                  {githubStatus?.repoOwner
                    ? `${githubStatus.repoOwner}/${githubStatus.repoName}`
                    : githubStatus?.repoName ?? 'Hikaru-IPTV'}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500 dark:text-slate-400">Server Token (GITHUB_TOKEN)</dt>
                <dd
                  className={`font-medium ${
                    githubStatus?.tokenConfigured
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-amber-700 dark:text-amber-400'
                  }`}
                >
                  {githubStatus?.tokenConfigured ? 'Configured' : 'Not detected in environment'}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500 dark:text-slate-400">Scheduled Workflow</dt>
                <dd className="font-mono text-slate-900 dark:text-slate-100">0 0,6,12,18 * * * (6 shards)</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500 dark:text-slate-400">CodeRabbit Review</dt>
                <dd className="font-mono text-slate-900 dark:text-slate-100">.coderabbit.yaml</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500 dark:text-slate-400">Sourcery AI Review</dt>
                <dd className="font-mono text-slate-900 dark:text-slate-100">.sourcery.yaml</dd>
              </div>
            </dl>
            {githubStatus?.tokenConfigured && !staticPagesMode ? (
              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
                <button
                  type="button"
                  onClick={() => void handlePublishGithub()}
                  disabled={publishing}
                  className="inline-flex items-center justify-center w-full px-4 py-2 text-xs font-medium rounded-md bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 hover:opacity-90 disabled:opacity-50"
                >
                  {publishing ? 'Publishing to GitHub...' : 'Publish / Sync Hikaru-IPTV'}
                </button>
                {publishResult?.ok && (
                  <p className="text-xs text-emerald-700 dark:text-emerald-400">
                    Synced {publishResult.uploadedCount} files to{' '}
                    <a
                      href={publishResult.repositoryUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="underline font-mono"
                    >
                      {publishResult.repositoryUrl}
                    </a>
                    .
                  </p>
                )}
                {publishResult?.error && (
                  <p className="text-xs text-rose-700 dark:text-rose-400">{publishResult.error}</p>
                )}
              </div>
            ) : (
              !githubStatus?.tokenConfigured && (
                <p className="text-xs text-slate-500 dark:text-slate-400 pt-2 border-t border-slate-100 dark:border-slate-800">
                  Direct API publishing requires <span className="font-mono">GITHUB_TOKEN</span> in server secrets. You can inspect all standalone repository workflows, configs, and docs under the Files tab.
                </p>
              )
            )}
          </div>
        </section>
      </div>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          Open-Source Research Summary
        </h2>
        <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                <th className="py-3 px-4 font-medium">Project</th>
                <th className="py-3 px-3 font-medium">License</th>
                <th className="py-3 px-3 font-medium">FFmpeg</th>
                <th className="py-3 px-3 font-medium">Metadata Preservation</th>
                <th className="py-3 px-4 font-medium">Role in Hikaru-IPTV</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {RESEARCH_ROWS.map((row) => (
                <tr key={row.name}>
                  <td className="py-3 px-4 font-mono text-slate-900 dark:text-slate-100 whitespace-nowrap">
                    {row.name}
                  </td>
                  <td className="py-3 px-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                    {row.license}
                  </td>
                  <td className="py-3 px-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                    {row.ffmpeg}
                  </td>
                  <td className="py-3 px-3 text-slate-600 dark:text-slate-300">
                    {row.metadata}
                  </td>
                  <td className="py-3 px-4 text-slate-600 dark:text-slate-300">
                    {row.role}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
