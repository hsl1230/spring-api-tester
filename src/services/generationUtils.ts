export interface CollectionTreeItemLike {
    id: string;
    type: 'request' | 'folder';
    items?: CollectionTreeItemLike[];
}

export function countRequestsInItems(items: CollectionTreeItemLike[]): number {
    let total = 0;
    const stack: CollectionTreeItemLike[] = [...items];

    while (stack.length > 0) {
        const item = stack.pop()!;
        if (item.type === 'request') {
            total += 1;
            continue;
        }
        if (item.items && item.items.length > 0) {
            stack.push(...item.items);
        }
    }

    return total;
}

export function collectItemIds(items: CollectionTreeItemLike[]): Set<string> {
    const ids = new Set<string>();
    const stack: CollectionTreeItemLike[] = [...items];

    while (stack.length > 0) {
        const item = stack.pop()!;
        ids.add(item.id);
        if (item.type === 'folder' && item.items && item.items.length > 0) {
            stack.push(...item.items);
        }
    }

    return ids;
}

export function uniqueId(baseId: string, usedIds: Set<string>): string {
    if (!usedIds.has(baseId)) {
        usedIds.add(baseId);
        return baseId;
    }

    let suffix = 2;
    let candidate = `${baseId}-${suffix}`;
    while (usedIds.has(candidate)) {
        suffix += 1;
        candidate = `${baseId}-${suffix}`;
    }
    usedIds.add(candidate);
    return candidate;
}

export function dedupeItemIds<T extends CollectionTreeItemLike>(items: T[], usedIds: Set<string>): T[] {
    return items.map((item) => {
        const nextId = uniqueId(item.id, usedIds);

        if (item.type === 'folder') {
            return {
                ...item,
                id: nextId,
                items: dedupeItemIds((item.items || []) as T[], usedIds),
            } as T;
        }

        return {
            ...item,
            id: nextId,
        } as T;
    });
}
