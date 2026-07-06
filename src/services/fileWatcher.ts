import * as vscode from 'vscode';
import { clearJavaTypeFileCache } from '../utils/fileUtils';
import { ApiTreeProvider } from './apiTreeProvider';
import { BodyGenerator } from './bodyGenerator';
import { EndpointParser } from './endpointParser';
import { SpringAppResolver } from './springAppResolver';

export class FileWatcher implements vscode.Disposable {
    private javaWatcher: vscode.FileSystemWatcher;
    private propsWatcher: vscode.FileSystemWatcher;
    private configListener: vscode.Disposable;
    private previousAdditionalPaths: string[];

    constructor(
        private parser: EndpointParser,
        private treeProvider: ApiTreeProvider,
        private bodyGen: BodyGenerator,
        private appResolver: SpringAppResolver
    ) {
        this.previousAdditionalPaths = [...vscode.workspace.getConfiguration('springApiTester').get<string[]>('additionalPaths', [])];
        // Watch Java files for controller/model changes
        this.javaWatcher = vscode.workspace.createFileSystemWatcher('**/*.java');
        this.javaWatcher.onDidChange(this.onJavaChange, this);
        this.javaWatcher.onDidCreate(this.onJavaChange, this);
        this.javaWatcher.onDidDelete(this.onJavaDelete, this);

        // Watch application.properties / yml for port and context-path changes
        this.propsWatcher = vscode.workspace.createFileSystemWatcher('**/application.{properties,yml,yaml}');
        this.propsWatcher.onDidChange(this.onPropsChange, this);
        this.propsWatcher.onDidCreate(this.onPropsChange, this);
        this.propsWatcher.onDidDelete(this.onPropsChange, this);

        // Watch for configuration changes (e.g. additionalPaths)
        this.configListener = vscode.workspace.onDidChangeConfiguration(e => {
            if (e.affectsConfiguration('springApiTester.additionalPaths')) {
                this.onAdditionalPathsChange();
            }
        });
    }

    private async onJavaChange(uri: vscode.Uri) {
        // Invalidate Java type file cache so changed/new files are found
        clearJavaTypeFileCache();

        // Only evict the changed class from the body cache
        const fileName = uri.path.split('/').pop() ?? uri.fsPath.split('\\').pop() ?? '';
        const className = fileName.replace(/\.java$/, '');
        if (className) {
            this.bodyGen.clearType(className);
        }

        // Re-parse only the changed file, returns grouped SpringApp[]
        const apps = await this.parser.reparseFile(uri);
        this.treeProvider.refresh(apps);
    }

    private async onJavaDelete(uri: vscode.Uri) {
        clearJavaTypeFileCache();

        const fileName = uri.path.split('/').pop() ?? uri.fsPath.split('\\').pop() ?? '';
        const className = fileName.replace(/\.java$/, '');
        if (className) {
            this.bodyGen.clearType(className);
        }

        const apps = await this.parser.removeFile(uri.fsPath);
        this.treeProvider.refresh(apps);
    }

    private async onPropsChange(uri: vscode.Uri) {
        // Clear cached metadata only for the affected app
        this.appResolver.clearCacheForFile(uri.fsPath);
        // Re-group controllers with updated metadata
        const apps = await this.parser.parseApps();
        this.treeProvider.refresh(apps);
    }

    private async onAdditionalPathsChange() {
        const newPaths = vscode.workspace.getConfiguration('springApiTester').get<string[]>('additionalPaths', []);
        const oldSet = new Set(this.previousAdditionalPaths.map(p => p.trim()).filter(Boolean));
        const newSet = new Set(newPaths.map(p => p.trim()).filter(Boolean));

        const added = [...newSet].filter(p => !oldSet.has(p));
        const removed = [...oldSet].filter(p => !newSet.has(p));

        this.previousAdditionalPaths = [...newPaths];

        // Evict caches for removed paths
        if (removed.length > 0) {
            for (const dir of removed) {
                this.appResolver.clearCacheForFile(dir + '/dummy');
            }
            await this.parser.evictPaths(removed);
        }

        // Scan only added paths
        if (added.length > 0) {
            await this.parser.scanPaths(added);
        }

        // Rebuild tree from current cache
        const apps = await this.parser.parseApps();
        this.treeProvider.refresh(apps);
    }

    dispose() {
        this.javaWatcher.dispose();
        this.propsWatcher.dispose();
        this.configListener.dispose();
    }
}
