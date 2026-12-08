import { ToolDefinition, ToolExecutionEnv } from '../tool';

export const queryArchitectureTool: ToolDefinition = {
    name: "query_architecture",
    description: "PRIMARY TOOL FOR CODEBASE ANALYSIS AND SPARQL. When the user asks to analyze code, architecture, dependencies, symbols, or explicitly mentions SPARQL, call this tool instead of writing Python scripts or manually scanning files. For SPARQL requests, immediately call query_architecture with query_type='sparql' and put the complete SELECT, CONSTRUCT, or ASK query in target. Also supports dependencies, usages, and file outlines over the built project code graph.",
    isAgentic: true,
    isDefault: true,
    parameters:[
        { name: "target", type: "string", description: "File path, symbol name, or a valid SPARQL-lite query for query_type 'sparql' adhering to the LoLLMs Source Code Ontology: Classes (s:File, s:Class, s:Function, s:Method, s:Library) and Properties (s:type, s:name, s:path, s:contains, s:imports, s:calls, s:inherits). Example: SELECT ?x WHERE { ?x s:type s:Class . ?x s:name 'Player' }", required: true },
        { name: "query_type", type: "string", description: "Required analysis mode: 'outline', 'dependencies', 'usages', or 'sparql'. Always use 'sparql' for SPARQL requests; never emulate SPARQL with execute_python_script or execute_command.", required: true }
    ],
    async execute(params: { target: string, query_type: string }, env: ToolExecutionEnv, signal: AbortSignal): Promise<{ success: boolean; output: string; }> {
        if (!env.codeGraphManager) {
            return { success: false, output: "Error: CodeGraphManager is not available." };
        }

        // Automatically restore from cache or build on-demand
        await env.codeGraphManager.ensureGraphReady(true);

        if (params.query_type === 'sparql' || params.target.trim().toUpperCase().startsWith('SELECT') || params.target.trim().toUpperCase().startsWith('CONSTRUCT') || params.target.trim().toUpperCase().startsWith('ASK')) {
            const output = await env.codeGraphManager.executeSparql(params.target);
            return { success: true, output };
        }

        const qType = params.query_type === 'outline' || params.query_type === 'dependencies' || params.query_type === 'usages' 
            ? params.query_type 
            : 'outline';

        const output = env.codeGraphManager.getArchitectureAnalysis(params.target, qType);
        return { success: true, output };
    }
};
