import * as vscode from 'vscode';
import { Controller, Endpoint, SpringApp } from '../models/endpoint';

const METHOD_COLORS: Record<string, vscode.ThemeIcon> = {
    GET:    new vscode.ThemeIcon('symbol-method', new vscode.ThemeColor('charts.green')),
    POST:   new vscode.ThemeIcon('symbol-method', new vscode.ThemeColor('charts.blue')),
    PUT:    new vscode.ThemeIcon('symbol-method', new vscode.ThemeColor('charts.orange')),
    DELETE: new vscode.ThemeIcon('symbol-method', new vscode.ThemeColor('charts.red')),
    PATCH:  new vscode.ThemeIcon('symbol-method', new vscode.ThemeColor('charts.yellow')),
};

export class ApiTreeItem extends vscode.TreeItem {
    constructor(
        public readonly label: string,
        public readonly collapsibleState: vscode.TreeItemCollapsibleState,
        public readonly app?: SpringApp,
        public readonly controller?: Controller,
        public readonly endpoint?: Endpoint
    ) {
        super(label, collapsibleState);
        if (endpoint) {
            this.command = {
                command: 'springApiTester.openEndpoint',
                title: 'Test endpoint',
                arguments: [endpoint]
            };
            this.contextValue = 'endpoint';
            this.iconPath = METHOD_COLORS[endpoint.method] || new vscode.ThemeIcon('symbol-method');
            // Show extra detail inline
            const extras: string[] = [];
            if (endpoint.pathParams?.length) extras.push(`params: ${endpoint.pathParams.join(', ')}`);
            if (endpoint.queryParams?.length) extras.push(`query: ${endpoint.queryParams.join(', ')}`);
            if (endpoint.hasBody) extras.push(endpoint.bodyType ? `body: ${endpoint.bodyType}` : 'body');
            this.description = extras.join(' | ');
            this.tooltip = `${endpoint.method} ${endpoint.path}` + (extras.length ? `\n${extras.join('\n')}` : '');
        } else if (controller) {
            this.contextValue = 'controller';
            this.iconPath = new vscode.ThemeIcon('symbol-class');
            this.description = controller.basePath || '';
            this.tooltip = `${controller.name} (${controller.endpoints.length} endpoint${controller.endpoints.length !== 1 ? 's' : ''})`;
        } else if (app) {
            this.contextValue = 'springApp';
            this.iconPath = new vscode.ThemeIcon('server-environment');
            const parts: string[] = [];
            if (app.port) parts.push(`port ${app.port}`);
            if (app.contextPath) parts.push(app.contextPath);
            this.description = parts.join(' · ') || undefined;
            const epCount = app.controllers.reduce((n, c) => n + c.endpoints.length, 0);
            this.tooltip = `${app.name}\n${app.controllers.length} controller(s), ${epCount} endpoint(s)`
                + (app.port ? `\nPort: ${app.port}` : '')
                + (app.contextPath ? `\nContext path: ${app.contextPath}` : '')
                + `\n${app.rootDir}`;
        }
    }
}

export class ApiTreeProvider implements vscode.TreeDataProvider<ApiTreeItem> {
    private _onDidChangeTreeData: vscode.EventEmitter<ApiTreeItem | undefined | void> =
        new vscode.EventEmitter<ApiTreeItem | undefined | void>();
    readonly onDidChangeTreeData: vscode.Event<ApiTreeItem | undefined | void> = this._onDidChangeTreeData.event;

    private apps: SpringApp[] = [];

    refresh(apps: SpringApp[]) {
        this.apps = apps;
        this._onDidChangeTreeData.fire();
    }

    getTreeItem(element: ApiTreeItem): vscode.TreeItem {
        return element;
    }

    getChildren(element?: ApiTreeItem): Thenable<ApiTreeItem[]> {
        if (!element) {
            // Root level
            if (this.apps.length === 1) {
                // Single app — skip app level, show controllers directly
                const app = this.apps[0];
                return Promise.resolve(
                    app.controllers.map(c =>
                        new ApiTreeItem(c.name, vscode.TreeItemCollapsibleState.Collapsed, undefined, c)
                    )
                );
            }
            // Multiple apps — show app nodes
            return Promise.resolve(
                this.apps.map(a =>
                    new ApiTreeItem(a.name, vscode.TreeItemCollapsibleState.Collapsed, a)
                )
            );
        }

        // App → controllers
        if (element.app) {
            return Promise.resolve(
                element.app.controllers.map(c =>
                    new ApiTreeItem(c.name, vscode.TreeItemCollapsibleState.Collapsed, undefined, c)
                )
            );
        }

        // Controller → endpoints
        if (element.controller) {
            return Promise.resolve(
                element.controller.endpoints.map(e =>
                    new ApiTreeItem(
                        `${e.method} ${e.path}`,
                        vscode.TreeItemCollapsibleState.None,
                        undefined,
                        undefined,
                        e
                    )
                )
            );
        }

        return Promise.resolve([]);
    }
}
