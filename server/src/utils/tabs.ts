export const TABS_PLUGIN_KEY = 'littlebox-strapi-suite';

const SYSTEM_KEYS = [
  'id',
  'documentId',
  'locale',
  'createdAt',
  'updatedAt',
  'publishedAt',
  'createdBy',
  'updatedBy',
  'localizations',
];

export interface LtbTab {
  id: string;
  name: string;
  /** Template (Page Attributes) the tab belongs to: shown and validated only with it. */
  template?: string;
}

export interface TabGroup {
  tab: LtbTab;
  key: string;
  fields: string[];
}

export function toTabKey(name: string): string {
  return (name ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, '_')
    .replace(/[^a-z0-9_]/g, '')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
}

export function readTabs(pluginOptions: unknown): LtbTab[] {
  const tabs = (pluginOptions as any)?.[TABS_PLUGIN_KEY]?.tabs;
  if (!Array.isArray(tabs)) return [];
  return tabs
    .filter((tab) => tab && typeof tab.id === 'string' && typeof tab.name === 'string')
    .map((tab) =>
      typeof tab.template === 'string' && tab.template !== ''
        ? { id: tab.id, name: tab.name, template: tab.template }
        : { id: tab.id, name: tab.name }
    );
}

/** Template (Page Attributes) a field is bound to without a tab, or null. */
export function readAttributeTemplate(attribute: unknown): string | null {
  const id = (attribute as any)?.pluginOptions?.[TABS_PLUGIN_KEY]?.template;
  return typeof id === 'string' && id !== '' ? id : null;
}

/**
 * A field bound to a template (through its tab or its own) cannot use Strapi's `required`, which is
 * always checked: the plugin keeps it as `required` in its options and checks it only when the
 * field's template is the document's.
 */
export function isTemplateRequired(attribute: unknown): boolean {
  return (attribute as any)?.pluginOptions?.[TABS_PLUGIN_KEY]?.required === true;
}

/** The templates a field needs to be shown: its tab's and its own (none: always shown). */
export function fieldTemplates(attribute: unknown, tabsById: Map<string, LtbTab>): string[] {
  const tabId = readAttributeTabId(attribute);
  const tabTemplate = tabId ? tabsById.get(tabId)?.template : undefined;
  const own = readAttributeTemplate(attribute);
  return [tabTemplate, own].filter((t): t is string => typeof t === 'string');
}

export function isFieldShown(
  attribute: unknown,
  tabsById: Map<string, LtbTab>,
  template: string | null
): boolean {
  return fieldTemplates(attribute, tabsById).every((t) => t === template);
}

/** The template-required fields shown with `template`, in attribute order. */
export function templateRequiredFields(
  attributes: Record<string, unknown>,
  tabs: LtbTab[],
  template: string | null
): string[] {
  const byId = new Map(tabs.map((tab) => [tab.id, tab]));
  return Object.entries(attributes)
    .filter(([, attribute]) => isTemplateRequired(attribute) && isFieldShown(attribute, byId, template))
    .map(([name]) => name);
}

/**
 * Whether a value leaves a required field empty, as Strapi sees it: nothing, an empty text, an
 * empty list (media, repeatable components, dynamic zones, blocks, relations) or a relation count
 * of zero (`{ count }`, as populated with `count: true`).
 */
export function isEmptyValue(attribute: unknown, value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value === '';
  if (Array.isArray(value)) return value.length === 0;
  const type = (attribute as any)?.type;
  if (type === 'relation' && typeof value === 'object' && 'count' in (value as any)) {
    return Number((value as any).count) === 0;
  }
  return false;
}

export function readAttributeTabId(attribute: unknown): string | null {
  const id = (attribute as any)?.pluginOptions?.[TABS_PLUGIN_KEY]?.tab;
  return typeof id === 'string' && id !== '' ? id : null;
}

export function buildTabGroups(
  tabs: LtbTab[],
  attributes: Record<string, unknown>,
  onConflict?: (tab: LtbTab, key: string) => void
): TabGroup[] {
  const candidates = tabs
    .map((tab) => ({
      tab,
      key: toTabKey(tab.name),
      fields: Object.entries(attributes)
        .filter(([, attribute]) => readAttributeTabId(attribute) === tab.id)
        .map(([name]) => name),
    }))
    .filter((group) => group.fields.length > 0);

  // A tab key may not match any attribute: a rejected tab leaves its fields at the root,
  // so comparing only against ungrouped fields could still overwrite a value.
  const reservedKeys = new Set([...SYSTEM_KEYS, ...Object.keys(attributes)]);
  const usedKeys = new Set<string>();

  return candidates.filter((group) => {
    if (group.key === '' || reservedKeys.has(group.key) || usedKeys.has(group.key)) {
      onConflict?.(group.tab, group.key);
      return false;
    }
    usedKeys.add(group.key);
    return true;
  });
}

export function groupEntryByTabs(entry: unknown, groups: TabGroup[]): unknown {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry) || groups.length === 0) {
    return entry;
  }
  const fieldToKey = new Map<string, string>();
  groups.forEach((group) => group.fields.forEach((field) => fieldToKey.set(field, group.key)));

  const result: Record<string, unknown> = {};
  const grouped: Record<string, Record<string, unknown>> = {};
  Object.entries(entry).forEach(([name, value]) => {
    const key = fieldToKey.get(name);
    if (key === undefined) {
      result[name] = value;
    } else {
      (grouped[key] ??= {})[name] = value;
    }
  });
  groups.forEach((group) => {
    if (grouped[group.key]) result[group.key] = grouped[group.key];
  });
  return result;
}

export function groupDataByTabs(data: unknown, groups: TabGroup[]): unknown {
  if (groups.length === 0) return data;
  return Array.isArray(data)
    ? data.map((entry) => groupEntryByTabs(entry, groups))
    : groupEntryByTabs(data, groups);
}

export function parseHandlerUid(handler: unknown): string | null {
  if (typeof handler !== 'string') return null;
  const match = handler.match(/^(.+)\.(find|findOne)$/);
  return match ? match[1] : null;
}
