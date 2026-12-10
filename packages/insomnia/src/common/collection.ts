import type { CollectionChildDoc, CollectionWorkspaceChildren } from 'insomnia-data';
import { models } from 'insomnia-data';
import { fuzzyMatchAll } from 'insomnia-data/common';

import { sortMethodMap } from '~/common/sorting';
import { dedupeCollectionItems } from '~/ui/utils/dedupe-collection-items';

export interface Child {
  doc: CollectionChildDoc;
  children: Child[];
  collapsed: boolean;
  hidden: boolean;
  pinned: boolean;
  level: number;
  ancestors?: string[];
}

export function flattenCollectionChildren(
  workspaceId: string,
  parentIsCollapsed: boolean,
  collectionWorkspaceChildren: CollectionWorkspaceChildren,
  sortOrder: keyof typeof sortMethodMap = 'type-manual',
): Child[] {
  const { isRequestGroup } = models.requestGroup;
  const allRequests = collectionWorkspaceChildren.data.requestsAndGroups;
  const { allRequestMetas, requestGroupMetas } = collectionWorkspaceChildren.dataMetas;

  const collection: Child[] = [];

  const uniqueRequests = dedupeCollectionItems(allRequests, doc => doc._id);

  // map of parentId to its direct children requests and request groups
  const requestsByParentId = new Map<string, CollectionChildDoc[]>();

  for (const req of uniqueRequests) {
    const allRequestsByParentId = requestsByParentId.get(req.parentId);
    if (allRequestsByParentId) {
      allRequestsByParentId.push(req);
    } else {
      requestsByParentId.set(req.parentId, [req]);
    }
  }
  const sortFunction = sortMethodMap[sortOrder];
  const rootRequests = (requestsByParentId.get(workspaceId) || []).sort(sortFunction);
  const stack: { doc: CollectionChildDoc; level: number; parentIsCollapsed: boolean; ancestors: string[] }[] = [
    ...rootRequests,
  ]
    .reverse()
    .map(doc => ({
      level: 0,
      parentIsCollapsed: parentIsCollapsed,
      ancestors: [],
      doc: doc,
    }));

  while (stack.length) {
    const { doc, level, parentIsCollapsed, ancestors } = stack.pop()!;
    const hidden = parentIsCollapsed;
    const pinned = (!isRequestGroup(doc) && allRequestMetas.find(m => m.parentId === doc._id)?.pinned) || false;
    // A folder without a meta has never been toggled locally (e.g. it came from an import, git clone/pull or sync),
    // so it starts collapsed to avoid opening a large tree. Folders created in the app write an expanded meta.
    const collapsed =
      parentIsCollapsed ||
      (isRequestGroup(doc) && (requestGroupMetas.find(m => m.parentId === doc._id)?.collapsed ?? true)) ||
      false;

    collection.push({ doc, pinned, collapsed, hidden, level, ancestors, children: [] });

    // if it's a request group, add its children to the stack
    if (isRequestGroup(doc)) {
      const childDocs = (requestsByParentId.get(doc._id) || []).sort(sortFunction);
      const childAncestors = [...ancestors, doc._id];
      for (let i = childDocs.length - 1; i >= 0; i--) {
        stack.push({ doc: childDocs[i], level: level + 1, parentIsCollapsed: collapsed, ancestors: childAncestors });
      }
    }
  }

  // Assign children for request groups
  const nodeByDocId = new Map(collection.map(n => [n.doc._id, n]));
  for (const node of collection) {
    if (isRequestGroup(node.doc)) {
      node.children = (requestsByParentId.get(node.doc._id) || [])
        .map(doc => nodeByDocId.get(doc._id))
        .filter((n): n is Child => !!n);
    }
  }

  return collection;
}

// Docs are read straight off disk, where a field can hold a non-string value (e.g. a
// `description` object from a Postman collection). Only strings are searchable text.
const toSearchableText = (value: unknown): string => (typeof value === 'string' ? value : '');

export function filterCollection(collection: Child[], filter: string): Child[] {
  if (!filter) return collection;
  const filtered = collection.map(node => {
    const searchableFields = [
      toSearchableText(node.doc.name),
      toSearchableText(node.doc.description),
      ...(!models.requestGroup.isRequestGroup(node.doc) ? [toSearchableText(node.doc.url)] : []),
    ];
    return {
      ...node,
      hidden: !fuzzyMatchAll(filter, searchableFields, { splitSpace: false, loose: true })?.indexes,
      collapsed: false,
    };
  });
  const nodeById = new Map(filtered.map(item => [item.doc._id, item]));

  filtered.forEach(node => {
    if (!node.hidden) {
      (node.ancestors || []).forEach(ancestorId => {
        const ancestor = nodeById.get(ancestorId);
        if (ancestor) {
          ancestor.hidden = false;
        }
      });
    }
  });
  return filtered;
}
