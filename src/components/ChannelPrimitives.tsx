import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Globe2,
  HelpCircle,
  XCircle,
} from 'lucide-react';
import type { HealthStatus } from '../core/types.ts';
import { STATUS_META, isValidLogoUrl } from '../dashboardTypes.ts';
import { useState } from 'react';

export function StatusIndicator({ status }: { status: HealthStatus }) {
  const meta = STATUS_META[status];
  const Icon =
    status === 'WORKING'
      ? CheckCircle2
      : status === 'SLOW'
        ? Clock
        : status === 'UNSTABLE'
          ? AlertTriangle
          : status === 'REGION_RESTRICTED'
            ? Globe2
            : status === 'UNAVAILABLE'
              ? XCircle
              : HelpCircle;

  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap ${meta.textClass}`}>
      <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      <span>{meta.label}</span>
    </span>
  );
}

export function ChannelLogo({ name, src }: { name: string; src: string }) {
  const [failed, setFailed] = useState(false);
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? '')
    .join('');

  if (!isValidLogoUrl(src) || failed) {
    return (
      <div
        className="w-9 h-9 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-800/70 flex items-center justify-center text-xs font-semibold font-mono text-slate-600 dark:text-slate-300 shrink-0"
        aria-hidden="true"
      >
        {initials || 'TV'}
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={`${name} logo`}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="w-9 h-9 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 object-contain p-0.5 shrink-0"
    />
  );
}
