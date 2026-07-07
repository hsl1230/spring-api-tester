import { describe, expect, it } from 'vitest';
import {
    collectItemIds,
    countRequestsInItems,
    dedupeItemIds,
    uniqueId,
    type CollectionTreeItemLike,
} from './generationUtils';

describe('generationUtils', () => {
  const tree: CollectionTreeItemLike[] = [
    {
      id: 'folder-users',
      type: 'folder',
      items: [
        { id: 'get-users', type: 'request' },
        { id: 'create-user', type: 'request' },
      ],
    },
    {
      id: 'folder-admin',
      type: 'folder',
      items: [
        {
          id: 'folder-admin-settings',
          type: 'folder',
          items: [{ id: 'patch-settings', type: 'request' }],
        },
      ],
    },
  ];

  it('counts nested requests correctly', () => {
    expect(countRequestsInItems(tree)).toBe(3);
  });

  it('collects all nested item ids', () => {
    const ids = collectItemIds(tree);
    expect(ids.has('folder-users')).toBe(true);
    expect(ids.has('folder-admin-settings')).toBe(true);
    expect(ids.has('patch-settings')).toBe(true);
    expect(ids.size).toBe(6);
  });

  it('generates unique ids when collisions exist', () => {
    const used = new Set<string>(['item', 'item-2']);
    expect(uniqueId('item', used)).toBe('item-3');
    expect(used.has('item-3')).toBe(true);
  });

  it('deduplicates ids recursively for appended trees', () => {
    const existing = collectItemIds(tree);
    const incoming: CollectionTreeItemLike[] = [
      {
        id: 'folder-users',
        type: 'folder',
        items: [
          { id: 'get-users', type: 'request' },
          { id: 'delete-user', type: 'request' },
        ],
      },
    ];

    const deduped = dedupeItemIds(incoming, existing);

    expect(deduped[0].id).toBe('folder-users-2');
    const folderItems = deduped[0].items || [];
    expect(folderItems[0].id).toBe('get-users-2');
    expect(folderItems[1].id).toBe('delete-user');
  });
});
