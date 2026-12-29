import type {
  HealthStatus,
  RegionCode,
} from './core/types.ts';

export type DashboardTab = 'overview' | 'channels' | 'regions' | 'files' | 'automation';

export interface RepoFileEntry {
  path: string;
  sizeBytes: number;
  content: string;
}

export interface GithubStatusInfo {
  tokenConfigured: boolean;
  repoOwner: string | null;
  repoName: string;
  authenticatedUser: string | null;
}

export const STATUS_META: Record<
  HealthStatus,
  {
    label: string;
    short: string;
    textClass: string;
    barClass: string;
    description: string;
  }
> = {
  WORKING: {
    label: 'Working',
    short: 'WORKING',
    textClass: 'text-emerald-700 dark:text-emerald-400',
    barClass: 'bg-emerald-600 dark:bg-emerald-500',
    description: 'Connected and delivered verified media bytes within threshold.',
  },
  SLOW: {
    label: 'Slow',
    short: 'SLOW',
    textClass: 'text-amber-700 dark:text-amber-400',
    barClass: 'bg-amber-500 dark:bg-amber-400',
    description: 'Delivered valid media data but exceeded the latency threshold.',
  },
  UNSTABLE: {
    label: 'Unstable',
    short: 'UNSTABLE',
    textClass: 'text-orange-700 dark:text-orange-400',
    barClass: 'bg-orange-500 dark:bg-orange-400',
    description: 'Fluctuated across retry attempts or recent historical scans.',
  },
  REGION_RESTRICTED: {
    label: 'Region Restricted',
    short: 'REGION_RESTRICTED',
    textClass: 'text-blue-700 dark:text-blue-400',
    barClass: 'bg-blue-600 dark:bg-blue-500',
    description: 'Failed primary check but succeeded from authorized regional runners.',
  },
  UNAVAILABLE: {
    label: 'Unavailable',
    short: 'UNAVAILABLE',
    textClass: 'text-rose-700 dark:text-rose-400',
    barClass: 'bg-rose-600 dark:bg-rose-500',
    description: 'Failed verification without valid media across tested locations.',
  },
  INCONCLUSIVE: {
    label: 'Inconclusive',
    short: 'INCONCLUSIVE',
    textClass: 'text-slate-600 dark:text-slate-400',
    barClass: 'bg-slate-400 dark:bg-slate-500',
    description: 'Blocked or timed out without enough regional evidence to confirm.',
  },
};

export const REGION_LABELS: Record<RegionCode, string> = {
  bd: 'Bangladesh',
  in: 'India',
  sg: 'Singapore',
  us: 'United States',
  eu: 'Europe',
};

export function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—';
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)}s`;
  return `${ms} ms`;
}

export function isValidLogoUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}
