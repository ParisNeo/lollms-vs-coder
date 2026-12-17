
import { TagPlugin, PluginContext } from '../pluginSystem.js';

function escapeHtml(text: string): string {
    return String(text || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

function parseRequestedRounds(attrStr: string, fallback: string): number {
    const roundsMatch = attrStr.match(/\brounds?\s*=\s*["']?(\d+)["']?/i);
    const valueMatch = attrStr.match(/\bvalue\s*=\s*["']?(\d+)["']?/i);
    const raw = attrStr.trim().match(/^\d+$/);
    const eqMatch = attrStr.match(/=\s*["']?(\d+)["']?/);
    const parsed = roundsMatch ? parseInt(roundsMatch[1], 10)
        : valueMatch ? parseInt(valueMatch[1], 10)
        : eqMatch ? parseInt(eqMatch[1], 10)
        : raw ? parseInt(attrStr.trim(), 10)
        : parseInt(fallback, 10);
    if (Number.isNaN(parsed) || parsed < 1) return 0;
    return parsed;
}

export const requestMoreRoundsPlugin: TagPlugin = {
    id: 'request_more_rounds',
    tagPattern: /<request_more_rounds\b([^>]*?)\/?>(?:\s*<\/request_more_rounds>)?/gi,
    render: (match: RegExpExecArray, _context: PluginContext): string | null => {
        const attrStr = (match && match[1]) ? match[1] : '';
        const requested = parseRequestedRounds(attrStr, '');

        const badge = requested > 0 ? `Requested +${requested} round(s)` : 'Requesting Additional Rounds';
        const detail = requested > 0
            ? `The agent asked to extend its automatic round budget by ${Math.min(requested, 99)} additional round(s).`
            : 'The agent asked to extend its automatic round budget to finish the task.';

        return `
    <div class="request-more-rounds-card" style="display:flex; align-items:center; gap:10px; margin:10px 0; padding:10px 14px; border-radius:8px; background:var(--vscode-editor-inactiveSelectionBackground); border-left:3px solid var(--vscode-charts-orange, #f59e0b); font-size:12px;">
        <span style="display:inline-flex; align-items:center; justify-content:center; width:26px; height:26px; border-radius:50%; background:rgba(245,158,11,0.15); color:var(--vscode-charts-orange, #f59e0b); flex-shrink:0;">
            <i class="codicon codicon-sync"></i>
        </span>
        <div style="display:flex; flex-direction:column; gap:2px; min-width:0;">
            <span style="font-weight:600; display:flex; align-items:center; gap:6px;">
                <span>Auto-Mode Round Extension</span>
                <span style="font-weight:500; font-size:11px; padding:1px 7px; border-radius:10px; background:rgba(245,158,11,0.18); color:var(--vscode-charts-orange, #f59e0b);">${escapeHtml(badge)}</span>
            </span>
            <span style="opacity:0.8; line-height:1.4;">${escapeHtml(detail)}</span>
        </div>
    </div>`;
    }
};
