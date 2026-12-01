import { describe, it, expect, vi } from 'vitest';
import {
  readTabs,
  readAttributeTemplate,
  isTemplateRequired,
  fieldTemplates,
  isFieldShown,
  isEmptyValue,
  templateRequiredFields,
} from '../../server/src/utils/tabs';
import { createTemplateRequiredMiddleware } from '../../server/src/utils/templateRequired';

const KEY = 'littlebox-strapi-suite';
const opts = (o: Record<string, unknown>) => ({ pluginOptions: { [KEY]: o } });

const tabs = [
  { id: 'ta', name: 'Template A', template: 'tplA' },
  { id: 'tb', name: 'Template B', template: 'tplB' },
  { id: 'tc', name: 'Comum' },
];
const attributes: Record<string, any> = {
  title: { type: 'string', required: true },
  heroA: { type: 'string', ...opts({ tab: 'ta', required: true }) },
  heroB: { type: 'string', ...opts({ tab: 'tb', required: true }) },
  note: { type: 'text', ...opts({ tab: 'tc' }) },
  onlyA: { type: 'media', multiple: false, ...opts({ template: 'tplA', required: true }) },
  galleryB: { type: 'media', multiple: true, ...opts({ tab: 'tc', template: 'tplB', required: true }) },
  optionalA: { type: 'string', ...opts({ template: 'tplA' }) },
};

describe('templates of tabs and fields', () => {
  it('reads the template of a tab (none when absent or blank)', () => {
    expect(readTabs({ [KEY]: { tabs: [...tabs, { id: 'x', name: 'X', template: '' }] } })).toEqual([
      ...tabs.slice(0, 2),
      { id: 'tc', name: 'Comum' },
      { id: 'x', name: 'X' },
    ]);
  });

  it('reads the template and the template-required flag of a field', () => {
    expect(readAttributeTemplate(attributes.onlyA)).toBe('tplA');
    expect(readAttributeTemplate(attributes.title)).toBeNull();
    expect(isTemplateRequired(attributes.heroA)).toBe(true);
    expect(isTemplateRequired(attributes.note)).toBe(false);
  });

  it('a field needs the template of its tab and its own', () => {
    const byId = new Map(tabs.map((t) => [t.id, t]));
    expect(fieldTemplates(attributes.title, byId)).toEqual([]);
    expect(fieldTemplates(attributes.heroA, byId)).toEqual(['tplA']);
    expect(fieldTemplates(attributes.galleryB, byId)).toEqual(['tplB']);
    expect(fieldTemplates(attributes.note, byId)).toEqual([]);
    // A field of tab A bound to template B is never shown.
    const both = { type: 'string', ...opts({ tab: 'ta', template: 'tplB' }) };
    expect(fieldTemplates(both, byId)).toEqual(['tplA', 'tplB']);
    expect(isFieldShown(both, byId, 'tplA')).toBe(false);
    expect(isFieldShown(attributes.heroA, byId, 'tplA')).toBe(true);
    expect(isFieldShown(attributes.heroA, byId, null)).toBe(false);
    expect(isFieldShown(attributes.title, byId, null)).toBe(true);
  });

  it('only the template-required fields of the chosen template are required', () => {
    expect(templateRequiredFields(attributes, tabs, 'tplA')).toEqual(['heroA', 'onlyA']);
    expect(templateRequiredFields(attributes, tabs, 'tplB')).toEqual(['heroB', 'galleryB']);
    expect(templateRequiredFields(attributes, tabs, null)).toEqual([]);
  });

  it.each([
    [{ type: 'string' }, null, true],
    [{ type: 'string' }, '', true],
    [{ type: 'string' }, 'x', false],
    [{ type: 'boolean' }, false, false],
    [{ type: 'integer' }, 0, false],
    [{ type: 'media', multiple: true }, [], true],
    [{ type: 'media', multiple: false }, { id: 1 }, false],
    [{ type: 'relation', relation: 'oneToMany' }, [], true],
    [{ type: 'relation', relation: 'oneToMany' }, { count: 0 }, true],
    [{ type: 'relation', relation: 'oneToMany' }, { count: 2 }, false],
    [{ type: 'component', repeatable: true }, [], true],
    [{ type: 'dynamiczone' }, [{ __component: 'a.b' }], false],
    [{ type: 'blocks' }, [], true],
    [{ type: 'json' }, null, true],
  ])('isEmptyValue(%j, %j) = %s', (attribute, value, expected) => {
    expect(isEmptyValue(attribute, value)).toBe(expected);
  });
});

describe('createTemplateRequiredMiddleware', () => {
  const UID = 'api::page.page';
  function setup(opts2: { draftAndPublish?: boolean; draft?: Record<string, unknown>; storedTemplate?: string | null } = {}) {
    const findOne = vi.fn(async () => opts2.draft ?? null);
    const attributeFindOne = vi.fn(async () =>
      opts2.storedTemplate === undefined ? null : { templateId: opts2.storedTemplate }
    );
    // Documents store the template's documentId; schemas name it by its uid (stable across databases).
    const uids: Record<string, string> = { docA: 'tplA', docB: 'tplB' };
    const templateFindOne = vi.fn(async ({ where }: any) => (uids[where.documentId] ? { uid: uids[where.documentId] } : null));
    const strapi: any = {
      contentType: (uid: string) =>
        uid === UID
          ? {
              uid,
              options: { draftAndPublish: opts2.draftAndPublish ?? true },
              pluginOptions: { [KEY]: { tabs } },
              attributes,
            }
          : undefined,
      documents: () => ({ findOne }),
      db: { query: (model: string) => ({ findOne: model === 'plugin::x.tpl' ? templateFindOne : attributeFindOne }) },
      config: { get: () => ({ uuid: { modules: { attribute: 'plugin::x.attr', template: 'plugin::x.tpl' } } }) },
    };
    const middleware = createTemplateRequiredMiddleware(strapi);
    const next = vi.fn(async () => 'done');
    return { middleware, next, findOne, attributeFindOne };
  }

  it('publishing with template A: the empty template A fields are reported, template B ones are not', async () => {
    const { middleware, next } = setup({ draft: { title: 'T', heroA: '', heroB: '', onlyA: null }, storedTemplate: 'docA' });
    const ctx = { uid: UID, action: 'publish', params: { documentId: 'd1', locale: 'pt' } };
    await expect(middleware(ctx as any, next)).rejects.toMatchObject({
      name: 'ValidationError',
      details: {
        errors: [
          { path: ['heroA'], message: 'This value is required.', name: 'ValidationError' },
          { path: ['onlyA'], message: 'This value is required.', name: 'ValidationError' },
        ],
      },
    });
    expect(next).not.toHaveBeenCalled();
  });

  it('publishing with every field of the chosen template filled goes through', async () => {
    const { middleware, next } = setup({ draft: { heroB: 'x', galleryB: [{ id: 1 }] }, storedTemplate: 'docB' });
    await expect(
      middleware({ uid: UID, action: 'publish', params: { documentId: 'd1', locale: 'pt' } } as any, next)
    ).resolves.toBe('done');
  });

  it('without a template nothing template-bound is required', async () => {
    const { middleware, next } = setup({ draft: {}, storedTemplate: null });
    await expect(
      middleware({ uid: UID, action: 'publish', params: { documentId: 'd1', locale: 'pt' } } as any, next)
    ).resolves.toBe('done');
  });

  it('saving a draft never validates', async () => {
    const { middleware, next, findOne } = setup({ draft: {}, storedTemplate: 'docA' });
    await middleware({ uid: UID, action: 'update', params: { documentId: 'd1', locale: 'pt', data: { heroA: '' } } } as any, next);
    expect(next).toHaveBeenCalled();
    expect(findOne).not.toHaveBeenCalled();
  });

  it('without draft & publish, saving validates the sent data and the template it sends', async () => {
    const { middleware, next } = setup({ draftAndPublish: false, draft: { heroA: 'kept' }, storedTemplate: 'docA' });
    const ctx = {
      uid: UID,
      action: 'update',
      params: { documentId: 'd1', locale: 'pt', data: { heroB: '', ltb_attribute_template: 'docB' } },
    };
    await expect(middleware(ctx as any, next)).rejects.toMatchObject({
      details: { errors: [{ path: ['heroB'] }, { path: ['galleryB'] }] },
    });
    // The stored value counts when the field is not sent.
    const filled = { ...ctx, params: { ...ctx.params, data: { ltb_attribute_template: 'docA', onlyA: { id: 3 } } } };
    await expect(middleware(filled as any, next)).resolves.toBe('done');
  });

  it('relations sent as connect/disconnect are counted against the stored ones', async () => {
    const rel = { type: 'relation', relation: 'oneToMany', ...opts({ template: 'tplA', required: true }) };
    const { middleware, next } = setup({ draftAndPublish: false, draft: { links: { count: 1 } }, storedTemplate: 'docA' });
    attributes.links = rel;
    try {
      const data = (d: unknown) => ({ uid: UID, action: 'update', params: { documentId: 'd1', locale: 'pt', data: { heroA: 'a', onlyA: { id: 1 }, links: d } } });
      await expect(middleware(data({ connect: [], disconnect: [{ id: 9 }] }) as any, next)).rejects.toMatchObject({
        details: { errors: [{ path: ['links'] }] },
      });
      await expect(middleware(data({ connect: [{ id: 2 }], disconnect: [{ id: 9 }] }) as any, next)).resolves.toBe('done');
      await expect(middleware(data({ set: [] }) as any, next)).rejects.toMatchObject({ details: { errors: [{ path: ['links'] }] } });
    } finally {
      delete attributes.links;
    }
  });

  it('other content types, other actions and every locale at once are left alone', async () => {
    const { middleware, next, findOne } = setup({ draft: {}, storedTemplate: 'docA' });
    await middleware({ uid: 'api::other.other', action: 'publish', params: { documentId: 'd1' } } as any, next);
    await middleware({ uid: UID, action: 'findOne', params: {} } as any, next);
    await middleware({ uid: UID, action: 'publish', params: { documentId: 'd1', locale: '*' } } as any, next);
    expect(next).toHaveBeenCalledTimes(3);
    expect(findOne).not.toHaveBeenCalled();
  });
});
