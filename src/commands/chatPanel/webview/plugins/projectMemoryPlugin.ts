
import { TagPlugin } from '../pluginSystem';

export const projectMemoryPlugin: TagPlugin = {
    id: 'project_memory',
    tagPattern: /^[ \t]*<project_memory\s+([^>]*?)>([\s\S]*?)<\/project_memory>/gim,
    render: (match, context) => {
        const attrStr = match[1];
        const content = match[2].trim();
        const attrs: any = {};
        attrStr.replace(/(\w+)=["']([^"']*)["']/g, (_: any, k: string, v: string) => (attrs[k] = v, ''));

        const action = attrs.action || 'add';
        const id = attrs.id;
        const title = attrs.title || id;

        if (action === 'delete') {
            return `
            <div class="project-memory-block memory-deleted" data-mem-id="${id}">
                <div class="memory-summary" style="padding: 10px;">
                    <span class="codicon codicon-trash" style="color:var(--vscode-charts-red)"></span>
                    <span class="memory-summary-text">FORGOTTEN: ${id}</span>
                </div>
            </div>`;
        }

        // Escape all HTML/XML special characters to prevent the browser from evaluating them as DOM elements
        const escapeHtml = (value: string): string =>
            (value || "").replace(/[<>&'"]/g, (c: string) => {
                switch (c) {
                    case '<': return '&lt;';
                    case '>': return '&gt;';
                    case '&': return '&amp;';
                    case '\'': return '&apos;';
                    case '"': return '&quot;';
                }
                return c;
            });

        const escapedTitle = escapeHtml(title);
        const escapedContent = escapeHtml(content);

        // Auto-apply is ON unless the discussion capability explicitly disables it.
        const autoApply = context?.capabilities?.autoApplyMemories !== false;

        const badgeStyle = "display:inline-flex; align-items:center; gap:4px; margin-left:auto; padding:2px 8px; border-radius:10px; font-size:11px; font-weight:600; white-space:nowrap;";
        const statusBadge = autoApply
            ? `<span class="mem-status-badge mem-status-auto" style="${badgeStyle} background:rgba(76,175,80,0.18); color:var(--vscode-charts-green,#4caf50); border:1px solid var(--vscode-charts-green,#4caf50);" title="Auto-Apply Memories is ON — this engram is written to the Neural Vault automatically">
                   <i class="codicon codicon-pass-filled"></i> Auto-Applied
               </span>`
            : `<span class="mem-status-badge mem-status-pending" style="${badgeStyle} background:rgba(255,193,7,0.18); color:var(--vscode-charts-yellow,#ffc107); border:1px solid var(--vscode-charts-yellow,#ffc107);" title="Auto-Apply Memories is OFF — click Sync to Vault to persist this engram">
                   <i class="codicon codicon-clock"></i> Pending Manual Sync
               </span>`;

        const actionButton = autoApply
            ? `<button class="icon-btn sync-memory-btn" 
                       data-action="${action}" 
                       data-id="${id}" 
                       data-title="${encodeURIComponent(title)}" 
                       data-content="${encodeURIComponent(content)}"
                       title="Re-apply this engram to the Neural Vault">
                   <i class="codicon codicon-sync"></i> Re-apply
               </button>`
            : `<button class="icon-btn sync-memory-btn" 
                       data-action="${action}" 
                       data-id="${id}" 
                       data-title="${encodeURIComponent(title)}" 
                       data-content="${encodeURIComponent(content)}"
                       title="Persist this engram to the Neural Vault">
                   <i class="codicon codicon-sync"></i> Sync to Vault
               </button>`;

        return `
        <div class="learning-card" data-mem-id="${id}" data-auto-applied="${autoApply}">
            <div class="learning-card-header">
                <span class="codicon codicon-chip"></span>
                <span>Genie Memory: ${action === 'update' ? 'Reinforced' : 'Learned'}</span>
                ${statusBadge}
            </div>
            <div class="learning-body">
                <div class="learning-title">${escapedTitle}</div>
                <div class="learning-content">${escapedContent}</div>
                <div class="learning-meta">
                    ${actionButton}
                </div>
            </div>
        </div>`;
    },
    initialize: (container, context) => {
        container.querySelectorAll('.sync-memory-btn').forEach(btn => {
            (btn as HTMLElement).onclick = () => {
                const d = (btn as HTMLElement).dataset;
                context.vscode.postMessage({
                    command: 'applyMemoryTag',
                    params: { action: d.action, id: d.id, title: decodeURIComponent(d.title!), content: decodeURIComponent(d.content!) }
                });
            };
        });
    }
};
