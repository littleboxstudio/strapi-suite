const BAR_SELECTOR = '[data-ltb-tabs-bar]';
const SECTION_SELECTOR = '[data-ltb-tab-section]';
const MARKER_SELECTOR = `${BAR_SELECTOR}, ${SECTION_SELECTOR}`;

const markersIn = (element: Element) =>
  element.querySelectorAll(MARKER_SELECTOR).length + (element.matches(MARKER_SELECTOR) ? 1 : 0);

/**
 * The panel holding a marker (a section marker or the tabs bar): the content manager renders
 * every panel of the edit layout as a direct child of one column, so it is the marker's ancestor
 * whose parent holds other markers too. Null when the marker is alone (nothing to tell apart).
 */
export function panelOf(marker: HTMLElement): HTMLElement | null {
  let panel: HTMLElement = marker;
  while (panel.parentElement && markersIn(panel.parentElement) === markersIn(panel)) {
    panel = panel.parentElement;
  }
  return panel.parentElement ? panel : null;
}

/**
 * Shows or hides the panels of a section: those after the marker's panel until the next marker
 * (a section or the tabs bar). The marker's own panel is always hidden. Returns the column, or
 * null when the structure is not found, in which case nothing is hidden.
 */
export function applySectionVisibility(marker: HTMLElement, visible: boolean): HTMLElement | null {
  const panel = panelOf(marker);
  if (!panel?.parentElement) return null;

  panel.style.display = 'none';
  let sibling = panel.nextElementSibling as HTMLElement | null;
  while (sibling && markersIn(sibling) === 0) {
    sibling.style.display = visible ? '' : 'none';
    sibling = sibling.nextElementSibling as HTMLElement | null;
  }
  return panel.parentElement;
}
