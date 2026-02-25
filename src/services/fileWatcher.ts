import * as vscode from 'vscode';
import { ApiTreeProvider } from './apiTreeProvider';
import { BodyGenerator } from './bodyGenerator';
import { EndpointParser } from './endpointParser';

export class FileWatcher implements vscode.Disposable {
    private watcher: vscode.FileSystemWatcher;

    constructor(
        private parser: EndpointParser,
        private treeProvider: ApiTreeProvider,
        private bodyGen: BodyGenerator
    ) {
        this.watcher = vscode.workspace.createFileSystemWatcher('**/*.java');
        this.watcher.onDidChange(this.onChange, this);
        this.watcher.onDidCreate(this.onChange, this);
        this.watcher.onDidDelete(this.onDelete, this);
    }

    private async onChange(uri: vscode.Uri) {
        // Only evict the changed class from the body cache
        const fileName = uri.path.split('/').pop() ?? '';
        const className = fileName.replace(/\.java$/, '');
        if (className) {
            this.bodyGen.clearType(className);
        }

        // Re-parse only the changed file, not the entire workspace
        const ctrls = await this.parser.reparseFile(uri);
        this.treeProvider.refresh(ctrls);
    }

    private onDelete(uri: vscode.Uri) {
        const fileName = uri.path.split('/').pop() ?? '';
        const className = fileName.replace(/\.java$/, '');
        if (className) {
            this.bodyGen.clearType(className);
        }

        const ctrls = this.parser.removeFile(uri.fsPath);
        this.treeProvider.refresh(ctrls);
    }

    dispose() {
        this.watcher.dispose();
    }
}
