import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { isSectionVisible } from '../core/utils/tabs';
import { applySectionVisibility } from './sectionVisibility';
import { tabsStore } from './tabsStore';
import { templateStore } from './templateStore';

type TabSectionProps = {
  /** The tab of the section; null for fields outside the tabs. */
  ltbTabKey?: string | null;
  /** Template of the tab, if any. */
  ltbTabTemplate?: string | null;
  /** Template of the section's fields (bound to a template without a tab), if any. */
  ltbTemplate?: string | null;
};

/** Invisible marker that hides or shows the panels after it, by active tab and chosen template. */
const TabSection = ({ ltbTabKey = null, ltbTabTemplate = null, ltbTemplate = null }: TabSectionProps) => {
  const ref = useRef<HTMLSpanElement>(null);
  const active = useSyncExternalStore(tabsStore.subscribe, tabsStore.get);
  const template = useSyncExternalStore(templateStore.subscribe, templateStore.get);

  useLayoutEffect(() => {
    const marker = ref.current;
    // A tab section waits for the tabs bar to pick the active tab.
    if (!marker || (ltbTabKey && active === null)) return;
    const visible = isSectionVisible(
      { tabKey: ltbTabKey || null, tabTemplate: ltbTabTemplate, template: ltbTemplate },
      active,
      template
    );
    const container = applySectionVisibility(marker, visible);
    if (!container) return;
    // Re-apply when the content manager re-renders the list of panels.
    const observer = new MutationObserver(() => applySectionVisibility(marker, visible));
    observer.observe(container, { childList: true });
    return () => observer.disconnect();
  }, [active, template, ltbTabKey, ltbTabTemplate, ltbTemplate]);

  return <span ref={ref} data-ltb-tab-section={ltbTabKey ?? ''} hidden />;
};

export default TabSection;
