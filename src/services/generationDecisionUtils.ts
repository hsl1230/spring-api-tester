import type { CollectionTreeItemLike } from './generationUtils';

export type GenerationMode = 'create-new' | 'replace-existing' | 'append-existing';

export function chooseCollectionName(baseName: string, existingNames: Set<string>): string {
    if (!existingNames.has(baseName)) {
        return baseName;
    }

    let suffix = 2;
    while (existingNames.has(`${baseName} (${suffix})`)) {
        suffix += 1;
    }
    return `${baseName} (${suffix})`;
}

export function describeGenerationMode(mode: GenerationMode): string {
    if (mode === 'append-existing') {
        return 'Append to existing collection';
    }
    if (mode === 'replace-existing') {
        return 'Replace existing collection';
    }
    return 'Create new collection';
}

export function computeResultingRequestCount(
    mode: GenerationMode,
    generatedRequestCount: number,
    existingRequestCount: number
): number {
    return mode === 'append-existing'
        ? existingRequestCount + generatedRequestCount
        : generatedRequestCount;
}

export function shouldWarnLargeReplace(
    mode: GenerationMode,
    existingRequestCount: number,
    threshold: number
): boolean {
    return mode === 'replace-existing' && existingRequestCount >= threshold;
}

export function toCollectionTree(items: CollectionTreeItemLike[]): CollectionTreeItemLike[] {
    return items;
}
