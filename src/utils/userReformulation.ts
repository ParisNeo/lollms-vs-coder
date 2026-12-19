
/**
 * Helpers for the `<user_message_reformulation>` anchor tag.
 *
 * The LLM is instructed to emit a short, faithful reformulation of the user's intent inside
 * this tag at the start of its answer. The tag is:
 *  - STRIPPED from the visible assistant content (so the chat renders cleanly),
 *  - PRESERVED verbatim across every history-compression / shrink / hard-cap path so the
 *    model never loses the original intent even when older turns are summarized away.
 */

export const USER_REFORMULATION_TAG = 'user_message_reformulation';

const REFORMULATION_RE = /<user_message_reformulation[^>]*>([\s\S]*?)<\/user_message_reformulation>/i;
const REFORMULATION_RE_GLOBAL = /<user_message_reformulation[^>]*>([\s\S]*?)<\/user_message_reformulation>/gi;

/** Returns the LAST reformulation body found in the text, or '' if none. */
export function extractUserReformulation(text: string | undefined | null): string {
    if (!text) return '';
    const matches = [...String(text).matchAll(REFORMULATION_RE_GLOBAL)];
    if (matches.length === 0) return '';
    return (matches[matches.length - 1][1] || '').trim();
}

/** True if the text already contains a reformulation tag. */
export function hasUserReformulation(text: string | undefined | null): boolean {
    return !!text && REFORMULATION_RE.test(String(text));
}

/**
 * Removes all `<user_message_reformulation>...</user_message_reformulation>` blocks from the
 * text (used for the VISIBLE chat stream). Collapses leftover blank lines.
 */
export function stripUserReformulation(text: string | undefined | null): string {
    if (!text) return '';
    return String(text)
        .replace(REFORMULATION_RE_GLOBAL, '')
        .replace(/\n{3,}/g, '\n\n')
        .trimStart();
}

/**
 * Extracts the most recent reformulation from an ordered message list.
 * Returns '' when none of the messages carries the tag.
 */
export function extractLatestReformulationFromMessages(
    messages: Array<{ content: any }> | undefined | null
): string {
    if (!Array.isArray(messages)) return '';
    let latest = '';
    for (const m of messages) {
        const raw = m?.content;
        let text = '';
        if (typeof raw === 'string') {
            text = raw;
        } else if (Array.isArray(raw)) {
            text = raw
                .map((p: any) => (typeof p === 'string' ? p : (p && typeof p.text === 'string' ? p.text : '')))
                .filter(Boolean)
                .join('\n');
        }
        const r = extractUserReformulation(text);
        if (r) latest = r;
    }
    return latest;
}

/** Wraps a reformulation body in the canonical tag (helper for prompt examples / tests). */
export function wrapUserReformulation(body: string): string {
    return `<${USER_REFORMULATION_TAG}>\n${body.trim()}\n</${USER_REFORMULATION_TAG}>`;
}
