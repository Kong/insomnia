import type { ResponseHeader } from 'insomnia-data';

export type ResponsePluginEntryId = 'rate-limiting' | 'cors' | 'acl';

export type ResponsePluginEntrySource = 'headers' | 'status-and-body' | 'status-and-trailers';

export interface ResponsePluginEntry {
  id: ResponsePluginEntryId;
  title: string;
  detail: string;
  warning?: string;
  source: ResponsePluginEntrySource;
  headersUsed: string[];
  supportedPlugins: string[];
}

export function readRawHeader(headers: ResponseHeader[], name: string): string | null {
  const target = name.toLowerCase();
  // Last occurrence wins: duplicates are rare and the gateway appends its own headers.
  const header = headers.findLast(entry => entry.name.toLowerCase() === target);
  if (!header) {
    return null;
  }
  const trimmed = header.value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function readIntHeader(headers: ResponseHeader[], name: string): number | null {
  const raw = readRawHeader(headers, name);
  if (raw === null) {
    return null;
  }
  const value = Number.parseInt(raw, 10);
  return Number.isFinite(value) ? value : null;
}
