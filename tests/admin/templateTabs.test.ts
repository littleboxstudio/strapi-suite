import { describe, it, expect } from 'vitest';
import {
  readTabs,
  cleanContentTypeSchema,
  visibleTabs,
  isSectionVisible,
} from '../../admin/src/core/utils/tabs';
import { mutateEditViewLayout } from '../../admin/src/editView/mutateEditViewLayout';

const KEY = 'littlebox-strapi-suite';
const EDIT = '/admin/content-manager/collection-types/api::page.page/abc';
const opts = (o: Record<string, unknown>) => ({ pluginOptions: { [KEY]: o } });

describe('tab templates', () => {
  it('readTabs keeps the template of a tab, drops a blank one', () => {
    expect(
      readTabs({ [KEY]: { tabs: [{ id: 'a', name: 'A', template: 'tplA' }, { id: 'b', name: 'B', template: '' }] } })
    ).toEqual([
      { id: 'a', name: 'A', template: 'tplA' },
      { id: 'b', name: 'B' },
    ]);
  });

  it('visibleTabs keeps the tabs without a template and those of the chosen one', () => {
    const tabs = [
      { id: 'a', name: 'A', template: 'tplA' },
      { id: 'b', name: 'B', template: 'tplB' },
      { id: 'c', name: 'C' },
    ];
    expect(visibleTabs(tabs, 'tplA').map((t) => t.id)).toEqual(['a', 'c']);
    expect(visibleTabs(tabs, null).map((t) => t.id)).toEqual(['c']);
  });

  it('isSectionVisible: its tab must be active and every template it needs chosen', () => {
    expect(isSectionVisible({ tabKey: null, tabTemplate: null, template: null }, null, null)).toBe(true);
    expect(isSectionVisible({ tabKey: null, tabTemplate: null, template: 'tplA' }, null, 'tplA')).toBe(true);
    expect(isSectionVisible({ tabKey: null, tabTemplate: null, template: 'tplA' }, null, 'tplB')).toBe(false);
    expect(isSectionVisible({ tabKey: 'a', tabTemplate: 'tplA', template: null }, 'a', 'tplA')).toBe(true);
    expect(isSectionVisible({ tabKey: 'a', tabTemplate: 'tplA', template: null }, 'a', 'tplB')).toBe(false);
    expect(isSectionVisible({ tabKey: 'a', tabTemplate: null, template: null }, 'b', null)).toBe(false);
  });
});

describe('cleanContentTypeSchema: required with templates', () => {
  const schema = (attributes: any[], tabs: any[] = [{ id: 't1', name: 'A', template: 'tplA' }, { id: 't2', name: 'C' }]) => ({
    pluginOptions: { [KEY]: { tabs } },
    attributes,
  });

  it("a field bound to a template keeps Strapi's required in the plugin options", () => {
    const result = cleanContentTypeSchema(
      schema([
        { name: 'viaTab', type: 'string', required: true, ...opts({ tab: 't1' }) },
        { name: 'own', type: 'string', required: true, ...opts({ template: 'tplB' }) },
        { name: 'plain', type: 'string', required: true, ...opts({ tab: 't2' }) },
      ])
    );
    expect(result.attributes).toEqual([
      { name: 'viaTab', type: 'string', required: false, ...opts({ tab: 't1', required: true }) },
      { name: 'own', type: 'string', required: false, ...opts({ template: 'tplB', required: true }) },
      { name: 'plain', type: 'string', required: true, ...opts({ tab: 't2' }) },
    ]);
  });

  it("a field no longer bound to a template gets Strapi's required back", () => {
    const result = cleanContentTypeSchema(
      schema([
        { name: 'unbound', type: 'string', ...opts({ tab: 't2', required: true }) },
        { name: 'alone', type: 'string', ...opts({ required: true }) },
      ])
    );
    expect(result.attributes).toEqual([
      { name: 'unbound', type: 'string', required: true, ...opts({ tab: 't2' }) },
      { name: 'alone', type: 'string', required: true, pluginOptions: {} },
    ]);
  });

  it('a removed tab frees the field but keeps its own template', () => {
    const result = cleanContentTypeSchema(
      schema([{ name: 'x', type: 'string', ...opts({ tab: 'gone', template: 'tplA', required: true }) }])
    );
    expect(result.attributes).toEqual([{ name: 'x', type: 'string', ...opts({ template: 'tplA', required: true }) }]);
  });

  it('works without tabs: a field bound only to a template (attributes as an object)', () => {
    const result = cleanContentTypeSchema({
      attributes: { own: { type: 'string', required: true, ...opts({ template: 'tplA', tab: '' }) } },
    });
    expect(result.attributes).toEqual({ own: { type: 'string', required: false, ...opts({ template: 'tplA', required: true }) } });
  });
});

describe('mutateEditViewLayout with templates', () => {
  const field = (name: string, o: Record<string, unknown> = {}, type = 'string') => ({
    name,
    type,
    size: 6,
    visible: true,
    required: false,
    attribute: Object.keys(o).length ? { type, ...opts(o) } : { type },
  });
  const summarize = (panels: any[]) =>
    panels.map((panel) =>
      panel
        .flat()
        .map((f: any) =>
          f.type === 'ltb-tab-section'
            ? `section:${f.ltbTabKey ?? '-'}/${f.ltbTabTemplate ?? '-'}/${f.ltbTemplate ?? '-'}`
            : `${f.type}:${f.name}${f.required ? '*' : ''}`
        )
        .join(',')
    );

  it('fields bound only to a template stay where they are, between markers; no tabs bar', () => {
    const layout = {
      options: {},
      layout: [[[field('title'), field('onlyA', { template: 'tplA', required: true })], [field('body')]]],
      components: {},
    };
    expect(summarize(mutateEditViewLayout({ layout }, EDIT).layout.layout)).toEqual([
      'string:title',
      'section:-/-/tplA',
      'string:onlyA*',
      'section:-/-/-',
      'string:body',
    ]);
  });

  it('tab sections carry the tab template; template-bound fields inside a tab get their own markers', () => {
    const layout = {
      options: { [KEY]: { tabs: [{ id: 't1', name: 'A', template: 'tplA' }, { id: 't2', name: 'C' }] } },
      layout: [
        [[field('title')]],
        [[field('heroA', { tab: 't1', required: true })]],
        [[field('note', { tab: 't2' }), field('galleryB', { tab: 't2', template: 'tplB' })]],
      ],
      components: {},
    };
    const panels = mutateEditViewLayout({ layout }, EDIT).layout.layout;
    expect(summarize(panels)).toEqual([
      'string:title',
      'ltb-tabs-bar:title',
      'section:a/tplA/-',
      'string:heroA*',
      'section:c/-/-',
      'string:note',
      'section:c/-/tplB',
      'string:galleryB',
      'section:c/-/-',
    ]);
    expect(panels[1][0][0].ltbTabs).toEqual([
      { id: 't1', name: 'A', template: 'tplA', key: 'a' },
      { id: 't2', name: 'C', key: 'c' },
    ]);
  });

  it('a content type without tabs nor templates is left alone', () => {
    const args = { layout: { options: {}, layout: [[[field('title')]]], components: {} } };
    expect(mutateEditViewLayout(args, EDIT)).toBe(args);
  });
});
