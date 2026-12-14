import * as vscode from 'vscode';
import * as path from 'path';
import { ToolDefinition, ToolExecutionEnv } from '../tool';
import { extractSymbolFromDocument } from './showSymbol';
import { resolveAuthorizedScoutPath } from '../../utils/authorizedScoutRoots';

export type ShowFileMode = 'full' | 'symbols' | 'symbols_expanded';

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
    description: 'Reads a file and appends its content to the conversation context without altering preloaded context files (KV-cache friendly). Supports modes: "full" (complete file source), "symbols" (signatures & definitions only), or "symbols" with an expand/expanded_symbols list to include full implementations of specific symbols.',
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
            description: 'Display mode: "full" for complete file content, "symbols" for definitions/signatures only, or "symbols_expanded" (or "symbols" with expand/expanded_symbols) to include specific symbol implementations.',
            required: false
        },
        {
            name: 'expanded_symbols',
            type: 'array',
            description: 'List of symbol names (or comma-separated string) to expand with full implementation when using symbols mode (e.g. ["MyClass:myMethod", "helperFunc"]).',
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
        let effectiveMode: ShowFileMode = 'full';
        if (expandList.length > 0) {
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
                const linesCount = text.split('\n').length;
                const estTokens = Math.max(1, Math.ceil(text.length / 3.5));
                return {
                    success: true,
                    output: `### 📄 FILE: \`${displayPath}\` (mode: full, ${linesCount} lines, ~${estTokens} tokens)\n${wrapSafeCodeFence(text, ext)}`
                };
            }

            const contentBlock = await env.contextManager.readSpecificFiles([displayPath]);
            if (contentBlock) {
                const closeTag = '</' + 'file>';
                const openTagEnd = contentBlock.indexOf('>\n');
                const closeTagIdx = contentBlock.lastIndexOf(closeTag);
                let plainText = contentBlock;
                if (openTagEnd !== -1 && closeTagIdx > openTagEnd) {
                    plainText = contentBlock.substring(openTagEnd + 2, closeTagIdx).replace(/\n$/, '');
                }
                const linesCount = plainText.split('\n').length;
                const estTokens = Math.max(1, Math.ceil(plainText.length / 3.5));
                return {
                    success: true,
                    output: `### 📄 FILE: \`${displayPath}\` (mode: full, ${linesCount} lines, ~${estTokens} tokens)\n${wrapSafeCodeFence(plainText, ext)}`
                };
            }

            try {
                const bytes = await vscode.workspace.fs.readFile(resolution.uri);
                const text = Buffer.from(bytes).toString('utf8');
                const linesCount = text.split('\n').length;
                const estTokens = Math.max(1, Math.ceil(text.length / 3.5));
                return {
                    success: true,
                    output: `### 📄 FILE: \`${displayPath}\` (mode: full, ${linesCount} lines, ~${estTokens} tokens)\n${wrapSafeCodeFence(text, ext)}`
                };
            } catch (err: any) {
                return { success: false, output: `❌ Failed to read '${displayPath}': ${err?.message || err}` };
            }
        }

        if (effectiveMode === 'symbols') {
            const definitions = await env.contextManager.extractDefinitions(resolution.uri);
            let totalLines = 0;
            try {
                const doc = await vscode.workspace.openTextDocument(resolution.uri);
                totalLines = doc.lineCount;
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
            output: `### 🧩 FILE SYMBOLS + EXPANDED: \`${displayPath}\` (expanded: ${foundSymbols.join(', ') || 'none'}, ${document.lineCount} lines, ~${estTokens} tokens)\n${wrapSafeCodeFence(defsAndSymbols, ext)}${missingNote}`
        };
    }
};