import type { CollectionWorkspaceChildren } from 'insomnia-data';
import { describe, expect, it } from 'vitest';

import { flattenCollectionChildren } from '../collection';

const workspaceId = 'wrk_1';

const buildChildren = (collapsedByFolderId: Record<string, boolean>): CollectionWorkspaceChildren =>
  ({
    data: {
      requestsAndGroups: [
        { _id: 'fld_1', parentId: workspaceId, type: 'RequestGroup', name: 'Folder 1', metaSortKey: 0 },
        { _id: 'req_1', parentId: 'fld_1', type: 'Request', name: 'Request 1', metaSortKey: 0 },
      ],
    },
    dataMetas: {
      allRequestMetas: [],
      requestGroupMetas: Object.entries(collapsedByFolderId).map(([parentId, collapsed]) => ({
        _id: `meta_${parentId}`,
        parentId,
        type: 'RequestGroupMeta',
        collapsed,
      })),
    },
  }) as unknown as CollectionWorkspaceChildren;

const getRow = (children: CollectionWorkspaceChildren, id: string) =>
  flattenCollectionChildren(workspaceId, false, children).find(child => child.doc._id === id)!;

describe('flattenCollectionChildren', () => {
  it('collapses a folder that has no meta (e.g. imported, cloned or synced)', () => {
    const children = buildChildren({});
    expect(getRow(children, 'fld_1').collapsed).toBe(true);
    expect(getRow(children, 'req_1').hidden).toBe(true);
  });

  it('expands a folder whose meta says it is expanded', () => {
    const children = buildChildren({ fld_1: false });
    expect(getRow(children, 'fld_1').collapsed).toBe(false);
    expect(getRow(children, 'req_1').hidden).toBe(false);
  });

  it('collapses a folder whose meta says it is collapsed', () => {
    expect(getRow(buildChildren({ fld_1: true }), 'fld_1').collapsed).toBe(true);
  });
});
