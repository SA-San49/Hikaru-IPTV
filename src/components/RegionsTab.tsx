import { SUPPORTED_REGIONS, type ChannelHealthResult, type HealthReport } from '../core/types.ts';
import { formatMs } from '../dashboardTypes.ts';
import { StatusIndicator } from './ChannelPrimitives.tsx';

interface RegionsTabProps {
  report: HealthReport;
  onSelectChannel: (channel: ChannelHealthResult) => void;
}

export function RegionsTab({ report, onSelectChannel }: RegionsTabProps) {
  const regionalChannels = report.channels.filter(
    (c) => c.regionalResults.length > 0 || c.status === 'REGION_RESTRICTED' || c.status === 'INCONCLUSIVE'
  );

  return (
    <div className="space-y-8">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
          Multi-Region Verification
        </h1>
        <p className="text-sm text-slate-500 dark:text-slate-400 max-w-2xl">
          Compares availability independently across authorized regional runners. No IP header spoofing is performed; when regional runners are unavailable, ambiguous failures are marked inconclusive.
        </p>
      </div>

      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        {SUPPORTED_REGIONS.map((region) => {
          const stats = report.regionalSummary[region.code];
          return (
            <div
              key={region.code}
              className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-3"
            >
              <div className="flex items-baseline justify-between">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {region.name}
                </h2>
                <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
                  {region.shortLabel}
                </span>
              </div>
              <dl className="space-y-1.5 text-xs">
                <div className="flex justify-between">
                  <dt className="text-slate-500 dark:text-slate-400">Tested</dt>
                  <dd className="font-mono tabular-nums text-slate-900 dark:text-slate-100">{stats.tested}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-emerald-700 dark:text-emerald-400">Available</dt>
                  <dd className="font-mono tabular-nums text-emerald-700 dark:text-emerald-400">{stats.available}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-amber-700 dark:text-amber-400">Slow</dt>
                  <dd className="font-mono tabular-nums text-amber-700 dark:text-amber-400">{stats.slow}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-rose-700 dark:text-rose-400">Unavailable</dt>
                  <dd className="font-mono tabular-nums text-rose-700 dark:text-rose-400">{stats.unavailable}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-500 dark:text-slate-400">Inconclusive</dt>
                  <dd className="font-mono tabular-nums text-slate-600 dark:text-slate-300">{stats.inconclusive}</dd>
                </div>
              </dl>
            </div>
          );
        })}
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          Cross-Region Comparison Matrix
        </h2>
        {regionalChannels.length === 0 ? (
          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-8 text-sm text-slate-500 dark:text-slate-400">
            No regional comparisons were recorded in this scan. Configure <span className="font-mono">HIKARU_REGIONAL_ENDPOINTS_JSON</span> or enable authorized runners in <span className="font-mono">.github/workflows/regional-verify.yml</span>.
          </div>
        ) : (
          <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400">
                  <th className="py-3 px-4">Channel</th>
                  <th className="py-3 px-3">Overall</th>
                  {SUPPORTED_REGIONS.map((r) => (
                    <th key={r.code} className="py-3 px-3 text-center">
                      {r.shortLabel}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs">
                {regionalChannels.map((ch) => (
                  <tr
                    key={ch.id}
                    onClick={() => onSelectChannel(ch)}
                    className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
                  >
                    <td className="py-3 px-4">
                      <div className="font-medium text-sm text-slate-900 dark:text-slate-100">
                        {ch.name}
                      </div>
                      <div className="text-slate-500 dark:text-slate-400">
                        {ch.country} · {ch.category}
                      </div>
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      <StatusIndicator status={ch.status} />
                    </td>
                    {SUPPORTED_REGIONS.map((r) => {
                      const rr = ch.regionalResults.find((item) => item.region === r.code);
                      if (!rr) {
                        return (
                          <td key={r.code} className="py-3 px-3 text-center text-slate-400">
                            —
                          </td>
                        );
                      }
                      const tone =
                        rr.status === 'AVAILABLE'
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : rr.status === 'SLOW'
                            ? 'text-amber-700 dark:text-amber-400'
                            : rr.status === 'UNAVAILABLE'
                              ? 'text-rose-700 dark:text-rose-400'
                              : 'text-slate-500 dark:text-slate-400';
                      return (
                        <td key={r.code} className="py-3 px-3 text-center whitespace-nowrap">
                          <div className={`font-medium ${tone}`}>{rr.status}</div>
                          <div className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                            {formatMs(rr.responseTimeMs)}
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
