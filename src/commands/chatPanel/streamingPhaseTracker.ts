
/**
 * Detects what the assistant is currently doing during a streaming response by
 * tracking which XML tag it is currently writing inside. Cheap: only the newly
 * arrived chunk is scanned, never the full accumulated buffer.
 */
export type StreamingPhase =
    | 'coding'
    | 'scouting'
    | 'executing'
    | 'thinking'
    | 'explaining';

const SCOUTING_TAGS = new Set<string>([
    'add_files_to_context',
    'unmute_files',
    'mute_files',
    'remove_files_from_context',
    'load_structure',
    'show_symbol',
    'manage_symbols',
    'grep',
    'peek_files',
    'get_tree',
    'query_architecture',
    'get_environment_details',
]);

const THINKING_TAGS = new Set<string>(['think', 'thinking', 'reasoning']);

const PHASE_LABELS: Record<StreamingPhase, string> = {
    coding: 'Coding...',
    scouting: 'Scouting...',
    executing: 'Preparing code execution...',
    thinking: 'Thinking...',
    explaining: 'Explaining...',
};

function classifyTag(tag: string): StreamingPhase {
    if (tag === 'file' || tag === 'delete_files' || tag === 'delete_code') return 'coding';
    if (tag === 'execute_code') return 'executing';
    if (THINKING_TAGS.has(tag)) return 'thinking';
    if (SCOUTING_TAGS.has(tag)) return 'scouting';
    return 'explaining';
}

export class StreamingPhaseTracker {
    private readonly openTags: string[] = [];
    private lastLabel: string | null = null;

    public reset(): void {
        this.openTags.length = 0;
        this.lastLabel = null;
    }

    /**
     * Feed a newly streamed chunk. Returns the human-readable status label to
     * display when it changed, or null when the phase is unchanged.
     */
    public feed(chunk: string): string | null {
        this.updateOpenTags(chunk);
        const currentTag = this.openTags[this.openTags.length - 1];
        const phase: StreamingPhase = currentTag ? classifyTag(currentTag) : 'explaining';
        const label = PHASE_LABELS[phase];
        if (label === this.lastLabel) {
            return null;
        }
        this.lastLabel = label;
        return label;
    }

    private updateOpenTags(chunk: string): void {
        // Scan tag delimiters within the chunk. We deliberately ignore a leading
        // '<' that may be the tail of a tag split across chunk boundaries.
        const pattern = /<(\/?)\s*([a-zA-Z_][\w-]*)/g;
        let match: RegExpExecArray | null;
        while ((match = pattern.exec(chunk)) !== null) {
            const isClosing = match[1] === '/';
            const tag = match[2].toLowerCase();
            if (isClosing) {
                const idx = this.openTags.lastIndexOf(tag);
                if (idx !== -1) {
                    this.openTags.length = idx;
                }
            } else {
                this.openTags.push(tag);
            }
        }
    }
}
