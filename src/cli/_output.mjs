export const LIST_LIMIT = 10;

export class CliError extends Error {
  constructor(message, exitCode = 1) {
    super(message);
    this.exitCode = exitCode;
  }
}

// Roadmap text is printed to a terminal, so control characters (escape sequences included) are dropped.
export const clean = (line) => String(line).replace(/[\u0000-\u0008\u000a-\u001f\u007f-\u009f]/g, ' ');

export function truncate(text, max) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

// A list is at most `limit` lines, the last one saying how to see the rest. `hidden` items count as the rest.
export function capped(lines, { all = false, more, hidden = 0, limit = LIST_LIMIT }) {
  if (all || (!hidden && lines.length <= limit)) return lines;
  const shown = lines.slice(0, limit - 1);
  return [...shown, `… ${lines.length - shown.length + hidden} more: ${more}`];
}
