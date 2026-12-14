
import { ToolDefinition, ToolExecutionEnv } from '../tool';
import * as path from 'path';
import * as fs from 'fs/promises';
import { resolveAuthorizedScoutPath } from '../../utils/authorizedScoutRoots';

/** Directories that never belong in agent-facing source search results. */
const EXCLUDED_DIRS = new Set([
    '.git', 'node_modules', '.vscode-test', 'out', 'dist', 'build',
    '.lollms', 'venv', '.venv', '__pycache__', '.next', 'coverage', 'target', '.gradle', 'bin', 'obj'
]);

/** When results exceed these caps, they are spilled to disk rather than pasted in full.
 *  Set generously so most searches are returned inline and the agent rarely needs a second
 *  paged read; only genuinely huge result sets get spilled to `.lollms/grep_result.md`. */
const MAX_INLINE_LINES = 800;
const MAX_INLINE_CHARS = 140000;

/** Safety guards so a pathological search cannot exhaust memory or hang the extension. */
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_MATCHES = 20000;
const BINARY_PROBE_BYTES = 8000;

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

/**
 * Compile the user pattern as a JavaScript regex (supports `^`, `$`, `|`, classes, etc.).
 * If the pattern is not a valid regex, fall back to a literal-substring match so a plain
 * search term containing e.g. `(` never fails the whole call.
 */
function compilePattern(pattern: string): RegExp {
    try {
        return new RegExp(pattern);
    } catch {
        return new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    }
}

/** Translate a simple filename glob (`*`, `?`) into an anchored regex over the basename. */
function globToRegExp(glob: string): RegExp {
    let source = '';
    for (const ch of glob) {
        if (ch === '*') source += '.*';
        else if (ch === '?') source += '.';
        else source += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
    return new RegExp('^' + source + '$', 'i');
}

/** Parse a comma-separated `include` glob list (e.g. `"*.py,*.ts"`). Returns null when absent. */
function parseIncludeMatchers(include?: string): RegExp[] | null {
    if (!include || !include.trim()) return null;
    const globs = include.split(',').map(s => s.trim()).filter(Boolean);
    return globs.length ? globs.map(globToRegExp) : null;
}

/** True when the basename matches at least one include glob (or no include was given). */
function matchesInclude(fileName: string, matchers: RegExp[] | null): boolean {
    return !matchers || matchers.some(re => re.test(fileName));
}

/** Workspace-relative display path when possible, else an absolute posix path. */
function toDisplayPath(fullPath: string, workspaceRootFs: string): string {
    const rel = path.relative(workspaceRootFs, fullPath);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
        return rel.split(path.sep).join('/');
    }
    return fullPath.split(path.sep).join('/');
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
          `or refine the \`pattern\`/\`path\`/\`include\` to narrow the search.`
        : `\n\n⚠️ Results truncated (${totalLines} matching lines). Spill to ${SPILL_DIR}/${SPILL_FILE} failed — ` +
          `refine the \`pattern\` or pass a narrower \`path\`/\`include\` to see more.`;

    return { output: preview + banner, spillPath, spillRelPath, totalLines };
}

/**
 * If the raw result fits comfortably inline, return it unchanged.
 * Otherwise persist the full output and return a paged preview.
 */
async function capResults(raw: string, workspaceRoot: string, pattern: string, cwd: string): Promise<string> {
    const trimmed = (raw || '').trim();
    if (!trimmed || trimmed === 'No matches found.') {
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

/**
 * Scan a single file for regex matches, appending `displayPath:line: content` entries.
 * Lines are split on `\r?\n` so the trailing `\r` of CRLF files is dropped — this makes
 * `$`-anchored patterns behave correctly on Windows/CRLF checkouts.
 */
async function searchInFile(
    fullPath: string,
    regex: RegExp,
    workspaceRootFs: string,
    out: string[],
    signal: AbortSignal
): Promise<void> {
    let stat: Awaited<ReturnType<typeof fs.stat>>;
    try {
        stat = await fs.stat(fullPath);
    } catch {
        return;
    }
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return;

    let content: string;
    try {
        content = await fs.readFile(fullPath, 'utf8');
    } catch {
        return;
    }
    // Skip binary files: a NUL byte in the leading probe window is a reliable tell.
    if (content.slice(0, BINARY_PROBE_BYTES).includes('\0')) return;

    const displayPath = toDisplayPath(fullPath, workspaceRootFs);
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
        if (signal.aborted) return;
        if (regex.test(lines[i])) {
            out.push(`${displayPath}:${i + 1}: ${lines[i]}`);
            if (out.length >= MAX_MATCHES) return;
        }
    }
}

/** Depth-first walk of `searchRoot`, searching every eligible file. */
async function searchTree(
    searchRoot: string,
    regex: RegExp,
    includeMatchers: RegExp[] | null,
    workspaceRootFs: string,
    out: string[],
    signal: AbortSignal
): Promise<void> {
    const stack: string[] = [searchRoot];
    while (stack.length && out.length < MAX_MATCHES) {
        if (signal.aborted) return;
        const dir = stack.pop()!;
        let entries: import('fs').Dirent[];
        try {
            entries = await fs.readdir(dir, { withFileTypes: true });
        } catch {
            continue;
        }
        for (const entry of entries) {
            if (out.length >= MAX_MATCHES || signal.aborted) return;
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                if (!EXCLUDED_DIRS.has(entry.name)) stack.push(full);
            } else if (entry.isFile()) {
                if (matchesInclude(entry.name, includeMatchers)) {
                    await searchInFile(full, regex, workspaceRootFs, out, signal);
                }
            }
        }
    }
}

export const grepSearchTool: ToolDefinition = {
    name: "grep_search",
    description: "Searches for a regular-expression pattern INSIDE file contents within the workspace (or an authorized scout folder). Supports standard regex syntax (`^`, `$`, `|`, character classes). CRLF/Windows line endings are handled correctly, so `$`-anchored patterns match. Build/dependency directories (node_modules, out, .vscode-test, .git, …) are excluded automatically. Optionally narrow to files by name with `include` (e.g. `*.py,*.ts`). Large result sets are spilled to `.lollms/grep_result.md` — use `read_file` with `offset`/`limit` to page through them.",
    isAgentic: true,
    isDefault: true,
    parameters: [
        { name: "pattern", type: "string", description: "The regular-expression pattern to search for.", required: true },
        { name: "path", type: "string", description: "The relative path (file or directory) to search in (default: workspace root).", required: false },
        { name: "include", type: "string", description: "Optional comma-separated filename glob filter applied to the basename, e.g. `*.py` or `*.ts,*.tsx`. Only matching files are searched.", required: false }
    ],
    async execute(params: { pattern: string, path?: string, include?: string }, env: ToolExecutionEnv, signal: AbortSignal): Promise<{ success: boolean; output: string; }> {
        if (!params.pattern) {
            return { success: false, output: "Error: 'pattern' is required." };
        }
        if (!env.workspaceRoot) {
            return { success: false, output: "Error: No active workspace folder." };
        }

        const workspaceRootFs = env.workspaceRoot.uri.fsPath;

        // Authorized external scout folders (read-only libraries) can be grepped from disk.
        const scoutRes = resolveAuthorizedScoutPath((params.path || '').trim());
        const searchAbs = scoutRes ? scoutRes.absolutePath : path.resolve(workspaceRootFs, params.path || '.');

        let stat: Awaited<ReturnType<typeof fs.stat>>;
        try {
            stat = await fs.stat(searchAbs);
        } catch {
            return { success: false, output: `Error: path not found: ${params.path || '.'}` };
        }

        const regex = compilePattern(params.pattern);
        const includeMatchers = parseIncludeMatchers(params.include);

        try {
            const results: string[] = [];
            if (stat.isFile()) {
                if (matchesInclude(path.basename(searchAbs), includeMatchers)) {
                    await searchInFile(searchAbs, regex, workspaceRootFs, results, signal);
                }
            } else {
                await searchTree(searchAbs, regex, includeMatchers, workspaceRootFs, results, signal);
            }

            if (!results.length) {
                return { success: true, output: "No matches found." };
            }
            return { success: true, output: await capResults(results.join('\n'), workspaceRootFs, params.pattern, searchAbs) };
        } catch (error: any) {
            return { success: false, output: `Error searching files: ${error?.message || String(error)}` };
        }
    }
};
