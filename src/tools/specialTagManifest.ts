
import type { DiscussionCapabilities } from '../utils';

/**
 * Single source of truth for capabilities that are historically XML-TAG handlers
 * (executed inside the ChatPanel auto-mode round loop) but should ALSO be offered to
 * the model as NATIVE tools so it never has to guess the text-tag syntax.
 *
 * Each entry describes:
 *  - the native function `name` + schema the model sees,
 *  - the canonical `tag` the ChatPanel dispatch chain already understands,
 *  - how to translate native `arguments` back into that tag's body/attrs,
 *  - an `active` predicate so we NEVER advertise something that is not equipped.
 *
 * Both the native-tools builder and the tool-call coercion pass consume this list,
 * eliminating the class of "Tool 'X' is not equipped" errors.
 */

export type SpecialTagField = 'paths' | 'text' | 'subtask';

export interface SpecialTagParam {
    name: string;
    type: 'string' | 'array' | 'boolean' | 'number';
    description: string;
    required: boolean;
}

export interface SpecialTagEntry {
    /** Native function name the model may call (also the legacy `lollms_tool` name). */
    name: string;
    /** Canonical XML tag the ChatPanel dispatch chain executes. */
    tag: string;
    /** Human description exposed to the model. */
    description: string;
    /** Native function parameters. */
    parameters: SpecialTagParam[];
    /** Which argument carries the primary body/paths payload. */
    bodyField: SpecialTagField;
    /** Optional map of {tagAttr: argumentName} to rebuild tag attributes. */
    attrMap?: Record<string, string>;
    /** Predicate: return false to hide this tool in the current discussion. */
    active?: (caps?: DiscussionCapabilities) => boolean;
    /** When true, the canonical dispatch is only valid outside Sparse Mode. */
    contextMutating?: boolean;
}

const noop = () => true;

export const SPECIAL_TAG_ENTRIES: SpecialTagEntry[] = [
    {
        name: 'note',
        tag: 'note',
        description: 'Append a durable note to the scratchpad so a finding survives context pruning. Use after reading a file or making a decision.',
        parameters: [{ name: 'text', type: 'string', description: 'The concise factual note to persist.', required: true }],
        bodyField: 'text',
        active: noop
    },
    {
        name: 'preserve',
        tag: 'preserve',
        description: 'Preserve a block of verbatim content (code, config, exact text) across every future round and history compaction.',
        parameters: [
            { name: 'text', type: 'string', description: 'The verbatim content to preserve.', required: true },
            { name: 'title', type: 'string', description: 'Short title for this preserved block.', required: false },
            { name: 'source', type: 'string', description: 'Optional source path/reference.', required: false }
        ],
        bodyField: 'text',
        attrMap: { title: 'title', source: 'source' },
        active: noop
    },
    {
        name: 'load_structure',
        tag: 'load_structure',
        description: 'Load a file\'s structure/signatures only (classes, methods, types) without the full body — saves tokens.',
        parameters: [{ name: 'paths', type: 'array', description: 'File paths to load structure for.', required: true }],
        bodyField: 'paths',
        contextMutating: true,
        active: (caps) => caps?.enableSymbolMode !== false
    },
    {
        name: 'mute_files',
        tag: 'mute_files',
        description: 'Mute/evict files from the active context once you are done with them, to free budget.',
        parameters: [{ name: 'paths', type: 'array', description: 'File paths to mute.', required: true }],
        bodyField: 'paths',
        contextMutating: true,
        active: (caps) => caps?.sparseMode !== true
    },
    {
        name: 'unmute_files',
        tag: 'unmute_files',
        description: 'Unmute files previously muted so their full content is available again.',
        parameters: [{ name: 'paths', type: 'array', description: 'File paths to unmute.', required: true }],
        bodyField: 'paths',
        contextMutating: true,
        active: (caps) => caps?.sparseMode !== true
    },
    {
        name: 'remove_files_from_context',
        tag: 'remove_files_from_context',
        description: 'Remove files from the discussion context entirely (stronger than mute).',
        parameters: [{ name: 'paths', type: 'array', description: 'File paths to remove.', required: true }],
        bodyField: 'paths',
        contextMutating: true,
        active: (caps) => caps?.sparseMode !== true
    },
    {
        name: 'peek_files',
        tag: 'peek_files',
        description: 'Inspect a slice of a file (live) without loading the whole file — supports line offset/limit or regex.',
        parameters: [
            { name: 'paths', type: 'array', description: 'File paths to peek.', required: true },
            { name: 'lines', type: 'number', description: 'Number of lines to read.', required: false },
            { name: 'offset', type: 'number', description: 'Line offset to start from.', required: false },
            { name: 'regex', type: 'string', description: 'Only return lines matching this regex.', required: false }
        ],
        bodyField: 'paths',
        attrMap: { lines: 'lines', offset: 'offset', regex: 'regex' },
        contextMutating: true
    },
    {
        name: 'list_personas',
        tag: 'list_personas',
        description: 'List all available specialist personas you can delegate work to.',
        parameters: [],
        bodyField: 'text',
        active: (caps) => caps?.multiAgentMode === true
    },
    {
        name: 'spawn_subagent',
        tag: 'spawn_subagent',
        description: 'Delegate a wide-context subtask to an isolated sub-agent that runs its own loop and returns a report.',
        parameters: [
            { name: 'task', type: 'string', description: 'Clear subtask with target files and expected deliverable.', required: true },
            { name: 'persona', type: 'string', description: 'Persona id to run the sub-agent as (optional).', required: false },
            { name: 'role', type: 'string', description: "'scout' or 'writer'.", required: false },
            { name: 'name', type: 'string', description: 'Display name for the sub-agent.', required: false },
            { name: 'max_rounds', type: 'number', description: 'Maximum rounds the sub-agent may run.', required: false },
            { name: 'system_prompt', type: 'string', description: 'Inline system prompt when no persona fits.', required: false }
        ],
        bodyField: 'subtask',
        attrMap: { role: 'role', persona: 'persona', name: 'name', max_rounds: 'max_rounds', system_prompt: 'system_prompt' },
        active: (caps) => caps?.multiAgentMode === true
    }
];

/** Return the entries that are active for the given capabilities (never advertise unequipped tags). */
export function getActiveSpecialTags(caps?: DiscussionCapabilities): SpecialTagEntry[] {
    return SPECIAL_TAG_ENTRIES.filter((entry) => {
        if (entry.contextMutating && caps?.sparseMode === true) return false;
        return !entry.active || entry.active(caps);
    });
}

function schemaType(p: SpecialTagParam): string {
    return p.type === 'array' ? 'array' : p.type;
}

/** Build an OpenAI-style function schema from a manifest entry. */
export function toNativeFunctionSchema(entry: SpecialTagEntry): any {
    const props: Record<string, any> = {};
    const required: string[] = [];
    for (const p of entry.parameters) {
        props[p.name] = { type: schemaType(p), description: p.description };
        if (p.type === 'array') props[p.name].items = { type: 'string' };
        if (p.required) required.push(p.name);
    }
    return {
        type: 'function' as const,
        function: {
            name: entry.name,
            description: entry.description,
            parameters: { type: 'object', properties: props, required }
        }
    };
}

function toStringList(value: any): string {
    if (Array.isArray(value)) return value.map((v) => String(v || '').trim()).filter(Boolean).join('\n');
    if (typeof value === 'string') return value.trim();
    return '';
}

function extractBody(entry: SpecialTagEntry, args: any): string {
    if (!args || typeof args !== 'object') {
        return typeof args === 'string' ? args.trim() : '';
    }
    if (entry.bodyField === 'paths') {
        return toStringList(args.paths ?? args.files ?? args.path ?? args.targets ?? args.target);
    }
    if (entry.bodyField === 'subtask') {
        return String(args.task ?? args.subtask ?? args.prompt ?? args.text ?? '').trim();
    }
    // text
    for (const k of ['text', 'content', 'note', 'body', 'value', 'message']) {
        if (typeof args[k] === 'string' && args[k].trim()) return args[k].trim();
    }
    return '';
}

function buildAttrString(entry: SpecialTagEntry, args: any): string {
    if (!entry.attrMap || !args || typeof args !== 'object') return '';
    const parts: string[] = [];
    for (const [attr, argName] of Object.entries(entry.attrMap)) {
        const raw = args[argName];
        if (raw === undefined || raw === null || raw === '') continue;
        const val = String(raw).replace(/"/g, '&quot;');
        parts.push(`${attr}="${val}"`);
    }
    return parts.join(' ');
}

export interface CoercedTag {
    tag: string;
    params: string;
    attrStr: string;
}

/**
 * Attempt to translate a native/tool-call `name` + `arguments` into a canonical tag
 * dispatch. Returns null when the name is not a special tag (caller keeps default routing).
 */
export function coerceSpecialTagCall(name: string, args: any, caps?: DiscussionCapabilities): CoercedTag | null {
    const entry = getActiveSpecialTags(caps).find((e) => e.name === name);
    if (!entry) return null;
    if (entry.parameters.length === 0) {
        return { tag: entry.tag, params: '', attrStr: '' };
    }
    const body = extractBody(entry, args);
    if (!body) return null;
    return { tag: entry.tag, params: body, attrStr: buildAttrString(entry, args) };
}
