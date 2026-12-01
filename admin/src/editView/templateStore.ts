type Listener = () => void;

export function createTemplateStore() {
  let template: string | null = null;
  const listeners = new Set<Listener>();
  return {
    get: () => template,
    set(next: string | null) {
      if (next === template) return;
      template = next;
      listeners.forEach((listener) => listener());
    },
    subscribe(listener: Listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/**
 * Template (Page Attributes) of the open document, as chosen in its panel (saved or not): the tabs
 * bar and the sections show only what belongs to it.
 */
export const templateStore = createTemplateStore();
