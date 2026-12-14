
import { ToolDefinition, ToolExecutionEnv } from '../tool';
import * as path from 'path';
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

/** Hard caps so a broad pattern cannot flood the agent's context window. */
const MAX_RESULT_LINES = 200;
const MAX_RESULT_CHARS = 20000;

function capResults(raw: string): string {
    const trimmed = (raw || '').trim();
    if (!trimmed || trimmed === 'No matches found.') return trimmed || 'No matches found.';

    const lines = trimmed.split('\n');
    let clipped = lines;
    let reason = '';
    if (lines.length > MAX_RESULT_LINES) {
        clipped = lines.slice(0, MAX_RESULT_LINES);
        reason = `line limit ${MAX_RESULT_LINES}`;
    }
    let text = clipped.join('\n');
    if (text.length > MAX_RESULT_CHARS) {
        text = text.slice(0, MAX_RESULT_CHARS);
        reason = reason ? `${reason} & char limit ${MAX_RESULT_CHARS}` : `char limit ${MAX_RESULT_CHARS}`;
    }
    if (reason) {
        text += `\n\n⚠️ Results truncated (${reason}). Refine the pattern or pass a narrower \`path\` to see more.`;
    }
    return text;
}

export const grepSearchTool: ToolDefinition = {
    name: "grep_search",
    description: "Searches for a text pattern INSIDE file contents within the workspace using git grep (if available) or system tools. Use this to find where a variable or function is used. Build/dependency directories (node_modules, out, .vscode-test, .git, …) are excluded automatically.",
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

        try {
            // Try git grep with -E (Extended Regex) to support the agent's pipe | symbols
            try {
                const { stdout } = await execAsync(`git grep -n -I -E "${pattern}" -- . ${gitExcludes}`, { cwd });
                if (stdout.trim()) {
                    return { success: true, output: capResults(stdout) };
                }
                return { success: true, output: "No matches found (git grep)." };
            } catch (e: any) {
                // git grep returns exit code 1 if not found, which throws an error in exec
                if (e.code === 1) {
                    return { success: true, output: "No matches found." };
                }
                // Fallback if not a git repo or other error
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
            return { success: true, output: capResults(stdout.trim() || 'No matches found.') };

        } catch (error: any) {
            if (error.code === 1) { // grep/findstr return 1 on no matches
                return { success: true, output: "No matches found." };
            }
            return { success: false, output: `Error searching files: ${error.message}` };
        }
    }
};
