import * as vscode from 'vscode';
import { Endpoint } from '../models/endpoint';
import { ApiPanel } from './apiPanel';
import { ApiTreeProvider } from './apiTreeProvider';
import { BodyGenerator } from './bodyGenerator';
import { EndpointParser } from './endpointParser';
import { ForgeService } from './forgeService';
import { SpecGenerator } from './specGenerator';
import { SpringAppResolver } from './springAppResolver';

export class CommandRegistrar {
    constructor(
        private parser: EndpointParser,
        private appResolver: SpringAppResolver,
        private treeProvider: ApiTreeProvider,
        private bodyGen: BodyGenerator,
        private specGen: SpecGenerator,
        private forgeService: ForgeService,
        private apiPanel: ApiPanel
    ) {}

    register(context: vscode.ExtensionContext) {
        // tree view already registered by extension

        context.subscriptions.push(
            vscode.commands.registerCommand('springApiTester.showApiPanel', async () => {
                const ctrls = await this.parser.parseControllers();
                this.apiPanel.show(ctrls, this.appResolver, this.bodyGen, this.forgeService);
            })
        );

        context.subscriptions.push(
            vscode.commands.registerCommand('springApiTester.list', async () => {
                const apps = await this.parser.parseApps();
                const allControllers = apps.flatMap(a => a.controllers);
                if (allControllers.length === 0) {
                    vscode.window.showInformationMessage('No Spring REST controllers found');
                    return;
                }
                this.treeProvider.refresh(apps);

                const picks = apps.flatMap(app =>
                    app.controllers.flatMap(ctrl =>
                        ctrl.endpoints.map(e => ({
                            label: `${e.method} ${e.path} (${ctrl.name})`,
                            description: app.name,
                            detail: `${e.file.replace(/\\/g, '/').split('/').pop()}:${e.line}`,
                            endpoint: e
                        }))
                    )
                );

                const sel = await vscode.window.showQuickPick(picks, { placeHolder: 'Select an endpoint' });
                if (!sel) return;

                await this.forgeService.open(sel.endpoint, this.appResolver, this.bodyGen);
            })
        );

        context.subscriptions.push(
            vscode.commands.registerCommand('springApiTester.generateSpec', async () => {
                const apps = await this.parser.parseApps();
                const allControllers = apps.flatMap(a => a.controllers);
                if (allControllers.length === 0) {
                    vscode.window.showInformationMessage('No controllers to generate spec');
                    return;
                }
                const spec = await this.specGen.generate(allControllers);
                const uri = vscode.Uri.joinPath(vscode.workspace.workspaceFolders![0].uri, 'api.yml');
                await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(spec));
                vscode.window.showInformationMessage('API spec written to api.yml');
            })
        );

        context.subscriptions.push(
            vscode.commands.registerCommand('springApiTester.openEndpoint', async (endpointOrItem: Endpoint | { endpoint?: Endpoint }) => {
                // Called from inline action (ApiTreeItem) or directly with an Endpoint
                const endpoint = (endpointOrItem as any).endpoint ?? endpointOrItem;
                await this.forgeService.open(endpoint, this.appResolver, this.bodyGen);
            })
        );

        context.subscriptions.push(
            vscode.commands.registerCommand('springApiTester.goToCode', async (item: { endpoint?: Endpoint }) => {
                const endpoint = item?.endpoint;
                if (!endpoint?.file) return;
                const uri = vscode.Uri.file(endpoint.file);
                const line = Math.max(0, (endpoint.line || 1) - 1);
                const doc = await vscode.workspace.openTextDocument(uri);
                const editor = await vscode.window.showTextDocument(doc, { preview: false });
                const pos = new vscode.Position(line, 0);
                editor.selection = new vscode.Selection(pos, pos);
                editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
            })
        );

    }
}
