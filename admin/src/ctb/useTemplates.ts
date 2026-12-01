import { useEffect, useState } from 'react';
import FetchTemplates, { Output as Template } from '../core/usecases/fetchTemplates';

let cache: Promise<Template[]> | null = null;

/** The Page Attributes templates, read once per page load (the builder opens many modals). */
export function useTemplates(): Template[] {
  const [templates, setTemplates] = useState<Template[]>([]);
  useEffect(() => {
    let alive = true;
    cache ??= new FetchTemplates().execute().catch(() => {
      cache = null;
      return [];
    });
    cache.then((list) => alive && setTemplates(list));
    return () => {
      alive = false;
    };
  }, []);
  return templates;
}
