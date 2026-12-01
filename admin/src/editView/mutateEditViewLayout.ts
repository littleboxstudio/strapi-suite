import {
  TABS_BAR_FIELD_TYPE,
  TABS_SECTION_FIELD_TYPE,
  LayoutField,
  LayoutPanel,
  LtbTab,
  readTabs,
  groupLayoutByTabs,
  mapFieldsToTabKeys,
  findAnchorName,
  isEditViewPath,
  toTabKey,
  readAttributeTemplate,
  isTemplateRequired,
} from '../core/utils/tabs';

type HookArgs = { layout: any; [key: string]: unknown };

function pseudoField(name: string, type: string, extra: Record<string, unknown>) {
  return {
    name,
    label: '',
    type,
    size: 12,
    visible: true,
    disabled: false,
    required: false,
    unique: false,
    hint: '',
    placeholder: '',
    attribute: { type },
    ...extra,
  };
}

/** A field required only with its template shows the asterisk (the plugin checks it on publish). */
function markRequired(panels: LayoutPanel[]): LayoutPanel[] {
  return panels.map((panel) =>
    panel.map((row) =>
      row.map((field) => (isTemplateRequired(field.attribute) ? { ...field, required: true } : field))
    )
  );
}

/**
 * Splits panels into runs of fields bound to the same template (own template, not the tab's),
 * keeping their order and rows. A field bound to another template starts a new panel.
 */
function splitByTemplate(panels: LayoutPanel[]): { template: string | null; panels: LayoutPanel[] }[] {
  type Run = { template: string | null; panels: LayoutPanel[] };
  const runs: Run[] = [];
  panels.forEach((panel) => {
    // A run continues across the rows of one panel, never into the next panel.
    let current: Run | null = null;
    panel.forEach((row) => {
      const pieces: { template: string | null; fields: LayoutField[] }[] = [];
      row.forEach((field) => {
        const template = readAttributeTemplate(field.attribute);
        const last = pieces[pieces.length - 1];
        if (last && last.template === template) last.fields.push(field);
        else pieces.push({ template, fields: [field] });
      });
      pieces.forEach((piece, i) => {
        if (i === 0 && current && current.template === piece.template) {
          current.panels[0].push(piece.fields);
        } else {
          current = { template: piece.template, panels: [[piece.fields]] };
          runs.push(current);
        }
      });
    });
  });
  return runs;
}

type Section = { tabKey: string | null; tabTemplate: string | null };

/** Panels with a marker before each run bound to a template, and one after it to end it. */
function withTemplateMarkers(panels: LayoutPanel[], section: Section, anchor: string): LayoutPanel[] {
  const marker = (template: string | null): LayoutPanel => [
    [
      pseudoField(anchor, TABS_SECTION_FIELD_TYPE, {
        ltbTabKey: section.tabKey,
        ltbTabTemplate: section.tabTemplate,
        ltbTemplate: template,
      }),
    ],
  ];
  const out: LayoutPanel[] = [];
  let open = false;
  splitByTemplate(panels).forEach((run) => {
    if (run.template) {
      out.push(marker(run.template));
      open = true;
    } else if (open) {
      out.push(marker(null));
      open = false;
    }
    out.push(...run.panels);
  });
  if (open) out.push(marker(null));
  return out;
}

const hasTemplateFields = (panels: LayoutPanel[]) =>
  panels.flat(2).some((field) => readAttributeTemplate(field.attribute) !== null);

/**
 * Keeps every field in the layout and arranges it as: fields without a tab, the tabs bar,
 * then one section per tab (a marker panel followed by the tab panels). Fields bound to a template
 * (Page Attributes) are wrapped in markers too, so they show only with that template, and tabs
 * carry their template. Switching tabs or templates only hides and shows sections at render time:
 * the content manager recomputes this hook only when the URL query changes, and a query change
 * triggers its unsaved-changes guard and a refetch.
 */
export function mutateEditViewLayout<T extends HookArgs>(
  args: T,
  pathname: string = typeof window !== 'undefined' ? window.location.pathname : ''
): T {
  const tabs: LtbTab[] = readTabs(args.layout?.options);
  const panels: LayoutPanel[] = args.layout?.layout ?? [];
  if (!isEditViewPath(pathname)) return args;
  if (tabs.length === 0 && !hasTemplateFields(panels)) return args;

  const { rootPanels, sections } = groupLayoutByTabs(markRequired(panels), tabs);
  // Pseudo fields borrow a real field name so the content manager RBAC check lets them render.
  const anchor =
    findAnchorName(rootPanels, args.layout?.components) ??
    findAnchorName(panels, args.layout?.components);
  if (!anchor) return args;

  const root = withTemplateMarkers(rootPanels, { tabKey: null, tabTemplate: null }, anchor);
  const tabbed =
    tabs.length === 0
      ? []
      : [
          [
            [
              pseudoField(anchor, TABS_BAR_FIELD_TYPE, {
                ltbTabs: tabs.map((tab) => ({ ...tab, key: toTabKey(tab.name) })),
                ltbFieldTabKeys: mapFieldsToTabKeys(panels, tabs),
              }),
            ],
          ] as LayoutPanel,
          ...sections.flatMap(({ tab, panels: tabPanels }) => {
            const section = { tabKey: toTabKey(tab.name), tabTemplate: tab.template ?? null };
            return [
              [
                [
                  pseudoField(anchor, TABS_SECTION_FIELD_TYPE, {
                    ltbTabKey: section.tabKey,
                    ltbTabTemplate: section.tabTemplate,
                    ltbTemplate: null,
                  }),
                ],
              ] as LayoutPanel,
              ...withTemplateMarkers(tabPanels, section, anchor),
            ];
          }),
        ];

  return {
    ...args,
    layout: { ...args.layout, layout: [...root, ...tabbed] },
  };
}
