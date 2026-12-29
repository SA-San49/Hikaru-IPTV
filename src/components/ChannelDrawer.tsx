import { X } from 'lucide-react';
import { useEffect } from 'react';
import type { ChannelHealthResult } from '../core/types.ts';
import { formatMs, formatTimestamp } from '../dashboardTypes.ts';
import { ChannelLogo, StatusIndicator } from './ChannelPrimitives.tsx';

interface ChannelDrawerProps {
  channel: ChannelHealthResult | null;
  onClose: () => void;
}

export function ChannelDrawer({ channel, onClose }: ChannelDrawerProps) {
  useEffect(() => {
    if (!channel) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [channel, onClose]);

  if (!channel) return null;

  const attrEntries = Object.entries(channel.metadata.attributes);

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-950/45 backdrop-blur-[1px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`${channel.name} details`}
    >
      <div
        className="w-full max-w-xl h-full overflow-y-auto bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800 p-6 space-y-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
          <div className="flex items-start gap-3 min-w-0">
            <ChannelLogo name={channel.name} src={channel.logo} />
            <div className="min-w-0">
              <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100 truncate">
                {channel.name}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                {channel.country}
                {channel.countryCode ? ` (${channel.countryCode})` : ''} · {channel.language} · {channel.category}
              </p>
              <div className="mt-2">
                <StatusIndicator status={channel.status} />
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close channel details"
            className="p-2 rounded-md text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <section className="space-y-2">
          <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
            Classification Reason
          </h3>
          <p className="text-sm text-slate-800 dark:text-slate-200">{channel.statusReason}</p>
          {channel.error && (
            <p className="text-xs font-mono text-rose-700 dark:text-rose-400">
              Last error: {channel.error}
            </p>
          )}
        </section>

        <section className="grid grid-cols-2 sm:grid-cols-4 gap-4 border-y border-slate-200 dark:border-slate-800 py-4 text-xs">
          <div>
            <div className="text-slate-500 dark:text-slate-400">Response Time</div>
            <div className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100 mt-1">
              {formatMs(channel.responseTimeMs)}
            </div>
          </div>
          <div>
            <div className="text-slate-500 dark:text-slate-400">Time to First Byte</div>
            <div className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100 mt-1">
              {formatMs(channel.timeToFirstByteMs)}
            </div>
          </div>
          <div>
            <div className="text-slate-500 dark:text-slate-400">Media Received</div>
            <div className="font-medium text-slate-900 dark:text-slate-100 mt-1">
              {channel.mediaDataReceived ? `Yes (${channel.probeMethod})` : 'No'}
            </div>
          </div>
          <div>
            <div className="text-slate-500 dark:text-slate-400">Historical Uptime</div>
            <div className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100 mt-1">
              {channel.history.uptimePercent !== null ? `${channel.history.uptimePercent}%` : '—'}
            </div>
          </div>
        </section>

        {(channel.codecVideo || channel.codecAudio || channel.resolution || channel.videoQuality) && (
          <section className="space-y-1">
            <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
              Stream Probe Media Details
            </h3>
            <p className="text-xs font-mono text-slate-700 dark:text-slate-300">
              Quality: {channel.videoQuality ?? '—'} · Resolution: {channel.resolution ?? '—'} · Video:{' '}
              {channel.codecVideo ?? '—'} · Audio: {channel.codecAudio ?? '—'}
            </p>
          </section>
        )}

        <section className="space-y-2">
          <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
            Regional Verification Results
          </h3>
          {channel.regionalResults.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {channel.regionalVerificationPending
                ? 'Regional runners were not configured for this failed primary check.'
                : 'Primary check succeeded; regional fallback verification was not required.'}
            </p>
          ) : (
            <div className="border border-slate-200 dark:border-slate-800 rounded-md divide-y divide-slate-100 dark:divide-slate-800">
              {channel.regionalResults.map((rr) => (
                <div key={rr.region} className="flex items-center justify-between gap-3 px-3 py-2.5 text-xs">
                  <div>
                    <div className="font-medium text-slate-900 dark:text-slate-100">
                      {rr.regionName} ({rr.region.toUpperCase()})
                    </div>
                    <div className="text-slate-500 dark:text-slate-400">
                      {rr.error ?? (rr.mediaReceived ? 'Media verified' : 'No media')}
                    </div>
                  </div>
                  <div className="text-right font-mono tabular-nums shrink-0">
                    <div className="font-medium text-slate-900 dark:text-slate-100">{rr.status}</div>
                    <div className="text-slate-500 dark:text-slate-400">
                      {rr.httpStatus ? `HTTP ${rr.httpStatus} · ` : ''}
                      {formatMs(rr.responseTimeMs)}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="space-y-2">
          <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
            Probe Attempt Timeline
          </h3>
          <div className="border border-slate-200 dark:border-slate-800 rounded-md divide-y divide-slate-100 dark:divide-slate-800">
            {channel.attempts.map((a) => (
              <div key={a.attempt} className="px-3 py-2.5 text-xs space-y-1">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-slate-900 dark:text-slate-100">
                    Attempt {a.attempt} · {a.accessible ? 'Passed' : 'Failed'}
                  </span>
                  <span className="font-mono tabular-nums text-slate-600 dark:text-slate-400">
                    {a.httpStatus ? `HTTP ${a.httpStatus}` : a.errorCode ?? 'ERR'} · {formatMs(a.totalDurationMs)}
                  </span>
                </div>
                <div className="text-slate-500 dark:text-slate-400">
                  {a.errorMessage ?? `Sampled ${a.probe.bytesSampled} bytes (${a.probe.method})`}
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="space-y-2">
          <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
            Preserved EXTINF Metadata
          </h3>
          <p className="text-xs font-mono text-slate-600 dark:text-slate-400 break-all bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md p-2.5">
            {channel.publicUrl}
          </p>
          {channel.hasSensitiveUrl && (
            <p className="text-xs text-amber-700 dark:text-amber-400">
              Sensitive URL parameters were detected and redacted from public reports.
            </p>
          )}
          <div className="border border-slate-200 dark:border-slate-800 rounded-md divide-y divide-slate-100 dark:divide-slate-800">
            {attrEntries.map(([key, val]) => (
              <div key={key} className="grid grid-cols-3 gap-2 px-3 py-2 text-xs">
                <dt className="font-mono text-slate-500 dark:text-slate-400 truncate">{key}</dt>
                <dd className="col-span-2 font-mono text-slate-900 dark:text-slate-100 break-all">
                  {val || '""'}
                </dd>
              </div>
            ))}
            {channel.metadata.extraDirectives.map((dir, i) => (
              <div key={`${dir}-${i}`} className="px-3 py-2 text-xs font-mono text-slate-700 dark:text-slate-300 break-all">
                {dir}
              </div>
            ))}
          </div>
        </section>

        <p className="text-xs text-slate-500 dark:text-slate-400">
          Last checked: {formatTimestamp(channel.lastCheckedAt)}
        </p>
      </div>
    </div>
  );
}
