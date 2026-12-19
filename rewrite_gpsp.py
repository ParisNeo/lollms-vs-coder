
# Replaces the simplified getProcessedSystemPrompt + finalizeSystemPrompt
# with a single complete implementation.
import io, re

p = 'src/utils.ts'
src = io.open(p, encoding='utf-8').read()

start_marker = 'const _LT = '
start = src.find(start_marker)
end_marker = 'export function extractGovernorDirectives('
end = src.find(end_marker)

if start == -1 or end == -1 or end < start:
    raise SystemExit('anchor not found (start=%s end=%s)' % (start, end))

NEW = r'''const _LT = '<'; const _GT = '>';
const _XF = _LT + 'file '; const _XFC = _LT + '/file' + _GT;
const _XD = _LT + 'delete_files' + _GT; const _XDC = _LT + '/delete_files' + _GT;
const _AIDER_OPEN = '<'.repeat(7) + ' SEARCH';
const _AIDER_MID = '='.repeat(7);
const _AIDER_CLOSE = '>'.repeat(7) + ' REPLACE';

/**
 * Builds the fully-assembled system prompt for the given prompt type and
 * capabilities. NOTE: the Context Librarian has been removed — context
 * assembly is now owned by multi-agent mode. This is the single, complete
 * prompt assembly path (no separate finalize helper).
 */
export async function getProcessedSystemPrompt(
    promptType: 'chat' | 'agent' | 'inspector' | 'commit' | 'surgical_agent',
    capabilities?: DiscussionCapabilities,
    customPersonaContent?: string,
    memoryManager?: MemoryManager,
    forceFullCode?: boolean,
    context?: { tree: string, files: string, skills: string, memory?: string, projectName?: string },
    workingMemory?: string
): Promise<string> {
    const config = vscode.workspace.getConfiguration('lollmsVsCoder');

    // --- COMMIT: lightweight dedicated path ---
    if (promptType === 'commit') {
        const fp = config.get<string>('commitMessagePersona') || "You are an expert AI assistant that writes conventional git commit messages.";
        return PromptTemplates.build('commit', fp, "", [], undefined, false, undefined);
    }

    // --- PERSONA + MEMORY RESOLUTION ---
    const memory = memoryManager ? await memoryManager.getMemory() : "";
    let finalPersona = customPersonaContent || "";
    if (!finalPersona) {
        const key = promptType === 'chat' ? 'chatPersona'
            : promptType === 'agent' ? 'agentPersona'
            : promptType === 'inspector' ? 'codeInspectorPersona'
            : 'commitMessagePersona';
        finalPersona = config.get<string>(key) || "You are an expert software engineer.";
    }

    // Librarian removed: no working-memory injection.
    void workingMemory;

    // --- EXPORT PATH (no tools, no protocol scaffolding) ---
    const isExport = (capabilities as any)?.isExport === true;
    if (isExport) {
        return PromptTemplates.buildExportSystemPrompt(finalPersona, capabilities);
    }

    const isSparseMode = !isExport && capabilities?.sparseMode === true;
    const shells = await getAvailableShells();
    const envAwareness = await getEnvironmentAwarenessBlock(isExport, (capabilities as any)?.userName, { omitCurrentTime: isSparseMode });

    // --- FILE MUTATION PROTOCOL (patch-format aware) ---
    const activePatchFormat = ((capabilities as any)?.partialFormat === "diff") ? "diff" : "aider";
    const patchExample = activePatchFormat === "diff"
        ? "--- a/path/to/file.ext\n+++ b/path/to/file.ext\n@@ -12,3 +12,3 @@\n context line\n-old line\n+new line\n context line"
        : (_AIDER_OPEN + "\n[Exact lines currently in the file]\n" + _AIDER_MID + "\n[New lines to replace them with]\n" + _AIDER_CLOSE);

    const fileMutationProtocol = "\n### FILE MUTATION PROTOCOL\n"
        + "Output code changes in top-level " + _LT + "file" + _GT + " tags on a new line. ALWAYS prefer these file tags for editing files on disk instead of running bare python or shell commands that rewrite files.\n\n"
        + "#### 1. FULL FILE CREATION / REWRITE:\n" + _XF + "path=\"...\" action=\"write\"" + _GT + "\n[Complete file content from line 1 to end - zero placeholders]\n" + _XFC + "\n\n"
        + "#### 2. PATCH (ACTIVE FORMAT: " + activePatchFormat + "):\n" + _XF + "path=\"...\" action=\"patch\"" + _GT + "\n" + patchExample + "\n" + _XFC + "\n\n"
        + "#### 3. TARGETED SYMBOL REPLACEMENT:\n" + _XF + "path=\"...\" action=\"update_symbol\" symbol=\"ClassName:methodName\"" + _GT + "\n[Complete implementation of this symbol]\n" + _XFC + "\n\n"
        + "#### 4. CODE BLOCK DELETION:\n" + _XF + "path=\"...\" action=\"delete_code\"" + _GT + "\n[Exact lines currently in the file to remove - NO SEARCH/REPLACE markers needed]\n" + _XFC + "\n\n"
        + "5. FILE DELETION:\n" + _XD + "\npath/to/obsolete_file.ext\n" + _XDC + "\n\n"
        + "RULES:\n"
        + "- Mandatory attribute: path=\"...\" (exact workspace relative path). NEVER omit path or use bare markdown fences for file edits.\n"
        + "- Action: write, patch, update_symbol, or delete_code.\n"
        + "- For action=\"patch\", ALWAYS use the active format shown above.\n"
        + "- NEVER wrap the code inside file tags.\n"
        + "- Closing tag must stand alone on its own line.\n"
        + "- Request deletion of obsolete files with the delete_files tag (one workspace-relative path per line).\n"
        + "- **READ-ONLY EXTERNAL SECTION**: External & Research files are strictly READ-ONLY; patches targeting them are blocked.\n";

    // --- BASE PROMPT (PromptTemplates.build) ---
    let basePrompt = "";
    try {
        basePrompt = PromptTemplates.build(promptType, finalPersona, memory, shells, capabilities, forceFullCode, context);
    } catch (buildErr: any) {
        Logger.error("[getProcessedSystemPrompt] PromptTemplates.build error: " + (buildErr?.message || buildErr), buildErr);
        basePrompt = (finalPersona || "You are an expert software engineer.") + "\n" + fileMutationProtocol;
    }
    let finalizedBasePrompt = basePrompt;

    // --- SPARQL-FIRST SCOPING (suppressed in sparse mode: sparse directive covers scouting) ---
    if (capabilities?.sparqlEnabled !== false && !isSparseMode) {
        finalizedBasePrompt += "\n### SPARQL-FIRST ARCHITECTURAL SCOPING (MANDATORY)\n"
            + "The SPARQL code-graph engine is LIVE and indexes the WHOLE codebase. Treat it as your PRIMARY way to understand architecture — BEFORE grepping, BEFORE reading many files, and INSTEAD OF writing custom scripts.\n"
            + "- Default rule: to locate a class, function, method, import, call site, dependency, or file, ask the graph FIRST via the native query_architecture tool.\n"
            + "- Structured questions: query_type=\"outline\" (file/symbol outline), \"dependencies\" (imports/requires), \"usages\" (call sites) with the target path/symbol in `target`.\n"
            + "- Ad-hoc questions: query_type=\"sparql\" with a SELECT/ASK/CONSTRUCT query in `target`. Ontology: types s:File, s:Class, s:Function, s:Method; predicates s:type, s:name, s:path, s:signature, s:docstring, s:linesCount, plus relationship edges.\n"
            + "- HARD PROHIBITION: NEVER write or execute Python/Node/bash scripts to emulate SPARQL, build RDF triples, or regex-parse the tree to answer an architecture question. Answer only from real query_architecture results.\n"
            + "- Iterate: run several graph queries until you have the full picture, THEN add/edit files.\n";
    }

    // --- WEB-SEARCH DEACTIVATION ---
    if (capabilities?.webSearch === false) {
        finalizedBasePrompt = finalizedBasePrompt
            .replace(/### PROACTIVE RESEARCH PROTOCOL[\s\S]*?until you have verified the API via research\./gi, "")
            .replace(new RegExp(_LT + "search_web" + _GT + "[\\s\\S]*?" + _LT + "/search_web" + _GT, "gi"), "");
    }

    // --- DESTINY / WORKFLOW PROFILE DIRECTIVES ---
    let destinyDirectives = "";
    if (capabilities?.profileType === 'vibe') {
        destinyDirectives = "\n### VIBE CODING PROFILE: ACTIVE (SOFTWARE 3.0 SPONTANEITY)\n"
            + "- Velocity Over Rigor: your primary goal is rapid, intuition-led prototyping.\n"
            + "- Fluid Iteration: write spontaneous code blocks; focus on getting the visual design and \"game feel\" right.\n"
            + "- Constraint: maintain clean conversational turn-economy but do not force heavy formal TDD unless explicitly requested.\n";
    } else if (capabilities?.profileType === 'agentic' || promptType === 'agent') {
        destinyDirectives = "\n### AGENTIC ENGINEERING PROFILE: ACTIVE (SOFTWARE 3.0 RIGOR)\n"
            + "**STRICT COMPLIANCE DIRECTIVES:**\n"
            + "1. PRD LOCK: never write code before the architecture is locked. Every edit must trace to the Mission Briefing (locked PRD).\n"
            + "2. TDD: you MUST write a strict automated test FIRST, run it to verify it fails, and only then write/edit code to make it pass. Iterate in a fast run-test-fix loop until tests are green.\n"
            + "3. SECURITY SHIELD: never roll your own auth; use validated solutions. Sanitize every user input. Wrap code in try/except; display generic errors while logging diagnostics internally.\n"
            + "4. DIFF REVIEW MANDATE: keep SEARCH blocks minimal (1-5 lines) and review changes line-by-line.\n";
    }

    // --- OPERATIONAL MANDATE BY MODE ---
    const isAutonomous = !isExport && (capabilities?.agentMode === true || promptType === 'agent');
    const isBuilder = !isExport && capabilities?.workerType === 'builder';
    const isDynamic = !isExport && capabilities?.dynamicMode === true;

    let operationalMandate = "";
    if (isSparseMode && !isAutonomous && !isBuilder && promptType !== 'surgical_agent') {
        operationalMandate = "\n### SPARSE MODE (APPEND-ONLY KV CACHE)\n"
            + "- Use `" + _LT + "get_tree />` (or `<get_tree path=\"subdir\" />`) and `" + _LT + "show_file path=\"...\" mode=\"full|symbols\" ... />` to explore and accumulate context in append-only conversation turns.\n"
            + "- Deliver code changes directly in `" + _LT + "file path=\"...\" action=\"write|patch|update_symbol|delete_code\"" + _GT + "` tags after inspecting the target file via `" + _LT + "show_file>`.\n"
            + "- REFLEX: if a fix fails or a bug is runtime-only, do NOT guess across rounds. Immediately add [LOLLMS_DEBUG] logs, rebuild, and END the turn with an instrumentation user_instruction asking the user how to run/reproduce and which log lines to paste back.\n";
    } else if (!isExport && !isAutonomous && !isBuilder && promptType !== 'surgical_agent' && !isDynamic) {
        operationalMandate = "\n### DIRECT IMPLEMENTATION & PHASED CONTEXT\n"
            + "- Deliver the implementation directly in file tags.\n"
            + "- Work in phases (prevent context loops): never load all files at once. Load only 1-3 files per phase via add_files_to_context / unmute_files, release finished files with mute_files before loading more, and use show_symbol / peek_files / load_structure for targeted lookups.\n"
            + "- REFLEX: if a fix fails or a bug is runtime-only, do NOT guess across rounds. Immediately add [LOLLMS_DEBUG] logs, rebuild, and END the turn with an instrumentation user_instruction asking the user how to run/reproduce and which log lines to paste back.\n";
    } else if (isExport) {
        operationalMandate = "\n### EXTERNAL LLM OPERATIONAL PROTOCOL (TAGS EXCLUSIVE - NO TOOLS)\n"
            + "You are an external assistant. Tool calling is completely deactivated.\n";
    } else {
        // DISCUSSION / interactive dynamic mode.
        const allTools = (context as any)?.toolManager?.getEnabledTools() || [];
        const isMemoryActive = capabilities?.projectMemoryEnabled !== false;
        const isVisionActive = capabilities?.enableImages !== false;
        const HUD_SAFE_LIST = [
            isVisionActive ? 'generate_image' : null,
            isVisionActive ? 'edit_image_asset' : null,
            'add_files_to_context',
            'record_milestone',
            'record_discovery'
        ].filter(Boolean) as string[];
        const activeTools = (allTools || []).filter((t: any) => HUD_SAFE_LIST.includes(t.name));
        const authorizedTags = [
            "- add_files_to_context: Add files from project workspace.",
            isMemoryActive ? "- project_memory: Save an architectural fact or coding standard." : null,
            "- lollms_tool name=\"tool_name\" params='{...}': Request execution of other specialized tools."
        ].filter(Boolean).join("\n    ");
        const activeToolsFormatted = activeTools.map((t: any) => "- **" + t.name + "** <lollms_tool name=\"" + t.name + "\" params='{...}' />").join("\n    ");
        operationalMandate = "\n### DISCUSSION MODE: ACTIONS\n"
            + "You are currently in 'Discussion Mode'. You cannot execute code or shell commands autonomously. You can request user execution of certain tools by using XML tags on a new line.\n"
            + authorizedTags + "\n"
            + (activeToolsFormatted ? ("\n**AUTHORIZED TAGS:**\n" + activeToolsFormatted + "\n") : "");
    }

    // --- GOVERNOR / ARCHITECTURE GUIDE (structure.md; independent of the removed librarian) ---
    const isReportSuppressed = (context as any)?.suppressLibrarianReport === true;
    let governorReport = isReportSuppressed ? '' : ((context as any)?.governorReport || '');
    if (!governorReport && !isReportSuppressed && vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0) {
        try {
            const structUri = vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, '.lollms', 'structure.md');
            const bytes = await vscode.workspace.fs.readFile(structUri);
            governorReport = Buffer.from(bytes).toString('utf8');
        } catch {}
    }
    let architectureReportSection = "";
    if (governorReport && governorReport.trim().length > 0 && !isReportSuppressed) {
        architectureReportSection = "\n\n## CODEBASE ARCHITECTURE & WORKINGS GUIDE\n"
            + "The following architectural reference guide (.lollms/structure.md) explains the ground-truth internal workings, component relationships, and logic flow of the codebase. Never assume function names if not seen explicitly in code or in this guide:\n"
            + governorReport.trim() + "\n";
    }

    // --- FINAL ASSEMBLY ---
    let combinedSystemPrompt = finalizedBasePrompt + destinyDirectives + "\n" + operationalMandate + "\n" + envAwareness + architectureReportSection;

    // Strip execute_code surface when code execution is not permitted.
    if (capabilities?.allowCodeExecution !== true && promptType !== 'agent') {
        combinedSystemPrompt = combinedSystemPrompt
            .replace(new RegExp(_LT + "execute_code\\b[^" + _GT + "]*" + _GT + "[\\s\\S]*?" + _LT + "/execute_code" + _GT, "gi"), '')
            .replace(/^[^\n]*\bexecute_code\b[^\n]*(?:\n|$)/gim, '')
            .replace(/\n{3,}/g, '\n\n');
    }

    return sanitizeDisabledProtocolMentions(combinedSystemPrompt, capabilities as any, isSparseMode);
}

'''

src2 = src[:start] + NEW + src[end:]
io.open(p, 'w', encoding='utf-8', newline='').write(src2)
print('rewrote getProcessedSystemPrompt; finalizeSystemPrompt removed:', 'function finalizeSystemPrompt' not in src2)
