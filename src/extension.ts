import * as vscode from 'vscode';
import { ApiPanel } from './services/apiPanel';
import { ApiTreeProvider } from './services/apiTreeProvider';
import { BodyGenerator } from './services/bodyGenerator';
import { CommandRegistrar } from './services/commandRegistrar';
import { EndpointParser } from './services/endpointParser';
import { FileWatcher } from './services/fileWatcher';
import { ForgeService } from './services/forgeService';
import { SpecGenerator } from './services/specGenerator';
import { SpringAppResolver } from './services/springAppResolver';

export function activate(context: vscode.ExtensionContext) {
    const appResolver = new SpringAppResolver();
    const parser = new EndpointParser(appResolver);
    const treeProvider = new ApiTreeProvider();
    const bodyGen = new BodyGenerator();
    const specGen = new SpecGenerator(bodyGen);
    const forgeService = new ForgeService();
    const apiPanel = new ApiPanel();

    // register tree view
    vscode.window.registerTreeDataProvider('springApiTester.apiView', treeProvider);

    const registrar = new CommandRegistrar(
        parser,
        appResolver,
        treeProvider,
        bodyGen,
        specGen,
        forgeService,
        apiPanel
    );
    registrar.register(context);

    // Watch Java files and application.properties for changes
    const fileWatcher = new FileWatcher(parser, treeProvider, bodyGen, appResolver);
    context.subscriptions.push(fileWatcher);

    // populate tree immediately on activation
    parser.parseApps().then(apps => {
        if (apps.length > 0) {
            treeProvider.refresh(apps);
            // Pre-activate HTTP Forge so the first "Test" click doesn't pay
            // the extension activation cost.
            vscode.extensions.getExtension('henry-huang.http-forge')?.activate();
        }
    });
}


export function deactivate() {
    // nothing to clean up right now
}

