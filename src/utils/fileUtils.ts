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
    const queue: vscode.Uri[] = [baseUri];

    while (queue.length > 0) {
        const dirUri = queue.shift()!;
        let entries: [string, vscode.FileType][];
        try {
            entries = await vscode.workspace.fs.readDirectory(dirUri);
        } catch {
            continue; // directory does not exist or is inaccessible
        }

        for (const [name, type] of entries) {
            if (type === vscode.FileType.Directory) {
                if (!SKIP_DIRS.has(name)) {
                    queue.push(vscode.Uri.joinPath(dirUri, name));
                }
            } else if (type === vscode.FileType.File) {
                if (include.test(name)) {
                    results.push(vscode.Uri.joinPath(dirUri, name));
                }
            }
        }
    }

    return results;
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
 * Find Java files by simple class name across the workspace AND additional
 * configured paths (`springApiTester.additionalPaths`).
 *
 * This bridges the gap where `vscode.workspace.findFiles` only searches
 * workspace folders, but the user may have Spring projects in external
 * directories (tracked via the setting for controller discovery).
 */
export async function findJavaTypeFiles(simpleName: string): Promise<vscode.Uri[]> {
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

    return files;
}
