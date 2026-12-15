export const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

export const formatClock = (ts: number) =>
  new Date(ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

export function formatRelative(ts: number): string {
  const diff = Date.now() - ts;
  const min = Math.floor(diff / 60000);
  if (min < 1) return "Just now";
  if (min < 60) return `${min}m ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d === 1) return "Yesterday";
  if (d < 7) return `${d}d ago`;
  return new Date(ts).toLocaleDateString([], { month: "short", day: "numeric" });
}

export function greeting(): string {
  const h = new Date().getHours();
  if (h < 5) return "Good night";
  if (h < 12) return "Good morning";
  if (h < 18) return "Good afternoon";
  return "Good evening";
}

export const formatGB = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;

const MB_BYTES = 1024 ** 2;
const GB_BYTES = 1024 ** 3;

export function formatSize(bytes: number, fallbackLabel?: string): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return fallbackLabel !== undefined ? fallbackLabel : "0 MB";
  }
  if (bytes < GB_BYTES) {
    const mb = bytes / MB_BYTES;
    return mb < 10 ? `${mb.toFixed(1)} MB` : `${Math.round(mb)} MB`;
  }
  return `${(bytes / GB_BYTES).toFixed(1)} GB`;
}
