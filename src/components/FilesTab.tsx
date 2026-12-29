import { Check, Copy, Download } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { RepoFileEntry } from '../dashboardTypes.ts';

interface FilesTabProps {
  staticPagesMode: boolean;
}

const GENERATED_FILES = [
  { name: 'Hikaru-IPTV(Working).m3u', label: 'Working Playlist (WORKING + SLOW)' },
  { name: 'Hikaru-IPTV(All).m3u', label: 'All Channels (Lossless Metadata)' },
  { name: 'Hikaru-IPTV(Inconsistent).m3u', label: 'Inconsistent (INCONCLUSIVE + UNSTABLE)' },
  { name: 'Hikaru-IPTV(Unavailable).m3u', label: 'Unavailable (Failed Validation)' },
  { name: 'playlist.m3u', label: 'Legacy Alias (Working)' },
  { name: 'full-playlist.m3u', label: 'Legacy Alias (All)' },
  { name: 'health.json', label: 'Structured Health Report' },
  { name: 'report.csv', label: 'CSV Spreadsheet Report' },
  { name: 'README.md', label: 'Auto-Updated README' },
];

function getPlaylistLink(filename: string, staticPagesMode: boolean): string {
  if (typeof window === 'undefined') return `./generated/${filename}`;
  if (staticPagesMode) {
    const match = window.location.hostname.match(/^([^.]+)\.github\.io$/i);
    if (match) {
      const repo = window.location.pathname.split('/').filter(Boolean)[0] || 'Hikaru-IPTV';
      return `https://raw.githubusercontent.com/${match[1]}/${repo}/main/generated/${filename}`;
    }
  }
  return `${window.location.origin}/generated/${filename}`;
}

export function FilesTab({ staticPagesMode }: FilesTabProps) {
  const [selectedName, setSelectedName] = useState<string>('Hikaru-IPTV(Working).m3u');
  const [selectedKind, setSelectedKind] = useState<'generated' | 'repo'>('generated');
  const [content, setContent] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(false);
  const [repoFiles, setRepoFiles] = useState<RepoFileEntry[]>([]);
  const [copied, setCopied] = useState<boolean>(false);
  const [copiedUrl, setCopiedUrl] = useState<boolean>(false);

  useEffect(() => {
    if (staticPagesMode) return;
    fetch('/api/repo-files')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.files) setRepoFiles(data.files);
      })
      .catch(() => {});
  }, [staticPagesMode]);

  useEffect(() => {
    if (selectedKind === 'repo') {
      const found = repoFiles.find((f) => f.path === selectedName);
      setContent(found?.content ?? '');
      return;
    }

    setLoading(true);
    const url = staticPagesMode
      ? selectedName === 'README.md'
        ? './README.md'
        : `./generated/${selectedName}`
      : `/api/files/${encodeURIComponent(selectedName)}`;

    fetch(url)
      .then((r) => (r.ok ? r.text() : 'File preview unavailable in this environment.'))
      .then((text) => setContent(text))
      .catch(() => setContent('Unable to load file preview.'))
      .finally(() => setLoading(false));
  }, [selectedName, selectedKind, repoFiles, staticPagesMode]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  };

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(getPlaylistLink(selectedName, staticPagesMode));
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 1800);
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  };

  const downloadHref =
    selectedKind === 'generated'
      ? staticPagesMode
        ? `./generated/${selectedName}`
        : `/api/files/${encodeURIComponent(selectedName)}?download=1`
      : null;

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
          Repository Files & Exports
        </h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Copy playlist URLs instantly, preview generated M3U/JSON/CSV outputs, and inspect GitHub Actions workflows.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <aside className="lg:col-span-4 space-y-6">
          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-500 dark:text-slate-400">
              Generated Outputs
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {GENERATED_FILES.map((file) => {
                const active = selectedKind === 'generated' && selectedName === file.name;
                return (
                  <button
                    key={file.name}
                    type="button"
                    onClick={() => {
                      setSelectedKind('generated');
                      setSelectedName(file.name);
                    }}
                    className={`w-full text-left px-4 py-3 transition-colors ${
                      active
                        ? 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/60 text-slate-900 dark:text-slate-100'
                    }`}
                  >
                    <div className="font-mono text-xs font-medium">{file.name}</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {file.label}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {repoFiles.length > 0 && (
            <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-500 dark:text-slate-400">
                Workflows, Reviewers & Docs
              </div>
              <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-96 overflow-y-auto">
                {repoFiles.map((file) => {
                  const active = selectedKind === 'repo' && selectedName === file.path;
                  return (
                    <button
                      key={file.path}
                      type="button"
                      onClick={() => {
                        setSelectedKind('repo');
                        setSelectedName(file.path);
                      }}
                      className={`w-full text-left px-4 py-2.5 transition-colors flex items-center justify-between gap-2 ${
                        active
                          ? 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/60 text-slate-800 dark:text-slate-200'
                      }`}
                    >
                      <span className="font-mono text-xs truncate">{file.path}</span>
                      <span className="font-mono tabular-nums text-[11px] text-slate-400 shrink-0">
                        {(file.sizeBytes / 1024).toFixed(1)} KB
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </aside>

        <section className="lg:col-span-8 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-slate-200 dark:border-slate-800">
            <span className="font-mono text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
              {selectedName}
            </span>
            <div className="flex items-center gap-2">
              {selectedKind === 'generated' && selectedName !== 'README.md' && (
                <button
                  type="button"
                  onClick={handleCopyLink}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                >
                  {copiedUrl ? <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedUrl ? 'Link Copied' : 'Copy Link'}
                </button>
              )}
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? 'Copied' : 'Copy'}
              </button>
              {downloadHref && (
                <a
                  href={downloadHref}
                  download={selectedName}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 hover:opacity-90 whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download
                </a>
              )}
            </div>
          </div>

          <pre className="p-4 text-xs font-mono leading-relaxed text-slate-800 dark:text-slate-200 bg-slate-50 dark:bg-slate-950 overflow-auto max-h-[620px] whitespace-pre">
            {loading ? 'Loading file content...' : content || 'No content available.'}
          </pre>
        </section>
      </div>
    </div>
  );
}
