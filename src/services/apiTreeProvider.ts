import * as vscode from 'vscode';
import { Controller, Endpoint } from '../models/endpoint';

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
        } else {
            this.contextValue = 'controller';
            this.iconPath = new vscode.ThemeIcon('symbol-class');
            if (controller) {
                this.description = controller.basePath || '';
                this.tooltip = `${controller.name} (${controller.endpoints.length} endpoint${controller.endpoints.length !== 1 ? 's' : ''})`;
            }
        }
    }
}

export class ApiTreeProvider implements vscode.TreeDataProvider<ApiTreeItem> {
    private _onDidChangeTreeData: vscode.EventEmitter<ApiTreeItem | undefined | void> =
        new vscode.EventEmitter<ApiTreeItem | undefined | void>();
    readonly onDidChangeTreeData: vscode.Event<ApiTreeItem | undefined | void> = this._onDidChangeTreeData.event;

    private controllers: Controller[] = [];

    refresh(ctrls: Controller[]) {
        this.controllers = ctrls;
        this._onDidChangeTreeData.fire();
    }

    getTreeItem(element: ApiTreeItem): vscode.TreeItem {
        return element;
    }

    getChildren(element?: ApiTreeItem): Thenable<ApiTreeItem[]> {
        if (!element) {
            // top level: controllers only (already filtered by parser)
            return Promise.resolve(
                this.controllers.map(c =>
                    new ApiTreeItem(c.name, vscode.TreeItemCollapsibleState.Collapsed, c)
                )
            );
        }
        // controller -> endpoints
        const ctrl = element.controller;
        if (!ctrl) return Promise.resolve([]);
        return Promise.resolve(
            ctrl.endpoints.map(e =>
                new ApiTreeItem(
                    `${e.method} ${e.path}`,
                    vscode.TreeItemCollapsibleState.None,
                    undefined,
                    e
                )
            )
        );
    }
}
