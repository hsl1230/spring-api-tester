import { describe, expect, it } from 'vitest';
import {
    chooseCollectionName,
    computeResultingRequestCount,
    describeGenerationMode,
    shouldWarnLargeReplace,
} from './generationDecisionUtils';

describe('generationDecisionUtils', () => {
  it('chooses base collection name when it does not exist', () => {
    expect(chooseCollectionName('Orders API', new Set(['Users API']))).toBe('Orders API');
  });

  it('increments collection name when base already exists', () => {
    const existing = new Set(['Orders API', 'Orders API (2)', 'Orders API (3)']);
    expect(chooseCollectionName('Orders API', existing)).toBe('Orders API (4)');
  });

  it('describes generation modes for UI summaries', () => {
    expect(describeGenerationMode('create-new')).toBe('Create new collection');
    expect(describeGenerationMode('replace-existing')).toBe('Replace existing collection');
    expect(describeGenerationMode('append-existing')).toBe('Append to existing collection');
  });

  it('computes resulting request count by mode', () => {
    expect(computeResultingRequestCount('create-new', 15, 200)).toBe(15);
    expect(computeResultingRequestCount('replace-existing', 15, 200)).toBe(15);
    expect(computeResultingRequestCount('append-existing', 15, 200)).toBe(215);
  });

  it('warns only for large replace operations', () => {
    expect(shouldWarnLargeReplace('replace-existing', 300, 200)).toBe(true);
    expect(shouldWarnLargeReplace('replace-existing', 150, 200)).toBe(false);
    expect(shouldWarnLargeReplace('append-existing', 500, 200)).toBe(false);
    expect(shouldWarnLargeReplace('create-new', 500, 200)).toBe(false);
  });
});
