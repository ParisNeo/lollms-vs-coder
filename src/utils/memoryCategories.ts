
/**
 * Canonical memory category taxonomy.
 *
 * Categories drive (1) colored rendering in the memory UI, (2) hydration priority, and
 * (3) the instructions given to the LLM when it writes a memory. Keeping the list central
 * prevents drift between the prompt, the storage layer, and the UI colorizer.
 */

export interface MemoryCategoryDef {
    /** Machine slug stored in the engram's `category` field. */
    id: string;
    /** Human label shown in UI/tool output. */
    label: string;
    /** Emoji badge for compact rendering. */
    icon: string;
    /** CSS color used to render the category chip. */
    color: string;
    /** One-line guidance telling the LLM when to pick this category. */
    hint: string;
    /** Default importance (0-100) applied when the LLM omits one. */
    defaultImportance: number;
}

export const MEMORY_CATEGORIES: MemoryCategoryDef[] = [
    { id: 'standards',  label: 'Standards',  icon: '📐', color: '#3b82f6', defaultImportance: 95, hint: 'Durable project conventions, invariants and rules that must always be followed (naming, build commands, gotchas).' },
    { id: 'findings',   label: 'Findings',   icon: '🔎', color: '#8b5cf6', defaultImportance: 90, hint: 'Detailed, reusable technical findings from an investigation (root causes, call chains, how a subsystem works) that future tasks should recall instead of re-scouting.' },
    { id: 'architecture', label: 'Architecture', icon: '🏗️', color: '#0ea5e9', defaultImportance: 88, hint: 'How modules/files/components fit together, data flow, entry points, and responsibilities.' },
    { id: 'decisions',  label: 'Decisions',  icon: '⚖️', color: '#14b8a6', defaultImportance: 85, hint: 'Chosen approach or trade-off (why X over Y) that constrains future work.' },
    { id: 'patterns',   label: 'Patterns',   icon: '🧩', color: '#f59e0b', defaultImportance: 80, hint: 'Reusable implementation recipes or recurring code idioms in this project.' },
    { id: 'bugs',       label: 'Bugs',       icon: '🐞', color: '#ef4444', defaultImportance: 80, hint: 'Diagnosed bug root causes and their fixes — especially non-obvious traps.' },
    { id: 'dependencies', label: 'Dependencies', icon: '📦', color: '#a855f7', defaultImportance: 70, hint: 'External libraries, services, APIs, env vars, and version constraints.' },
    { id: 'glossary',   label: 'Glossary',   icon: '📖', color: '#64748b', defaultImportance: 60, hint: 'Project-specific domain terms and their definitions.' },
    { id: 'user',       label: 'User',       icon: '👤', color: '#22c55e', defaultImportance: 90, hint: 'Who the user is, their stated preferences, and long-lived goals.' },
    { id: 'general',    label: 'General',    icon: '📝', color: '#94a3b8', defaultImportance: 50, hint: 'Anything that does not fit a more specific category.' }
];

export const MEMORY_CATEGORY_IDS = MEMORY_CATEGORIES.map(c => c.id);

const BY_ID = new Map(MEMORY_CATEGORIES.map(c => [c.id, c]));

/** Returns the category definition for a slug, or undefined if unknown. */
export function getMemoryCategory(id: string | undefined | null): MemoryCategoryDef | undefined {
    if (!id) return undefined;
    return BY_ID.get(String(id).trim().toLowerCase());
}

/** Coerces an arbitrary LLM-provided category string into a known slug. */
export function normalizeMemoryCategory(raw: string | undefined | null): string {
    const cleaned = String(raw || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
    if (cleaned && BY_ID.has(cleaned)) return cleaned;
    // Fuzzy aliases LLMs commonly produce
    const alias: Record<string, string> = {
        architecture_notes: 'architecture', arch: 'architecture', design: 'architecture', structure: 'architecture',
        finding: 'findings', investigation: 'findings', research: 'findings',
        convention: 'standards', convention_standard: 'standards', rule: 'standards', rules: 'standards', standard: 'standards', guideline: 'standards',
        decision: 'decisions', tradeoff: 'decisions',
        pattern: 'patterns', recipe: 'patterns',
        bug: 'bugs', bugfix: 'bugs', issue: 'bugs', fix: 'bugs',
        dependency: 'dependencies', deps: 'dependencies', package: 'dependencies',
        term: 'glossary', definition: 'glossary', domain: 'glossary',
        profile: 'user', preference: 'user', preferences: 'user'
    };
    return alias[cleaned] || 'general';
}

/** Markdown bullet list of categories for prompt injection. */
export function renderCategoryMenuForPrompt(): string {
    return MEMORY_CATEGORIES
        .map(c => `- \`${c.id}\` (${c.icon} ${c.label}): ${c.hint}`)
        .join('\n');
}

/** Colored inline chip (emoji + label) for rendering a memory category. */
export function renderCategoryChip(id: string | undefined | null): string {
    const def = getMemoryCategory(id) || BY_ID.get('general')!;
    return `<span class="mem-cat" style="color:${def.color}; border:1px solid ${def.color}44; background:${def.color}18; border-radius:9px; padding:1px 7px; font-size:10.5px; font-weight:600;">${def.icon} ${def.label}</span>`;
}
