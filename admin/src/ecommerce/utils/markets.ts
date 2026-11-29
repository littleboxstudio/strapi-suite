/** Search helpers for country pickers. */
/** Folds accents and case, so "espanha" finds "Espanha". */
export const foldText = (text: string) => text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** The markets whose name contains `query` (accents and case ignored); all of them when blank. */
export function filterMarketsByName(
  codes: string[],
  nameOf: (code: string) => string,
  query: string
): string[] {
  const q = foldText(query.trim());
  return q ? codes.filter((code) => foldText(nameOf(code)).includes(q)) : codes;
}
