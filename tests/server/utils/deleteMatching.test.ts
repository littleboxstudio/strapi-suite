import { describe, it, expect, vi } from 'vitest';
import { deleteMatching } from '../../../server/src/utils/deleteMatching';

describe('deleteMatching', () => {
  it('reads the ids of the matching rows, then deletes by id only (no join, no ambiguous column)', async () => {
    const query = {
      findMany: vi.fn(async () => [{ id: 4 }, { id: 9 }]),
      deleteMany: vi.fn(async () => ({ count: 2 })),
    };
    await expect(deleteMatching(query, { category: 1, locale: 'en' })).resolves.toBe(2);
    expect(query.findMany).toHaveBeenCalledWith({ where: { category: 1, locale: 'en' }, select: ['id'] });
    expect(query.deleteMany).toHaveBeenCalledWith({ where: { id: { $in: [4, 9] } } });
  });

  it('deletes nothing when nothing matches', async () => {
    const query = { findMany: vi.fn(async () => []), deleteMany: vi.fn() };
    await expect(deleteMatching(query, { tag: 3, locale: 'pt' })).resolves.toBe(0);
    expect(query.deleteMany).not.toHaveBeenCalled();
  });
});
