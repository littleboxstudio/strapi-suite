import { describe, it, expect, vi } from 'vitest';
import { createTemplateStore } from '../../admin/src/editView/templateStore';

describe('templateStore', () => {
  it('starts without a template and notifies only on changes, null included', () => {
    const store = createTemplateStore();
    const listener = vi.fn();
    store.subscribe(listener);
    expect(store.get()).toBeNull();
    store.set('tplA');
    store.set('tplA');
    store.set(null);
    expect(store.get()).toBeNull();
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
