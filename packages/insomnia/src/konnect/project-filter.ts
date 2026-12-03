import { isDevelopment } from '../common/constants';

const PROJECT_FILTER_STORAGE_KEY = 'konnect-sync-project-filter';

/** Comma-separated, case-insensitive substrings of control plane names. Empty matches everything. */
export function matchesProjectFilter(controlPlaneName: string, filter?: string): boolean {
  const terms = (filter ?? '')
    .split(',')
    .map(term => term.trim().toLowerCase())
    .filter(Boolean);
  if (terms.length === 0) {
    return true;
  }
  const name = controlPlaneName.toLowerCase();
  return terms.some(term => name.includes(term));
}

/** Dev builds only; production always syncs every control plane. */
export function getProjectFilter(): string {
  return isDevelopment() ? (localStorage.getItem(PROJECT_FILTER_STORAGE_KEY) ?? '') : '';
}

export function setProjectFilter(filter: string): void {
  const trimmed = filter.trim();
  if (trimmed) {
    localStorage.setItem(PROJECT_FILTER_STORAGE_KEY, trimmed);
  } else {
    localStorage.removeItem(PROJECT_FILTER_STORAGE_KEY);
  }
}
