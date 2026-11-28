// A short age: `<1m`, `5m`, `3h`, `4d`.
export function age(then, now) {
  const minutes = Math.floor(Math.max(0, now - then) / 60000);
  if (minutes < 1) return '<1m';
  if (minutes < 60) return `${minutes}m`;
  return minutes < 48 * 60 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`;
}
