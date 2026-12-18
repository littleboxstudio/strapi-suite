/**
 * Catalog order: the admin's manual order of the products (drag and drop and "Move to position" in
 * the admin product list), shared by that list and the storefront's `sort=manual`.
 */

/** A product as stored: its id and its place in the catalog (null: never ordered). */
export type CatalogEntry = { id: number; position?: number | null };

const hasPosition = (e: CatalogEntry): boolean => typeof e.position === 'number' && Number.isFinite(e.position);

/**
 * Ascending position; products without one after every positioned product; ties and products
 * without a position by id ascending (older first).
 */
export const byCatalogOrder = (a: CatalogEntry, b: CatalogEntry): number => {
  const ap = hasPosition(a);
  const bp = hasPosition(b);
  if (ap && bp && a.position !== b.position) return (a.position as number) - (b.position as number);
  if (ap !== bp) return ap ? -1 : 1;
  return a.id - b.id;
};

/** The products in catalog order (a copy; the input is not changed). */
export function sortCatalog<T extends CatalogEntry>(rows: T[] | null | undefined): T[] {
  return [...(rows ?? [])].sort(byCatalogOrder);
}

/**
 * The position of a new product, so that it sorts at the end:
 * - some product has no position (the catalog was never ordered): none either, so it sorts after
 *   every product by id (a saved order positions every product, so the states never mix);
 * - else after the last one (`maxPosition + 1`), or 0 when there are no products.
 */
export function nextCatalogPosition(hasUnpositioned: boolean, maxPosition: number | null | undefined): number | null {
  if (hasUnpositioned) return null;
  return typeof maxPosition === 'number' && Number.isFinite(maxPosition) ? maxPosition + 1 : 0;
}

/** A requested catalog position: an integer from 1 (the first product). */
export const isCatalogPosition = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;

/**
 * The catalog with `id` moved to the 1-based `position` (past the end: last); the others keep their
 * relative order. Null when `id` is not in it.
 */
export function moveInCatalog<T extends CatalogEntry>(ordered: T[], id: number, position: number): T[] | null {
  const from = ordered.findIndex((e) => e.id === id);
  if (from < 0) return null;
  const rest = [...ordered.slice(0, from), ...ordered.slice(from + 1)];
  const at = Math.min(Math.max(position, 1), ordered.length) - 1;
  return [...rest.slice(0, at), ordered[from], ...rest.slice(at)];
}
