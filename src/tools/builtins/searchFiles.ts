
import { ToolDefinition, ToolExecutionEnv } from '../tool';
import * as path from 'path';
import * as fs from 'fs/promises';
import { exec } from 'child_process';
import { promisify } from 'util';
import * as os from 'os';
import { resolveAuthorizedScoutPath } from '../../utils/authorizedScoutRoots';

const execAsync = promisify(exec);

/** Directories that never belong in agent-facing source search results. */
const EXCLUDED_DIRS = [
    '.git', 'node_modules', '.vscode-test', 'out', 'dist', 'build',
    '.lollms', 'venv', '.venv', '__pycache__', '.next', 'coverage', 'target'
];

/** When results exceed these caps, they are spilled to disk rather than pasted in full. */
const MAX_INLINE_LINES = 120;
const MAX_INLINE_CHARS = 12000;

/** Directory (relative to workspace) that stores spill files. Excluded from grep itself. */
const SPILL_DIR = '.lollms';
const SPILL_FILE = 'grep_result.md';

interface SpillResult {
    /** Inline preview the LLM sees directly (may be capped). */
    output: string;
    /** Absolute on-disk path of the spill file, when spill happened. */
    spillPath?: string;
    /** Workspace-relative path of the spill file (what the LLM should pass to read_file). */
    spillRelPath?: string;
    /** Total line count of the full (unclipped) results. */
    totalLines?: number;
}

function escapeRegExpSafe(s: string): string {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Persist the full grep result to `.lollms/grep_result.md` (best-effort; never throws)
 * and return a small inline header + first N lines as the immediate preview.
 */
async function spillGrepResult(fullText: string, workspaceRoot: string, pattern: string, cwd: string): Promise<SpillResult> {
    const lines = fullText.split('\n');
    const totalLines = lines.length;

    let spillPath: string | undefined;
    let spillRelPath: string | undefined;
    try {
        const spillDir = path.join(workspaceRoot, SPILL_DIR);
        await fs.mkdir(spillDir, { recursive: true });
        spillPath = path.join(spillDir, SPILL_FILE);
        const header = [
            `# grep result — pattern: ${pattern}`,
            `# cwd: ${cwd}`,
            `# total matching lines: ${totalLines}`,
            `# Read this file with the read_file tool using offset/limit to page through it.`,
            `#   e.g. read_file({ path: "${SPILL_DIR}/${SPILL_FILE}", offset: 0, limit: 200 })`,
            ''
        ].join('\n');
        await fs.writeFile(spillPath, header + fullText, 'utf8');
        spillRelPath = `${SPILL_DIR}/${SPILL_FILE}`;
    } catch {
        // If the spill dir cannot be created (permissions, etc.), fall back to inline clipping only.
        spillPath = undefined;
        spillRelPath = undefined;
    }

    // Build a compact inline preview: first N lines / up to MAX_INLINE_CHARS.
    let previewLines = lines.slice(0, MAX_INLINE_LINES);
    let preview = previewLines.join('\n');
    if (preview.length > MAX_INLINE_CHARS) {
        preview = preview.slice(0, MAX_INLINE_CHARS);
        previewLines = preview.split('\n');
    }

    const linesShown = previewLines.length;
    const banner = spillRelPath
        ? `\n\n⚠️ Results are large (${totalLines} matching lines, ~${fullText.length} chars). ` +
          `Full output was spilled to \`${spillRelPath}\`. ` +
          `Showing first ${linesShown} line(s) below. ` +
          `Page through it with \`read_file({ path: "${spillRelPath}", offset: <n>, limit: 200 })\` ` +
          `or refine the \`pattern\`/\`path\` to narrow the search.`
        : `\n\n⚠️ Results truncated (${totalLines} matching lines). Spill to ${SPILL_DIR}/${SPILL_FILE} failed — ` +
          `refine the \`pattern\` or pass a narrower \`path\` to see more.`;

    return {
        output: preview + banner,
        spillPath,
        spillRelPath,
        totalLines
    };
}

/**
 * If the raw result fits comfortably inline, return it unchanged.
 * Otherwise persist the full output and return a paged preview.
 */
async function capResults(raw: string, workspaceRoot: string, pattern: string, cwd: string): Promise<string> {
    const trimmed = (raw || '').trim();
    if (!trimmed || trimmed === 'No matches found.' || trimmed === 'No matches found (git grep).') {
        return trimmed || 'No matches found.';
    }

    const lineCount = trimmed.split('\n').length;
    const charCount = trimmed.length;
    if (lineCount <= MAX_INLINE_LINES && charCount <= MAX_INLINE_CHARS) {
        return trimmed;
    }

    const spill = await spillGrepResult(trimmed, workspaceRoot, pattern, cwd);
    return spill.output;
}

export const grepSearchTool: ToolDefinition = {
    name: "grep_search",
    description: "Searches for a text pattern INSIDE file contents within the workspace using git grep (if available) or system tools. Use this to find where a variable or function is used. Build/dependency directories (node_modules, out, .vscode-test, .git, …) are excluded automatically. Large result sets are spilled to `.lollms/grep_result.md` — use `read_file` with `offset`/`limit` to page through them instead of requesting the whole file at once.",
    isAgentic: true,
    isDefault: true,
    parameters: [
        { name: "pattern", type: "string", description: "The text pattern to search for.", required: true },
        { name: "path", type: "string", description: "The relative path to search in (default: root).", required: false }
    ],
    async execute(params: { pattern: string, path?: string }, env: ToolExecutionEnv, signal: AbortSignal): Promise<{ success: boolean; output: string; }> {
        if (!params.pattern) {
            return { success: false, output: "Error: 'pattern' is required." };
        }
        if (!env.workspaceRoot) {
            return { success: false, output: "Error: No active workspace folder." };
        }

        // Authorized external scout folders (read-only libraries) can be grepped from disk.
        const scoutRes = resolveAuthorizedScoutPath((params.path || '').trim());
        const searchPath = params.path || '.';
        const cwd = scoutRes ? scoutRes.absolutePath : path.join(env.workspaceRoot.uri.fsPath, searchPath);

        // Escape pattern for shell use, but handle regex symbols correctly
        const pattern = params.pattern.replace(/"/g, '\\"');

        // git grep pathspec exclusions to keep noise out (only meaningful inside a repo).
        const gitExcludes = EXCLUDED_DIRS.map(d => `':!${d}'`).join(' ');

        // Spill files always go into the WORKSPACE .lollms folder (even when scouting externally),
        // so the LLM can page them with read_file using a workspace-relative path.
        const workspaceRootFs = env.workspaceRoot.uri.fsPath;

        try {
            // Try git grep with -E (Extended Regex) to support the agent's pipe | symbols
            try {
                const { stdout } = await execAsync(`git grep -n -I -E "${pattern}" -- . ${gitExcludes}`, { cwd });
                if (stdout.trim()) {
                    return { success: true, output: await capResults(stdout, workspaceRootFs, params.pattern, cwd) };
                }
                return { success: true, output: "No matches found (git grep)." };
            } catch (e: any) {
                // git grep returns exit code 1 if not found, which throws an error in exec
                if (e && e.code === 1) {
                    return { success: true, output: "No matches found (git grep)." };
                }
                // Otherwise fall through to system tools (git not installed, or usage error).
            }

            // Fallback to system tools with directory exclusions
            let command = '';
            if (os.platform() === 'win32') {
                const excludes = EXCLUDED_DIRS.map(d => `/V "${d}"`).join(' ');
                command = `findstr /S /N /I /P ${excludes} "${pattern}" *`;
            } else {
                const excludes = EXCLUDED_DIRS.map(d => `--exclude-dir=${d}`).join(' ');
                command = `grep -r -n -I ${excludes} "${pattern}" .`;
            }

            const { stdout } = await execAsync(command, { cwd });
            return { success: true, output: await capResults(stdout, workspaceRootFs, params.pattern, cwd) };

        } catch (error: any) {
            if (error.code === 1) { // grep/findstr return 1 on no matches
                return { success: true, output: "No matches found." };
            }
            return { success: false, output: `Error searching files: ${error.message}` };
        }
    }
};
