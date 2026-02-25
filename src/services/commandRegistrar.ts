import * as vscode from 'vscode';
import { Endpoint } from '../models/endpoint';
import { ApiPanel } from './apiPanel';
import { ApiTreeProvider } from './apiTreeProvider';
import { AppNameResolver } from './appNameResolver';
import { BodyGenerator } from './bodyGenerator';
import { EndpointParser } from './endpointParser';
import { FileWatcher } from './fileWatcher';
import { ForgeService } from './forgeService';
import { SpecGenerator } from './specGenerator';

export class CommandRegistrar {
    constructor(
        private parser: EndpointParser,
        private nameResolver: AppNameResolver,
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
                this.apiPanel.show(ctrls, this.nameResolver, this.bodyGen, this.forgeService);
            })
        );

        context.subscriptions.push(
            vscode.commands.registerCommand('springApiTester.list', async () => {
                const controllers = await this.parser.parseControllers();
                if (controllers.length === 0) {
                    vscode.window.showInformationMessage('No Spring REST controllers found');
                    return;
                }
                this.treeProvider.refresh(controllers);

                const picks = controllers.flatMap(ctrl =>
                    ctrl.endpoints.map(e => ({
                        label: `${e.method} ${e.path} (${ctrl.name})`,
                        description: `${e.file.split('/').pop()}`,
                        detail: `${e.file}:${e.line}`,
                        endpoint: e
                    }))
                );

                const sel = await vscode.window.showQuickPick(picks, { placeHolder: 'Select an endpoint' });
                if (!sel) return;

                await this.forgeService.open(sel.endpoint, this.nameResolver, this.bodyGen);
            })
        );

        context.subscriptions.push(
            vscode.commands.registerCommand('springApiTester.generateSpec', async () => {
                const controllers = await this.parser.parseControllers();
                if (controllers.length === 0) {
                    vscode.window.showInformationMessage('No controllers to generate spec');
                    return;
                }
                const spec = await this.specGen.generate(controllers);
                const uri = vscode.Uri.joinPath(vscode.workspace.workspaceFolders![0].uri, 'api.yml');
                await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(spec));
                vscode.window.showInformationMessage('API spec written to api.yml');
            })
        );

        context.subscriptions.push(
            vscode.commands.registerCommand('springApiTester.openEndpoint', async (endpoint: Endpoint) => {
                await this.forgeService.open(endpoint, this.nameResolver, this.bodyGen);
            })
        );

        const watcher = new FileWatcher(this.parser, this.treeProvider, this.bodyGen);
        context.subscriptions.push(watcher);
    }
}
