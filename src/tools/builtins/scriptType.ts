
export type ScriptType = 'scouting' | 'patching' | 'verification' | 'debug';

const SCRIPT_TYPES: ReadonlySet<ScriptType> = new Set(['scouting', 'patching', 'verification', 'debug']);

/**
 * Normalize a user-supplied `script_type` value into a known classification.
 * Returns undefined when the value is absent or not recognized, so callers
 * can decide whether to log anything. Never throws — this is metadata only.
 */
export function normalizeScriptType(raw: unknown): ScriptType | undefined {
    if (typeof raw !== 'string') { return undefined; }
    const normalized = raw.trim().toLowerCase();
    return (SCRIPT_TYPES as Set<string>).has(normalized) ? (normalized as ScriptType) : undefined;
}

/**
 * Emit a single, consistently-formatted diagnostic log describing which tool
 * ran and the declared script type (if any). Kept in one place so both
 * execute_python_script and run_file classify identically.
 */
export function logScriptExecution(toolName: string, scriptType: ScriptType | undefined, target: string): void {
    const classification = scriptType ?? 'unspecified';
    console.log(`[LOLLMS_DEBUG] script_exec tool=${toolName} type=${classification} target=${target}`);
}
