import * as vscode from 'vscode';
import { Controller, SpringApp } from '../models/endpoint';
import { baseName, dirName, findFilesRecursive, normalizePath } from '../utils/fileUtils';

/**
 * Detects Spring Boot project roots in the workspace and groups controllers
 * into SpringApp instances.  Each project root is identified by the presence
 * of a `pom.xml` or `build.gradle`/`build.gradle.kts` file.
 *
 * For each project root we resolve:
 *  - name        → from pom.xml artifactId / build.gradle / folder name
 *  - port        → from application.properties / application.yml
 *  - contextPath → from application.properties / application.yml
 */
export class SpringAppResolver {

    /** Cache of project root → SpringApp metadata (name, port, context-path). */
    private metadataCache = new Map<string, { name: string; port?: number; contextPath?: string }>();

    /** Cached project roots to avoid repeated workspace scans. */
    private rootsCache: string[] | null = null;

    // ------------------------------------------------------------------
    // Public API
    // ------------------------------------------------------------------

    /**
     * Detect all Spring Boot projects in the workspace and group the given
     * controllers into `SpringApp` instances.
     *
     * Controllers whose file path does **not** fall under any detected project
     * root are placed into a catch-all "Other" app.
     */
    async resolveApps(controllers: Controller[]): Promise<SpringApp[]> {
        const roots = await this.detectProjectRoots();

        // Sort roots by path length descending so that nested projects match
        // the most specific (deepest) root first.
        const sorted = [...roots].sort((a, b) => b.length - a.length);

        const appMap = new Map<string, SpringApp>();

        // Initialize an empty SpringApp for every detected root.
        for (const root of sorted) {
            const meta = await this.resolveMetadata(root);
            appMap.set(root, {
                name: meta.name,
                rootDir: root,
                port: meta.port,
                contextPath: meta.contextPath,
                controllers: []
            });
        }

        // Assign each controller to its closest ancestor project root.
        for (const ctrl of controllers) {
            const normFile = normalizePath(ctrl.file);
            const matchedRoot = sorted.find(r => normFile.startsWith(normalizePath(r) + '/'));
            if (matchedRoot) {
                appMap.get(matchedRoot)!.controllers.push(ctrl);
            } else {
                // Fallback: create/update a catch-all app.
                if (!appMap.has('__other__')) {
                    appMap.set('__other__', {
                        name: 'Other',
                        rootDir: '',
                        controllers: []
                    });
                }
                appMap.get('__other__')!.controllers.push(ctrl);
            }
        }

        // Only return apps that have at least one controller.
        return [...appMap.values()].filter(a => a.controllers.length > 0);
    }

    /**
     * Resolve the `SpringApp` metadata for the project that contains the
     * given file.  Used by ForgeService when opening a single endpoint.
     */
    async resolveAppForFile(filePath: string): Promise<Pick<SpringApp, 'name' | 'port' | 'contextPath'> | undefined> {
        const roots = await this.detectProjectRoots();
        const sorted = [...roots].sort((a, b) => b.length - a.length);
        const normFile = normalizePath(filePath);
        const matchedRoot = sorted.find(r => normFile.startsWith(normalizePath(r) + '/'));
        if (!matchedRoot) return undefined;
        return this.resolveMetadata(matchedRoot);
    }

    /** Clear cached metadata (e.g. when application.properties changes). */
    clearCache() {
        this.metadataCache.clear();
        this.rootsCache = null;
    }

    /**
     * Clear cached metadata only for the project root that contains `filePath`.
     * Returns true if a matching root was found and evicted.
     */
    clearCacheForFile(filePath: string): boolean {
        const norm = filePath.replace(/\\/g, '/');
        for (const root of this.metadataCache.keys()) {
            const normRoot = root.replace(/\\/g, '/');
            if (norm.startsWith(normRoot + '/')) {
                this.metadataCache.delete(root);
                return true;
            }
        }
        return false;
    }

    // ------------------------------------------------------------------
    // Internal helpers
    // ------------------------------------------------------------------

    /**
     * Find all project root directories in the workspace by searching for
     * `pom.xml` and `build.gradle(.kts)`.  Results are cached; call
     * `clearCache()` to invalidate (e.g. when build files are added/removed).
     */
    private async detectProjectRoots(): Promise<string[]> {
        if (this.rootsCache) return this.rootsCache;
        // Scan workspace
        const [pomUris, gradleUris] = await Promise.all([
            vscode.workspace.findFiles('**/pom.xml', '**/{target,build,.history,node_modules}/**'),
            vscode.workspace.findFiles('**/{build.gradle,build.gradle.kts}', '**/{target,build,.history,node_modules}/**')
        ]);

        // Also scan additional configured paths (outside workspace —
        // vscode.workspace.findFiles does not cover external directories)
        const extraPaths: string[] = vscode.workspace.getConfiguration('springApiTester').get('additionalPaths', []);
        for (const dir of extraPaths) {
            if (!dir?.trim()) continue;
            try {
                const base = vscode.Uri.file(dir.trim());
                const buildFiles = await findFilesRecursive(base, /^(pom\.xml|build\.gradle(\.kts)?)$/);
                for (const bf of buildFiles) {
                    const name = baseName(bf.fsPath);
                    if (name === 'pom.xml') pomUris.push(bf);
                    else gradleUris.push(bf);
                }
            } catch { /* ignore invalid paths */ }
        }

        const roots = new Set<string>();
        for (const u of [...pomUris, ...gradleUris]) {
            // The project root is the parent directory of the build file.
            roots.add(dirName(u.fsPath));
        }
        this.rootsCache = [...roots];
        return this.rootsCache;
    }

    /**
     * Resolve name, port, and context-path for a given project root.
     * Results are cached so repeated calls during the same tree refresh
     * don't re-read files.
     */
    private async resolveMetadata(rootDir: string): Promise<{ name: string; port?: number; contextPath?: string }> {
        if (this.metadataCache.has(rootDir)) {
            return this.metadataCache.get(rootDir)!;
        }

        const [name, serverProps] = await Promise.all([
            this.resolveName(rootDir),
            this.resolveServerProperties(rootDir)
        ]);

        const meta = { name, ...serverProps };
        this.metadataCache.set(rootDir, meta);
        return meta;
    }

    /**
     * Resolve the application name from the build file at the given root.
     */
    private async resolveName(rootDir: string): Promise<string> {
        // Try pom.xml
        try {
            const pomUri = vscode.Uri.file(rootDir + '/pom.xml');
            const content = await vscode.workspace.fs.readFile(pomUri);
            const text = new TextDecoder().decode(content);

            // Strip the <parent>...</parent> block so we don't accidentally
            // pick up the parent's artifactId (e.g. "spring-boot-starter-parent").
            const stripped = text.replace(/<parent>[\s\S]*?<\/parent>/g, '');

            // Prefer <name> (human-friendly), fall back to <artifactId>.
            const nameMatch = /<name>([^<]+)<\/name>/.exec(stripped);
            if (nameMatch) return nameMatch[1].trim();
            const artMatch = /<artifactId>([^<]+)<\/artifactId>/.exec(stripped);
            if (artMatch) return artMatch[1].trim();
        } catch { /* not a maven project */ }

        // Try build.gradle / build.gradle.kts
        for (const gf of ['build.gradle', 'build.gradle.kts']) {
            try {
                const gradleUri = vscode.Uri.file(rootDir + '/' + gf);
                const content = await vscode.workspace.fs.readFile(gradleUri);
                const text = new TextDecoder().decode(content);
                let m = /rootProject\.name\s*=\s*['"]([^'"]+)['"]/m.exec(text);
                if (!m) m = /archivesBaseName\s*=\s*['"]([^'"]+)['"]/m.exec(text);
                if (m) return m[1];
            } catch { /* not this build file */ }
        }

        // Try settings.gradle (rootProject.name is usually here)
        for (const sf of ['settings.gradle', 'settings.gradle.kts']) {
            try {
                const settingsUri = vscode.Uri.file(rootDir + '/' + sf);
                const content = await vscode.workspace.fs.readFile(settingsUri);
                const text = new TextDecoder().decode(content);
                const m = /rootProject\.name\s*=\s*['"]([^'"]+)['"]/m.exec(text);
                if (m) return m[1];
            } catch { /* no settings file */ }
        }

        // Fallback to folder name
        return baseName(rootDir) || 'Spring API';
    }

    /**
     * Read `server.port` and `server.servlet.context-path` from
     * `application.properties` or `application.yml` under
     * `src/main/resources/` in the given project root.
     */
    private async resolveServerProperties(rootDir: string): Promise<{ port?: number; contextPath?: string }> {
        const result: { port?: number; contextPath?: string } = {};

        // Try application.properties first
        try {
            const propsUri = vscode.Uri.file(rootDir + '/src/main/resources/application.properties');
            const content = await vscode.workspace.fs.readFile(propsUri);
            const text = new TextDecoder().decode(content);
            this.parseProperties(text, result);
            return result;
        } catch { /* no properties file */ }

        // Try application.yml / application.yaml
        for (const yf of ['application.yml', 'application.yaml']) {
            try {
                const ymlUri = vscode.Uri.file(rootDir + '/src/main/resources/' + yf);
                const content = await vscode.workspace.fs.readFile(ymlUri);
                const text = new TextDecoder().decode(content);
                this.parseYaml(text, result);
                return result;
            } catch { /* no yaml file */ }
        }

        return result;
    }

    /**
     * Parse `server.port` and `server.servlet.context-path` from a .properties file.
     */
    private parseProperties(text: string, out: { port?: number; contextPath?: string }) {
        for (const line of text.split(/\r?\n/)) {
            const trimmed = line.trim();
            if (trimmed.startsWith('#') || !trimmed.includes('=')) continue;
            const [key, ...rest] = trimmed.split('=');
            const k = key.trim();
            const v = rest.join('=').trim();

            if (k === 'server.port') {
                const n = parseInt(v, 10);
                if (!isNaN(n)) out.port = n;
            } else if (k === 'server.servlet.context-path') {
                out.contextPath = v;
            }
        }
    }

    /**
     * Lightweight YAML parser — only extracts server.port and
     * server.servlet.context-path without pulling in a full YAML library.
     */
    private parseYaml(text: string, out: { port?: number; contextPath?: string }) {
        // Flatten YAML nesting by tracking indent-based key path.
        const lines = text.split(/\r?\n/);
        const pathStack: { indent: number; key: string }[] = [];

        for (const line of lines) {
            if (/^\s*#/.test(line) || /^\s*$/.test(line)) continue;
            const indent = line.search(/\S/);
            const m = /^(\s*)([^:\s#]+)\s*:\s*(.*)$/.exec(line);
            if (!m) continue;

            const key = m[2];
            let value = m[3].replace(/#.*$/, '').trim();

            // Pop stack to find parent level
            while (pathStack.length > 0 && pathStack[pathStack.length - 1].indent >= indent) {
                pathStack.pop();
            }
            pathStack.push({ indent, key });

            const fullKey = pathStack.map(p => p.key).join('.');

            if (fullKey === 'server.port' && value) {
                const n = parseInt(value, 10);
                if (!isNaN(n)) out.port = n;
            } else if (fullKey === 'server.servlet.context-path' && value) {
                // Remove surrounding quotes if present
                value = value.replace(/^['"]|['"]$/g, '');
                out.contextPath = value;
            }
        }
    }
}
