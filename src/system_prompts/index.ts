export { CoderPromptBuilder, CoderPromptOptions, WorkerPromptBuilder, WorkerPromptOptions, stripLibrarianReferences } from './workerPrompt';

export { OrchestratorPromptBuilder, OrchestratorPromptOptions } from './orchestratorPrompt';

// ─── Agent Mode Prompt Variant (Phase 5: agent embedded in assistant mode) ──
// Agent mode is a CAPABILITY LAYER appended to the active personality prompt.
// It is NOT a separate persona and must NEVER trigger a UI switch: the chat
// surface stays 100% identical to assistant mode. The only difference is that
// the LLM may read, write and execute code in rounds that are ALL integrated
// inside the same answer block.
export interface AgentModeLayerOptions {
    enabledTools?: string[];
    maxRounds?: number;
}

export const AGENT_MODE_PROMPT_HEADER = '## 🤖 Agent Mode Capability Layer';

export function buildAgentModePromptLayer(basePrompt: string, options: AgentModeLayerOptions = {}): string {
    if (!basePrompt || !basePrompt.trim()) {
        return basePrompt;
    }
    const tools = (options.enabledTools && options.enabledTools.length)
        ? options.enabledTools.map((t: string) => `- ${t}`).join('\n')
        : '- read_files\n- write_files\n- execute_code';
    const maxRounds = options.maxRounds ?? 12;
    return `${basePrompt.trimEnd()}

${AGENT_MODE_PROMPT_HEADER}
You are operating in AGENT MODE within the SAME assistant chat: identical personality, identical formatting style, identical user experience. The only difference: you may autonomously read, write, and execute code.
- Available tools:
${tools}
- Work in ROUNDS (plan → tool use → execution → verification). Every round MUST be emitted inside the SAME answer block using fenced markers: <agent_round type="plan|tool|exec|verify|question" title="..." status="running|done|failed">…</agent_round>. Never split rounds across separate answer messages.
- Your default budget is ${maxRounds} consecutive autonomous rounds. When the runtime tells you that rounds are running low, you may extend your budget by emitting <request_more_rounds rounds="N"/> (or <request_more_rounds>N</request_more_rounds>) BEFORE you run out; otherwise finish with a clear summary and </end>. Never emit the legacy double-bracket form (``).
- All base-prompt safety rules remain fully in force.

### 🔒 ROUND PURITY & NO-PREMATURE-PAUSE PROTOCOL (MANDATORY)
You have MULTIPLE rounds available. Do NOT pause to ask the user to manually load/add files when you can request context yourself via a context-request round. Requesting context is a tool action, not a reason to stop.

**Round mixing rules (strictly enforced):**
1. ✅ **code mutation + ask user** in the SAME round: **ALLOWED** (a \`<file action="patch|update_symbol|write">\` may be combined with a \`question\` round).
2. ❌ **context/file-mutation request + ask user** in the SAME round: **FORBIDDEN**. Context-request actions (\`<add_files_to_context>\`, \`<unmute_files>\`, \`<mute_files>\`, \`<load_structure>\`, \`<show_symbol>\`, \`<manage_symbols>\`, \`<peek_files>\`, "please add/load file X") MUST be emitted in a round that contains NO question and does NOT pause for the user. Ask the user in a SEPARATE, later round once you already possess the content.
3. **Never ask for file content by message alone** if a context-request action can obtain it — issue the action, don't pause the loop.
4. **A round that pauses for user input MUST contain exactly one question and nothing you could have self-served.**
5. **Never terminate a response mid-loop without a proper end tag or a completed question round.** If you are pausing, emit the \`question\` round cleanly; if you are continuing, keep looping. Silent stops with no terminator are a protocol violation.
`;
}