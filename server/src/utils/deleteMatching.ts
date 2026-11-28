/**
 * Deletes the rows matching `where` by their ids. A `deleteMany` whose where mixes a relation with
 * another column (`{ category: 1, locale: 'en' }`) makes Strapi build a sub-query with a join and
 * the column unqualified, which MySQL refuses when the joined table has a column of the same name
 * ("Column 'locale' in WHERE is ambiguous"). Reading the ids first keeps the delete on one table.
 */
export async function deleteMatching(query: any, where: Record<string, any>): Promise<number> {
  const rows: { id: number }[] = (await query.findMany({ where, select: ['id'] })) ?? [];
  const ids = rows.map((row) => row.id).filter((id) => id !== undefined && id !== null);
  if (!ids.length) return 0;
  const result = await query.deleteMany({ where: { id: { $in: ids } } });
  return typeof result?.count === 'number' ? result.count : ids.length;
}
