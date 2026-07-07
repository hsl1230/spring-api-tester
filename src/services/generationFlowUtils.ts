import {
    computeResultingRequestCount,
    shouldWarnLargeReplace,
    type GenerationMode,
} from './generationDecisionUtils';
import {
    collectItemIds,
    countRequestsInItems,
    dedupeItemIds,
    type CollectionTreeItemLike,
} from './generationUtils';

export interface GenerationFlowSummary {
  mode: GenerationMode;
  existingRequestCount: number;
  generatedRequestCount: number;
  resultingRequestCount: number;
  shouldWarnBeforeReplace: boolean;
}

export function applyGenerationMode<T extends CollectionTreeItemLike>(
  mode: GenerationMode,
  existingItems: T[],
  generatedItems: T[],
): T[] {
  if (mode === 'append-existing') {
    const usedIds = collectItemIds(existingItems);
    return [...existingItems, ...dedupeItemIds(generatedItems, usedIds)];
  }

  // create-new and replace-existing both use generated items as the final structure
  return generatedItems;
}

export function summarizeGenerationFlow(params: {
  mode: GenerationMode;
  existingItems: CollectionTreeItemLike[];
  generatedItems: CollectionTreeItemLike[];
  replaceWarningThreshold: number;
}): GenerationFlowSummary {
  const existingRequestCount = countRequestsInItems(params.existingItems);
  const generatedRequestCount = countRequestsInItems(params.generatedItems);
  const resultingRequestCount = computeResultingRequestCount(
    params.mode,
    generatedRequestCount,
    existingRequestCount,
  );

  return {
    mode: params.mode,
    existingRequestCount,
    generatedRequestCount,
    resultingRequestCount,
    shouldWarnBeforeReplace: shouldWarnLargeReplace(
      params.mode,
      existingRequestCount,
      params.replaceWarningThreshold,
    ),
  };
}
