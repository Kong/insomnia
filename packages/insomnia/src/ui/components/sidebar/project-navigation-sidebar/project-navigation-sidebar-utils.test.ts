import { describe, expect, it } from 'vitest';

import { areRequestExamplesCollapsed, getIdsWithExpandedChildren } from './project-navigation-sidebar-utils';
import type { FlatItem } from './types';

const project = (id: string, { collapsed = false } = {}) =>
  ({ kind: 'project', doc: { _id: id, parentId: 'org_1' }, collapsed, hidden: false }) as unknown as FlatItem;

const workspace = (id: string, parentId: string, { collapsed = false, hidden = false } = {}) =>
  ({ kind: 'workspace', doc: { _id: id, parentId }, collapsed, hidden }) as unknown as FlatItem;

const folder = (id: string, parentId: string, { collapsed = false, hidden = false } = {}) =>
  ({
    kind: 'collectionChild',
    doc: { _id: id, parentId, type: 'RequestGroup' },
    collapsed,
    hidden,
  }) as unknown as FlatItem;

const request = (
  id: string,
  parentId: string,
  { collapsed = false, hasChildren = false, hidden = false } = {},
) =>
  ({
    kind: 'collectionChild',
    doc: { _id: id, parentId, type: 'Request' },
    collapsed,
    hasChildren,
    hidden,
  }) as unknown as FlatItem;

describe('getIdsWithExpandedChildren', () => {
  it('includes a project with an expanded collection', () => {
    const ids = getIdsWithExpandedChildren([project('proj_1'), workspace('wrk_1', 'proj_1')]);
    expect([...ids]).toEqual(['proj_1']);
  });

  it('ignores collections under a collapsed project', () => {
    const ids = getIdsWithExpandedChildren([
      project('proj_1', { collapsed: true }),
      workspace('wrk_1', 'proj_1', { hidden: true }),
    ]);
    expect(ids.size).toBe(0);
  });

  it('includes a collection with an expanded top-level folder and a folder with an expanded sub-folder', () => {
    const ids = getIdsWithExpandedChildren([
      project('proj_1'),
      workspace('wrk_1', 'proj_1'),
      folder('fld_1', 'wrk_1'),
      folder('fld_2', 'fld_1'),
      request('req_1', 'fld_2'),
    ]);
    expect(ids).toEqual(new Set(['proj_1', 'wrk_1', 'fld_1']));
  });

  it('includes a collection or folder with an open examples section', () => {
    const ids = getIdsWithExpandedChildren([
      project('proj_1'),
      workspace('wrk_1', 'proj_1'),
      folder('fld_1', 'wrk_1'),
      request('req_1', 'fld_1', { hasChildren: true }),
      request('req_2', 'wrk_1', { hasChildren: true }),
    ]);
    expect(ids).toEqual(new Set(['proj_1', 'wrk_1', 'fld_1']));
  });

  it('ignores requests without examples or with their examples collapsed', () => {
    const ids = getIdsWithExpandedChildren([
      project('proj_1'),
      workspace('wrk_1', 'proj_1'),
      request('req_1', 'wrk_1'),
      request('req_2', 'wrk_1', { hasChildren: true, collapsed: true }),
    ]);
    expect(ids).toEqual(new Set(['proj_1']));
  });

  it('ignores collapsed folders, requests and hidden folders', () => {
    const ids = getIdsWithExpandedChildren([
      project('proj_1'),
      workspace('wrk_1', 'proj_1'),
      folder('fld_1', 'wrk_1', { collapsed: true }),
      folder('fld_2', 'fld_1', { collapsed: true, hidden: true }),
      request('req_1', 'wrk_1'),
    ]);
    expect(ids).toEqual(new Set(['proj_1']));
  });
});


describe('areRequestExamplesCollapsed', () => {
  const examplesSection = { requestCollapsed: false, hasExamples: true, activeFilter: false };

  it('starts collapsed when the request has no stored meta', () => {
    expect(areRequestExamplesCollapsed(examplesSection)).toBe(true);
  });

  it('follows the stored meta', () => {
    expect(areRequestExamplesCollapsed({ ...examplesSection, requestMetaCollapsed: false })).toBe(false);
    expect(areRequestExamplesCollapsed({ ...examplesSection, requestMetaCollapsed: true })).toBe(true);
  });

  it('stays expanded when there is nothing to show or a filter is active', () => {
    expect(areRequestExamplesCollapsed({ ...examplesSection, hasExamples: false })).toBe(false);
    expect(
      areRequestExamplesCollapsed({ ...examplesSection, activeFilter: true, requestMetaCollapsed: true }),
    ).toBe(false);
  });

  it('collapses with an ancestor even when the request itself is expanded', () => {
    expect(
      areRequestExamplesCollapsed({ ...examplesSection, requestCollapsed: true, requestMetaCollapsed: false }),
    ).toBe(true);
  });
});
