import { type CollectionWorkspaceChildren, models } from 'insomnia-data';
import { describe, expect, it } from 'vitest';

import type { Child } from '~/routes/organization.$organizationId.project.$projectId.workspace.$workspaceId';

import { filterCollection, flattenCollectionChildren } from './collection';

const makeChild = (doc: Record<string, unknown>): Child =>
  ({
    doc: { type: models.request.type, ...doc },
    children: [],
    collapsed: false,
    hidden: false,
    pinned: false,
    level: 0,
    ancestors: [],
  }) as unknown as Child;

describe('filterCollection()', () => {
  it('hides docs that do not match the filter', () => {
    const children = [makeChild({ _id: 'req_1', name: 'Get users', url: 'https://api.example.com' })];

    expect(filterCollection(children, 'users').map(child => child.hidden)).toEqual([false]);
    expect(filterCollection(children, 'missing').map(child => child.hidden)).toEqual([true]);
  });

  // Docs are read straight off disk (NeDB) and can carry non-string values, e.g. a folder
  // `description` object imported from Postman. A filter must not take the sidebar down with it.
  it('tolerates non-string searchable fields on a doc', () => {
    const children = [
      makeChild({ _id: 'req_1', name: 42, description: { content: 'markdown', type: 'text/markdown' }, url: 8080 }),
      makeChild({ _id: 'req_2', name: 'Get users', url: 'https://api.example.com' }),
    ];

    const filtered = filterCollection(children, 'users');

    expect(filtered.map(child => child.hidden)).toEqual([true, false]);
  });
});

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
