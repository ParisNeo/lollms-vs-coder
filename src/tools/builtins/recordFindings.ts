
import { ToolDefinition, ToolExecutionEnv } from '../tool';

/**
 * Slugifies a title/handle into a safe, stable, non-episodic engram handle.
 * Must NEVER start with episodic prefixes (task_/session_/turn_/...) so
 * ProjectMemoryManager.updateMemory does not reject it as an event report.
 */
function toHandle(raw: string): string {
    const slug = String(raw || '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 48);
    return slug || 'untitled';
}

/**
 * Normalizes a caller-supplied tag list into clean lowercase tokens,
 * accepting inputs like "#auth", "auth", "Auth Flow".
 */
function normalizeTags(tags?: string[] | string): string[] {
    const list = Array.isArray(tags)
        ? tags
        : String(tags || '').split(/[,\s]+/);
    const seen = new Set<string>();
    for (const t of list) {
        const clean = String(t).replace(/^#+/, '').toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
        if (clean) seen.add(clean);
    }
    return Array.from(seen);
}

export const recordFindingsTool: ToolDefinition = {
    name: "record_findings",
    description: "Persist a detailed, reusable summary of what you discovered during a task (architecture map, root cause, how a subsystem works, key file/function call chains). It is stored as a searchable memory with a stable HANDLE and #tags, so a FUTURE task can recall it with 'recall_findings' instead of re-scouting from scratch. Use when you spent real effort investigating something non-obvious.",
    isAgentic: true,
    isDefault: true,
    parameters: [
        { name: "title", type: "string", description: "Short, human-readable title of the finding (e.g. 'Auth token refresh flow').", required: true },
        { name: "findings", type: "string", description: "The DETAILED technical summary: what you learned, key files/functions, invariants, gotchas, and conclusions. Write it so a future you can act WITHOUT re-reading the code.", required: true },
        { name: "tags", type: "string", description: "Comma-separated searchable tags (e.g. 'auth,refresh,tokens,security'). Used to re-discover this finding later.", required: false },
        { name: "handle", type: "string", description: "Optional explicit stable handle. If omitted, one is derived from the title. Re-using the same handle updates the existing finding.", required: false },
        { name: "files", type: "string", description: "Optional comma-separated list of the primary files this finding concerns (grounds future recall).", required: false }
    ],
    async execute(params: { title: string, findings: string, tags?: string, handle?: string, files?: string }, env: ToolExecutionEnv): Promise<{ success: boolean; output: string; }> {
        const manager = (env.agentManager as any)?.projectMemoryManager;
        if (!manager) return { success: false, output: "Memory Manager not available in this environment." };

        const title = String(params.title || '').trim();
        const findings = String(params.findings || '').trim();
        if (!title || !findings) {
            return { success: false, output: "Both 'title' and 'findings' are required." };
        }

        const tags = normalizeTags(params.tags);
        const files = Array.isArray(params.files)
            ? params.files
            : String(params.files || '').split(/[,\s]+/).map(f => f.trim()).filter(Boolean);

        // Stable, non-episodic handle: finding_<slug>
        const slug = toHandle(params.handle || title);
        const handle = slug.startsWith('finding_') ? slug : `finding_${slug}`;

        // Compose the content: detailed body + grounding + explicit #tags
        // The #tags are auto-wired into has_tag predicate edges by updateMemory.
        const sections: string[] = [];
        sections.push(findings);
        if (files.length > 0) {
            sections.push(`Primary files: ${files.join(', ')}`);
        }
        if (tags.length > 0) {
            sections.push(`Tags: ${tags.map(t => `#${t}`).join(' ')}`);
        }
        const content = sections.join('\n\n');

        try {
            await manager.updateMemory(
                'add',
                handle,
                title,
                content,
                'findings',
                95 // high importance: findings are valuable, keep them off the decay floor
            );

            const tagLine = tags.length > 0 ? ` Tags: ${tags.map(t => `#${t}`).join(' ')}.` : '';
            return {
                success: true,
                output: `Finding persisted as searchable memory. HANDLE: ${handle}.${tagLine} A future task can retrieve it with recall_findings (handle: "${handle}").`
            };
        } catch (e: any) {
            return { success: false, output: `Failed to persist findings: ${e.message}` };
        }
    }
};
