
/**
 * Live multi-agent panel.
 *
 * A floating, tabbed overlay that visualizes sub-agents launched by the
 * orchestrator. It is driven by runtime postMessages from the extension host
 * (subAgentPanelOpen / subAgentStart / subAgentRound / subAgentChunk /
 * subAgentDone / subAgentPanelCollapse) rather than by a rendered chat tag,
 * so it lives as a singleton DOM controller instead of a TagPlugin renderer.
 *
 * UI: node-like tab strip. Each sub-agent is a node with an avatar icon
 * (distinct SVG per role). Multiple concurrent sub-agents render as tabs
 * inside a single collapsible panel; the panel auto-expands on activity and
 * reflects the most recent happening (last active agent is focused).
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

/** Inline SVG avatar per role. Clean vector art, no emoji. */
function agentIconSvg(role: AgentRole, size: number, color: string): string {
    if (role === 'writer') {
        // Pen / quill node
        return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 19l7-7 3 3-7 7-3-3z"/>
            <path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5z"/>
            <path d="M2 2l7.586 7.586"/>
            <circle cx="11" cy="11" r="2"/>
        </svg>`;
    }
    // Scout / radar node
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="11" cy="11" r="8"/>
        <path d="M21 21l-4.35-4.35"/>
        <circle cx="11" cy="11" r="3"/>
        <path d="M11 3v2M11 17v2M3 11h2M17 11h2"/>
    </svg>`;
}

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
            'width:440px', 'max-width:92vw', 'max-height:62vh',
            'display:none', 'flex-direction:column',
            'background:var(--vscode-editorWidget-background, #252526)',
            'border:1px solid var(--vscode-editorWidget-border, #454545)',
            'border-radius:10px', 'box-shadow:0 8px 28px rgba(0,0,0,0.5)',
            'font-family:var(--vscode-font-family, sans-serif)',
            'font-size:12px', 'overflow:hidden'
        ].join(';');

        const header = document.createElement('div');
        header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;padding:7px 12px;border-bottom:1px solid var(--vscode-editorWidget-border,#454545);font-weight:600;cursor:pointer;background:linear-gradient(90deg,rgba(74,163,255,0.10),transparent);';
        header.innerHTML =
            '<span style="display:inline-flex;align-items:center;gap:7px;">' +
            '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--vscode-charts-purple,#b57bff)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
            '<circle cx="12" cy="5" r="2.4"/><circle cx="5" cy="19" r="2.4"/><circle cx="19" cy="19" r="2.4"/>' +
            '<path d="M12 7.4v4.6M12 12l-5.6 5M12 12l5.6 5"/></svg>' +
            '<span>Sub-Agents</span></span>' +
            '<span class="subagent-toggle" style="opacity:0.7;display:inline-flex;transition:transform .15s ease;">' +
            '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 12 15 18 9"/></svg></span>';

        const tabsBar = document.createElement('div');
        tabsBar.className = 'subagent-tabs';
        tabsBar.style.cssText = 'display:flex;gap:4px;padding:5px 6px;overflow-x:auto;border-bottom:1px solid var(--vscode-editorWidget-border,#454545);';

        const body = document.createElement('div');
        body.className = 'subagent-body';
        body.style.cssText = 'flex:1;overflow:auto;padding:10px 12px;white-space:pre-wrap;word-break:break-word;font-family:var(--vscode-editor-font-family,monospace);font-size:11px;line-height:1.45;';

        header.addEventListener('click', () => this.toggleCollapse());

        root.appendChild(header);
        root.appendChild(tabsBar);
        root.appendChild(body);
        document.body.appendChild(root);

        this.root = root;
        this.tabsBar = tabsBar;
        this.body = body;
    }

    private setCollapsed(collapsed: boolean): void {
        this.collapsed = collapsed;
        if (this.body) this.body.style.display = collapsed ? 'none' : 'block';
        if (this.tabsBar) this.tabsBar.style.display = collapsed ? 'none' : 'flex';
        const toggle = this.root?.querySelector('.subagent-toggle') as HTMLElement | null;
        if (toggle) toggle.style.transform = collapsed ? 'rotate(-90deg)' : 'rotate(0deg)';
    }

    private toggleCollapse(): void {
        this.setCollapsed(!this.collapsed);
    }

    open(): void {
        this.ensureMounted();
        if (this.root) this.root.style.display = 'flex';
        this.mountIntoCurrentRound();
        this.setCollapsed(false);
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
        // Focus the most recently started agent (last happening thing).
        this.activeId = agentId;
        this.setCollapsed(false);
        this.renderTabs();
        this.renderBody();
    }

    round(agentId: string, round: number, maxRounds: number): void {
        const agent = this.agents.get(agentId);
        if (!agent) return;
        agent.round = round;
        agent.maxRounds = maxRounds;
        this.activeId = agentId;
        this.renderTabs();
        if (this.activeId === agentId) this.renderBody();
    }

    chunk(agentId: string, round: number, text: string): void {
        const agent = this.agents.get(agentId);
        if (!agent) return;
        agent.log += `\n\u2500\u2500 Round ${round} \u2500\u2500\n${text}`;
        this.activeId = agentId;
        this.renderTabs();
        if (this.activeId === agentId) this.renderBody();
    }

    done(agentId: string, report: string): void {
        const agent = this.agents.get(agentId);
        if (!agent) return;
        agent.status = 'done';
        agent.log += `\n\n\u2713 Final report:\n${report}`;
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
            const isActive = agent.agentId === this.activeId;
            const roleColor = ROLE_COLORS[agent.role];

            const tab = document.createElement('button');
            tab.style.cssText = [
                'display:flex', 'align-items:center', 'gap:6px',
                'padding:4px 9px', 'border-radius:8px', '+', 'cursor:pointer',
                'border:1px solid ' + (isActive ? roleColor : 'transparent'),
                'background:' + (isActive ? 'rgba(255,255,255,0.09)' : 'transparent'),
                'color:var(--vscode-foreground,#ccc)', 'font-size:11px', 'white-space:nowrap',
                'transition:border-color .15s ease,background .15s ease'
            ].join(';').replace('+;', '');

            const avatar = document.createElement('span');
            avatar.style.cssText = 'position:relative;display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;flex-shrink:0;';
            avatar.innerHTML = agentIconSvg(agent.role, 18, roleColor);

            const dot = document.createElement('span');
            dot.style.cssText = `position:absolute;right:-1px;bottom:-1px;width:8px;height:8px;border-radius:50%;background:${STATUS_COLORS[agent.status]};box-shadow:0 0 0 2px var(--vscode-editorWidget-background,#252526);`;
            if (agent.status === 'running') dot.style.animation = 'subagent-pulse 1s ease-in-out infinite';
            avatar.appendChild(dot);

            const text = document.createElement('span');
            text.textContent = agent.label;

            tab.appendChild(avatar);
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
        const roleColor = ROLE_COLORS[agent.role];
        const statusLabel = agent.status === 'running'
            ? `running${agent.maxRounds ? ` (round ${agent.round}/${agent.maxRounds})` : ''}`
            : agent.status;

        this.body.innerHTML = '';
        const node = document.createElement('div');
        node.style.cssText = `display:flex;align-items:center;gap:10px;margin-bottom:8px;padding:8px 10px;border-radius:8px;border:1px solid ${roleColor}33;background:${roleColor}14;`;

        const avatar = document.createElement('span');
        avatar.style.cssText = 'display:inline-flex;width:28px;height:28px;flex-shrink:0;';
        avatar.innerHTML = agentIconSvg(agent.role, 28, roleColor);

        const meta = document.createElement('div');
        meta.style.cssText = 'display:flex;flex-direction:column;line-height:1.3;';
        meta.innerHTML =
            `<span style="font-weight:700;color:${roleColor};">${this.escape(agent.label)}</span>` +
            `<span style="font-size:10px;opacity:0.75;">${agent.role} \u00b7 ${statusLabel}</span>`;

        node.appendChild(avatar);
        node.appendChild(meta);

        const log = document.createElement('div');
        log.textContent = agent.log || '(waiting for output\u2026)';
        this.body.appendChild(node);
        this.body.appendChild(log);
        this.body.scrollTop = this.body.scrollHeight;
    }

    private escape(s: string): string {
        return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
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
