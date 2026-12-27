export function formatRelativeTime(iso: string | null | undefined, nowMs = Date.now()): string {
  if (!iso) return 'never';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;

  const diffSec = Math.round((nowMs - ts) / 1000);
  if (diffSec < 10) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;

  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;

  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;

  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 14) return `${diffDay}d ago`;

  return new Date(ts).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  });
}

export function formatExactTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  return new Date(ts).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function formatCountdown(expiresIso: string, nowMs = Date.now()): {
  label: string;
  expired: boolean;
  urgent: boolean;
} {
  const ts = Date.parse(expiresIso);
  if (Number.isNaN(ts)) {
    return { label: 'unknown', expired: false, urgent: false };
  }

  const remainingSec = Math.floor((ts - nowMs) / 1000);
  if (remainingSec <= 0) {
    return { label: 'expired', expired: true, urgent: true };
  }

  const hours = Math.floor(remainingSec / 3600);
  const mins = Math.floor((remainingSec % 3600) / 60);
  const secs = remainingSec % 60;

  let label: string;
  if (hours > 0) {
    label = `${hours}h ${mins}m`;
  } else if (mins > 0) {
    label = `${mins}m ${String(secs).padStart(2, '0')}s`;
  } else {
    label = `${secs}s`;
  }

  return {
    label,
    expired: false,
    urgent: remainingSec <= 180,
  };
}
