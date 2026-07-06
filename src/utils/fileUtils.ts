import * as vscode from 'vscode';

/**
 * Directories to skip when recursively walking project trees.
 * These are common build output / cache / VCS directories that never
 * contain hand-written Java source or build configuration files.
 */
const SKIP_DIRS = new Set([
    'target', 'build', 'bin', 'out', 'dist',
    'node_modules', '.git', '.svn', '.hg',
    '.gradle', '.mvn', '.idea', '.vscode', '.settings',
    '.history', '__pycache__',
]);

/**
 * Recursively find files under `baseUri` whose name matches `include`,
 * skipping directories in SKIP_DIRS.
 *
 * Unlike `vscode.workspace.findFiles`, this works for paths **outside**
 * the workspace because it uses `vscode.workspace.fs.readDirectory`
 * directly.
 */
export async function findFilesRecursive(
    baseUri: vscode.Uri,
    include: RegExp,
): Promise<vscode.Uri[]> {
    const results: vscode.Uri[] = [];
    let frontier: vscode.Uri[] = [baseUri];

    // Parallel BFS: process all directories at the current depth concurrently
    while (frontier.length > 0) {
        const reads = frontier.map(async (dirUri) => {
            try {
                return await vscode.workspace.fs.readDirectory(dirUri);
            } catch {
                return [] as [string, vscode.FileType][];
            }
        });
        const allEntries = await Promise.all(reads);

        const nextFrontier: vscode.Uri[] = [];
        for (let i = 0; i < frontier.length; i++) {
            const dirUri = frontier[i];
            for (const [name, type] of allEntries[i]) {
                if (type === vscode.FileType.Directory) {
                    if (!SKIP_DIRS.has(name)) {
                        nextFrontier.push(vscode.Uri.joinPath(dirUri, name));
                    }
                } else if (type === vscode.FileType.File) {
                    if (include.test(name)) {
                        results.push(vscode.Uri.joinPath(dirUri, name));
                    }
                }
            }
        }
        frontier = nextFrontier;
    }

    return results;
}

/**
 * Read a file as UTF-8 text using the lightweight `workspace.fs.readFile` API.
 * Unlike `workspace.openTextDocument`, this does NOT register the file with
 * VS Code's document model or trigger language features — significantly
 * faster for bulk / background reads.
 */
export async function readFileText(uri: vscode.Uri): Promise<string> {
    const raw = await vscode.workspace.fs.readFile(uri);
    return new TextDecoder().decode(raw);
}

/**
 * Normalise a file-system path so that comparisons work cross-platform.
 * Converts backslashes to forward slashes and lowercases the drive letter
 * on Windows (e.g. `C:\foo` → `c:/foo`).
 */
export function normalizePath(fsPath: string): string {
    let p = fsPath.replace(/\\/g, '/');
    // Lowercase Windows drive letter for consistent comparisons
    if (/^[A-Z]:\//.test(p)) {
        p = p[0].toLowerCase() + p.substring(1);
    }
    return p;
}

/**
 * Return the last segment (file or folder name) of a path,
 * handling both `/` and `\` separators.
 */
export function baseName(fsPath: string): string {
    return fsPath.replace(/\\/g, '/').split('/').pop() || '';
}

/**
 * Return the parent directory of a file-system path,
 * handling both `/` and `\` separators.
 */
export function dirName(fsPath: string): string {
    const norm = fsPath.replace(/\\/g, '/');
    const idx = norm.lastIndexOf('/');
    return idx >= 0 ? fsPath.substring(0, idx) : fsPath;
}

/**
 * Simple in-memory cache for `findJavaTypeFiles` results.
 * Prevents repeated `workspace.findFiles` calls when the same type
 * is resolved multiple times in a single operation (e.g. body + schema).
 */
const javaTypeFileCache = new Map<string, { ts: number; uris: vscode.Uri[] }>();
const JAVA_TYPE_CACHE_TTL = 30_000; // 30 seconds

/** Clear the Java type file cache (e.g. when files change on disk). */
export function clearJavaTypeFileCache(): void {
    javaTypeFileCache.clear();
}

/**
 * Find Java files by simple class name across the workspace AND additional
 * configured paths (`springApiTester.additionalPaths`).
 *
 * This bridges the gap where `vscode.workspace.findFiles` only searches
 * workspace folders, but the user may have Spring projects in external
 * directories (tracked via the setting for controller discovery).
 */
export async function findJavaTypeFiles(simpleName: string): Promise<vscode.Uri[]> {
    // Return cached result if still fresh
    const cached = javaTypeFileCache.get(simpleName);
    if (cached && Date.now() - cached.ts < JAVA_TYPE_CACHE_TTL) {
        return cached.uris;
    }
    const pattern = `**/${simpleName}.java`;
    let files = await vscode.workspace.findFiles(pattern, '**/target/**');

    if (files.length === 0) {
        // Fallback: search additional configured paths
        const extraPaths: string[] = vscode.workspace
            .getConfiguration('springApiTester')
            .get('additionalPaths', []);
        for (const dir of extraPaths) {
            if (!dir?.trim()) continue;
            try {
                const re = new RegExp(`^${simpleName}\\.java$`);
                const found = await findFilesRecursive(vscode.Uri.file(dir.trim()), re);
                files.push(...found);
            } catch { /* ignore invalid paths */ }
        }
    }

    javaTypeFileCache.set(simpleName, { ts: Date.now(), uris: files });
    return files;
}
