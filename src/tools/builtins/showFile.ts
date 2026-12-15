import * as vscode from 'vscode';
import * as path from 'path';
import { ToolDefinition, ToolExecutionEnv } from '../tool';
import { extractSymbolFromDocument } from './showSymbol';
import { resolveAuthorizedScoutPath } from '../../utils/authorizedScoutRoots';

export type ShowFileMode = 'full' | 'symbols' | 'symbols_expanded' | 'window';

/**
 * Strip the synthetic decoration emitted by `contextManager.readSpecificFiles` around
 * inline file content. That wrapper produces up to TWO leading decoration lines:
 *
 *   <!-- START FILE: <path> (<n> lines)[ <notice>]  -->
 *   <file path="<path>"[ attrs]>
 *   <real file content...>
 *   <!-- END FILE: <path>  -->
 *
 * Left unstripped, those lines inflate the displayed line numbers and the header total
 * by a constant offset. We remove both leading lines and both trailing lines so the
 * returned text contains ONLY the real file content.
 */
function stripFileBanner(raw: string): string {
    const lines = raw.replace(/\r\n/g, '\n').split('\n');
    while (lines.length > 0) {
        const first = lines[0].trim();
        if (/^<!--\s*START FILE:/.test(first)) { lines.shift(); continue; }
        if (new RegExp('^' + String.fromCharCode(60) + 'file\\s').test(first)) { lines.shift(); continue; }
        break;
    }
    while (lines.length > 0) {
        const last = lines[lines.length - 1].trim();
        if (/^<!--\s*END FILE:/.test(last)) { lines.pop(); continue; }
        if (/^<\/file>$/.test(last)) { lines.pop(); continue; }
        if (/<\/file>\s*(<!--\s*END FILE:.*)?$/.test(last)) {
            const cleaned = lines[lines.length - 1].replace(/<\/file>\s*(<!--\s*END FILE:.*)?$/, '').trimEnd();
            if (cleaned === '') { lines.pop(); } else { lines[lines.length - 1] = cleaned; }
            break;
        }
        break;
    }
    return lines.join('\n');
}


/**
 * Parse a 1-based inclusive line window from either an explicit `from`/`to` pair or a
 * `lines` spec such as "10-50", "10:50", "10..50", or a single "42" (one line).
 * Returns null when no window was requested (both ends unset).
 */
function parseLineWindow(fromRaw: unknown, toRaw: unknown, linesSpec: unknown): { start: number; end: number } | null {
    const toPositiveInt = (v: unknown): number | null => {
        if (v === undefined || v === null || v === '') return null;
        const n = Math.floor(Number(String(v).trim()));
        return Number.isFinite(n) && n > 0 ? n : null;
    };

    let start = toPositiveInt(fromRaw);
    let end = toPositiveInt(toRaw);

    if ((start === null || end === null) && linesSpec !== undefined && linesSpec !== null && String(linesSpec).trim() !== '') {
        const m = String(linesSpec).trim().match(/^(\d+)\s*(?:[-:.]{1,2})?\s*(\d+)?$/);
        if (m) {
            const s = toPositiveInt(m[1]);
            const e = toPositiveInt(m[2]);
            if (s !== null) start = s;
            if (e !== null) end = e;
        }
    }

    if (start === null && end === null) return null;
    const finalStart = start ?? 1;
    const finalEnd = end ?? Number.MAX_SAFE_INTEGER;
    return { start: Math.min(finalStart, finalEnd), end: Math.max(finalStart, finalEnd) };
}

/**
 * Split text into logical lines with `str.splitlines()`-compatible semantics:
 * a trailing newline is a line *terminator*, not the start of an extra empty line.
 *   "a\nb\n" -> ["a","b"]  (2)   "a\nb" -> ["a","b"]  (2)
 *   "a\n"    -> ["a"]      (1)   ""    -> []          (0)
 *   "a\n\n"  -> ["a",""]   (2)
 * This is the single source of truth for every reported line count in this tool,
 * replacing the previous `text.split('\n')` which produced a phantom +1 line.
 */
function splitLogicalLines(text: string): string[] {
    if (text.length === 0) {
        return [];
    }
    // Normalize CRLF and lone CR terminators to LF so splitting is uniform and
    // window/symbols output never carries stray carriage returns (str.splitlines parity).
    const normalized = text.replace(/\r\n?/g, '\n');
    const lines = normalized.split('\n');
    if (normalized.charCodeAt(normalized.length - 1) === 10 && lines[lines.length - 1] === '') {
        lines.pop();
    }
    return lines;
}

function wrapSafeCodeFence(content: string, lang: string): string {
    const matches = (content || '').match(/`{3,}/g) || [];
    let maxTicks = 2;
    for (const m of matches) {
        if (m.length > maxTicks) maxTicks = m.length;
    }
    const fence = '`'.repeat(maxTicks + 1);
    return `${fence}${lang}\n${content}\n${fence}`;
}

export const showFileTool: ToolDefinition = {
    name: 'show_file',
    description: 'Reads a file and appends its content to the conversation context without altering preloaded context files (KV-cache friendly). Supports modes: "full" (complete file source), "symbols" (signatures & definitions only), "symbols" with an expand/expanded_symbols list to include full implementations of specific symbols, or "window" for a specific line range (use from/to, start_line/end_line, or lines="10-50").',
    isAgentic: true,
    isDefault: true,
    permissionGroup: 'filesystem_read',
    parameters: [
        {
            name: 'path',
            type: 'string',
            description: 'Relative workspace path to the file (e.g. "src/utils.ts").',
            required: true
        },
        {
            name: 'mode',
            type: 'string',
            description: 'Display mode: "full" for complete file content, "symbols" for definitions/signatures only, "symbols_expanded" (or "symbols" with expand/expanded_symbols) to include specific symbol implementations, or "window" for a specific line range (pair with from/to, start_line/end_line, or lines).',
            required: false
        },
        {
            name: 'expanded_symbols',
            type: 'array',
            description: 'List of symbol names (or comma-separated string) to expand with full implementation when using symbols mode (e.g. ["MyClass:myMethod", "helperFunc"]).',
            required: false
        },
        {
            name: 'from',
            type: 'number',
            description: 'Start line (1-based, inclusive) for window mode. When set (with optional "to"), only that line range is returned instead of the whole file.',
            required: false
        },
        {
            name: 'to',
            type: 'number',
            description: 'End line (1-based, inclusive) for window mode. Omit to read from "from" to end of file.',
            required: false
        },
        {
            name: 'lines',
            type: 'string',
            description: 'Alternative to from/to: a range spec like "10-50" (also accepts "10:50", "10..50") or a single line "42".',
            required: false
        },
        {
            name: 'start_line',
            type: 'number',
            description: 'Alias of "from": start line (1-based, inclusive) for window mode.',
            required: false
        },
        {
            name: 'end_line',
            type: 'number',
            description: 'Alias of "to": end line (1-based, inclusive) for window mode.',
            required: false
        },
        {
            name: 'line_count',
            type: 'number',
            description: 'Number of lines to return starting at start_line/from (window mode). Alternative to end_line: a bounded window of exactly N lines.',
            required: false
        },
        {
            name: 'count',
            type: 'number',
            description: 'Alias of "line_count": number of lines to return starting at start_line/from (window mode).',
            required: false
        },
        {
            name: 'force',
            type: 'boolean',
            description: 'In Sparse Mode, large files are not loaded in full by default to protect the context window. Set force=true to bypass the large-file warning and load the entire file anyway.',
            required: false
        }
    ],
    async execute(
        params: {
            path?: string;
            file?: string;
            target?: string;
            mode?: string;
            expand?: string | string[];
            expanded?: string | string[];
            expanded_symbols?: string | string[];
            symbols?: string | string[];
            force?: boolean | string;
            from?: number | string;
            to?: number | string;
            lines?: string;
            start_line?: number | string;
            end_line?: number | string;
            startLine?: number | string;
            endLine?: number | string;
            start?: number | string;
            end?: number | string;
            offset?: number | string;
            limit?: number | string;
            line_count?: number | string;
            lineCount?: number | string;
            count?: number | string;
        },
        env: ToolExecutionEnv,
        signal: AbortSignal
    ): Promise<{ success: boolean; output: string }> {
        if (signal?.aborted) {
            return { success: false, output: 'Operation cancelled.' };
        }

        const rawPath = (params?.path || params?.file || params?.target || '').trim().replace(/^['"`]|['"`]$/g, '');
        if (!rawPath) {
            return { success: false, output: 'Error: File path is required in "path".' };
        }

        const expandList: string[] = [];
        const addExpand = (raw: unknown) => {
            if (!raw) return;
            if (Array.isArray(raw)) {
                raw.forEach(item => addExpand(item));
                return;
            }
            const str = String(raw);
            str.split(/[\r\n,;]+/).forEach(part => {
                const clean = part.trim().replace(/^['"`-]\s*|['"`]$/g, '').trim();
                if (clean && !expandList.includes(clean)) {
                    expandList.push(clean);
                }
            });
        };

        addExpand(params?.expanded_symbols);
        addExpand(params?.expand);
        if (params?.expanded && params.expanded !== 'true' && params.expanded !== 'false') {
            addExpand(params.expanded);
        }
        addExpand(params?.symbols);

        const rawMode = (params?.mode || '').toLowerCase().trim();
        // Accept common aliases for a 1-based line window so callers using
        // start_line/end_line, start/end, or offset/limit hit window mode
        // instead of silently falling back to a full (possibly guarded) load.
        let rawStart: unknown = params?.from ?? params?.start_line ?? params?.startLine ?? params?.start;
        let rawEnd: unknown = params?.to ?? params?.end_line ?? params?.endLine ?? params?.end;
        if ((rawStart === undefined || rawStart === '') && params?.offset !== undefined && params?.offset !== '') {
            const off = Math.floor(Number(params.offset));
            if (Number.isFinite(off)) {
                rawStart = off + 1; // accept 0-based offset
                if (params?.limit !== undefined && params?.limit !== '') {
                    const lim = Math.floor(Number(params.limit));
                    if (Number.isFinite(lim) && lim > 0) rawEnd = off + lim;
                }
            }
        }
        // Honor a bounded window expressed as start_line + line_count/count
        // (a start line plus a number of lines to return). Without this the
        // window would silently run from start_line all the way to EOF.
        if (rawEnd === undefined || rawEnd === '') {
            const rawCount: unknown = params?.line_count ?? params?.lineCount ?? params?.count;
            if (rawCount !== undefined && rawCount !== '') {
                const cnt = Math.floor(Number(rawCount));
                const startNum = Number.isFinite(Number(rawStart)) ? Math.floor(Number(rawStart)) : 1;
                if (Number.isFinite(cnt) && cnt > 0) {
                    rawEnd = Math.max(startNum, 1) + cnt - 1;
                }
            }
        }
        const lineWindow = parseLineWindow(rawStart, rawEnd, params?.lines);
        let effectiveMode: ShowFileMode = 'full';
        if (lineWindow || rawMode === 'window') {
            effectiveMode = 'window';
        } else if (expandList.length > 0) {
            effectiveMode = 'symbols_expanded';
        } else if (rawMode === 'symbols' || rawMode === 'structure' || rawMode === 'definitions') {
            effectiveMode = 'symbols';
        } else if (rawMode === 'symbols_expanded' || rawMode === 'expanded') {
            effectiveMode = 'symbols';
        } else {
            effectiveMode = 'full';
        }

        const scoutRes = resolveAuthorizedScoutPath(rawPath);
        const resolution = scoutRes
            ? { folder: undefined, relativePath: scoutRes.absolutePath.replace(/\\/g, '/'), uri: scoutRes.uri }
            : await env.contextManager.resolveWorkspaceFromPath(rawPath);
        if (!resolution) {
            return { success: false, output: `❌ File not found: '${rawPath}'. Use <get_tree /> to verify the exact path.` };
        }

        let stat: vscode.FileStat | null = null;
        try {
            stat = await vscode.workspace.fs.stat(resolution.uri);
        } catch {
            stat = null;
        }
        if (!stat) {
            return { success: false, output: `❌ File does not exist on disk: '${rawPath}'.` };
        }
        if (stat.type === vscode.FileType.Directory) {
            return { success: false, output: `❌ '${rawPath}' is a directory, not a file. Use <get_tree path="${rawPath}" /> to inspect directories.` };
        }

        const displayPath = resolution.relativePath || rawPath;

        // Sparse Mode large-file guard: when running in Sparse Mode (KV-cache friendly),
        // loading a huge file in FULL would bloat the context. Warn the LLM instead and
        // steer it toward grepping, SPARQL/architecture queries, symbols mode, or peeking.
        const forceRequested = params?.force === true || String(params?.force).toLowerCase() === 'true';
        if (effectiveMode === 'full' && env.sparseMode === true && !forceRequested) {
            // Note: a line window is handled by its own path below and never reaches here.
            const LARGE_FILE_TOKEN_THRESHOLD = 8000;
            const approxBytes = typeof stat.size === 'number' ? stat.size : 0;
            const approxTokens = approxBytes > 0 ? Math.max(1, Math.ceil(approxBytes / 3.5)) : 0;
            if (approxBytes > 0 && approxTokens > LARGE_FILE_TOKEN_THRESHOLD) {
                const approxKb = (approxBytes / 1024).toFixed(1);
                return {
                    success: false,
                    output:
                        `### ⚠️ LARGE FILE WARNING — \`${displayPath}\` (mode: full, ~${approxKb} KB, ~${approxTokens} tokens)\n` +
                        `This file is large (~${approxTokens} tokens) and loading it entirely would risk bloating the Sparse Mode context. **No content was loaded.**\n\n` +
                        `**Recommended alternatives (pick the narrowest that fits your goal):**\n` +
                        `- 🔍 \`<grep>\` — locate exact keywords, identifiers, or lines so you can load only what you need.\n` +
                        `- 📊 \`<query_architecture>\` / \`<sparql>\` — query the code graph for classes, functions, and relationships (when enabled).\n` +
                        `- 🧩 \`<show_file path="${displayPath}" mode="symbols" />\` — signatures and definitions only.\n` +
                        `- 🎯 \`<show_file path="${displayPath}" mode="symbols" expanded_symbols="Sym1,Sym2" />\` — full implementation of specific symbols only.\n` +
                        `- 👁️ \`<peek_at_context>\` — small contextual slices (when enabled).\n\n` +
                        `If you truly need the whole file in context, re-call with \`force\`: \`<show_file path="${displayPath}" mode="full" force="true" />\`.`
                };
            }
        }
        const ext = path.extname(displayPath).toLowerCase().replace(/^\./, '') || 'text';

        if (effectiveMode === 'full') {
            const openDoc = vscode.workspace.textDocuments.find(d => d.uri.fsPath.toLowerCase() === resolution.uri.fsPath.toLowerCase());
            if (openDoc) {
                const text = openDoc.getText();
                const linesCount = splitLogicalLines(text).length;
                const estTokens = Math.max(1, Math.ceil(text.length / 3.5));
                return {
                    success: true,
                    output: `### 📄 FILE: \`${displayPath}\` (mode: full, ${linesCount} lines, ~${estTokens} tokens)\n${wrapSafeCodeFence(text, ext)}`
                };
            }

            const contentBlock = await env.contextManager.readSpecificFiles([displayPath]);
            if (contentBlock) {
                // Strip a synthetic `<file path="...">` banner (if the context manager
                // prepended one) so it is neither displayed nor counted as line 1.
                // Only treat it as a banner when it is literally the first line.
                const rawText = stripFileBanner(contentBlock);
                const plainText = rawText.replace(/\r?\n$/, '');
                // Count from the un-stripped rawText so a file ending in a blank line is
                // not under-counted; the trailing-newline strip above only tidies the fence.
                const linesCount = splitLogicalLines(rawText).length;
                const estTokens = Math.max(1, Math.ceil(plainText.length / 3.5));
                return {
                    success: true,
                    output: `### 📄 FILE: \`${displayPath}\` (mode: full, ${linesCount} lines, ~${estTokens} tokens)\n${wrapSafeCodeFence(plainText, ext)}`
                };
            }

            try {
                const bytes = await vscode.workspace.fs.readFile(resolution.uri);
                const text = Buffer.from(bytes).toString('utf8');
                const linesCount = splitLogicalLines(text).length;
                const estTokens = Math.max(1, Math.ceil(text.length / 3.5));
                return {
                    success: true,
                    output: `### 📄 FILE: \`${displayPath}\` (mode: full, ${linesCount} lines, ~${estTokens} tokens)\n${wrapSafeCodeFence(text, ext)}`
                };
            } catch (err: any) {
                return { success: false, output: `❌ Failed to read '${displayPath}': ${err?.message || err}` };
            }
        }

        if (effectiveMode === 'window') {
            const totalFromDoc = await (async (): Promise<{ text: string } | null> => {
                const openDoc = vscode.workspace.textDocuments.find(d => d.uri.fsPath.toLowerCase() === resolution.uri.fsPath.toLowerCase());
                if (openDoc) return { text: openDoc.getText() };
                const contentBlock = await env.contextManager.readSpecificFiles([displayPath]);
                if (contentBlock) {
                    // Strip the synthetic START FILE / <file> banner (if any) so its
                    // decoration lines are never counted as line 1 of the real content.
                    return { text: stripFileBanner(contentBlock) };
                }
                try {
                    const bytes = await vscode.workspace.fs.readFile(resolution.uri);
                    return { text: Buffer.from(bytes).toString('utf8') };
                } catch {
                    return null;
                }
            })();

            if (!totalFromDoc) {
                return { success: false, output: `❌ Failed to read '${displayPath}'.` };
            }

            const allLines = splitLogicalLines(totalFromDoc.text);
            const totalLines = allLines.length;
            const win = lineWindow ?? { start: 1, end: totalLines };
            const startLine = Math.max(1, Math.min(win.start, totalLines));
            const endLine = Math.max(startLine, Math.min(win.end, totalLines));
            const slice = allLines.slice(startLine - 1, endLine);

            // Prefix each line with its 1-based number so the window is self-locating.
            const numbered = slice
                .map((line, idx) => `${String(startLine + idx).padStart(5, ' ')}│ ${line}`)
                .join('\n');
            const shownCount = slice.length;
            const estTokens = Math.max(1, Math.ceil(numbered.length / 3.5));
            const rangeNote = `lines ${startLine}–${endLine} of ${totalLines}`;
            return {
                success: true,
                output:
                    `### 📄 FILE: \`${displayPath}\` (mode: window, ${rangeNote}, showing ${shownCount} line(s), ~${estTokens} tokens)\n` +
                    wrapSafeCodeFence(numbered, ext)
            };
        }

        if (effectiveMode === 'symbols') {
            const definitions = await env.contextManager.extractDefinitions(resolution.uri);
            let totalLines = 0;
            try {
                const doc = await vscode.workspace.openTextDocument(resolution.uri);
                totalLines = splitLogicalLines(doc.getText()).length;
            } catch {}

            const noDefs = !definitions || definitions === '(No definitions found)' || definitions === '(No significant definitions found)';
            if (noDefs) {
                return {
                    success: true,
                    output: `### 🧩 FILE SYMBOLS: \`${displayPath}\` (mode: symbols${totalLines ? `, ${totalLines} lines` : ''})\n(No symbol definitions detected for this file type. Call <show_file path="${displayPath}" mode="full" /> to inspect the full file.)`
                };
            }

            const estTokens = Math.max(1, Math.ceil(definitions.length / 3.5));
            return {
                success: true,
                output: `### 🧩 FILE SYMBOLS: \`${displayPath}\` (mode: symbols${totalLines ? `, ${totalLines} lines` : ''}, ~${estTokens} tokens)\n${wrapSafeCodeFence(definitions, 'text')}`
            };
        }

        // effectiveMode === 'symbols_expanded'
        let document: vscode.TextDocument;
        try {
            document = await vscode.workspace.openTextDocument(resolution.uri);
        } catch (err: any) {
            return { success: false, output: `❌ Failed to open '${displayPath}': ${err?.message || err}` };
        }

        let docSymbols: vscode.DocumentSymbol[] | undefined;
        try {
            docSymbols = await vscode.commands.executeCommand<vscode.DocumentSymbol[]>('vscode.executeDocumentSymbolProvider', resolution.uri);
        } catch {}

        const foundSymbols: string[] = [];
        const missingSymbols: string[] = [];
        for (const sym of expandList) {
            const parts = sym.split(/[:.]/).map(p => p.trim()).filter(Boolean);
            if (parts.length === 0) continue;
            const res = await extractSymbolFromDocument(document, parts, docSymbols);
            if (res.found) {
                foundSymbols.push(sym);
            } else {
                missingSymbols.push(sym);
            }
        }

        const defsAndSymbols = await env.contextManager.extractDefinitionsAndSymbols(resolution.uri, foundSymbols);
        const estTokens = Math.max(1, Math.ceil(defsAndSymbols.length / 3.5));
        const missingNote = missingSymbols.length > 0
            ? `\n\n⚠️ Symbol(s) not found in \`${displayPath}\`: ${missingSymbols.map(s => `\`${s}\``).join(', ')}`
            : '';

        return {
            success: foundSymbols.length > 0 || missingSymbols.length === 0,
            output: `### 🧩 FILE SYMBOLS + EXPANDED: \`${displayPath}\` (expanded: ${foundSymbols.join(', ') || 'none'}, ${splitLogicalLines(document.getText()).length} lines, ~${estTokens} tokens)\n${wrapSafeCodeFence(defsAndSymbols, ext)}${missingNote}`
        };
    }
};