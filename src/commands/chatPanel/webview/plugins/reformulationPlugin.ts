
import { TagPlugin, PluginContext } from '../pluginSystem.js';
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

function renderReformulationCard(rawBody: string, isClosed: boolean, context: PluginContext, idx: number): string {
    const trimmedBody = (rawBody || '').trim();
    const isStreaming = !isClosed && !context.isFinal;
    const blockId = `reformulation-${context.messageId}-${idx}`;
    const encodedRaw = encodeURIComponent(trimmedBody);

    let renderedBody = '';
    try {
        renderedBody = sanitizer.sanitize(marked.parse(trimmedBody || '*Reformulating request...*') as string) as string;
    } catch {
        renderedBody = `<pre style="white-space: pre-wrap;">${escapeHtml(trimmedBody)}</pre>`;
    }

    return `
    <div class="reformulation-card" id="${blockId}" data-raw-reformulation="${encodedRaw}">
        <details class="reformulation-details" open>
            <summary class="reformulation-header">
                <span class="reformulation-title-group">
                    <span class="reformulation-icon"><i class="codicon codicon-note"></i></span>
                    <span class="reformulation-kicker">REQUEST UNDERSTANDING</span>
                </span>
                <span class="reformulation-badges">
                    ${isStreaming ? '<span class="reformulation-streaming"><span class="spinner" style="width:10px; height:10px; border-width:1.5px;"></span> Streaming...</span>' : ''}
                </span>
            </summary>
            <div class="reformulation-body markdown-body">
                ${renderedBody}
            </div>
            <div class="reformulation-footer">
                <button type="button" class="code-action-btn secondary-btn copy-reformulation-btn" data-raw-reformulation="${encodedRaw}" title="Copy reformulation to clipboard">
                    <i class="codicon codicon-copy"></i> Copy
                </button>
            </div>
        </details>
    </div>`;
}


/**
 * Extracts every <user_message_reformulation> block from `text` and returns the
 * concatenated styled-card HTML plus the text with those blocks removed. Used by
 * renderers (e.g. agentic-task branch) that bypass the plugin pipeline.
 */
export function renderReformulationCards(text: string, messageId: string, isFinal: boolean): { html: string; stripped: string } {
    if (!text || typeof text !== 'string') return { html: '', stripped: text || '' };
    const blocks = reformulationPlugin.extractBlocks!(text, { messageId, isFinal, capabilities: {}, vscode: null });
    let html = '';
    blocks.forEach(b => { html += b.html; });
    // Strip all reformulation tag forms (raw and HTML-escaped) from the text.
    const stripped = text
        .replace(/<user_message_reformulation[^>]*>[\s\S]*?<\/user_message_reformulation>/gi, '')
        .replace(/&lt;user_message_reformulation\b[^&]*?&gt;[\s\S]*?&lt;\/user_message_reformulation&gt;/gi, '')
        .replace(/<user_message_reformulation[^>]*>[\s\S]*$/i, '')
        .replace(/&lt;user_message_reformulation\b[^&]*?&gt;[\s\S]*$/i, '')
        .replace(/<user_message_reformulation[^>]*>/gi, '')
        .replace(/<\/user_message_reformulation>/gi, '')
        .replace(/&lt;user_message_reformulation\b[^&]*?&gt;/gi, '')
        .replace(/&lt;\/user_message_reformulation&gt;/gi, '')
        .trimStart();
    return { html, stripped };
}

export const reformulationPlugin: TagPlugin = {

    id: 'user_message_reformulation',
    tagPattern: /(?:^[ \t]*|(?<=>)[ \t]*)<user_message_reformulation\b([^>]*?)>([\s\S]*?)(?:<\/user_message_reformulation>|$)/gim,
    extractBlocks: (text: string, context: PluginContext) => {
        const blocks: { match: any; start: number; end: number; html: string }[] = [];
        if (!text || typeof text !== 'string') return blocks;

        // Protect fenced code blocks and inline backticks so documentation examples are not rendered as cards
        const protectedRanges: { start: number; end: number }[] = [];
        const fenceRegex = /```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\r\n]+`/g;
        let fMatch: RegExpExecArray | null;
        while ((fMatch = fenceRegex.exec(text)) !== null) {
            protectedRanges.push({ start: fMatch.index, end: fMatch.index + fMatch[0].length });
        }

        const isProtected = (index: number) => protectedRanges.some(r => index >= r.start && index < r.end);

        // Match both the raw `<user_message_reformulation>` and HTML-escaped opening forms.
        const openRegex = /(?:^[ \t]*|(?<=>)[ \t]*)(?:<user_message_reformulation\b([^>]*)>|&lt;user_message_reformulation\b([^&]*?)&gt;)/gim;
        // Closing tag may also be emitted HTML-escaped (`&lt;/user_message_reformulation&gt;`).
        const closeTags = ['</user_message_reformulation>', '&lt;/user_message_reformulation&gt;'];
        let match: RegExpExecArray | null;
        let cardIdx = 0;

        while ((match = openRegex.exec(text)) !== null) {
            if (isProtected(match.index)) continue;

            const start = match.index;
            const contentStart = start + match[0].length;
            const lower = text.toLowerCase();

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

            const html = renderReformulationCard(inner, isClosed, context, cardIdx++);
            blocks.push({ match, start, end, html });

            if (!isClosed) break;
            openRegex.lastIndex = end;
        }

        return blocks;
    },
    render: (match, context) => {
        const inner = match[2] || '';
        const isClosed = String(match[0] || '').toLowerCase().includes('</user_message_reformulation>');
        return renderReformulationCard(inner, isClosed, context, context.blockIndex ?? 0);
    },
    initialize: (container: HTMLElement, context: PluginContext) => {
        container.querySelectorAll('.copy-reformulation-btn').forEach(btn => {
            if (btn.hasAttribute('data-bound')) return;
            btn.setAttribute('data-bound', 'true');
            btn.addEventListener('click', (e: Event) => {
                e.preventDefault();
                e.stopPropagation();
                const btnEl = btn as HTMLButtonElement;
                const raw = decodeURIComponent(btnEl.dataset.rawReformulation || '');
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

export default reformulationPlugin;
