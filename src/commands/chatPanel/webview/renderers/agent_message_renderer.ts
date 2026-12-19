
import { vscode, state } from '../dom.js';
import { renderMessageContent } from '../messageRenderer.js';
import { renderReformulationCards } from '../plugins/reformulationPlugin.js';

export function renderAgentMessage(messageId: string, rawContent: any, isFinal: boolean) {
    const safeMessageId = String(messageId || '');
    if (!safeMessageId) return;

    const wrapper = document.querySelector(`.message-wrapper[data-message-id='${safeMessageId}']`) as HTMLElement;
    if (!wrapper) return;

    const bodyDiv = wrapper.querySelector('.message-body') as HTMLElement;
    if (!bodyDiv) return;

    let layout = bodyDiv.querySelector('.agent-layout') as HTMLElement;
    if (!layout) {
        bodyDiv.innerHTML = ''; // Clear prior shells

        // Floating Message Actions HUD (Hover follow)
        const actions = document.createElement('div');
        actions.className = 'message-actions';
        actions.innerHTML = `
            <button class="msg-action-btn copy-msg-btn" title="Copy Agent Report"><i class="codicon codicon-copy"></i></button>
            <button class="msg-action-btn delete-msg-btn" title="Delete Message"><i class="codicon codicon-trash"></i></button>
        `;
        bodyDiv.appendChild(actions);

        // Header Metadata with Agentic Style
        const header = document.createElement('div');
        header.className = 'message-header';
        const personaLabel = wrapper.dataset.personalityName || 'Lead Orchestrator';

        const roleSpan = document.createElement('span');
        roleSpan.className = 'role-name';
        roleSpan.style.cssText = 'color: var(--vscode-charts-orange); font-weight: 800; letter-spacing: 0.5px;';
        roleSpan.textContent = `🛰️ ${personaLabel} (Tier 1: Orchestrator)`;
        header.appendChild(roleSpan);
        bodyDiv.appendChild(header);

        // Core Layout Container
        layout = document.createElement('div');
        layout.className = 'agent-layout message-content';
        layout.id = `content-${messageId}`;
        bodyDiv.appendChild(layout);

        // Bind events
        actions.querySelector('.copy-msg-btn')?.addEventListener('click', (e) => {
            e.stopPropagation();
            const text = typeof rawContent === 'string' ? rawContent : JSON.stringify(rawContent);
            vscode.postMessage({ command: 'copyToClipboard', text });
        });
        actions.querySelector('.delete-msg-btn')?.addEventListener('click', (e) => {
            e.stopPropagation();
            vscode.postMessage({ command: 'requestDeleteMessage', messageId });
        });
    }

    // --- AGENT-SPECIFIC CONTENT PARSER ---
    // The <user_message_reformulation> block is rendered as a styled card. We extract it
    // here so the agentic-task branch (which bypasses renderMessageContent) can prepend the
    // card, while the detection textContent stays clean.
    const rawString = typeof rawContent === 'string' ? rawContent : '';
    const { html: reformulationCardHtml, stripped: textContent } =
        renderReformulationCards(rawString, safeMessageId, isFinal);

    // Check if the message content contains structured agentic task tags
    const containsAgentTask = textContent.includes('<agent_task') ||
        textContent.includes('<builder_report') ||
        textContent.includes('<milestone') ||
        textContent.includes('[🔍 Scout Worker]') ||
        textContent.includes('[🛠️ Coder Worker]') ||
        textContent.includes('[🧪 Test Worker]') ||
        textContent.includes('[🔎 Audit Worker]') ||
        textContent.includes('&lt;agent_round');
    if (containsAgentTask) {
        // Render as structured progress cards matching the plan/timeline styles
        let processedHtml = textContent;

        // Render Milestones
        processedHtml = processedHtml.replace(/<milestone\s+([^>]*?)\s*\/>/gi, (match, attrStr) => {
            const attrs: any = {};
            attrStr.replace(/(\w+)=["']([^"']*)["']/g, (_: any, k: string, v: string) => attrs[k] = v);
            return `
            <div class="milestone-card" style="margin: 10px 0;">
                <div class="milestone-card-header" style="background:#6a1b9a; color:white; padding:8px 12px; display:flex; align-items:center; gap:8px; font-weight:bold; font-size:11px;">
                    <span class="codicon codicon-bookmark"></span> Milestone: ${attrs.title || 'Mission Update'}
                </div>
                <div class="milestone-body" style="padding:10px; background:var(--vscode-editor-inactiveSelectionBackground); font-size:11px;">
                    <div style="margin-bottom:6px;"><strong>Achievements:</strong> ${attrs.achievements || 'None'}</div>
                    <div style="margin-bottom:6px;"><strong>Challenges:</strong> ${attrs.challenges || 'None'}</div>
                    <div><strong>Solutions:</strong> ${attrs.solutions || 'None'}</div>
                </div>
            </div>`;
        });

        // Render Task Logs
        processedHtml = processedHtml.replace(/<agent_task\s+([^>]*?)\s*\/>/gi, (match, attrStr) => {
            const attrs: any = {};
            attrStr.replace(/(\w+)=["']([^"']*)["']/g, (_: any, k: string, v: string) => attrs[k] = v);
            return `
            <div class="agent-card status-completed" style="margin: 10px 0; border: 1px solid var(--vscode-charts-green);">
                <div class="agent-card-header" style="background:var(--vscode-sideBarSectionHeader-background); padding:6px 12px; display:flex; align-items:center; gap:8px; font-size:11px;">
                    <span class="codicon codicon-check" style="color:var(--vscode-charts-green)"></span>
                    <strong>Task: ${attrs.description || 'Execution'}</strong>
                </div>
                <div class="agent-card-body" style="padding:10px; font-size:11px;">
                    <div>Tool used: <code>${attrs.action || 'unknown'}</code></div>
                </div>
            </div>`;
        });

        processedHtml = renderAgentRounds(processedHtml);

        layout.innerHTML = (window as any).DOMPurify.sanitize(reformulationCardHtml + processedHtml);
    } else {
        // Fallback to standard rich markdown renderer
        renderMessageContent(messageId, rawContent, isFinal);
    }
}

/**
 * Render <agent_round type="..." title="..." status="...">content</agent_round>
 * blocks as a single COLLAPSIBLE. Multiple simultaneous sub-agents are rendered
 * as TABS inside that collapsible (not side-by-side cards). Rounds emitted by the
 * same sub-agent (title contains "(label) — Round N") are grouped under one tab.
 * Tolerates both raw and HTML-escaped (&lt;agent_round) forms.
 */
let agentRoundsUid = 0;
function renderAgentRounds(html: string): string {
    const tagRe = /(?:&lt;|<)agent_round\b([^>]*?)(?:&gt;|>)([\s\S]*?)(?:&lt;\/|<\/)agent_round(?:&gt;|>)/gi;
    const blocks: { title: string; status: string; label: string; icon: string; content: string }[] = [];
    let m: RegExpExecArray | null;
    while ((m = tagRe.exec(html)) !== null) {
        const attrs: Record<string, string> = {};
        m[1].replace(/(\w+)=["']([^"']*)["']/g, (_: string, k: string, v: string) => { attrs[k] = v; return ''; });
        const title = (attrs.title || 'Sub-Agent').trim();
        const status = (attrs.status || 'done').toLowerCase();
        const icon = (attrs.icon || '').trim();
        // Group key: parenthesised label "(label)" if present, else title minus "— Round N".
        const labelMatch = title.match(/\(([^)]+)\)/);
        const label = (labelMatch ? labelMatch[1] : title.replace(/\s*[—?"-]\s*Round\s*\d+.*$/i, '')).trim() || title;
        const content = m[2]
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&amp;/g, '&');
        blocks.push({ title, status, label, icon, content });
    }
    if (blocks.length === 0) return html;

    // Group rounds by their owning sub-agent label, preserving first-seen order.
    const groups = new Map<string, typeof blocks>();
    for (const b of blocks) {
        if (!groups.has(b.label)) groups.set(b.label, []);
        groups.get(b.label)!.push(b);
    }

    const uid = `agr${++agentRoundsUid}`;
    const labels = Array.from(groups.keys());
    const isMulti = labels.length > 1;

    // Tab radio inputs + tab bar (agent icon shown as a real node glyph).
    let tabInputs = '';
    let tabBar = '';
    labels.forEach((label, i) => {
        const groupBlocks = groups.get(label)!;
        const isRunning = groupBlocks.some(b => b.status === 'running');
        const dot = isRunning ? '<span class="node-pulse running"></span>' : '<span class="node-pulse done"></span>';
        const agentIcon = groupBlocks[0].icon ? `<img class="agent-node-icon" src="${escapeHtml(groupBlocks[0].icon)}" alt="">` : `<span class="agent-node-icon codicon codicon-hubot"></span>`;
        tabInputs += `<input type="radio" class="agent-rounds-radio" name="${uid}" id="${uid}-${i}" ${i === 0 ? 'checked' : ''}>`;
        tabBar += `<label for="${uid}-${i}" class="agent-rounds-tab">${agentIcon}${dot}${escapeHtml(label)} <span class="agent-rounds-count">${groupBlocks.length}</span></label>`;
    });

    let panels = '';
    labels.forEach((label) => {
        const groupBlocks = groups.get(label)!;
        const roundsHtml = groupBlocks.map(b => {
            const isRunning = b.status === 'running';
            const badge = isRunning ? '<span class="node-pulse running"></span>' : '<span class="node-pulse done"></span>';
            return `<div class="agent-round-item">
                <div class="agent-round-title">${badge}${escapeHtml(b.title)}</div>
                <pre class="agent-round-pre">${escapeHtml(b.content.trim())}</pre>
            </div>`;
        }).join('');
        panels += `<div class="agent-rounds-panel">${roundsHtml}</div>`;
    });

    // The whole tabbed cluster is wrapped in ONE collapsible <details>, collapsed
    // by default so a burst of sub-agent output doesn't flood the transcript.
    const summaryLabel = isMulti
        ? `Sub-Agents (${labels.length})`
        : `Sub-Agent: ${escapeHtml(labels[0])}`;
    const tabbedHtml = `<details class="agent-runs-collapsible">
        <summary class="agent-runs-summary"><span class="codicon codicon-organization"></span> ${summaryLabel}</summary>
        <div class="agent-rounds-tabs">${tabInputs}<div class="agent-rounds-tabbar">${tabBar}</div><div class="agent-rounds-panels">${panels}</div></div>
    </details>`;

    // Replace the FIRST block with the tab UI and drop the remaining blocks so the
    // tabbed view stands in for all of them at their original position.
    let replacedFirst = false;
    return html.replace(tagRe, () => {
        if (!replacedFirst) { replacedFirst = true; return tabbedHtml; }
        return '';
    });
}

function escapeHtml(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
