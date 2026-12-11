
/**
 * Live multi-agent panel.
 *
 * A floating, tabbed overlay that visualizes sub-agents launched by the
 * orchestrator. It is driven by runtime postMessages from the extension host
 * (subAgentPanelOpen / subAgentStart / subAgentRound / subAgentChunk /
 * subAgentDone / subAgentPanelCollapse) rather than by a rendered chat tag,
 * so it lives as a singleton DOM controller instead of a TagPlugin renderer.
 */

type AgentRole = 'scout' | 'writer';
type AgentStatus = 'running' | 'done' | 'error';

interface AgentTab {
    agentId: string;
    label: string;
    role: AgentRole;
    status: AgentStatus;
    round: number;
    maxRounds: number;
    log: string;
}

const ROLE_COLORS: Record<AgentRole, string> = {
    scout: 'var(--vscode-charts-blue, #3794ff)',
    writer: 'var(--vscode-charts-orange, #d18616)'
};

const STATUS_COLORS: Record<AgentStatus, string> = {
    running: 'var(--vscode-charts-yellow, #cca700)',
    done: 'var(--vscode-charts-green, #89d185)',
    error: 'var(--vscode-charts-red, #f14c4c)'
};

class SubAgentPanel {
    private root: HTMLDivElement | null = null;
    private tabsBar: HTMLDivElement | null = null;
    private body: HTMLDivElement | null = null;
    private agents: Map<string, AgentTab> = new Map();
    private activeId: string | null = null;
    private collapsed = true;

    private ensureMounted(): void {
        if (this.root) return;

        const root = document.createElement('div');
        root.className = 'subagent-panel';
        root.style.cssText = [
            'position:fixed', 'bottom:16px', 'right:16px', 'z-index:9000',
            'width:420px', 'max-width:90vw', 'max-height:60vh',
            'display:none', 'flex-direction:column',
            'background:var(--vscode-editorWidget-background, #252526)',
            'border:1px solid var(--vscode-editorWidget-border, #454545)',
            'border-radius:8px', 'box-shadow:0 6px 24px rgba(0,0,0,0.45)',
            'font-family:var(--vscode-font-family, sans-serif)',
            'font-size:12px', 'overflow:hidden'
        ].join(';');

        const header = document.createElement('div');
        header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;padding:6px 10px;border-bottom:1px solid var(--vscode-editorWidget-border,#454545);font-weight:600;cursor:pointer;';
        header.innerHTML = '<span>🎭 Sub-Agents</span><span class="subagent-toggle" style="opacity:0.7;">▾</span>';

        const tabsBar = document.createElement('div');
        tabsBar.className = 'subagent-tabs';
        tabsBar.style.cssText = 'display:flex;gap:2px;padding:4px 6px;overflow-x:auto;border-bottom:1px solid var(--vscode-editorWidget-border,#454545);';

        const body = document.createElement('div');
        body.className = 'subagent-body';
        body.style.cssText = 'flex:1;overflow:auto;padding:8px 10px;white-space:pre-wrap;word-break:break-word;font-family:var(--vscode-editor-font-family,monospace);font-size:11px;line-height:1.4;';

        header.addEventListener('click', () => this.toggleCollapse());

        root.appendChild(header);
        root.appendChild(tabsBar);
        root.appendChild(body);
        document.body.appendChild(root);

        this.root = root;
        this.tabsBar = tabsBar;
        this.body = body;
    }

    private toggleCollapse(): void {
        this.collapsed = !this.collapsed;
        if (this.body) this.body.style.display = this.collapsed ? 'none' : 'block';
        if (this.tabsBar) this.tabsBar.style.display = this.collapsed ? 'none' : 'flex';
        const toggle = this.root?.querySelector('.subagent-toggle') as HTMLElement | null;
        if (toggle) toggle.textContent = this.collapsed ? '▸' : '▾';
    }

    open(): void {
        this.ensureMounted();
        if (this.root) this.root.style.display = 'flex';
        this.mountIntoCurrentRound();
        this.collapsed = false;
        this.toggleCollapse();
        this.toggleCollapse(); // ensure expanded after ensureMounted default
    }

    /**
     * Prefer rendering inside the latest assistant round message so the panel
     * lives in the conversation flow (per-round tab) rather than a floating overlay.
     * Falls back to fixed positioning when no round container is present.
     */
    private mountIntoCurrentRound(): void {
        if (!this.root) return;
        const wrappers = document.querySelectorAll('.message-wrapper[data-message-id]');
        const lastWrapper = wrappers.length ? wrappers[wrappers.length - 1] as HTMLElement : null;
        const target = lastWrapper ? (lastWrapper.querySelector('.message-body') as HTMLElement | null) : null;
        if (target) {
            this.root.style.position = 'relative';
            this.root.style.bottom = 'auto';
            this.root.style.right = 'auto';
            this.root.style.width = '100%';
            this.root.style.maxWidth = '100%';
            this.root.style.margin = '8px 0 4px 0';
            if (this.root.parentElement !== target) target.appendChild(this.root);
        }
    }

    collapse(): void {
        if (this.root) this.root.style.display = 'none';
    }

    start(agentId: string, label: string, role: AgentRole): void {
        this.ensureMounted();
        this.agents.set(agentId, {
            agentId, label, role,
            status: 'running', round: 0, maxRounds: 0, log: ''
        });
        if (!this.activeId) this.activeId = agentId;
        this.renderTabs();
        this.renderBody();
    }

    round(agentId: string, round: number, maxRounds: number): void {
        const agent = this.agents.get(agentId);
        if (!agent) return;
        agent.round = round;
        agent.maxRounds = maxRounds;
        this.renderTabs();
        if (this.activeId === agentId) this.renderBody();
    }

    chunk(agentId: string, round: number, text: string): void {
        const agent = this.agents.get(agentId);
        if (!agent) return;
        agent.log += `\n── Round ${round} ──\n${text}`;
        if (this.activeId === agentId) this.renderBody();
    }

    done(agentId: string, report: string): void {
        const agent = this.agents.get(agentId);
        if (!agent) return;
        agent.status = 'done';
        agent.log += `\n\n✅ Final report:\n${report}`;
        this.renderTabs();
        if (this.activeId === agentId) this.renderBody();
    }

    private select(agentId: string): void {
        this.activeId = agentId;
        this.renderTabs();
        this.renderBody();
    }

    private renderTabs(): void {
        if (!this.tabsBar) return;
        this.tabsBar.innerHTML = '';
        for (const agent of this.agents.values()) {
            const tab = document.createElement('button');
            const isActive = agent.agentId === this.activeId;
            const badge = agent.role === 'writer' ? '✍️ Writer' : '🔍 Scout';
            tab.style.cssText = [
                'display:flex', 'align-items:center', 'gap:5px',
                'padding:3px 8px', 'border-radius:5px', 'cursor:pointer',
                'border:1px solid ' + (isActive ? ROLE_COLORS[agent.role] : 'transparent'),
                'background:' + (isActive ? 'rgba(255,255,255,0.08)' : 'transparent'),
                'color:var(--vscode-foreground,#ccc)', 'font-size:11px', 'white-space:nowrap'
            ].join(';');

            const dot = document.createElement('span');
            dot.style.cssText = `width:8px;height:8px;border-radius:50%;background:${STATUS_COLORS[agent.status]};flex-shrink:0;`;
            if (agent.status === 'running') dot.style.animation = 'subagent-pulse 1s ease-in-out infinite';

            const text = document.createElement('span');
            text.textContent = `${badge} · ${agent.label}`;

            tab.appendChild(dot);
            tab.appendChild(text);
            tab.addEventListener('click', () => this.select(agent.agentId));
            this.tabsBar.appendChild(tab);
        }
        this.ensurePulseStyle();
    }

    private ensurePulseStyle(): void {
        if (document.getElementById('subagent-pulse-style')) return;
        const style = document.createElement('style');
        style.id = 'subagent-pulse-style';
        style.textContent = '@keyframes subagent-pulse{0%,100%{opacity:1}50%{opacity:0.35}}';
        document.head.appendChild(style);
    }

    private renderBody(): void {
        if (!this.body) return;
        const agent = this.activeId ? this.agents.get(this.activeId) : null;
        if (!agent) {
            this.body.textContent = 'No sub-agents yet.';
            return;
        }
        const statusLabel = agent.status === 'running'
            ? `running${agent.maxRounds ? ` (round ${agent.round}/${agent.maxRounds})` : ''}`
            : agent.status;
        this.body.innerHTML = '';
        const meta = document.createElement('div');
        meta.style.cssText = `margin-bottom:6px;padding-bottom:6px;border-bottom:1px solid var(--vscode-editorWidget-border,#454545);color:${ROLE_COLORS[agent.role]};font-weight:600;`;
        meta.textContent = `${agent.role === 'writer' ? '✍️ Writer' : '🔍 Scout'} · ${agent.label} — ${statusLabel}`;
        const log = document.createElement('div');
        log.textContent = agent.log || '(waiting for output…)';
        this.body.appendChild(meta);
        this.body.appendChild(log);
        this.body.scrollTop = this.body.scrollHeight;
    }
}

let instance: SubAgentPanel | null = null;

export function getSubAgentPanel(): SubAgentPanel {
    if (!instance) instance = new SubAgentPanel();
    return instance;
}

/** Wire the panel to extension-host postMessages. Idempotent. */
export function initSubAgentPanel(vscode?: any): SubAgentPanel {
    const panel = getSubAgentPanel();
    if (typeof window === 'undefined') return panel;
    const w = window as any;
    if (w.__lollmsSubAgentPanelWired) return panel;
    w.__lollmsSubAgentPanelWired = true;

    const handler = (event: MessageEvent) => {
        const data = event?.data;
        if (!data || typeof data.command !== 'string') return;
        switch (data.command) {
            case 'subAgentPanelOpen':
                panel.open();
                break;
            case 'subAgentPanelCollapse':
                panel.collapse();
                break;
            case 'subAgentStart':
                panel.start(data.agentId, data.label || 'Sub-Agent', (data.role === 'writer' ? 'writer' : 'scout'));
                break;
            case 'subAgentRound':
                panel.round(data.agentId, data.round || 0, data.maxRounds || 0);
                break;
            case 'subAgentChunk':
                panel.chunk(data.agentId, data.round || 0, String(data.text || ''));
                break;
            case 'subAgentDone':
                panel.done(data.agentId, String(data.report || ''));
                break;
        }
    };
    window.addEventListener('message', handler);
    return panel;
}