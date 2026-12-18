/** The list with the item at `from` moved to `to` (the others keep their relative order). */
export function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (from < 0 || from >= list.length || from === to) return list;
  const at = Math.max(0, Math.min(to, list.length - 1));
  const rest = [...list.slice(0, from), ...list.slice(from + 1)];
  return [...rest.slice(0, at), list[from], ...rest.slice(at)];
}

/**
 * The catalog position a row dropped from `from` onto `to` goes to: the position of the row it
 * lands on (the page is a contiguous slice of the catalog). Null when nothing moves.
 */
export function dropPosition(items: { position: number }[], from: number, to: number): number | null {
  if (from === to || !items[from] || !items[to]) return null;
  return items[to].position;
}

/** The typed "Move to position" value when it is a whole number from 1 to `total`, else null. */
export function parseMovePosition(raw: string, total: number): number | null {
  const text = raw.trim();
  if (!/^\d+$/.test(text)) return null;
  const n = Number(text);
  return Number.isSafeInteger(n) && n >= 1 && n <= total ? n : null;
}
