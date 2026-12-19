import { TagPlugin, PluginContext } from '../pluginSystem.js';
import { dom } from '../dom.js';
import DOMPurify from 'dompurify';
import { marked } from 'marked';

const sanitizer = typeof DOMPurify === 'function' ? (DOMPurify as any)(window) : DOMPurify;

function escapeHtml(text: string): string {
    return String(text || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

function renderFindingsCard(rawBody: string, isClosed: boolean, context: PluginContext, idx: number): string {
    const trimmedBody = (rawBody || '').trim();
    const isStreaming = !isClosed && !context.isFinal;
    const blockId = `findings-${context.messageId}-${idx}`;
    const encodedRaw = encodeURIComponent(trimmedBody);

    let renderedBody = '';
    try {
        renderedBody = sanitizer.sanitize(marked.parse(trimmedBody || '*Collecting findings...*') as string) as string;
    } catch {
        renderedBody = `<pre style="white-space: pre-wrap;">${escapeHtml(trimmedBody)}</pre>`;
    }

    return `
    <div class="findings-card" id="${blockId}" data-raw-findings="${encodedRaw}">
        <details class="findings-details" open>
            <summary class="findings-header">
                <span class="findings-title-group">
                    <span class="findings-icon"><i class="codicon codicon-archive"></i></span>
                    <span class="findings-kicker">FINDINGS</span>
                </span>
                <span class="findings-badges">
                    ${isStreaming ? '<span class="findings-streaming"><span class="spinner" style="width:10px; height:10px; border-width:1.5px;"></span> Streaming...</span>' : ''}
                </span>
            </summary>
            <div class="findings-body markdown-body">
                ${renderedBody}
            </div>
            <div class="findings-footer">
                <button type="button" class="code-action-btn secondary-btn copy-findings-btn" data-raw-findings="${encodedRaw}" title="Copy findings to clipboard">
                    <i class="codicon codicon-copy"></i> Copy Findings
                </button>
            </div>
        </details>
    </div>`;
}

export const findingsPlugin: TagPlugin = {
    id: 'findings',
    tagPattern: /(?:^[ \t]*|(?<=>)[ \t]*)<findings\b([^>]*?)>([\s\S]*?)(?:<\/findings>|$)/gim,
    extractBlocks: (text: string, context: PluginContext) => {
        const blocks: { match: any; start: number; end: number; html: string }[] = [];
        if (!text || typeof text !== 'string') return blocks;

        // Protect fenced code blocks and inline backticks so documentation examples are not rendered as cards
        const protectedRanges: { start: number; end: number }[] = [];
        const fenceRegex = /\`\`\`[\s\S]*?(?:\`\`\`|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\r\n]+`/g;
        let fMatch: RegExpExecArray | null;
        while ((fMatch = fenceRegex.exec(text)) !== null) {
            protectedRanges.push({ start: fMatch.index, end: fMatch.index + fMatch[0].length });
        }

        const isProtected = (idx: number) => protectedRanges.some(r => idx >= r.start && idx < r.end);

        // Match both the raw `<findings>` and the HTML-escaped `&lt;findings&gt;` opening forms.
        const openRegex = /(?:^[ \t]*|(?<=>)[ \t]*)(?:<findings\b([^>]*)>|&lt;findings\b([^&]*?)&gt;)/gim;
        // Closing tag may also be emitted HTML-escaped (`&lt;/findings&gt;`).
        const closeTags = ['</findings>', '&lt;/findings&gt;'];
        let match: RegExpExecArray | null;
        let cardIdx = 0;

        while ((match = openRegex.exec(text)) !== null) {
            if (isProtected(match.index)) continue;

            const start = match.index;
            const contentStart = start + match[0].length;
            const lower = text.toLowerCase();

            // Find the nearest closing tag (raw or escaped) after the opening tag.
            let closeIdx = -1;
            let closeLen = 0;
            for (const ct of closeTags) {
                const idx = lower.indexOf(ct, contentStart);
                if (idx !== -1 && (closeIdx === -1 || idx < closeIdx)) {
                    closeIdx = idx;
                    closeLen = ct.length;
                }
            }

            const isClosed = closeIdx !== -1;
            const end = isClosed ? closeIdx + closeLen : text.length;
            const inner = isClosed ? text.substring(contentStart, closeIdx) : text.substring(contentStart);

            const html = renderFindingsCard(inner, isClosed, context, cardIdx++);
            blocks.push({ match, start, end, html });

            if (!isClosed) break;
            openRegex.lastIndex = end;
        }

        return blocks;
    },
    render: (match, context) => {
        const inner = match[2] || '';
        const whole = String(match[0] || '').toLowerCase();
        const isClosed = whole.includes('</findings>') || whole.includes('&lt;/findings&gt;');
        return renderFindingsCard(inner, isClosed, context, context.blockIndex ?? 0);
    },
    initialize: (container: HTMLElement, context: PluginContext) => {
        container.querySelectorAll('.copy-findings-btn').forEach(btn => {
            if (btn.hasAttribute('data-bound')) return;
            btn.setAttribute('data-bound', 'true');
            btn.addEventListener('click', (e: Event) => {
                e.preventDefault();
                e.stopPropagation();
                const btnEl = btn as HTMLButtonElement;
                const raw = decodeURIComponent(btnEl.dataset.rawFindings || '');
                if (!raw) return;

                context.vscode.postMessage({ command: 'copyToClipboard', text: raw });
                const origHtml = btnEl.innerHTML;
                btnEl.classList.add('success');
                btnEl.innerHTML = '<i class="codicon codicon-check"></i> Copied!';
                setTimeout(() => {
                    btnEl.classList.remove('success');
                    btnEl.innerHTML = origHtml;
                }, 1800);
            });
        });
    }
};

export default findingsPlugin;