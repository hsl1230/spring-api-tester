import * as vscode from 'vscode';
import { Controller } from '../models/endpoint';

export class ApiPanel {
    private panel?: vscode.WebviewPanel;

    show(ctrls: Controller[], nameResolver: any, bodyGen: any, forgeService: any) {
        this.panel = vscode.window.createWebviewPanel(
            'springApiTree',
            'Spring API Tree',
            vscode.ViewColumn.One,
            { enableScripts: true }
        );
        this.panel.webview.html = this.getContent(ctrls);
        this.panel.webview.onDidReceiveMessage(msg => {
            if (msg.type === 'open') {
                const ep = ctrls.flatMap(c=>c.endpoints).find(e=>e.method===msg.method && e.path===msg.path);
                if (ep) forgeService.open(ep, nameResolver, bodyGen);
            }
        });
    }

    private getContent(ctrls: Controller[]): string {
        const escape = (s: string) => s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
        let html = `<html><body><h1>Spring API</h1><ul>`;
        ctrls.forEach((c: Controller) => {
            html += `<li><b>${escape(c.name)}</b><ul>`;
            c.endpoints.forEach((e: any) => {
                html += `<li>`;
                html += `<a href="#" data-method="${e.method}" data-path="${escape(e.path)}">${escape(e.method)} ${escape(e.path)}</a>`;
                // show parameter/details
                const extras: string[] = [];
                if (e.pathParams && e.pathParams.length) extras.push(`path:${e.pathParams.join(',')}`);
                if (e.queryParams && e.queryParams.length) extras.push(`query:${e.queryParams.join(',')}`);
                if (e.headers && e.headers.length) extras.push(`headers:${e.headers.join(',')}`);
                if (e.bodyType) extras.push(`body:${e.bodyType}`);
                if (e.consumes && e.consumes.length) extras.push(`consumes:${e.consumes.join(',')}`);
                if (extras.length) {
                    html += ` <small>(${escape(extras.join(' | '))})</small>`;
                }
                html += `</li>`;
            });
            html += `</ul></li>`;
        });
        html += `</ul>
<script>
const vscode = acquireVsCodeApi();
document.querySelectorAll('a').forEach(a=>{
 a.addEventListener('click',ev=>{
    ev.preventDefault();
    const m=a.dataset.method, p=a.dataset.path;
    vscode.postMessage({type:'open',method:m,path:p});
 });
});
</script></body></html>`;
        return html;
    }
}
