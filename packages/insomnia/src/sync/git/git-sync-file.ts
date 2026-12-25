/**
 * How a workspace is written to and read from its Git Sync file.
 *
 * Git Sync files only carry data that can be shared. The cookie jar (`canSync = false`) holds
 * cookies set by responses, such as session tokens, and is left out in both directions:
 * - export never writes it, so sending a request doesn't change the file or commit cookie values;
 * - import ignores a `cookieJar` in the file (written by an older version), so a pull or checkout
 *   doesn't overwrite the user's local cookies.
 *
 * Manual export (and its "include cookies" option) uses `getInsomniaV5DataExport` directly and is unaffected.
 *
 * Every Git Sync read/write must go through these helpers, so the file watcher, the legacy repo
 * migration and the canonical-file replay all produce exactly the same content.
 */

import type { IDatabase } from 'insomnia-data';
import { models } from 'insomnia-data';

import { getInsomniaV5DataExport, tryImportV5Data } from '~/common/insomnia-v5';

export async function exportWorkspaceForGitSync({ workspaceId, db }: { workspaceId: string; db?: IDatabase }) {
  return getInsomniaV5DataExport({
    workspaceId,
    includePrivateEnvironments: false,
    includeCookies: false,
    db,
  });
}

export function importGitSyncFile(content: string): ReturnType<typeof tryImportV5Data> {
  const result = tryImportV5Data(content);
  if (result.error) {
    return result;
  }
  // Filtering only removes items, so the result keeps the import's (union of arrays) type
  const data = result.data.filter(doc => !models.cookieJar.isCookieJar(doc)) as typeof result.data;
  return { ...result, data };
}
