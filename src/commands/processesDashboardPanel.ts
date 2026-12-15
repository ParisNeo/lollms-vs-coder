
import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { ProcessManager } from '../processManager';
import { ChatPanel } from './chatPanel/chatPanel';
import { getNonce } from './chatPanel/getNonce';
import { PipelineManager } from '../pipelineManager';
import type { PipelineTask, SubAgentInfo } from '../pipelineManager';
import type { LollmsServices } from '../lollmsContext';
import { Logger } from '../logger';

/** How long a finished/inactive process stays visible so it can be resumed without re-discovery. */
const RECENT_WINDOW_MS = 30 * 60 * 1000; // 30 minutes
/** Upper bound on cards rendered at once (active + recent), oldest recency dropped first. */
const MAX_VISIBLE_AGENTS = 12;

interface SerializedAgent {
    discussionId: string;
    title: string;
    isGenerating: boolean;
    currentDescription: string;
    tasks: PipelineTask[];
    subAgents: SubAgentInfo[];
    needsAttention: boolean;
    attentionReason?: string;
    hasPipelineEntry: boolean;
    /** True when the process is not currently generating but can be resumed/relaunched by the user. */
    canResume: boolean;
}

/**
 * Renders the "Sovereign Processes Monitor": a live, animated, multi-agent map.
 * Every active discussion appears as an animated SVG agent blob with a one-line
 * "what is happening right now" description. Clicking an agent expands an
 * interactive horizontal pipeline timeline; sub-agents branch off with animated
 * information-flow pathways. Right-click opens a context menu (append / stop / skip).
 *
 * Processes are never silently hidden: a process that finished recently stays on
 * the board (within {@link RECENT_WINDOW_MS}) with a Resume button so the user can
 * append more tasks, relaunch the pipeline, or answer an outstanding LLM call.
 *
 * The monitor can also spawn brand-new background agents (real discussions with a
 * personality + model + optional skills), attach tasks to them, and run them — while
 * surfacing a "needs attention" button whenever a background turn stops on a form.
 */
export class ProcessesDashboardPanel {
    public static currentPanel: ProcessesDashboardPanel | undefined;
    private readonly _panel: vscode.WebviewPanel;
    private readonly _extensionUri: vscode.Uri;
    private readonly _processManager: ProcessManager;
    private readonly _pipelineManager: PipelineManager;
    private readonly _services: LollmsServices;
    private _disposables: vscode.Disposable[] = [];
    private _isDisposed = false;
    private _pollInterval: NodeJS.Timeout | undefined;
    /** Tracks the last time each discussion was observed active, so finished ones remain resumable. */
    private readonly _lastActivity = new Map<string, number>();

    public static createOrShow(extensionUri: vscode.Uri, processManager: ProcessManager, services: LollmsServices) {
        const column = vscode.window.activeTextEditor ? vscode.window.activeTextEditor.viewColumn : undefined;

        if (ProcessesDashboardPanel.currentPanel) {
            ProcessesDashboardPanel.currentPanel._panel.reveal(column);
            ProcessesDashboardPanel.currentPanel.refresh();
            return;
        }

        const panel = vscode.window.createWebviewPanel(
            'lollmsProcessesDashboard',
            'Sovereign Processes Monitor',
            column || vscode.ViewColumn.One,
            {
                enableScripts: true,
                retainContextWhenHidden: true,
                localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'out')]
            }
        );

        ProcessesDashboardPanel.currentPanel = new ProcessesDashboardPanel(panel, extensionUri, processManager, services);
    }

    private constructor(panel: vscode.WebviewPanel, extensionUri: vscode.Uri, processManager: ProcessManager, services: LollmsServices) {
        this._panel = panel;
        this._extensionUri = extensionUri;
        this._processManager = processManager;
        this._services = services;
        this._pipelineManager = PipelineManager.getInstance();

        this._panel.webview.html = this._getHtmlForWebview();

        this._panel.onDidDispose(() => this.dispose(), null, this._disposables);
        this._setWebviewMessageListener(this._panel.webview);

        // Live updates: pipeline mutations + process changes both trigger refresh
        this._disposables.push(this._pipelineManager.onDidChange(() => this.refresh()));
        this._disposables.push(this._processManager.onDidProcessChange(() => this.refresh()));

        this._pollInterval = setInterval(() => this.refresh(), 2000);
        this.refresh();
    }

    public refresh(): void {
        if (this._isDisposed) return;

        try {
            const agents = this.collectAgentsPayload();
            this._panel.webview.postMessage({ command: 'updateAgents', agents });
        } catch (e: any) {
            Logger.error(`Failed to collect process agents: ${e?.message || e}`);
        }
    }

    private collectAgentsPayload(): SerializedAgent[] {
        const now = Date.now();

        // Drop recency entries that aged out of the window so they stop keeping cards alive.
        for (const [id, ts] of this._lastActivity) {
            if (now - ts > RECENT_WINDOW_MS) this._lastActivity.delete(id);
        }

        const discussionMap = new Map<string, SerializedAgent>();

        const ensureAgent = (discussionId: string): SerializedAgent => {
            let a = discussionMap.get(discussionId);
            if (!a) {
                const pl = this._pipelineManager.getPipeline(discussionId);
                a = {
                    discussionId,
                    title: pl?.title || `Discussion ${discussionId.slice(0, 6)}`,
                    isGenerating: false,
                    currentDescription: '',
                    tasks: pl?.tasks ? [...pl.tasks] : [],
                    subAgents: pl?.subAgents ? Array.from(pl.subAgents.values()) : [],
                    needsAttention: false,
                    attentionReason: this._pipelineManager.getAttentionReason(discussionId),
                    hasPipelineEntry: !!pl,
                    canResume: false
                };
                a.needsAttention = !!a.attentionReason;
                discussionMap.set(discussionId, a);
            }
            return a;
        };

        // 1) Discussions with an active logical process
        for (const p of this._processManager.getAll()) {
            const a = ensureAgent(p.discussionId);
            const desc = (p.description || '').toLowerCase();
            if (!desc.includes('title') && !desc.includes('counting')) {
                a.isGenerating = true;
                a.currentDescription = p.description || 'Working...';
                this._lastActivity.set(p.discussionId, now);
            }
        }

        // 2) Discussions tracked by the pipeline manager (queued / running / spawned agents)
        for (const pl of this._pipelineManager.getAll()) {
            const a = ensureAgent(pl.discussionId);
            a.tasks = [...pl.tasks];
            a.subAgents = Array.from(pl.subAgents.values());
            a.hasPipelineEntry = true;
            a.attentionReason = this._pipelineManager.getAttentionReason(pl.discussionId);
            a.needsAttention = !!a.attentionReason;
            const running = pl.tasks.find(t => t.status === 'running');
            if (running && !a.isGenerating) {
                a.isGenerating = true;
                a.currentDescription = a.currentDescription || 'Executing pipelined task...';
            }
            if (a.isGenerating || a.needsAttention || pl.tasks.some(t => t.status === 'running' || t.status === 'pending')) {
                this._lastActivity.set(pl.discussionId, now);
            }
        }

        // 3) Keep recently-active discussions on the board even after they finished,
        //    so the user can append, relaunch, or resume them.
        for (const id of this._lastActivity.keys()) {
            ensureAgent(id);
        }

        // 4) Discussion title enrichment from live chat panels
        try {
            ChatPanel.panels.forEach((panel, discId) => {
                const disc = panel.getCurrentDiscussion();
                if (disc && disc.title) {
                    const a = discussionMap.get(discId);
                    if (a) a.title = disc.title;
                }
            });
        } catch { /* non-fatal */ }

        const all = Array.from(discussionMap.values());
        for (const a of all) {
            const hasPendingWork = a.tasks.some(t => t.status === 'pending' || t.status === 'running');
            const recentlyActive = this._lastActivity.has(a.discussionId);
            a.canResume = !a.isGenerating && !a.needsAttention && (hasPendingWork || recentlyActive);
        }

        const visible = all.filter(a =>
            a.isGenerating ||
            a.needsAttention ||
            a.tasks.some(t => t.status === 'running' || t.status === 'pending') ||
            (a.hasPipelineEntry && a.tasks.length > 0) ||
            a.canResume
        );

        // Active first, then attention, then queued work, then most-recently-active.
        const priority = (a: SerializedAgent): number =>
            a.isGenerating ? 3 :
            a.needsAttention ? 2 :
            a.tasks.some(t => t.status === 'running' || t.status === 'pending') ? 1 : 0;

        visible.sort((x, y) =>
            priority(y) - priority(x) ||
            (this._lastActivity.get(y.discussionId) || 0) - (this._lastActivity.get(x.discussionId) || 0)
        );

        return visible.slice(0, MAX_VISIBLE_AGENTS);
    }

    private async _sendInitOptions() {
        try {
            const personalities = (this._services.personalityManager?.getPersonalities?.() || [])
                .map((p: any) => ({ id: p.id, name: p.name || p.id }));
            let models: Array<{ id: string; name?: string }> = [];
            try {
                const raw = await this._services.lollmsAPI.getModels();
                models = raw.map((m: any) => ({ id: m.id, name: m.name || m.id }));
            } catch { /* offline: leave empty, user can type */ }
            const protocols = [
                { key: 'debugMode', label: 'Debug mode', default: false },
                { key: 'verifierMode', label: 'Verifier mode', default: false },
                { key: 'testMode', label: 'Test mode', default: false },
                { key: 'documentationMode', label: 'Documentation mode', default: false },
                { key: 'gitAutoWorkflow', label: 'Git auto-workflow', default: true },
                { key: 'multiAgentMode', label: 'Multi-agent mode', default: true },
                { key: 'nativeToolCalling', label: 'Native tool calling', default: true },
                { key: 'enableImages', label: 'Enable images', default: false }
            ];
            this._panel.webview.postMessage({ command: 'initOptions', personalities, models, protocols });
        } catch (e: any) {
            Logger.error(`Failed to send init options: ${e?.message || e}`);
        }
    }

    private _setWebviewMessageListener(webview: vscode.Webview) {
        webview.onDidReceiveMessage(async (msg) => {
            switch (msg.command || msg.type) {
                case 'ready':
                    await this._sendInitOptions();
                    this.refresh();
                    break;
                case 'refresh':
                    this.refresh();
                    break;
                case 'createAgent': {
                    const opts = {
                        title: String(msg.title || '').trim() || 'Background Agent',
                        personalityId: (msg.personalityId || msg.personality) ? String(msg.personalityId || msg.personality) : undefined,
                        model: msg.model ? String(msg.model) : undefined,
                        importedSkills: Array.isArray(msg.importedSkills) ? msg.importedSkills.map(String) : [],
                        protocols: msg.protocols && typeof msg.protocols === 'object' ? msg.protocols : undefined
                    };
                    try {
                        const { discussion, panel } = await ChatPanel.createBackgroundAgent(this._services, opts);
                        this._pipelineManager.setTitle(discussion.id, discussion.title);
                        // Keep the freshly-spawned agent visible on the board even before it starts
                        // generating: seed the recency window so the visibility filter (which otherwise
                        // requires isGenerating/attention/pending-task/pipeline) does not drop it, and so
                        // it is offered as a resumable card in the "recently active" tail.
                        this._lastActivity.set(discussion.id, Date.now());
                        const firstTask = String(msg.firstTask || '').trim();
                        if (firstTask) {
                            this._pipelineManager.appendTask(discussion.id, firstTask);
                            panel.runNextPipelineTask();
                            vscode.window.showInformationMessage(`Background agent "${discussion.title}" created and started.`);
                        } else {
                            vscode.window.showInformationMessage(`Background agent "${discussion.title}" created. Add tasks, then press Run.`);
                        }
                    } catch (e: any) {
                        Logger.error(`Failed to create background agent: ${e?.message || e}`);
                        vscode.window.showErrorMessage(`Could not create background agent: ${e?.message || e}`);
                    }
                    this.refresh();
                    break;
                }
                case 'runAgent': {
                    const discId = msg.discussionId as string;
                    if (!discId) break;
                    const panel = ChatPanel.panels.get(discId);
                    if (panel) {
                        panel.runNextPipelineTask();
                        this._lastActivity.set(discId, Date.now());
                    } else {
                        vscode.window.showWarningMessage('This agent has no open panel. Open its discussion first.');
                    }
                    this.refresh();
                    break;
                }
                case 'resumeAgent': {
                    const discId = msg.discussionId as string;
                    if (!discId) break;
                    this._lastActivity.set(discId, Date.now());
                    const pl = this._pipelineManager.getPipeline(discId);
                    const hasPending = !!pl?.tasks?.some(t => t.status === 'pending');
                    const panel = ChatPanel.panels.get(discId);
                    if (panel) {
                        // Surface the discussion so the user lands on the last round / continue button.
                        try { panel._panel.reveal(undefined, false); } catch { /* ignore */ }
                        try { panel._panel.webview.postMessage({ command: 'focusChatAndScrollToLast' }); } catch { /* ignore */ }
                        if (hasPending) {
                            try { panel.runNextPipelineTask(); } catch { /* ignore */ }
                        }
                    } else {
                        vscode.commands.executeCommand('lollms-vs-coder.switchDiscussion', discId);
                    }
                    this.refresh();
                    break;
                }
                case 'stopAgent': {
                    const discId = msg.discussionId as string;
                    if (!discId) break;
                    this._pipelineManager.stopTask(discId);
                    this._pipelineManager.clearAttention(discId);
                    const panel = ChatPanel.panels.get(discId);
                    if (panel) {
                        try { (panel as any)._panel.webview.postMessage({ command: 'stopGeneration' }); } catch { /* ignore */ }
                    }
                    await this._processManager.cancelForDiscussion(discId);
                    vscode.window.showInformationMessage(`Stopped agent for discussion ${discId.slice(0, 8)}.`);
                    this.refresh();
                    break;
                }
                case 'skipTask': {
                    const discId = msg.discussionId as string;
                    if (!discId) break;
                    this._pipelineManager.skipTask(discId);
                    this._pipelineManager.clearAttention(discId);
                    const panel = ChatPanel.panels.get(discId);
                    if (panel) {
                        try { (panel as any)._panel.webview.postMessage({ command: 'stopGeneration' }); } catch { /* ignore */ }
                    }
                    await this._processManager.cancelForDiscussion(discId);
                    vscode.window.showInformationMessage(`Skipping current task for discussion ${discId.slice(0, 8)}.`);
                    this.refresh();
                    break;
                }
                case 'appendTask': {
                    const discId = msg.discussionId as string;
                    const prompt = String(msg.prompt || '').trim();
                    if (!discId || !prompt) break;
                    // Queue only — the user explicitly presses Run to start the agent.
                    this._pipelineManager.appendTask(discId, prompt);
                    this._lastActivity.set(discId, Date.now());
                    vscode.window.setStatusBarMessage(`Task queued for ${discId.slice(0, 8)}. Press Run to start.`, 3000);
                    this.refresh();
                    break;
                }
                case 'openAttention': {
                    const discId = msg.discussionId as string;
                    if (!discId) break;
                    // Reveal the discussion; its webview already contains the rendered form.
                    const panel = ChatPanel.panels.get(discId);
                    if (panel) {
                        try { panel._panel.reveal(undefined, false); } catch { /* ignore */ }
                        try { panel._panel.webview.postMessage({ command: 'focusChatAndScrollToLast' }); } catch { /* ignore */ }
                    } else {
                        vscode.commands.executeCommand('lollms-vs-coder.switchDiscussion', discId);
                    }
                    break;
                }
                case 'focusDiscussion': {
                    const discId = msg.discussionId as string;
                    if (discId) {
                        vscode.commands.executeCommand('lollms-vs-coder.switchDiscussion', discId);
                    }
                    break;
                }
            }
        }, null, this._disposables);
    }

    public dispose(): void {
        this._isDisposed = true;
        ProcessesDashboardPanel.currentPanel = undefined;
        if (this._pollInterval) {
            clearInterval(this._pollInterval);
        }
        this._panel.dispose();
        while (this._disposables.length) {
            const x = this._disposables.pop();
            if (x) x.dispose();
        }
    }


    private _getHtmlForWebview(): string {
        const nonce = getNonce();
        const htmlPath = path.join(this._extensionUri.fsPath, 'out', 'webview', 'processesMonitor.html');
        let html: string;
        try {
            html = fs.readFileSync(htmlPath, 'utf8');
        } catch (e: any) {
            Logger.error(`Failed to load processes monitor HTML at ${htmlPath}: ${e?.message || e}`);
            return this._buildFallbackHtml();
        }
        return html
            .replace(/\{\{cspSource\}\}/g, this._panel.webview.cspSource)
            .replace(/\{\{nonce\}\}/g, nonce);
    }


    private _buildFallbackHtml(): string {
        return [
            '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"/>',
            '<style>body{font-family:var(--vscode-font-family);padding:24px;opacity:0.8;}</style>',
            '</head><body><h3>Sovereign Processes Monitor</h3>',
            '<p>The monitor asset could not be loaded. Run npm run compile to copy webview assets, then reopen this tab.</p>',
            '</body></html>'
        ].join('');
    }
}
