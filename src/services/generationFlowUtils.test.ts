import { describe, expect, it } from 'vitest';
import { applyGenerationMode, summarizeGenerationFlow } from './generationFlowUtils';
import type { CollectionTreeItemLike } from './generationUtils';

describe('generationFlowUtils (integration-style)', () => {
  const existingItems: CollectionTreeItemLike[] = [
    {
      id: 'folder-users',
      type: 'folder',
      items: [
        { id: 'get-users', type: 'request' },
        { id: 'post-users', type: 'request' },
      ],
    },
    { id: 'health-check', type: 'request' },
  ];

  const generatedItemsWithCollisions: CollectionTreeItemLike[] = [
    {
      id: 'folder-users',
      type: 'folder',
      items: [
        { id: 'get-users', type: 'request' },
        { id: 'delete-user', type: 'request' },
      ],
    },
  ];

  it('append mode preserves existing items and dedupes collisions', () => {
    const merged = applyGenerationMode('append-existing', existingItems, generatedItemsWithCollisions);

    expect(merged).toHaveLength(3);
    expect(merged[0].id).toBe('folder-users');
    expect(merged[1].id).toBe('health-check');
    expect(merged[2].id).toBe('folder-users-2');

    const appendedFolderItems = merged[2].items || [];
    expect(appendedFolderItems[0].id).toBe('get-users-2');
    expect(appendedFolderItems[1].id).toBe('delete-user');
  });

  it('replace mode returns generated items only', () => {
    const replaced = applyGenerationMode('replace-existing', existingItems, generatedItemsWithCollisions);
    expect(replaced).toEqual(generatedItemsWithCollisions);
  });

  it('create-new mode returns generated items only', () => {
    const created = applyGenerationMode('create-new', existingItems, generatedItemsWithCollisions);
    expect(created).toEqual(generatedItemsWithCollisions);
  });

  it('summarizes append mode counts correctly', () => {
    const summary = summarizeGenerationFlow({
      mode: 'append-existing',
      existingItems,
      generatedItems: generatedItemsWithCollisions,
      replaceWarningThreshold: 2,
    });

    expect(summary.existingRequestCount).toBe(3);
    expect(summary.generatedRequestCount).toBe(2);
    expect(summary.resultingRequestCount).toBe(5);
    expect(summary.shouldWarnBeforeReplace).toBe(false);
  });

  it('summarizes replace mode warning rule correctly', () => {
    const summary = summarizeGenerationFlow({
      mode: 'replace-existing',
      existingItems,
      generatedItems: generatedItemsWithCollisions,
      replaceWarningThreshold: 3,
    });

    expect(summary.existingRequestCount).toBe(3);
    expect(summary.generatedRequestCount).toBe(2);
    expect(summary.resultingRequestCount).toBe(2);
    expect(summary.shouldWarnBeforeReplace).toBe(true);
  });
});
