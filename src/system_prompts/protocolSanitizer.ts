
/**
 * Final-context protocol sanitizer.
 *
 * Applied at the LAST step of system-prompt assembly (just before the context
 * is handed to the LLM) so that NO deactivated protocol/tool can leak into the
 * prompt — regardless of which upstream builder (DIRECT coder, STANDARD coder,
 * SPARSE mode, SPARQL scaffolding, etc.) inadvertently advertised it.
 *
 * Pure module with zero imports so it can be bundled and unit-tested standalone.
 */

export interface ProtocolGateCapabilities {
    sparseMode?: boolean;
    peekEnabled?: boolean;
    enableSymbolMode?: boolean;
    grepEnabled?: boolean;
    [key: string]: any;
}

/** Tools that must NEVER appear in SPARSE (append-only KV cache) mode. */
const SPARSE_FORBIDDEN: ReadonlyArray<string> = [
    'mute_files',
    'unmute_files',
    'add_files_to_context',
    'remove_files_from_context',
    'peek_files',
    'peek_at_context',
    'show_symbol',
    'manage_symbols',
    'load_structure',
    'read_definitions',
    'grep_search',
    '<grep>',
    '<grep '
];

/**
 * Removes any line that advertises a deactivated tool/protocol.
 * Line-granular: a line mentioning a forbidden token is dropped entirely,
 * which is safe because each scouting tool is advertised on its own bullet
 * or a dedicated capability list line.
 */
export function sanitizeDisabledProtocolMentions(
    text: string,
    capabilities: ProtocolGateCapabilities | undefined,
    sparseMode = false
): string {
    if (!text) {
        return text;
    }
    const caps = capabilities || {};
    const forbidden = new Set<string>();

    if (sparseMode || caps.sparseMode === true) {
        SPARSE_FORBIDDEN.forEach((token) => forbidden.add(token));
    }
    if (caps.peekEnabled === false) {
        forbidden.add('peek_files');
        forbidden.add('peek_at_context');
    }
    if (caps.enableSymbolMode === false) {
        forbidden.add('show_symbol');
        forbidden.add('manage_symbols');
        forbidden.add('load_structure');
        forbidden.add('read_definitions');
    }
    if (caps.grepEnabled === false) {
        forbidden.add('grep_search');
        forbidden.add('<grep>');
        forbidden.add('<grep ');
    }

    if (forbidden.size === 0) {
        return text;
    }

    const tokens = Array.from(forbidden).map((t) => t.toLowerCase());
    const keptLines = text.split('\n').filter((line) => {
        const lower = line.toLowerCase();
        return !tokens.some((token) => lower.includes(token));
    });

    return keptLines.join('\n');
}
