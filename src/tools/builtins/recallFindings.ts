
import { ToolDefinition, ToolExecutionEnv } from '../tool';

/**
 * Lightweight relevance score for a findings engram against query terms/tags.
 * Intentionally simple and transparent: title hits weigh most, then tags, then body.
 */
function scoreFinding(engram: any, terms: string[], queryTags: string[]): number {
    const title = String(engram.title || '').toLowerCase();
    const body = String(engram.content || '').toLowerCase();

    let score = 0;

    // Exact query-tag matches via has_tag predicates or inline #tags
    const engramTags = new Set<string>();
    if (Array.isArray(engram.predicates)) {
        for (const p of engram.predicates) {
            if (p.verb === 'has_tag' && typeof p.targetId === 'string' && p.targetId.startsWith('tag_')) {
                engramTags.add(p.targetId.substring(4).toLowerCase());
            }
        }
    }
    for (const t of queryTags) {
        if (engramTags.has(t)) score += 60;
    }

    for (const term of terms) {
        if (title.includes(term)) score += 15;
        if (engramTags.has(term)) score += 20;
        if (body.includes(term)) score += 5;
    }

    // Slight prior for higher importance so curated findings win ties
    score += (Number(engram.importance) || 0) / 100;
    return score;
}

function extractTagsFromContent(content: string, predicates?: any[]): string[] {
    const tags = new Set<string>();
    const re = /#([\w_]+)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(content || '')) !== null) tags.add(m[1].toLowerCase());
    if (Array.isArray(predicates)) {
        for (const p of predicates) {
            if (p.verb === 'has_tag' && typeof p.targetId === 'string' && p.targetId.startsWith('tag_')) {
                tags.add(p.targetId.substring(4).toLowerCase());
            }
        }
    }
    return Array.from(tags);
}

export const recallFindingsTool: ToolDefinition = {
    name: "recall_findings",
    description: "Retrieve previously recorded task findings (full detailed summaries) WITHOUT re-scouting. Provide either an exact 'handle' (e.g. 'finding_auth_refresh_flow') OR 'query' keywords/tags to discover relevant findings. Findings are stored across all past tasks.",
    isAgentic: true,
    isDefault: true,
    parameters: [
        { name: "handle", type: "string", description: "Exact findings handle to fetch (e.g. 'finding_auth_refresh_flow'). If omitted, a keyword search is performed.", required: false },
        { name: "query", type: "string", description: "Keywords or #tags to search findings (e.g. 'auth refresh token'). Used when no handle is given.", required: false }
    ],
    async execute(params: { handle?: string, query?: string }, env: ToolExecutionEnv): Promise<{ success: boolean; output: string; }> {
        const manager = (env.agentManager as any)?.projectMemoryManager;
        if (!manager) return { success: false, output: "Memory Manager not available in this environment." };

        const handle = String(params.handle || '').trim();
        const query = String(params.query || '').trim();

        if (!handle && !query) {
            return { success: false, output: "Provide either a 'handle' or a 'query'." };
        }

        const all: any[] = await manager.getMemories();
        const findings = all.filter(m => m.category === 'findings');

        // 1. Exact handle fetch (searches across ALL discussions — that is the point)
        if (handle) {
            const target = findings.find(m => m.id === handle)
                || all.find(m => m.id === handle); // allow fetching any engram by handle
            if (!target) {
                return { success: false, output: `No finding found with handle '${handle}'. Try recall_findings with a 'query' to search instead.` };
            }
            const tags = extractTagsFromContent(target.content, target.predicates);
            const tagLine = tags.length > 0 ? `\nTags: ${tags.map((t: string) => `#${t}`).join(' ')}` : '';
            return {
                success: true,
                output: `HANDLE: ${target.id}\nTitle: ${target.title}${tagLine}\n\n${target.content}`
            };
        }

        // 2. Keyword / tag search
        const queryTags: string[] = [];
        const tagRe = /#([\w_]+)/g;
        let tm: RegExpExecArray | null;
        while ((tm = tagRe.exec(query)) !== null) queryTags.push(tm[1].toLowerCase());
        const terms = query.toLowerCase().replace(/[^a-z0-9\s_]/g, ' ').split(/\s+/).filter(w => w.length > 2);

        if (findings.length === 0) {
            return { success: true, output: `No recorded findings yet. Use record_findings to create searchable task summaries.` };
        }

        const ranked = findings
            .map(f => ({ f, score: scoreFinding(f, terms, queryTags) }))
            .filter(x => x.score > 5)
            .sort((a, b) => b.score - a.score)
            .slice(0, 5);

        if (ranked.length === 0) {
            return { success: true, output: `No findings matched '${query}'. Known handles: ${findings.slice(0, 20).map(f => f.id).join(', ')}` };
        }

        const blocks = ranked.map(({ f }) => {
            const tags = extractTagsFromContent(f.content, f.predicates);
            const tagLine = tags.length > 0 ? ` [${tags.map((t: string) => `#${t}`).join(' ')}]` : '';
            return `### HANDLE: ${f.id}${tagLine}\nTitle: ${f.title}\n${f.content}`;
        });

        return {
            success: true,
            output: `Found ${ranked.length} relevant finding(s) for '${query}'. Full summaries below so you can act WITHOUT re-scouting:\n\n${blocks.join('\n\n---\n\n')}`
        };
    }
};
