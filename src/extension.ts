import * as vscode from 'vscode';
import { ApiPanel } from './services/apiPanel';
import { ApiTreeProvider } from './services/apiTreeProvider';
import { AppNameResolver } from './services/appNameResolver';
import { BodyGenerator } from './services/bodyGenerator';
import { CommandRegistrar } from './services/commandRegistrar';
import { EndpointParser } from './services/endpointParser';
import { FileWatcher } from './services/fileWatcher';
import { ForgeService } from './services/forgeService';
import { SpecGenerator } from './services/specGenerator';

export function activate(context: vscode.ExtensionContext) {
    const parser = new EndpointParser();
    const nameResolver = new AppNameResolver();
    const treeProvider = new ApiTreeProvider();
    const bodyGen = new BodyGenerator();
    const specGen = new SpecGenerator(bodyGen);
    const forgeService = new ForgeService();
    const apiPanel = new ApiPanel();

    // register tree view
    vscode.window.registerTreeDataProvider('springApiTester.apiView', treeProvider);

    const registrar = new CommandRegistrar(
        parser,
        nameResolver,
        treeProvider,
        bodyGen,
        specGen,
        forgeService,
        apiPanel
    );
    registrar.register(context);

    // Watch Java files for changes — invalidates body cache and refreshes tree
    const fileWatcher = new FileWatcher(parser, treeProvider, bodyGen);
    context.subscriptions.push(fileWatcher);

    // populate tree immediately on activation in case the view is already open
    parser.parseControllers().then(ctrls => {
        if (ctrls.length > 0) {
            treeProvider.refresh(ctrls);
        }
    });
}


export function deactivate() {
    // nothing to clean up right now
}

