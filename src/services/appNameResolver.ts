import * as vscode from 'vscode';

export class AppNameResolver {
    async resolve(): Promise<string> {
        // try maven
        const pomFiles = await vscode.workspace.findFiles('pom.xml', '**/target/**');
        if (pomFiles.length > 0) {
            // there could be more than one POM (multi-module project); try each
            for (const p of pomFiles) {
                try {
                    const content = await vscode.workspace.fs.readFile(p);
                    const text = Buffer.from(content).toString('utf8');
                    const m = /<artifactId>([^<]+)<\/artifactId>/.exec(text);
                    if (m) return m[1];
                } catch {
                    // ignore and continue to next file
                }
            }
        }
        // try gradle
        const gradleFiles = await vscode.workspace.findFiles('{build.gradle,build.gradle.kts}', '**/build/**');
        if (gradleFiles.length > 0) {
            for (const g of gradleFiles) {
                try {
                    const content = await vscode.workspace.fs.readFile(g);
                    const text = Buffer.from(content).toString('utf8');
                    let m = /rootProject\.name\s*=\s*['"]([^'"]+)['"]/m.exec(text);
                    if (!m) m = /archivesBaseName\s*=\s*['"]([^'"]+)['"]/m.exec(text);
                    if (m) return m[1];
                } catch {
                    // ignore and continue
                }
            }
        }
        const wf = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0];
        return wf ? wf.name : 'Spring API';
    }
}
