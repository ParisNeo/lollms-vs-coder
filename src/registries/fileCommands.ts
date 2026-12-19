import * as vscode from 'vscode';
import * as path from 'path';
import { LollmsServices } from '../lollmsContext';
import { applyDiff, applySearchReplace, stripThinkingTags, normalizeAiderContent, parseAiderHunks, parseFileTagAttributes, isValidFilePath } from '../utils';
import { normalizeToDocument } from '../utils/promptUtils';
import { Logger } from '../logger';
import { ChatPanel } from '../commands/chatPanel/chatPanel';
import { CompanionPanel } from '../commands/companionPanel';

import { FileRepairStudioPanel } from '../panels/fileRepairStudioPanel';
import { CodeLossReviewPanel } from '../panels/codeLossReviewPanel';
import { validateProposedEdit, describeValidationFailure } from './editValidator';

export function registerFileCommands(context: vscode.ExtensionContext, services: LollmsServices, getActiveWorkspace: () => vscode.WorkspaceFolder | undefined) {

    const inMemorySnapshots = new Map<string, string>();
    const lastSnapshotWrite = new Map<string, number>();
    const pendingDiffMetadata = new Map<string, { discussionId?: string; messageId?: string; blockIndex?: number; hunkIndex?: number; blockId?: string; filePath?: string }>();

    // Open dedicated File Repair Studio Tab
    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.openFileRepairStudio', async (fileTarget?: vscode.Uri | string, initialErrors?: any[]) => {
        try {
            await FileRepairStudioPanel.createOrShow(services.extensionUri, services, fileTarget, initialErrors);
        } catch (err: any) {
            vscode.window.showErrorMessage(`Failed to open File Repair Studio: ${err.message}`);
        }
    }));

    // Universal Fix Errors command (Explorer context menu, editor action, left-click action)
    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.fixErrors', async (fileTarget?: vscode.Uri | string) => {
        try {
            let targetUri: vscode.Uri | undefined;
            if (fileTarget instanceof vscode.Uri) {
                targetUri = fileTarget;
            } else if (typeof fileTarget === 'string' && fileTarget.trim()) {
                const res = await services.contextManager.resolveWorkspaceFromPath(fileTarget.trim());
                targetUri = res ? res.uri : vscode.Uri.file(fileTarget.trim());
            }

            if (!targetUri) {
                const activeEditor = vscode.window.activeTextEditor;
                if (activeEditor && activeEditor.document.uri.scheme === 'file') {
                    targetUri = activeEditor.document.uri;
                }
            }

            if (!targetUri) {
                const picked = await vscode.window.showOpenDialog({
                    canSelectFiles: true,
                    canSelectFolders: false,
                    canSelectMany: false,
                    openLabel: 'Select File to Fix Errors'
                });
                if (picked && picked[0]) {
                    targetUri = picked[0];
                }
            }

            if (!targetUri) return;

            await FileRepairStudioPanel.createOrShow(services.extensionUri, services, targetUri);
        } catch (err: any) {
            vscode.window.showErrorMessage(`Fix Errors failed: ${err.message}`);
        }
    }));

    // Helper to find a block of code in a document with flexible whitespace matching
    function findBlockRange(document: vscode.TextDocument, searchBlock: string): { start: number, end: number } | null {
        const text = document.getText();
        
        // 1. Try Exact Match first (fastest)
        const normalizedSearch = normalizeToDocument(searchBlock, document);
        const index = text.indexOf(normalizedSearch);
        if (index !== -1) {
            return { start: index, end: index + normalizedSearch.length };
        }

        // 2. Try Line-by-Line Match (Robust against indentation/whitespace changes)
        const docLines = text.split(/\r?\n/);
        const searchLines = searchBlock.split(/\r?\n/).map(l => l.trim()).filter(l => l.length > 0);

        if (searchLines.length === 0) return null;

        for (let i = 0; i < docLines.length; i++) {
            // Quick check: does the current doc line match the first search line?
            if (docLines[i].trim() !== searchLines[0]) continue;

            let match = true;
            let docOffset = 0;
            let lastMatchedLineIndex = i;

            // Verify subsequent lines
            for (let j = 0; j < searchLines.length; j++) {
                // Skip empty lines in document to be lenient (e.g. AI skipped a blank line)
                while (i + docOffset < docLines.length && docLines[i + docOffset].trim().length === 0) {
                    docOffset++;
                }

                if (i + docOffset >= docLines.length) {
                    match = false;
                    break;
                }

                if (docLines[i + docOffset].trim() !== searchLines[j]) {
                    match = false;
                    break;
                }
                
                lastMatchedLineIndex = i + docOffset;
                docOffset++;
            }

            if (match) {
                // We found a match!
                // Start index is the start of line 'i'
                const startPos = document.lineAt(i).range.start;
                
                // End index: We want to include the full content of the last matched line
                const endPos = document.lineAt(lastMatchedLineIndex).range.end;
                
                return { 
                    start: document.offsetAt(startPos), 
                    end: document.offsetAt(endPos) 
                };
            }
        }

        return null;
    }

    /**
     * Common logic to show a diff view comparing the state BEFORE the AI change 
     * vs the state AFTER the AI change.
     */
    async function openDiffView(fileUri: vscode.Uri, originalContent: string, snapshotOnly: boolean = false) {
        const workspaceFolder = vscode.workspace.getWorkspaceFolder(fileUri);
        if (!workspaceFolder) return;
        
        const snapshotsDir = vscode.Uri.joinPath(workspaceFolder.uri, '.lollms', 'snapshots');
        try {
            await vscode.workspace.fs.createDirectory(snapshotsDir);
        } catch (e) {}
        
        const fileName = path.basename(fileUri.fsPath);
        // Use hash of path to avoid filename collisions in snapshots dir
        const crypto = require('crypto');
        const hash = crypto.createHash('md5').update(fileUri.fsPath).digest('hex').substring(0, 8);
        const snapshotUri = vscode.Uri.joinPath(snapshotsDir, `${hash}_${fileName}.orig`);
        
        inMemorySnapshots.set(fileUri.toString(), originalContent);
        if (snapshotOnly) return;

        const now = Date.now();
        const lastWrite = lastSnapshotWrite.get(snapshotUri.toString()) || 0;
        const snapshotContent = inMemorySnapshots.get(fileUri.toString()) || originalContent;

        if (now - lastWrite > 5000) {
            await vscode.workspace.fs.writeFile(snapshotUri, Buffer.from(snapshotContent, 'utf8'));
            lastSnapshotWrite.set(snapshotUri.toString(), now);
        } else {
            try {
                await vscode.workspace.fs.stat(snapshotUri);
            } catch {
                await vscode.workspace.fs.writeFile(snapshotUri, Buffer.from(snapshotContent, 'utf8'));
                lastSnapshotWrite.set(snapshotUri.toString(), now);
            }
        }

        // Open the Diff Editor
        const title = `${fileName} (Original) ↔ ${fileName} (Proposed)`;
        await vscode.commands.executeCommand('vscode.diff', snapshotUri, fileUri, title, { 
            preview: false,
            preserveFocus: false
        });
    }

    // New command to allow webview to request a diff for a specific file
    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.showDiff', async (filePath: string) => {
        const activeWorkspace = getActiveWorkspace();
        if (!activeWorkspace) return;

        let fileUri: vscode.Uri;
        if (path.isAbsolute(filePath)) {
            fileUri = vscode.Uri.file(filePath);
        } else {
            fileUri = vscode.Uri.joinPath(activeWorkspace.uri, filePath);
        }

        try {
            const doc = await vscode.workspace.openTextDocument(fileUri);
            await openDiffView(fileUri, doc.getText());
        } catch (e: any) {
            vscode.window.showErrorMessage(`Failed to open diff for ${filePath}: ${e.message}`);
        }
    }));
    /**
     * Strict Namespace Resolver for Multi-Root Workspaces.
     * Enforces that paths must start with the Project Name if multiple roots exist.
     */
    async function resolveWorkspaceFromPath(namespacedPath: string): Promise<{ folder: vscode.WorkspaceFolder | undefined, relativePath: string, uri: vscode.Uri } | null> {
        return services.contextManager.resolveWorkspaceFromPath(namespacedPath);
    }

    function normalizeSymbolIdentifier(raw: string): string {
        return raw
            .replace(/^(?:export\s+|default\s+|declare\s+|async\s+|public\s+|private\s+|protected\s+|static\s+|readonly\s+|override\s+|get\s+|set\s+|function\s+|class\s+|def\s+|fn\s+)+/gi, '')
            .split('(')[0]
            .split('<')[0]
            .split(':')[0]
            .split('=')[0]
            .replace(/^#/, '') // Do NOT strip leading underscores (needed for _private and __init__ methods)
            .trim()
            .toLowerCase();
    }

    /**
     * Resilient AST & line scanner fallback to locate symbol range in document.
     */
    function findSymbolInDocumentText(document: vscode.TextDocument, targetMember: string[]): vscode.Range | null {
        const isPython = document.languageId === 'python';
        const lineCount = document.lineCount;
        const targetLeaf = targetMember[targetMember.length - 1].trim();
        const targetParent = targetMember.length > 1 ? targetMember[0].trim() : null;

        let searchStartLine = 0;
        let searchEndLine = lineCount;

        // 1. If hierarchical (e.g. Class:method), locate the parent container first
        if (targetParent) {
            const parentRegex = isPython
                ? new RegExp(`^(\\s*)class\\s+${targetParent}\\b`)
                : new RegExp(`^(\\s*)(?:export\\s+)?(?:abstract\\s+)?class\\s+${targetParent}\\b`);

            for (let i = 0; i < lineCount; i++) {
                const lineText = document.lineAt(i).text;
                const m = lineText.match(parentRegex);
                if (m) {
                    searchStartLine = i;
                    if (isPython) {
                        const classIndent = m[1].length;
                        searchEndLine = lineCount;
                        for (let j = i + 1; j < lineCount; j++) {
                            const curText = document.lineAt(j).text;
                            if (curText.trim().length === 0 || curText.trim().startsWith('#')) continue;
                            const curIndent = curText.match(/^\s*/)?.[0].length || 0;
                            if (curIndent <= classIndent) {
                                searchEndLine = j;
                                break;
                            }
                        }
                    }
                    break;
                }
            }
        }

        // 2. Search for the target symbol in the target range with escaped regex safety
        const escapedLeaf = targetLeaf.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const pythonDefRegex = new RegExp(`^(\\s*)(?:async\\s+)?(?:def|class)\\s+${escapedLeaf}\\b`);
        const jsMethodRegex = new RegExp(`^(\\s*)(?:(?:public|private|protected|static|readonly|async|get|set|override)\\s+)*(?:function\\s+)?${escapedLeaf}\\s*(?:=\\s*(?:async\\s*)?\\([^)]*\\)\\s*=>|\\()`);
        const jsVarFuncRegex = new RegExp(`^(\\s*)(?:export\\s+)?(?:const|let|var)\\s+${escapedLeaf}\\s*=\\s*`);
        const generalDeclRegex = new RegExp(`\\b${escapedLeaf}\\s*(?:=|\\(|:)`);

        let declLineIdx = -1;
        let startLineIdx = -1;
        let baseIndent = 0;

        for (let i = searchStartLine; i < searchEndLine; i++) {
            const lineText = document.lineAt(i).text;
            const trimmed = lineText.trim();
            if (trimmed.length === 0 || trimmed.startsWith('//') || (isPython && trimmed.startsWith('#'))) continue;

            const isMatch = isPython 
                ? (pythonDefRegex.test(lineText) || new RegExp(`^(\\s*)(?:def|class)\\s+${escapedLeaf}\\b`).test(lineText))
                : (jsMethodRegex.test(lineText) || jsVarFuncRegex.test(lineText) || generalDeclRegex.test(lineText));

            if (isMatch) {
                declLineIdx = i;
                baseIndent = lineText.match(/^\s*/)?.[0].length || 0;
                startLineIdx = i;

                // Backtrack to capture preceding decorator lines or docstrings attached directly
                let backtrack = i - 1;
                while (backtrack >= searchStartLine) {
                    const prevText = document.lineAt(backtrack).text.trim();
                    if (prevText.startsWith('@') || prevText.startsWith('/**') || prevText.startsWith('*') || prevText.startsWith('//')) {
                        startLineIdx = backtrack;
                        backtrack--;
                    } else {
                        break;
                    }
                }
                break;
            }
        }

        if (declLineIdx === -1) return null;

        let endLineIdx = declLineIdx;

        if (isPython) {
            for (let j = declLineIdx + 1; j < searchEndLine; j++) {
                const curText = document.lineAt(j).text;
                if (curText.trim().length === 0) {
                    endLineIdx = j;
                    continue;
                }
                const curIndent = curText.match(/^\s*/)?.[0].length || 0;
                if (curIndent <= baseIndent && !curText.trim().startsWith('#')) {
                    break;
                }
                endLineIdx = j;
            }
        } else {
            let braceCount = 0;
            let foundFirstBrace = false;
            for (let j = declLineIdx; j < searchEndLine; j++) {
                const lineText = document.lineAt(j).text;
                for (let ch of lineText) {
                    if (ch === '{') {
                        braceCount++;
                        foundFirstBrace = true;
                    } else if (ch === '}') {
                        braceCount--;
                    }
                }
                endLineIdx = j;
                if (foundFirstBrace && braceCount <= 0) {
                    break;
                }
            }
        }

        const startPos = document.lineAt(startLineIdx).range.start;
        const endPos = document.lineAt(endLineIdx).range.end;
        return new vscode.Range(startPos, endPos);
    }

    /**
     * Resolves a nested list of symbols recursively to find the exact target range for replacement.
     */
    async function replaceSymbolContent(document: vscode.TextDocument, targetMember: string[], newContent: string): Promise<string> {
        let matchedRange: vscode.Range | null = null;

        try {
            const symbols = await vscode.commands.executeCommand<vscode.DocumentSymbol[]>('vscode.executeDocumentSymbolProvider', document.uri);
            if (symbols && symbols.length > 0) {
                const findHierarchical = (syms: vscode.DocumentSymbol[], pathIdx: number): vscode.DocumentSymbol | null => {
                    const targetName = targetMember[pathIdx].toLowerCase();
                    const targetNorm = normalizeSymbolIdentifier(targetMember[pathIdx]);

                    for (const s of syms) {
                        const sNorm = normalizeSymbolIdentifier(s.name);
                        const sClean = s.name.split('(')[0].split('<')[0].split(':')[0].trim().toLowerCase();

                        const isMatch = sNorm === targetNorm || sClean === targetName || sClean.endsWith('.' + targetName) || sClean.endsWith('::' + targetName);
                        if (isMatch) {
                            if (pathIdx === targetMember.length - 1) {
                                return s;
                            }
                            if (s.children && s.children.length > 0) {
                                const childMatch = findHierarchical(s.children, pathIdx + 1);
                                if (childMatch) return childMatch;
                            }
                        }
                    }

                    // Recursive search in children if top-level lookup was single-part
                    if (pathIdx === 0 && targetMember.length === 1) {
                        for (const s of syms) {
                            if (s.children && s.children.length > 0) {
                                const found = findHierarchical(s.children, 0);
                                if (found) return found;
                            }
                        }
                    }
                    return null;
                };

                const matchedSymbol = findHierarchical(symbols, 0);
                if (matchedSymbol) {
                    matchedRange = matchedSymbol.range;
                }
            }
        } catch (symError) {
            Logger.warn("Document symbol provider failed. Falling back to text scanner.", symError);
        }

        // Resilient Scanner Fallback
        if (!matchedRange) {
            matchedRange = findSymbolInDocumentText(document, targetMember);
        }

        if (!matchedRange) {
            throw new Error(`Could not find symbol: '${targetMember.join(' -> ')}' in ${vscode.workspace.asRelativePath(document.uri)}`);
        }

        // Expand replacement range to column 0 if prefix on start line is purely whitespace
        const startLine = matchedRange.start.line;
        const startLineText = document.lineAt(startLine).text;
        const prefixBeforeMatch = startLineText.substring(0, matchedRange.start.character);
        const existingIndent = startLineText.match(/^\s*/)?.[0] || "";

        let effectiveRange = matchedRange;
        if (prefixBeforeMatch.trim() === "") {
            effectiveRange = new vscode.Range(
                new vscode.Position(startLine, 0),
                matchedRange.end
            );
        }

        // Calculate indentation delta to align newContent with the document's scope
        const newLines = newContent.replace(/\r\n/g, '\n').split('\n');
        const firstNonEmptyLine = newLines.find(l => l.trim().length > 0);
        const firstLineIndent = firstNonEmptyLine ? (firstNonEmptyLine.match(/^\s*/)?.[0] || "") : "";
        const targetBaseIndent = existingIndent;

        let adjustedContent = newContent;
        if (firstNonEmptyLine && firstLineIndent !== targetBaseIndent) {
            const indentDelta = targetBaseIndent.length - firstLineIndent.length;
            if (indentDelta > 0) {
                const addSpaces = " ".repeat(indentDelta);
                adjustedContent = newLines.map(line => line.trim().length > 0 ? addSpaces + line : line).join('\n');
            } else if (indentDelta < 0) {
                const removeCount = Math.abs(indentDelta);
                adjustedContent = newLines.map(line => {
                    if (line.trim().length === 0) return line;
                    const curLeading = line.match(/^\s*/)?.[0].length || 0;
                    const toRemove = Math.min(curLeading, removeCount);
                    return line.substring(toRemove);
                }).join('\n');
            }
        }

        const text = document.getText();
        const isCrlf = text.includes('\r\n');
        if (isCrlf && !adjustedContent.includes('\r\n')) {
            adjustedContent = adjustedContent.replace(/\n/g, '\r\n');
        }

        const startOffset = document.offsetAt(effectiveRange.start);
        const endOffset = document.offsetAt(effectiveRange.end);

        return text.substring(0, startOffset) + adjustedContent + text.substring(endOffset);
    }
    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.applyFileContent', async (filePath: string, content: string, options?: { silent?: boolean, autoSave?: boolean, messageId?: string, blockIndex?: number, hunkIndex?: number, blockId?: string, skipCodeLossCheck?: boolean }) => {
        // Clean up hallucinated metadata like "(2 hunks)" from the file path
        const rawInputPath = (filePath || '').replace(/\s*\(\d+\s*hunks?\)/i, '').trim();

        // 1. Extract Symbol Members BEFORE validating the file path!
        // This ensures "path/to/file.py:my_function" is split into cleanPath = "path/to/file.py" and targetMember = ["my_function"]
        let targetMember: string[] = [];
        let cleanPath = rawInputPath;

        const currentDiscussion = ChatPanel.currentPanel?.getCurrentDiscussion();
        const caps = currentDiscussion?.capabilities || services.discussionManager.getLastCapabilities();
        const symbolModeEnabled = caps?.enableSymbolMode !== false;

        let workingPath = rawInputPath;
        let drivePrefix = "";
        if (/^[a-zA-Z]:[\\/]/.test(workingPath)) {
            drivePrefix = workingPath.substring(0, 2);
            workingPath = workingPath.substring(2);
        }

        if (workingPath.includes(':')) {
            const parts = workingPath.split(':');
            cleanPath = drivePrefix + parts[0];
            targetMember = parts.slice(1).map(p => p.trim()).filter(p => p);
        }

        // 2. Validate ONLY the clean file path (without the symbol colon)
        if (!isValidFilePath(cleanPath)) {
            const err = `Invalid file path: "${cleanPath}". Refusing to modify file with illegal path.`;
            Logger.warn(`applyFileContent: ${err}`);
            if (!options?.silent) vscode.window.showErrorMessage(err);
            return { success: false, error: err };
        }

        const ext = path.extname(cleanPath).toLowerCase();

        const readOnlyDocExts = new Set(['.pdf', '.docx', '.xlsx', '.xls', '.pptx', '.msg', '.odt', '.rtf', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.zip', '.tar', '.gz', '.exe', '.bin', '.pkl', '.onnx', '.db', '.sqlite']);
        if (readOnlyDocExts.has(ext)) {
            const err = `🛑 Cannot apply code content to read-only document/binary file '${cleanPath}'. Modify documents programmatically via scripts.`;
            if (!options?.silent) vscode.window.showErrorMessage(err);
            return { success: false, error: err };
        }

        const resolution = await services.contextManager.resolveWorkspaceFromPath(cleanPath);
        if (!resolution) {
            Logger.warn(`applyFileContent: Could not resolve path: ${cleanPath}`);
            if (!options?.silent) vscode.window.showErrorMessage("Could not resolve path: " + cleanPath);
            return { success: false, error: "Invalid path" };
        }
        
        const { folder, relativePath } = resolution;
        
        try {
            const fileUri = folder 
                ? vscode.Uri.joinPath(folder.uri, relativePath) 
                : vscode.Uri.file(relativePath);
            let originalContent = '';
            let fileExists = false;
            let document: vscode.TextDocument | undefined;

            // --- NON-BLOCKING ASYNCHRONOUS FILE CHECK ---
            try {
                const stat = await vscode.workspace.fs.stat(fileUri);
                document = await vscode.workspace.openTextDocument(fileUri);
                originalContent = document.getText();
                // Ensure a snapshot exists for diffing later
                await openDiffView(fileUri, originalContent, true); 
                fileExists = true;
            } catch {
                if (targetMember.length > 0) {
                    return { success: false, error: "Cannot perform targeted member replacement on a non-existent file." };
                }
                const parentDir = vscode.Uri.joinPath(fileUri, '..');
                await vscode.workspace.fs.createDirectory(parentDir);

                await vscode.workspace.fs.writeFile(fileUri, Buffer.from(content, 'utf8'));

                services.contextManager.refreshFileInCache(fileUri);
                services.contextManager.clearRenderedTreeCache();

                if (!(options as any)?.isBatch) {
                    if (ChatPanel.currentPanel) {
                        await ChatPanel.currentPanel.unmuteFiles([cleanPath]);
                    }

                    try {
                        await vscode.commands.executeCommand('lollms-vs-coder.addFilesToContext', [cleanPath]);
                    } catch (e) {
                        Logger.warn(`Failed to auto-add new file to context: ${e}`);
                    }
                }

                if (!options?.silent) {
                    const newDoc = await vscode.workspace.openTextDocument(fileUri);
                    await vscode.window.showTextDocument(newDoc);
                }
                return { success: true, alreadyApplied: false };
            }

            let finalWriteContent = content;
            if (targetMember.length > 0 && document) {
                try {
                    finalWriteContent = await replaceSymbolContent(document, targetMember, content);
                    Logger.info(`applyFileContent: Spliced symbol '${targetMember.join(':')}' into ${cleanPath} (${originalContent.length} -> ${finalWriteContent.length} chars)`);
                } catch (err: any) {
                    Logger.error(`applyFileContent: Targeted symbol replacement failed: ${err.message}`);
                    if (!options?.silent) {
                        vscode.window.showErrorMessage(`Targeted symbol replacement failed: ${err.message}`);
                    }
                    return { success: false, error: err.message };
                }
            } else if (symbolModeEnabled && fileExists && targetMember.length === 0 && document) {
                // --- SURGICAL SHIELD: PREVENT ACCIDENTAL OVERWRITE ---
                const isPython = relativePath.endsWith('.py');
                const isJsTs = relativePath.endsWith('.js') || relativePath.endsWith('.ts') || relativePath.endsWith('.tsx') || relativePath.endsWith('.jsx');
                
                let detectedSymbol: string | undefined;
                if (isPython) {
                    const matchFunc = content.match(/^\s*(?:@\w+[\s\S]*?)?(?:async\s+)?def\s+(\w+)\b/m);
                    const matchClass = content.match(/^\s*class\s+(\w+)\b/m);
                    if (matchClass) detectedSymbol = matchClass[1];
                    else if (matchFunc) detectedSymbol = matchFunc[1];
                } else if (isJsTs) {
                    const matchFunc = content.match(/^\s*(?:async\s+)?function\s+(\w+)\b/m) || content.match(/^\s*(?:export\s+)?const\s+(\w+)\s*=\s*(?:async\s*)?\((?:[^)]*)\)\s*=>/m);
                    const matchClass = content.match(/^\s*(?:export\s+)?class\s+(\w+)\b/m);
                    if (matchClass) detectedSymbol = matchClass[1];
                    else if (matchFunc) detectedSymbol = matchFunc[1];
                }

                if (detectedSymbol) {
                    const symbols = await vscode.commands.executeCommand<vscode.DocumentSymbol[]>('vscode.executeDocumentSymbolProvider', document.uri);
                    const hasSymbol = (syms: vscode.DocumentSymbol[]): boolean => {
                        return syms.some(s => s.name === detectedSymbol || (s.children && hasSymbol(s.children)));
                    };

                    if (symbols && symbols.length > 0 && hasSymbol(symbols)) {
                        const countLinesOrig = originalContent.split('\n').length;
                        const countLinesNew = content.split('\n').length;

                        // If the new content is significantly smaller (e.g. < 70% of lines) and original has other code
                        if (countLinesNew < countLinesOrig * 0.7 && countLinesOrig > 15) {
                            const choice = await vscode.window.showWarningMessage(
                                `⚠️ SURGICAL SHIELD: The code block for '${relativePath}' looks like a replacement for the symbol '${detectedSymbol}', but the header is missing the ':SymbolName' suffix. Overwriting will erase other functions!`,
                                { modal: true },
                                `Surgically Replace '${detectedSymbol}'`,
                                "Overwrite Full File",
                                "Cancel"
                            );

                            if (choice === `Surgically Replace '${detectedSymbol}'`) {
                                try {
                                    finalWriteContent = await replaceSymbolContent(document, [detectedSymbol], content);
                                    Logger.info(`Surgical Shield: Redirected full write to symbol replacement for '${detectedSymbol}' in ${relativePath}`);
                                } catch (err: any) {
                                    vscode.window.showErrorMessage(`Surgical redirect failed: ${err.message}`);
                                    return { success: false, error: err.message };
                                }
                            } else if (choice === "Cancel" || !choice) {
                                return { success: false, error: "Aborted by user to prevent file erasure." };
                            }
                        }
                    }
                }
            }

            // --- SOVEREIGN PROTECTION SHIELD & PLACEHOLDER CHECK ---
            // For targeted symbol replacements, evaluate final merged document size rather than snippet length
            const evaluatedContent = targetMember.length > 0 ? finalWriteContent : content;

            // --- PRE-WRITE EDIT VALIDATION (syntax + delimiter balance) ---
            // Catch syntax errors and stray/removed braces at edit time instead of
            // letting a cascading esbuild error surface hundreds of lines away.
            try {
                const validation = validateProposedEdit(filePath, originalContent, finalWriteContent);
                if (!validation.ok && validation.error) {
                    Logger.warn(`[EDIT VALIDATOR] Rejected write to ${relativePath}: ${describeValidationFailure(validation)}`);
                    return { success: false, error: validation.error };
                }
            } catch (validationErr: any) {
                // Validation must never block legitimate writes on its own failure.
                Logger.warn(`[EDIT VALIDATOR] Skipped validation for ${relativePath}: ${validationErr?.message || validationErr}`);
            }

            if (fileExists && !options?.skipCodeLossCheck && options?.autoSave && targetMember.length === 0) {
                const sizeRatio = evaluatedContent.length / (originalContent.length || 1);
                const isSubstantialShrink = sizeRatio < 0.4 && originalContent.length > 500;

                if (isSubstantialShrink) {
                    const warningMsg = `An automated "Apply All" or "Auto Apply" operation is attempting to apply modifications that reduce this file to ${Math.round(sizeRatio * 100)}% of its original size (losing ${originalContent.length - evaluatedContent.length} characters). Verify the diff below before accepting.`;

                    const reviewDecision = await CodeLossReviewPanel.confirm({
                        filePath: relativePath,
                        title: `Sovereign Shield: Code Loss Detected in ${path.basename(relativePath)}`,
                        reason: warningMsg,
                        originalContent,
                        proposedContent: finalWriteContent,
                        allowAskAi: false
                    });

                    if (reviewDecision !== 'accept') {
                        Logger.warn(`Sovereign Shield: Interrupted automated file write for ${relativePath} after diff review.`);
                        return { success: false, error: "Blocked by Sovereign Shield: User rejected substantial code shrink after diff review." };
                    }
                }
            }

            // --- PLACEHOLDER & SIZE SAFETY CHECK (MANUAL APPLY) ---
            if (fileExists && !options?.skipCodeLossCheck && !options?.autoSave) {
                const lines = content.split('\n');
                const hasPlaceholder = lines.some(line => {
                    const trimmed = line.trim();
                    if (/^(\.{3,}|#\s*\.{3,}|(\/\/|--|;)\s*\.{3,})$/.test(trimmed)) return true;
                    if (/(#|\/\/)\s*\.{3,}\s*(rest|same|logic|etc)/i.test(trimmed)) return true;
                    return false;
                });

                const sizeRatio = evaluatedContent.length / (originalContent.length || 1);

                // Only check shrink on full-file replacements
                if (hasPlaceholder || (targetMember.length === 0 && sizeRatio < 0.4)) {
                    const warningMsg = hasPlaceholder
                        ? `The AI generated code contains potential placeholders (like '...') which may omit existing code. Verify the diff below before accepting.`
                        : `The new code is significantly smaller than the original (${Math.round(sizeRatio * 100)}% of original size). Verify the diff below before accepting.`;

                    const reviewDecision = await CodeLossReviewPanel.confirm({
                        filePath: relativePath,
                        title: hasPlaceholder
                            ? `Potential Placeholder Detected in ${path.basename(relativePath)}`
                            : `Potential Code Loss Detected in ${path.basename(relativePath)}`,
                        reason: warningMsg,
                        originalContent,
                        proposedContent: finalWriteContent,
                        allowAskAi: true
                    });

                    if (reviewDecision === 'ask_ai') {
                        if (ChatPanel.currentPanel) {
                            ChatPanel.currentPanel.sendMessage({
                                role: 'user',
                                content: `The code you provided for \`${filePath}\` appears to be incomplete or uses placeholders. Please provide the 100% COMPLETE file content from line 1 to the end, without skipping any sections.`
                            } as any);
                        }
                        return { success: false, error: "AI repair requested" };
                    }
                    if (reviewDecision !== 'accept') {
                        return { success: false, error: "User cancelled risky apply" };
                    }

                    // User reviewed and accepted the diff directly in CodeLossReviewPanel; persist immediately
                    await vscode.workspace.fs.writeFile(fileUri, Buffer.from(finalWriteContent, 'utf8'));
                    services.contextManager.refreshFileInCache(fileUri);
                    services.contextManager.getContextStateProvider()?.addFilesToContext([cleanPath]).catch(() => {});
                    return { success: true, alreadyApplied: true };
                }
            }

            // Write directly to disk if silent or autoSave is enabled (such as in batch "Apply All")
            if (options?.silent || options?.autoSave) {
                if (document) {
                    let writeSucceeded = false;
                    try {
                        const edit = new vscode.WorkspaceEdit();
                        const lastLine = document.lineCount > 0 ? document.lineCount - 1 : 0;
                        const fullRange = new vscode.Range(
                            new vscode.Position(0, 0),
                            document.lineAt(lastLine).range.end
                        );
                        edit.replace(fileUri, fullRange, finalWriteContent);
                        const applied = await vscode.workspace.applyEdit(edit);
                        if (applied) {
                            const saved = await document.save();
                            if (saved) {
                                writeSucceeded = true;
                            }
                        }
                    } catch (bufferErr) {
                        Logger.warn(`applyFileContent: applyEdit buffer error, falling back to direct fs write: ${bufferErr}`);
                    }

                    // Guaranteed disk write fallback if editor buffer save didn't persist
                    if (!writeSucceeded) {
                        await vscode.workspace.fs.writeFile(fileUri, Buffer.from(finalWriteContent, 'utf8'));
                        try {
                            const freshDoc = await vscode.workspace.openTextDocument(fileUri);
                            await freshDoc.save();
                        } catch {}
                    }

                    services.contextManager.refreshFileInCache(fileUri);
                    services.contextManager.getContextStateProvider()?.addFilesToContext([cleanPath]).catch(() => {});
                    Logger.info(`applyFileContent: Successfully persisted changes to disk for ${relativePath} (Symbol: ${targetMember.join(':') || 'full'})`);
                    return { success: true, alreadyApplied: true };
                }
            } else {
                // Interactive Review: Open full-file diff comparing the full disk file vs the full proposed file (with symbol spliced in)
                const discussionId = ChatPanel.currentPanel?.getCurrentDiscussion()?.id;
                const diffMeta = {
                    discussionId,
                    messageId: options?.messageId,
                    blockIndex: options?.blockIndex,
                    hunkIndex: options?.hunkIndex,
                    blockId: options?.blockId,
                    filePath: cleanPath
                };
                pendingDiffMetadata.set(fileUri.toString(), diffMeta);
                await services.diffManager.openDiff(fileUri, finalWriteContent, discussionId, diffMeta);
            }

            return { success: true, alreadyApplied: !!options?.silent };

        } catch (e: any) {
        Logger.error(`Error applying file content: ${e.message}`, e);
        vscode.window.showErrorMessage(`Error applying file content: ${e.message}`);
        return { success: false, error: e.message };
        }
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.saveCodeToFile', async (content: string, language: string) => {
        const activeWorkspace = getActiveWorkspace();
        const langMap: { [key: string]: string } = {
            'python': 'py', 'javascript': 'js', 'typescript': 'ts', 'html': 'html', 'css': 'css',
            'c': 'c', 'cpp': 'cpp', 'csharp': 'cs', 'java': 'java', 'rust': 'rs', 'go': 'go'
        };
        const ext = langMap[language.toLowerCase()] || 'txt';

        const uri = await vscode.window.showSaveDialog({
            defaultUri: activeWorkspace ? vscode.Uri.joinPath(activeWorkspace.uri, `generated_code.${ext}`) : undefined,
            filters: { 'Source Code': [ext], 'All Files': ['*'] },
            saveLabel: 'Save AI Generated Code'
        });

        if (uri) {
            try {
                await vscode.workspace.fs.writeFile(uri, Buffer.from(content, 'utf8'));
                vscode.window.showInformationMessage(`Successfully saved to ${path.basename(uri.fsPath)}`);
            } catch (e: any) {
                vscode.window.showErrorMessage(`Failed to save file: ${e.message}`);
            }
        }
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.saveDraftAsset', async (params: { dataUri: string, suggestedPath: string }) => {
        const activeWorkspace = getActiveWorkspace();
        if (!activeWorkspace) return;

        const defaultUri = vscode.Uri.joinPath(activeWorkspace.uri, params.suggestedPath);
        const ext = path.extname(params.suggestedPath).substring(1) || 'png';

        const targetUri = await vscode.window.showSaveDialog({
            defaultUri: defaultUri,
            filters: { 'Images': [ext], 'All Files': ['*'] },
            saveLabel: 'Commit Asset to Workspace'
        });

        if (targetUri) {
            try {
                const base64Data = params.dataUri.split(',')[1];
                await vscode.workspace.fs.writeFile(targetUri, Buffer.from(base64Data, 'base64'));
                
                // Add to context so LLM knows it exists now
                const relPath = vscode.workspace.asRelativePath(targetUri);
                await vscode.commands.executeCommand('lollms-vs-coder.addFilesToContext', [relPath]);
                
                vscode.window.showInformationMessage(`Asset saved and synced: ${relPath}`);
            } catch (e: any) {
                vscode.window.showErrorMessage(`Save failed: ${e.message}`);
            }
        }
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.saveAssetAs', async (params: { path: string }) => {
        const activeWorkspace = getActiveWorkspace();
        if (!activeWorkspace || !params.path) return;

        const sourceUri = vscode.Uri.joinPath(activeWorkspace.uri, params.path);
        const fileName = path.basename(params.path);
        const ext = path.extname(fileName).substring(1);

        const targetUri = await vscode.window.showSaveDialog({
            defaultUri: vscode.Uri.file(fileName),
            filters: { 'Images': [ext], 'All Files': ['*'] },
            saveLabel: 'Export Asset'
        });

        if (targetUri) {
            try {
                await vscode.workspace.fs.copy(sourceUri, targetUri, { overwrite: true });
                vscode.window.showInformationMessage(`Asset exported to ${path.basename(targetUri.fsPath)}`);
            } catch (e: any) {
                vscode.window.showErrorMessage(`Export failed: ${e.message}`);
            }
        }
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.saveInfoToFile', async (content: string) => {
        const activeWorkspace = getActiveWorkspace();
        const uri = await vscode.window.showSaveDialog({
            defaultUri: activeWorkspace ? vscode.Uri.joinPath(activeWorkspace.uri, 'information.md') : undefined,
            filters: { 'Markdown': ['md'], 'Text': ['txt'] },
            saveLabel: 'Save Information'
        });

        if (uri) {
            try {
                await vscode.workspace.fs.writeFile(uri, Buffer.from(content, 'utf8'));
                vscode.window.showInformationMessage(`Information saved to ${path.basename(uri.fsPath)}`);
            } catch (e: any) {
                vscode.window.showErrorMessage(`Failed to save info: ${e.message}`);
            }
        }
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.acceptDiff', async (arg?: vscode.Uri | string) => {
        if (typeof arg === 'string') {
            await services.inlineDiffProvider.accept(arg);
            return;
        }

        let generatedUri = arg instanceof vscode.Uri ? arg : undefined;

        if (typeof arg === 'string') {
            const resolution = await services.contextManager.resolveWorkspaceFromPath(arg);
            if (resolution) {
                generatedUri = services.diffManager.getGeneratedFileFor(resolution.uri);
            }
        }


        if (typeof arg === 'string') {
            const res = await services.contextManager.resolveWorkspaceFromPath(arg);
            if (res) {
                generatedUri = services.diffManager.getGeneratedFileFor(res.uri);
            }
        }

        if (!generatedUri) {
            const activeEditor = vscode.window.activeTextEditor;
            if (activeEditor) {
                if (services.diffManager.isLollmsDiff(activeEditor.document.uri)) {
                    generatedUri = activeEditor.document.uri;
                } else {
                    generatedUri = services.diffManager.getGeneratedFileFor(activeEditor.document.uri);
                }
            }
        }

        if (!generatedUri) {
            for (const editor of vscode.window.visibleTextEditors) {
                if (services.diffManager.isLollmsDiff(editor.document.uri)) {
                    generatedUri = editor.document.uri;
                    break;
                }
            }
        }
        

        if (generatedUri && services.diffManager.isLollmsDiff(generatedUri)) {
            const originalUri = services.diffManager.getOriginalUri(generatedUri);
            const fallbackMeta = originalUri ? pendingDiffMetadata.get(originalUri.toString()) : undefined;
            const rawMeta = (services.diffManager as any).getMetadata?.(generatedUri) || (generatedUri as any)._lollmsMeta;
            const metadata = { ...fallbackMeta, ...rawMeta };

            if (originalUri) {
                pendingDiffMetadata.delete(originalUri.toString());
                const doc = await vscode.workspace.openTextDocument(generatedUri);
                const newContent = doc.getText();

                const originalDoc = await vscode.workspace.openTextDocument(originalUri);
                const edit = new vscode.WorkspaceEdit();
                const lastLine = originalDoc.lineCount > 0 ? originalDoc.lineCount - 1 : 0;
                edit.replace(originalUri, new vscode.Range(new vscode.Position(0, 0), originalDoc.lineAt(lastLine).range.end), newContent);

                const applied = await vscode.workspace.applyEdit(edit);
                if (applied) {
                    await originalDoc.save();
                    services.contextManager.refreshFileInCache(originalUri);

                    const isMultiRoot = (vscode.workspace.workspaceFolders || []).length > 1;
                    const contextRelPath = vscode.workspace.asRelativePath(originalUri, isMultiRoot);
                    const uiFilePath = metadata?.filePath || contextRelPath;
                    await services.contextManager.getContextStateProvider()?.addFilesToContext([contextRelPath]);

                    // Notify the active ChatPanel and sync the discussion state
                    const targetDiscussionId = metadata?.discussionId || ChatPanel.currentPanel?.getCurrentDiscussion()?.id;
                    const panel = targetDiscussionId ? ChatPanel.panels.get(targetDiscussionId) || ChatPanel.currentPanel : ChatPanel.currentPanel;

                    if (panel) {
                        await panel.unmuteFiles([contextRelPath]);
                        panel.updateContextAndTokens({ isBackgroundSync: false });

                        if (metadata?.messageId && metadata?.blockIndex !== undefined) {
                            await panel.updateAppliedState(metadata.messageId, metadata.blockIndex, metadata.hunkIndex);
                        }

                        panel._panel.webview.postMessage({
                            command: 'applyAllResult',
                            messageId: metadata?.messageId,
                            blockIndex: metadata?.blockIndex,
                            hunkIndex: metadata?.hunkIndex,
                            blockId: metadata?.blockId,
                            filePath: uiFilePath,
                            success: true,
                            alreadyApplied: true
                        });

                        panel._panel.webview.postMessage({
                            command: 'fileSavedOnDisk',
                            filePath: uiFilePath,
                            messageId: metadata?.messageId,
                            blockIndex: metadata?.blockIndex,
                            hunkIndex: metadata?.hunkIndex,
                            blockId: metadata?.blockId
                        });
                    }

                    if (CompanionPanel.currentPanel) {
                        CompanionPanel.currentPanel._panel.webview.postMessage({
                            command: 'applyAllResult',
                            messageId: metadata?.messageId,
                            blockIndex: metadata?.blockIndex,
                            hunkIndex: metadata?.hunkIndex,
                            filePath: uiFilePath,
                            blockId: metadata?.blockId,
                            alreadyApplied: true,
                            success: true
                        });
                    }

                    // Close the diff tab
                    if (vscode.window.activeTextEditor?.document.uri.toString() === generatedUri.toString()) {
                        await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
                    }

                    // Clean up temporary generated file
                    await services.diffManager.cleanup(generatedUri);

                    // Restore editor focus
                    await services.diffManager.restoreEditorPosition(originalUri);
                    vscode.window.setStatusBarMessage("Lollms: Changes validated and saved to disk", 3000);
                }
            }
        }
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.rejectDiff', async (arg?: vscode.Uri | string) => {
        if (typeof arg === 'string') {
            await services.inlineDiffProvider.reject(arg);
            return;
        }

        let generatedUri = arg instanceof vscode.Uri ? arg : undefined;

        if (typeof arg === 'string') {
            const resolution = await services.contextManager.resolveWorkspaceFromPath(arg);
            if (resolution) {
                generatedUri = services.diffManager.getGeneratedFileFor(resolution.uri);
            }
        }

        if (!generatedUri) {
            const activeEditor = vscode.window.activeTextEditor;
            if (activeEditor) {
                if (services.diffManager.isLollmsDiff(activeEditor.document.uri)) {
                    generatedUri = activeEditor.document.uri;
                } else {
                    generatedUri = services.diffManager.getGeneratedFileFor(activeEditor.document.uri);
                }
            }
        }

        if (!generatedUri) {
            for (const editor of vscode.window.visibleTextEditors) {
                if (services.diffManager.isLollmsDiff(editor.document.uri)) {
                    generatedUri = editor.document.uri;
                    break;
                }
            }
        }
        
        if (generatedUri && services.diffManager.isLollmsDiff(generatedUri)) {
            const originalUri = services.diffManager.getOriginalUri(generatedUri);
            const fallbackMeta = originalUri ? pendingDiffMetadata.get(originalUri.toString()) : undefined;
            const rawMeta = (services.diffManager as any).getMetadata?.(generatedUri) || (generatedUri as any)._lollmsMeta;
            const metadata = { ...fallbackMeta, ...rawMeta };
            if (originalUri) {
                pendingDiffMetadata.delete(originalUri.toString());
            }

            services.diffManager.cleanup(generatedUri);
            await vscode.commands.executeCommand('workbench.action.closeActiveEditor');

            const targetDiscussionId = metadata?.discussionId || ChatPanel.currentPanel?.getCurrentDiscussion()?.id;
            const panel = targetDiscussionId ? ChatPanel.panels.get(targetDiscussionId) || ChatPanel.currentPanel : ChatPanel.currentPanel;
            if (panel) {
                panel._panel.webview.postMessage({
                    command: 'applyAllResult',
                    messageId: metadata?.messageId,
                    blockIndex: metadata?.blockIndex,
                    hunkIndex: metadata?.hunkIndex,
                    blockId: metadata?.blockId,
                    filePath: metadata?.filePath,
                    alreadyApplied: false,
                    reviewingDiff: false,
                    success: true,
                    rejected: true
                });
            }

            if (CompanionPanel.currentPanel) {
                CompanionPanel.currentPanel._panel.webview.postMessage({
                    command: 'applyAllResult',
                    messageId: metadata?.messageId,
                    blockIndex: metadata?.blockIndex,
                    hunkIndex: metadata?.hunkIndex,
                    filePath: metadata?.filePath,
                    blockId: metadata?.blockId,
                    alreadyApplied: false,
                    reviewingDiff: false,
                    success: true,
                    rejected: true
                });
            }

            vscode.window.showInformationMessage("Changes rejected.");
        }
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.refineDiff', async (sessionId: string) => {
        await services.inlineDiffProvider.refine(sessionId);
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.triggerInlineDiff', async (editor: vscode.TextEditor, selection: vscode.Selection, text: string) => {
        await services.inlineDiffProvider.startSession(
            editor,
            selection,
            text,
            [],
            text
        );
    }));

    
    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.replaceCode', async (filePath: string, content: string, panel?: any, messageId?: string, options?: { silent?: boolean, blockIndex?: number, hunkIndex?: number, autoSave?: boolean, undo?: boolean, blockId?: string }): Promise<{ success: boolean; error?: string; repaired?: boolean; alreadyApplied?: boolean }> => {
        // Clean up hallucinated metadata
        const sanitizedFilePath = filePath.replace(/\s*\(\d+\s*hunks?\)/i, '').trim();

        if (!isValidFilePath(sanitizedFilePath)) {
            Logger.warn(`replaceCode rejected invalid or dangerous file path: "${sanitizedFilePath}"`);
            return {
                success: false,
                error: `Invalid file path: "${sanitizedFilePath}". Refusing to patch non-file identifier.`,
                messageId: messageId,
                blockIndex: options?.blockIndex,
                hunkIndex: options?.hunkIndex,
                filePath: sanitizedFilePath
            };
        }

        const ext = path.extname(sanitizedFilePath).toLowerCase();

        const readOnlyDocExts = new Set(['.pdf', '.docx', '.xlsx', '.xls', '.pptx', '.msg', '.odt', '.rtf', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.zip', '.tar', '.gz', '.exe', '.bin', '.pkl', '.onnx', '.db', '.sqlite']);
        if (readOnlyDocExts.has(ext)) {
            const err = `🛑 Cannot patch read-only document/binary file '${sanitizedFilePath}'. Modify documents programmatically via scripts (e.g. Python with pandas/openpyxl/python-docx).`;
            if (!options?.silent) vscode.window.showErrorMessage(err);
            return { success: false, error: err };
        }

        const isUndo = options?.undo === true;
        Logger.info(`Executing replaceCode (${isUndo ? 'UNDO' : 'APPLY'}) for: ${sanitizedFilePath}`);

        // Handle "REPAIR_REQUESTED" signal from UI
        if (content === "REPAIR_REQUESTED") {
            const activePanel = panel || ChatPanel.currentPanel || (messageId ? ChatPanel.panels.get(messageId) : undefined);
            const activeApi = activePanel?._lollmsAPI || services.lollmsAPI;
            const discussion = activePanel?.getCurrentDiscussion?.();
            const message = discussion?.messages?.find((m: any) => m.id === messageId);

            let messageText = "";
            if (message && typeof message.content === 'string') {
                messageText = message.content;
            } else if (message && Array.isArray(message.content)) {
                messageText = message.content.map((c: any) => c.type === 'text' ? c.text : '').join('\n');
            } else if (CompanionPanel.currentPanel?.chatHistory && CompanionPanel.currentPanel.chatHistory.length > 0) {
                const compMsg = CompanionPanel.currentPanel.chatHistory.find((m: any) => m.id === messageId) ||
                                [...CompanionPanel.currentPanel.chatHistory].reverse().find((m: any) => m.role === 'assistant');
                if (compMsg && typeof compMsg.content === 'string') {
                    messageText = compMsg.content;
                }
            }

            // Universal Block Extractor: Extracts both XML <file> tags and fenced ``` code blocks
            const extractedBlocks: { content: string; fullMatch: string; path?: string }[] = [];

            // 1. XML <file> blocks
            const fileXmlRegex = /<file\s+([^>]*?)>([\s\S]*?)<\/file>/gi;
            let fMatch;
            while ((fMatch = fileXmlRegex.exec(messageText)) !== null) {
                const attrStr = fMatch[1];
                const fileAttrs = parseFileTagAttributes(attrStr, fMatch[2]);
                extractedBlocks.push({
                    content: fMatch[2].trim(),
                    fullMatch: fMatch[0],
                    path: fileAttrs?.path
                });
            }

            // 2. Fenced ``` blocks
            const fenceRegex = /```(?:[^\r\n]*)\r?\n([\s\S]*?)\r?\n```/g;
            let fenceMatch;
            while ((fenceMatch = fenceRegex.exec(messageText)) !== null) {
                extractedBlocks.push({
                    content: fenceMatch[1].trim(),
                    fullMatch: fenceMatch[0]
                });
            }

            let originalBlockContent = (options as any)?.failingPatch || "";
            if (!originalBlockContent) {
                let targetBlock = extractedBlocks.find(b => b.path === sanitizedFilePath || (b.path && b.path.endsWith('/' + sanitizedFilePath)));
                if (!targetBlock && options?.blockIndex !== undefined && extractedBlocks[options.blockIndex]) {
                    targetBlock = extractedBlocks[options.blockIndex];
                }
                if (!targetBlock && extractedBlocks.length > 0) {
                    targetBlock = extractedBlocks[0];
                }
                originalBlockContent = targetBlock?.content || "";
            }

            if (!originalBlockContent) {
                Logger.warn(`ReplaceCode: Code block could not be extracted.`);
                return { success: false, error: "Code block not found" };
            }

            const hunks = parseAiderHunks(normalizeAiderContent(originalBlockContent));
            const matches = hunks.map((h: any) => [h.fullMatch, h.searchPart, h.replacePart]);

            let failingHunk = (options as any)?.failingPatch || originalBlockContent;
            if (options?.hunkIndex !== undefined && matches[options.hunkIndex]) {
                failingHunk = matches[options.hunkIndex][0];
            }

            // 🔍 PROJECT-WIDE SCAN: Check if the failing hunk actually belongs to a different file in the workspace
            const { findHunkInWorkspace } = require('../utils');
            const searchPart = (options?.hunkIndex !== undefined && matches[options.hunkIndex]) 
                ? matches[options.hunkIndex][1] 
                : (hunks[0]?.searchPart || "");

            const crossFileMatch = await findHunkInWorkspace(searchPart, sanitizedFilePath, services.contextManager);

            let effectiveTargetPath = sanitizedFilePath;
            let originalFileContent = "";
            let isCrossFile = false;

            if (crossFileMatch) {
                effectiveTargetPath = crossFileMatch.filePath;
                originalFileContent = crossFileMatch.documentContent;
                isCrossFile = true;
                Logger.info(`[replaceCode:Repair] Detected cross-file contamination: hunk belongs to ${crossFileMatch.filePath} (line ${crossFileMatch.line}) instead of ${sanitizedFilePath}`);
            } else {
                const resolution = await services.contextManager.resolveWorkspaceFromPath(sanitizedFilePath);
                if (!resolution) {
                    Logger.error(`Resolution failed for path: ${sanitizedFilePath}`);
                    return { success: false, error: "Invalid path" };
                }
                try {
                    const document = await vscode.workspace.openTextDocument(resolution.uri);
                    originalFileContent = document.getText();
                } catch (e: any) {
                    Logger.error(`Could not read original file for repair: ${e.message}`);
                    return { success: false, error: "Could not read original file" };
                }
            }

            // Perform AI Repair with Timeout Protection
            return await vscode.window.withProgress({
                location: vscode.ProgressLocation.Notification,
                title: isCrossFile 
                    ? `Lollms: Re-targeting misplaced patch from ${path.basename(sanitizedFilePath)} to ${path.basename(effectiveTargetPath)}...` 
                    : `Lollms: Repairing block for ${sanitizedFilePath}...`,
                cancellable: true
            }, async (progress, token) => {
                const abortController = new AbortController();
                const timeout = setTimeout(() => abortController.abort(), 60000); // 60s timeout guard
                token.onCancellationRequested(() => {
                    clearTimeout(timeout);
                    abortController.abort();
                });

                const repairPrompt = `### 🛑 SEARCH/REPLACE FAILURE REPORT
The following patch failed to apply to \`${sanitizedFilePath}\`.

**FAILING SEARCH BLOCK:**
\`\`\`
${failingHunk}
\`\`\`

**ACTUAL DISK CONTENT (GROUND TRUTH):**
\`\`\`
${originalFileContent}
\`\`\`

**INSTRUCTIONS FOR REPAIR:**
1. Your SEARCH block was NOT an exact match of the lines currently in the file.
2. Check for exact indentation, whitespace, quotes, and punctuation.
3. **NEVER WRITE VERY LONG PATCHES**: Keep SEARCH/REPLACE blocks very short and focused (1 to 5 lines of modification with minimal 1-2 line context).
4. **USE SYMBOL REPLACEMENT FOR EXTENSIVE CHANGES**: If many changes are required across a function, class, or method, output a targeted symbol replacement instead of a long patch:
   \`<file path="${sanitizedFilePath}" action="update_symbol" symbol="SymbolName">\` (or \`\`\`language:${sanitizedFilePath}:SymbolName\`).
5. Provide the CORRECTED block. Include 1-2 lines of unchanged context in the SEARCH block to guarantee a unique match.
6. Output **ONLY** the corrected block. Do not wrap in markdown or conversation.
`;

                try {
                    const model = discussion?.model || services.lollmsAPI.getModelName();
                    const response = await activeApi.sendChat([
                        { role: 'system', content: "You are a surgical code repair engine. Output ONLY a valid Aider-style Search/Replace block." },
                        { role: 'user', content: repairPrompt }
                    ], null, abortController.signal, model, { thinking: false });

                    clearTimeout(timeout);
                    if (token.isCancellationRequested || abortController.signal.aborted) {
                        return { success: false, error: "Repair cancelled." };
                    }

                    const cleanResponse = stripThinkingTags(response);

                    // Extract the fixed block from the response
                    let fixedBlock = "";
                    const startTag = "<<<<<<< SEARCH";
                    const endTag = ">>>>>>> REPLACE";
                    const startIdx = cleanResponse.indexOf(startTag);
                    const endIdx = cleanResponse.indexOf(endTag);

                    if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
                        fixedBlock = cleanResponse.substring(startIdx, endIdx + endTag.length);
                    } else {
                        const match = cleanResponse.match(/```(?:\w+)?\r?\n([\s\S]*?)\r?\n```/);
                        fixedBlock = match ? match[1].trim() : cleanResponse.trim();
                    }

                    if (fixedBlock && fixedBlock.includes("<<<<<<< SEARCH")) {
                        // Update the message content in persistent discussion memory
                        if (discussion && activePanel) {
                            const msg = discussion.messages.find((m: any) => m.id === messageId);
                            if (msg && typeof msg.content === 'string') {
                                const updatedContent = msg.content.replace(failingHunk, fixedBlock);
                                await activePanel.updateMessageContent(messageId, updatedContent);
                            }
                        } else if (CompanionPanel.currentPanel?.chatHistory) {
                            const compMsg = [...CompanionPanel.currentPanel.chatHistory].reverse().find((m: any) => m.role === 'assistant');
                            if (compMsg && typeof compMsg.content === 'string') {
                                compMsg.content = compMsg.content.replace(failingHunk, fixedBlock);
                                CompanionPanel.currentPanel.updateContent(compMsg.content, "");
                            }
                        }

                        vscode.window.showInformationMessage("Block repaired. Applying corrected patch...");
                        const applyResult = await vscode.commands.executeCommand('lollms-vs-coder.replaceCode', sanitizedFilePath, fixedBlock, activePanel, messageId, { 
                            ...options, 
                            silent: options?.silent ?? false,
                            autoSave: options?.autoSave ?? false,
                            undo: false 
                        }) as any;

                        // Ensure UI updates to clear spinners
                        if (activePanel?._panel?.webview) {
                            activePanel._panel.webview.postMessage({
                                command: 'applyAllResult',
                                messageId: messageId,
                                filePath: sanitizedFilePath,
                                blockIndex: options?.blockIndex,
                                hunkIndex: options?.hunkIndex,
                                blockId: options?.blockId,
                                success: applyResult?.success ?? false,
                                alreadyApplied: applyResult?.success ?? false,
                                error: applyResult?.error
                            });
                        }

                        return applyResult;
                    } else {
                        vscode.window.showWarningMessage("Lollms: The AI suggested a fix but the response format was unrecognizable.");
                        activePanel._panel.webview.postMessage({
                            command: 'applyAllResult',
                            messageId: messageId,
                            filePath: sanitizedFilePath,
                            blockIndex: options?.blockIndex,
                            hunkIndex: options?.hunkIndex,
                            blockId: options?.blockId,
                            success: false,
                            error: "AI repair produced unrecognizable format."
                        });
                        return { success: false, error: "AI repair produced invalid format" };
                    }
                } catch (err: any) {
                    clearTimeout(timeout);
                    vscode.window.showErrorMessage(`Repair failed: ${err.message}`);
                    activePanel._panel.webview.postMessage({
                        command: 'applyAllResult',
                        messageId: messageId,
                        filePath: sanitizedFilePath,
                        blockIndex: options?.blockIndex,
                        hunkIndex: options?.hunkIndex,
                        blockId: options?.blockId,
                        success: false,
                        error: err.message
                    });
                    return { success: false, error: `Repair failed: ${err.message}` };
                }
            });
        }

        // Multi-root aware resolution
        const resolution = await services.contextManager.resolveWorkspaceFromPath(sanitizedFilePath);
        if (!resolution || !resolution.uri) {
            Logger.error(`Resolution failed for path: ${sanitizedFilePath}`);
            return { 
                success: false, 
                error: "Invalid path or workspace not found",
                messageId: messageId,
                blockIndex: options?.blockIndex,
                hunkIndex: options?.hunkIndex,
                filePath: sanitizedFilePath
            };
        }

        const { uri: fileUri } = resolution;

        // Standardize on using the TextDocument throughout the whole command
        let document: vscode.TextDocument;
        let fileExists = true;
        try {
            document = await vscode.workspace.openTextDocument(fileUri);
        } catch (e) {
            fileExists = false;
        }

        if (!fileExists) {
            // A search/replace patch CANNOT be applied to a non-existent file unless it represents a new file creation with empty search block
            const normalizedContent = normalizeAiderContent(content);
            const parsedHunks = parseAiderHunks(normalizedContent);
            const canCreateNew = parsedHunks.length === 1 && parsedHunks[0].searchPart.trim() === "" && parsedHunks[0].replacePart.trim().length > 0;

            if (!canCreateNew) {
                Logger.warn(`replaceCode: Target file does not exist for patch: ${sanitizedFilePath}`);
                return {
                    success: false,
                    error: `File not found: "${sanitizedFilePath}". Cannot apply search/replace patch to a non-existent file.`,
                    messageId: messageId,
                    blockIndex: options?.blockIndex,
                    hunkIndex: options?.hunkIndex,
                    filePath: sanitizedFilePath
                };
            }

            // Only create the file if it's genuinely a new file creation
            const parentDir = path.dirname(fileUri.fsPath);
            await vscode.workspace.fs.createDirectory(vscode.Uri.file(parentDir));
            await vscode.workspace.fs.writeFile(fileUri, Buffer.from('', 'utf8'));
            document = await vscode.workspace.openTextDocument(fileUri);
        }

        const normalizedContent = normalizeAiderContent(content);
        const parsedHunks = parseAiderHunks(normalizedContent);
        let matches: string[][] = parsedHunks.map(h => [h.fullMatch, h.searchPart, h.replacePart]);

        if (matches.length === 0) {
            const permissiveRegex = /<<<<<<< SEARCH([\s\S]*?)=======([\s\S]*?)>>>>>>> REPLACE/g;
            const rawMatches = [...normalizedContent.matchAll(permissiveRegex)];
            if (rawMatches.length > 0) {
                matches = rawMatches.map(m => [m[0], m[1].replace(/^\r?\n/, '').replace(/\r?\n$/, ''), m[2].replace(/^\r?\n/, '').replace(/\r?\n$/, '')]);
            } else {
                // Fallback for search-only blocks emitted by LLMs intending code deletion
                const searchOnlyRegex = /<<<<<<< SEARCH\r?\n([\s\S]*?)\r?\n>>>>>>> REPLACE/g;
                const searchOnlyMatches = [...normalizedContent.matchAll(searchOnlyRegex)];
                if (searchOnlyMatches.length > 0) {
                    matches = searchOnlyMatches.map(m => [m[0], m[1].replace(/^\r?\n/, '').replace(/\r?\n$/, ''), '']);
                } else {
                    if (!options?.silent) vscode.window.showErrorMessage("No valid Search/Replace blocks found.");
                    return { success: false, error: "Invalid Aider block format: Markers must be on their own lines." };
                }
            }
        }

        if (options?.hunkIndex !== undefined && matches[options.hunkIndex]) {
            matches = [matches[options.hunkIndex]];
        }
        
        try {
            // Force a refresh of the document in case it was modified by a previous hunk in a bulk operation
            try {
                document = await vscode.workspace.openTextDocument(fileUri);
            } catch (openErr) {
                return { 
                    success: false, 
                    error: "Could not open file for editing.",
                    messageId: messageId,
                    blockIndex: options?.blockIndex,
                    hunkIndex: options?.hunkIndex,
                    filePath: sanitizedFilePath
                };
            }

            if (options?.autoSave && document.isDirty) {
                await document.save();
            }

            const originalContent = document.getText();
            await openDiffView(fileUri, originalContent, true); // Snapshot for diffs

            let currentContent = originalContent;
            let applyCount = 0;
            let firstChangeLine: number | undefined;
            const errors: string[] = [];
            const succeededHunks: number[] = [];
            const failedHunks: { index: number; error: string }[] = [];
            const isSingleHunkRequested = options?.hunkIndex !== undefined && matches.length === 1;

            for (let i = 0; i < matches.length; i++) {
                const match = matches[i];
                const originalHunkIndex = isSingleHunkRequested ? options!.hunkIndex! : i;
                // SWAP logic for Undo
                const searchCode = (isUndo ? match[2] : match[1]) || "";
                const replaceCode = (isUndo ? match[1] : match[2]) || "";

                // Capture the location of the FIRST match for scrolling
                if (i === 0 && !options?.silent) {
                    const range = findBlockRange(document, searchCode);
                    if (range) {
                        firstChangeLine = document.positionAt(range.start).line;
                    }
                }

                // --- SPECIAL CASE: EMPTY SEARCH BLOCK ---
                if (searchCode.trim() === "") {
                    if (!fileExists && applyCount === 0) {
                        currentContent = replaceCode;
                        applyCount++;
                        succeededHunks.push(originalHunkIndex);
                        continue;
                    } else if (originalContent.trim() === "") {
                        currentContent = replaceCode;
                        applyCount++;
                        succeededHunks.push(originalHunkIndex);
                        continue;
                    } else {
                        const errMsg = `Hunk ${originalHunkIndex + 1} has an empty SEARCH block. A SEARCH block must specify the exact lines to replace in an existing file.`;
                        errors.push(errMsg);
                        failedHunks.push({ index: originalHunkIndex, error: errMsg });
                        continue;
                    }
                }

                // Idempotency check: If content is already present, count as success
                if (replaceCode.trim().length > 0 && currentContent.includes(replaceCode.trim())) {
                    applyCount++;
                    succeededHunks.push(originalHunkIndex);
                    continue; 
                }

                let result = applySearchReplace(currentContent, searchCode, replaceCode);

                // Clean line-aware deletion fallback when REPLACE is empty
                if (!result.success && replaceCode.trim() === '' && searchCode.trim().length > 0) {
                    const eol = currentContent.includes('\r\n') ? '\r\n' : '\n';
                    const normDoc = currentContent.replace(/\r\n/g, '\n');
                    const normSearch = searchCode.replace(/\r\n/g, '\n').replace(/^\n+|\n+$/g, '');
                    let idx = normDoc.indexOf(normSearch);
                    let matchLen = normSearch.length;

                    if (idx === -1) {
                        const docLines = normDoc.split('\n');
                        const searchLines = normSearch.split('\n').map(l => l.trim()).filter(l => l.length > 0);
                        if (searchLines.length > 0) {
                            for (let li = 0; li < docLines.length; li++) {
                                if (docLines[li].trim() !== searchLines[0]) continue;
                                let ok = true;
                                let docOffset = 0;
                                let lastLi = li;
                                for (let sj = 0; sj < searchLines.length; sj++) {
                                    while (li + docOffset < docLines.length && docLines[li + docOffset].trim().length === 0) docOffset++;
                                    if (li + docOffset >= docLines.length || docLines[li + docOffset].trim() !== searchLines[sj]) {
                                        ok = false;
                                        break;
                                    }
                                    lastLi = li + docOffset;
                                    docOffset++;
                                }
                                if (ok) {
                                    const prefixChars = docLines.slice(0, li).join('\n').length + (li > 0 ? 1 : 0);
                                    const blockChars = docLines.slice(li, lastLi + 1).join('\n').length;
                                    idx = prefixChars;
                                    matchLen = blockChars;
                                    break;
                                }
                            }
                        }
                    }

                    if (idx !== -1) {
                        const lineStart = normDoc.lastIndexOf('\n', idx - 1) + 1;
                        if (normDoc.slice(lineStart, idx).trim() === '') {
                            matchLen += (idx - lineStart);
                            idx = lineStart;
                        }
                        const before = normDoc.slice(0, idx);
                        let after = normDoc.slice(idx + matchLen);
                        if (after.startsWith('\n') && (before === '' || before.endsWith('\n'))) {
                            after = after.slice(1);
                        }
                        const updated = (before + after).replace(/\n/g, eol);
                        result = { success: true, result: updated, strategy: 'empty-replace-delete' } as any;
                    }
                }

                if (result.success) {
                    currentContent = result.result;
                    applyCount++;
                    succeededHunks.push(originalHunkIndex);
                    Logger.info(`[AiderMatch] Strategy '${result.strategy}' matched block ${originalHunkIndex} in ${sanitizedFilePath}`);
                } else {
                    Logger.error(`[AiderMatch] Failed all strategies for block ${originalHunkIndex} in ${sanitizedFilePath}. Error: ${result.error}`);
                    let hunkErrMsg = result.error || "Search block mismatch";

                    // 🔍 CROSS-FILE BLEED DETECTOR: Check if the SEARCH block actually belongs to another file in the context
                    const provider = services.contextManager.getContextStateProvider();
                    const otherFiles = provider ? provider.getIncludedFiles().filter(f => f.path !== sanitizedFilePath) : [];
                    let contaminatingFile: string | null = null;

                    for (const other of otherFiles) {
                        const otherCached = (services.contextManager as any)._fileContentCache?.get(other.path);
                        if (otherCached?.content && otherCached.content.includes(searchCode.trim())) {
                            contaminatingFile = other.path;
                            break;
                        }
                    }

                    if (contaminatingFile) {
                        hunkErrMsg = `CROSS-FILE CONTAMINATION DETECTED: The SEARCH block you provided for '${sanitizedFilePath}' does not exist in '${sanitizedFilePath}'. It was found inside '${contaminatingFile}'. You are patching the wrong file! Ensure your SEARCH block matches '${sanitizedFilePath}' directly.`;
                        Logger.warn(`[replaceCode] ${hunkErrMsg}`);
                    }

                    errors.push(hunkErrMsg);
                    failedHunks.push({ index: originalHunkIndex, error: hunkErrMsg });

                    // IF REPAIR IS REQUESTED (from the manual modal button)
                    if (content === "REPAIR_REQUESTED" && panel && messageId) {
                        return await vscode.window.withProgress({
                            location: vscode.ProgressLocation.Notification,
                            title: `Lollms: Repairing block for ${filePath}...`,
                            cancellable: true
                        }, async (progress, token) => {
                            const abortController = new AbortController();
                            token.onCancellationRequested(() => abortController.abort());

                            const repairPrompt = `### 🛑 SEARCH/REPLACE FAILURE REPORT
The following block failed to apply to \`${filePath}\`.

**CRITICAL ERROR:** 
"${result.error}"

**YOUR PREVIOUS ATTEMPT:**
\`\`\`
${match[0]}
\`\`\`

**ACTUAL FILE CONTENT (REFERENCE):**
\`\`\`
${originalContent}
\`\`\`

**INSTRUCTIONS FOR REPAIR:**
1. Your SEARCH block was NOT a literal, character-for-character match of the file content.
2. Check for **indentation differences** (spaces vs tabs) and **trailing whitespace**.
3. Provide the CORRECTED block. Include 2-3 lines of unchanged context in the SEARCH section to ensure a unique match.
4. Output **ONLY** the corrected \`<<<<<<< SEARCH ... >>>>>>> REPLACE\` block. Do not wrap it in other code blocks.
`;

                            try {
                                const response = await panel._lollmsAPI.sendChat([
                                    { role: 'system', content: "You are a surgical code repair engine. You only output valid Aider-style Search/Replace blocks." },
                                    { role: 'user', content: repairPrompt }
                                ], null, abortController.signal);

                                if (token.isCancellationRequested) return { success: false, error: "Cancelled" };

                                let fixedBlock = "";
                                const startTag = "<<<<<<< SEARCH";
                                const endTag = ">>>>>>> REPLACE";

                                const startIdx = response.indexOf(startTag);
                                const endIdx = response.indexOf(endTag);

                                if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
                                    fixedBlock = response.substring(startIdx, endIdx + endTag.length);
                                }

                                if (fixedBlock) {
                                    const currentDiscussion = panel.getCurrentDiscussion();
                                    if (currentDiscussion) {
                                        const msg = currentDiscussion.messages.find((m: any) => m.id === messageId);
                                        if (msg && typeof msg.content === 'string') {
                                            const updatedContent = msg.content.replace(match[0], fixedBlock);
                                            await panel.updateMessageContent(messageId, updatedContent);
                                        }
                                    }

                                    if (token.isCancellationRequested) return { success: false, error: "Cancelled" };

                                    vscode.window.showInformationMessage(vscode.l10n.t("Block repaired. Retrying apply..."));
                                    return await vscode.commands.executeCommand('lollms-vs-coder.replaceCode', sanitizedFilePath, fixedBlock, panel, messageId, { silent: true });
                                } else {
                                    vscode.window.showWarningMessage(
                                        vscode.l10n.t("Lollms: The AI suggested a fix but the response format was unrecognizable.")
                                    );
                                    return { success: false, error: "AI repair produced invalid format" };
                                }
                            } catch (err: any) {
                                vscode.window.showErrorMessage(`Repair failed: ${err.message}`);
                                return { success: false, error: `Repair failed: ${err.message}` };
                            }
                        });
                    }
                    // CONTINUATION: Do not return early. Proceed to evaluate subsequent hunks in the file.
                }
            }

            if (applyCount > 0 || errors.length > 0) {
                const wasActuallyModified = currentContent !== originalContent;

                // PERSISTENCE MANDATE: Always apply and save any succeeded hunks so valid edits are never lost
                if (wasActuallyModified) {
                    const shouldPersistDirectly = options?.silent || options?.autoSave;
                    if (shouldPersistDirectly) {
                        let persisted = false;
                        try {
                            const edit = new vscode.WorkspaceEdit();
                            const lastLine = document.lineCount > 0 ? document.lineCount - 1 : 0;
                            const fullRange = new vscode.Range(
                                new vscode.Position(0, 0),
                                document.lineAt(lastLine).range.end
                            );
                            edit.replace(fileUri, fullRange, currentContent);
                            const applied = await vscode.workspace.applyEdit(edit);
                            if (applied) {
                                const saved = await document.save();
                                if (saved) {
                                    persisted = true;
                                }
                            }
                        } catch (buffErr) {
                            Logger.warn(`replaceCode buffer edit failed, using fs fallback: ${buffErr}`);
                        }

                        // Guaranteed filesystem write fallback
                        if (!persisted) {
                            await vscode.workspace.fs.writeFile(fileUri, Buffer.from(currentContent, 'utf8'));
                            try {
                                const refreshed = await vscode.workspace.openTextDocument(fileUri);
                                await refreshed.save();
                            } catch {}
                        }

                        services.contextManager.refreshFileInCache(fileUri);
                        services.contextManager.getContextStateProvider()?.addFilesToContext([sanitizedFilePath]).catch(() => {});
                        Logger.info(`replaceCode: Persisted ${applyCount}/${matches.length} succeeded hunks to disk for ${sanitizedFilePath}`);
                    } else {
                        const discussionId = ChatPanel.currentPanel?.getCurrentDiscussion()?.id;
                        const diffMeta = {
                            discussionId,
                            messageId: messageId,
                            blockIndex: options?.blockIndex,
                            hunkIndex: options?.hunkIndex,
                            blockId: options?.blockId,
                            filePath: sanitizedFilePath
                        };
                        pendingDiffMetadata.set(fileUri.toString(), diffMeta);
                        await services.diffManager.openDiff(fileUri, currentContent, discussionId, diffMeta);
                    }
                }

                if (errors.length > 0) {
                    return { 
                        success: false, 
                        partialSuccess: applyCount > 0,
                        appliedCount: applyCount,
                        succeededHunks,
                        failedHunks,
                        error: `Match failure in ${sanitizedFilePath}: ${failedHunks.map(f => `Hunk ${f.index + 1}: ${f.error}`).join('; ')}`,
                        repaired: false,
                        messageId: messageId,
                        blockIndex: options?.blockIndex,
                        hunkIndex: options?.hunkIndex,
                        filePath: sanitizedFilePath
                    };
                }

                return { 
                    success: true, 
                    alreadyApplied: !wasActuallyModified || !!options?.autoSave,
                    succeededHunks,
                    failedHunks: []
                };
            }
                return { 
                success: false, 
                error: "Failed to apply edits to document.",
                repaired: false,
                messageId: messageId,
                blockIndex: options?.blockIndex,
                hunkIndex: options?.hunkIndex,
                filePath: sanitizedFilePath
                };

        } catch(e: any) {
            vscode.window.showErrorMessage(`Error accessing file ${filePath}: ${e.message}`);
            
            return { success: false, error: "Unexpected termination of replaceCode command." };
        }
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.insertCode', async (filePath: string, content: string) => {
        const activeWorkspace = getActiveWorkspace();
        if (!activeWorkspace) return;
        
        const match = content.match(/<<<<([\s\S]*?)====([\s\S]*?)(?:>>>>|====|$)/);
        if (!match) {
             vscode.window.showErrorMessage("Invalid insertion block format.");
             return;
        }
        
        const contextCode = match[1].replace(/^\s*[\r\n]/, '').replace(/[\r\n]\s*$/, ''); 
        let insertCode = match[2].replace(/^\s*[\r\n]/, '').replace(/[\r\n]\s*$/, '');
        insertCode = insertCode.replace(/====$/, '').trimEnd();
        
        if (insertCode.startsWith(contextCode)) {
            insertCode = insertCode.substring(contextCode.length).trimStart();
        }

        const fileUri = vscode.Uri.joinPath(activeWorkspace.uri, filePath);
        
        try {
            let document = await vscode.workspace.openTextDocument(fileUri);
            const originalContent = document.getText();
            const range = findBlockRange(document, contextCode);
            
            if (!range) {
                vscode.window.showErrorMessage(`Could not locate context code in ${filePath}.`);
                return;
            }
            
            const insertPosIndex = range.end;
            const before = originalContent.substring(0, insertPosIndex);
            const after = originalContent.substring(insertPosIndex);
            const eol = document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
            const newFullContent = before + eol + insertCode + after;

            const edit = new vscode.WorkspaceEdit();
            edit.replace(fileUri, new vscode.Range(new vscode.Position(0, 0), document.lineAt(document.lineCount - 1).range.end), newFullContent);
            const applied = await vscode.workspace.applyEdit(edit);
            if (applied) {
                await document.save();
            }

            await openDiffView(fileUri, originalContent);

        } catch(e: any) {
            vscode.window.showErrorMessage(`Error accessing file: ${e.message}`);
        }
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.deleteCodeBlock', async (filePath: string, content: string, options?: { silent?: boolean; autoSave?: boolean; undo?: boolean; messageId?: string; blockIndex?: number; hunkIndex?: number; blockId?: string }) => {
        if (options?.undo) {
            const err = 'Undo is not supported automatically for code block deletion. Use editor undo (Ctrl+Z) or Git to restore.';
            if (!options?.silent) vscode.window.showWarningMessage(err);
            return { success: false, error: err };
        }

        const cleanPath = (filePath || '').replace(/\s*\(\d+\s*hunks?\)/i, '').trim();
        if (!isValidFilePath(cleanPath)) {
            const err = `Invalid file path: "${cleanPath}".`;
            if (!options?.silent) vscode.window.showErrorMessage(err);
            return { success: false, error: err };
        }

        const resolution = await services.contextManager.resolveWorkspaceFromPath(cleanPath);
        if (!resolution || !resolution.uri) {
            const err = `Could not resolve path: ${cleanPath}`;
            if (!options?.silent) vscode.window.showErrorMessage(err);
            return { success: false, error: err };
        }

        const fileUri = resolution.uri;
        let blocksToDelete: string[] = [];

        let raw = (content || '').replace(/^\r?\n+|\r?\n+$/g, '');
        if (/^```(?:\w+)?\r?\n([\s\S]*?)\r?\n```$/s.test(raw.trim())) {
            raw = raw.trim().replace(/^```(?:\w+)?\r?\n([\s\S]*?)\r?\n```$/s, '$1').replace(/^\r?\n+|\r?\n+$/g, '');
        }
        const deleteTagMatch = raw.trim().match(/^<delete_code\b[^>]*>([\s\S]*?)<\/delete_code>$/i);
        if (deleteTagMatch) {
            raw = deleteTagMatch[1].replace(/^\r?\n+|\r?\n+$/g, '');
        }

        if (raw.includes('<<<<<<< SEARCH')) {
            const hunks = parseAiderHunks(normalizeAiderContent(raw));
            if (hunks.length > 0) {
                blocksToDelete = hunks.map(h => h.searchPart).filter(b => b.trim().length > 0);
            } else {
                const stripped = raw
                    .replace(/<<<<<<< SEARCH\r?\n?/g, '')
                    .replace(/\r?\n?=======[\s\S]*?>>>>>>> REPLACE/g, '')
                    .replace(/\r?\n?>>>>>>> REPLACE/g, '')
                    .trim();
                if (stripped) blocksToDelete.push(stripped);
            }
        } else {
            const legacyMatch = raw.match(/<<<<([\s\S]*?)>>>>/);
            const block = legacyMatch ? legacyMatch[1].trim() : raw;
            if (block) blocksToDelete.push(block);
        }

        if (blocksToDelete.length === 0) {
            const err = `No code lines specified for deletion in ${cleanPath}.`;
            if (!options?.silent) vscode.window.showErrorMessage(err);
            return { success: false, error: err };
        }

        try {
            const document = await vscode.workspace.openTextDocument(fileUri);
            if (options?.autoSave && document.isDirty) {
                await document.save();
            }
            const originalContent = document.getText();
            const eol = originalContent.includes('\r\n') ? '\r\n' : '\n';
            let updatedNorm = originalContent.replace(/\r\n/g, '\n');

            for (const block of blocksToDelete) {
                const normBlock = block.replace(/\r\n/g, '\n').replace(/^\n+|\n+$/g, '');
                let idx = updatedNorm.indexOf(normBlock);
                let matchLen = normBlock.length;

                if (idx === -1) {
                    const docLines = updatedNorm.split('\n');
                    const searchLines = normBlock.split('\n').map(l => l.trim()).filter(l => l.length > 0);
                    if (searchLines.length > 0) {
                        for (let i = 0; i < docLines.length; i++) {
                            if (docLines[i].trim() !== searchLines[0]) continue;
                            let matched = true;
                            let docOffset = 0;
                            let lastMatched = i;
                            for (let j = 0; j < searchLines.length; j++) {
                                while (i + docOffset < docLines.length && docLines[i + docOffset].trim().length === 0) docOffset++;
                                if (i + docOffset >= docLines.length || docLines[i + docOffset].trim() !== searchLines[j]) {
                                    matched = false;
                                    break;
                                }
                                lastMatched = i + docOffset;
                                docOffset++;
                            }
                            if (matched) {
                                idx = docLines.slice(0, i).join('\n').length + (i > 0 ? 1 : 0);
                                matchLen = docLines.slice(i, lastMatched + 1).join('\n').length;
                                break;
                            }
                        }
                    }
                }

                if (idx === -1) {
                    const err = `Could not locate code to delete in ${cleanPath}.`;
                    if (!options?.silent) vscode.window.showErrorMessage(err);
                    return { success: false, error: err };
                }

                // Expand backwards to start of line if preceded only by indentation
                const lineStart = updatedNorm.lastIndexOf('\n', idx - 1) + 1;
                if (updatedNorm.slice(lineStart, idx).trim() === '') {
                    matchLen += (idx - lineStart);
                    idx = lineStart;
                }

                const before = updatedNorm.substring(0, idx);
                let after = updatedNorm.substring(idx + matchLen);
                if (after.startsWith('\n') && (before === '' || before.endsWith('\n'))) {
                    after = after.substring(1);
                }
                updatedNorm = before + after;
            }

            const newFullContent = updatedNorm.replace(/\n/g, eol);
            if (options?.silent || options?.autoSave) {
                const edit = new vscode.WorkspaceEdit();
                const lastLine = document.lineCount > 0 ? document.lineCount - 1 : 0;
                edit.replace(fileUri, new vscode.Range(new vscode.Position(0, 0), document.lineAt(lastLine).range.end), newFullContent);
                const applied = await vscode.workspace.applyEdit(edit);
                if (applied) {
                    await document.save();
                } else {
                    await vscode.workspace.fs.writeFile(fileUri, Buffer.from(newFullContent, 'utf8'));
                }
                services.contextManager.refreshFileInCache(fileUri);
                services.contextManager.getContextStateProvider()?.addFilesToContext([cleanPath]).catch(() => {});
                return { success: true, alreadyApplied: true };
            } else {
                const discussionId = ChatPanel.currentPanel?.getCurrentDiscussion()?.id;
                const diffMeta = {
                    discussionId,
                    messageId: options?.messageId,
                    blockIndex: options?.blockIndex,
                    hunkIndex: options?.hunkIndex,
                    blockId: options?.blockId,
                    filePath: cleanPath
                };
                pendingDiffMetadata.set(fileUri.toString(), diffMeta);
                await services.diffManager.openDiff(fileUri, newFullContent, discussionId, diffMeta);
                return { success: true, alreadyApplied: false };
            }
        } catch (e: any) {
            if (!options?.silent) vscode.window.showErrorMessage(`Error deleting code in ${cleanPath}: ${e.message}`);
            return { success: false, error: e.message };
        }
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.renameFile', async (oldPath: string, newPath: string) => {
        const activeWorkspace = getActiveWorkspace();
        if (!activeWorkspace) return;
        const oldUri = vscode.Uri.joinPath(activeWorkspace.uri, oldPath);
        const newUri = vscode.Uri.joinPath(activeWorkspace.uri, newPath);
        try {
            const edit = new vscode.WorkspaceEdit();
            edit.renameFile(oldUri, newUri, { overwrite: false });
            if (await vscode.workspace.applyEdit(edit)) {
                vscode.window.showInformationMessage(`Renamed ${oldPath} to ${newPath}`);
            } else {
                vscode.window.showErrorMessage(`Failed to rename ${oldPath}. Check if file exists.`);
            }
        } catch (e: any) {
            vscode.window.showErrorMessage(`Error renaming file: ${e.message}`);
        }
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.deleteFile', async (pathsInput: string | string[], options?: { silent?: boolean; skipConfirm?: boolean }) => {
        const rawPaths = Array.isArray(pathsInput)
            ? pathsInput
            : String(pathsInput || '').split(/[\r\n,]+/);
        const paths = Array.from(new Set(rawPaths.map(p => p.trim().replace(/^['"`]|['"`]$/g, '')).filter(p => p && p !== '.' && p !== '..')));

        if (paths.length === 0) {
            return { success: false, cancelled: false, deletedPaths: [], failedPaths: [] };
        }

        const { isProjectFile } = require('../utils');
        const resolvedTargets: { rawPath: string; relativePath: string; uri: vscode.Uri }[] = [];
        const failedPaths: string[] = [];

        for (const p of paths) {
            if (!isValidFilePath(p) || !isProjectFile(p) || p.includes('.lollms/external_files')) {
                failedPaths.push(p);
                continue;
            }
            const res = await services.contextManager.resolveWorkspaceFromPath(p);
            if (!res || !res.folder || !vscode.workspace.getWorkspaceFolder(res.uri)) {
                failedPaths.push(p);
                continue;
            }
            if (!res.relativePath || res.relativePath === '.' || res.relativePath === '..') {
                failedPaths.push(p);
                continue;
            }
            try {
                await vscode.workspace.fs.stat(res.uri);
                resolvedTargets.push({ rawPath: p, relativePath: res.relativePath, uri: res.uri });
            } catch {
                failedPaths.push(p);
            }
        }

        if (resolvedTargets.length === 0) {
            if (!options?.silent) {
                vscode.window.showWarningMessage(`No deletable workspace files found for: ${paths.join(', ')}`);
            }
            return { success: false, cancelled: false, deletedPaths: [], failedPaths: paths };
        }

        if (!options?.skipConfirm) {
            const previewList = resolvedTargets.slice(0, 8).map(t => `• ${t.relativePath}`).join('\n');
            const moreText = resolvedTargets.length > 8 ? `\n... and ${resolvedTargets.length - 8} more` : '';
            const confirm = await vscode.window.showWarningMessage(
                `Move ${resolvedTargets.length} file(s) to Trash?\n\n${previewList}${moreText}`,
                { modal: true },
                'Move to Trash'
            );
            if (confirm !== 'Move to Trash') {
                return { success: false, cancelled: true, deletedPaths: [], failedPaths: [] };
            }
        }

        const deletedPaths: string[] = [];
        const deletedRelPaths: string[] = [];

        for (const target of resolvedTargets) {
            try {
                await vscode.workspace.fs.delete(target.uri, { recursive: true, useTrash: true });
                services.contextManager.refreshFileInCache(target.uri);
                services.contextManager.removeFilesUnderPath(target.relativePath);
                services.contextManager.markTreeDirty(true);
                deletedPaths.push(target.rawPath);
                deletedRelPaths.push(target.relativePath);
            } catch (err: any) {
                Logger.error(`Failed to delete ${target.relativePath}: ${err.message}`);
                failedPaths.push(target.rawPath);
            }
        }

        if (deletedRelPaths.length > 0) {
            const allRemoveCandidates = Array.from(new Set([...deletedPaths, ...deletedRelPaths]));
            await services.contextManager.getContextStateProvider()?.removeFiles(allRemoveCandidates);

            const openPanels = new Set<ChatPanel>();
            if (ChatPanel.currentPanel && !ChatPanel.currentPanel.isDisposed) openPanels.add(ChatPanel.currentPanel);
            ChatPanel.panels.forEach(p => { if (!p.isDisposed) openPanels.add(p); });

            for (const panel of openPanels) {
                await panel.removeFilesFromDiscussionContext(allRemoveCandidates);
                panel.updateContextAndTokens({ isBackgroundSync: false });
            }

            if (!options?.silent) {
                vscode.window.showInformationMessage(`Moved ${deletedRelPaths.length} file(s) to Trash.`);
            }
        }

        return {
            success: deletedPaths.length > 0,
            cancelled: false,
            deletedPaths,
            failedPaths
        };
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.bulkMoveFiles', async (operations: {src: string, dest: string}[]) => {
        const edit = new vscode.WorkspaceEdit();
        let validOps = 0;
        for (const op of operations) {
            const srcRes = await services.contextManager.resolveWorkspaceFromPath(op.src);
            const destRes = await services.contextManager.resolveWorkspaceFromPath(op.dest);

            if (srcRes && destRes) {
                // Ensure parent directory exists for destination
                const destDir = vscode.Uri.joinPath(destRes.uri, '..');
                await vscode.workspace.fs.createDirectory(destDir);

                edit.renameFile(srcRes.uri, destRes.uri, { overwrite: false });
                validOps++;
            }
        }
        if (validOps > 0 && await vscode.workspace.applyEdit(edit)) {
            vscode.window.showInformationMessage(`Moved/Renamed ${validOps} item(s).`);
        } else if (validOps > 0) {
            vscode.window.showErrorMessage(`Failed to apply move operations.`);
        }
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.bulkCopyFiles', async (operations: {src: string, dest: string}[]) => {
        let successCount = 0;
        for (const op of operations) {
            const srcRes = await services.contextManager.resolveWorkspaceFromPath(op.src);
            const destRes = await services.contextManager.resolveWorkspaceFromPath(op.dest);

            if (srcRes && destRes) {
                try {
                    const destDir = vscode.Uri.joinPath(destRes.uri, '..');
                    await vscode.workspace.fs.createDirectory(destDir);
                    await vscode.workspace.fs.copy(srcRes.uri, destRes.uri, { overwrite: false });
                    successCount++;
                } catch(e: any) {
                    vscode.window.showErrorMessage(`Failed to copy ${op.src} to ${op.dest}: ${e.message}`);
                }
            }
        }
        if (successCount > 0) vscode.window.showInformationMessage(`Copied ${successCount} item(s).`);
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.applyPatchContent', async (filePath: string, patchContent: string, options?: { silent?: boolean }) => {
         try {
             const activeWorkspace = getActiveWorkspace();
             if(!activeWorkspace) return { success: false, error: "No active workspace" };

             const ext = path.extname(filePath).toLowerCase();
             const readOnlyDocExts = new Set(['.pdf', '.docx', '.xlsx', '.xls', '.pptx', '.msg', '.odt', '.rtf', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.zip', '.tar', '.gz', '.exe', '.bin', '.pkl', '.onnx', '.db', '.sqlite']);
             if (readOnlyDocExts.has(ext)) {
                 const err = `🛑 Cannot apply unified diff patch to read-only document/binary file '${filePath}'.`;
                 if (!options?.silent) vscode.window.showErrorMessage(err);
                 return { success: false, error: err };
             }

             const fileUri = vscode.Uri.joinPath(activeWorkspace.uri, filePath);
             const doc = await vscode.workspace.openTextDocument(fileUri);
             const originalContent = doc.getText();

             // Parse first hunk line for scrolling
             const hunkMatch = patchContent.match(/@@ -(\d+),/);
             const firstLine = hunkMatch ? parseInt(hunkMatch[1], 10) - 1 : 0;

             try {
                // applyDiff now handles explicit saving internally
                await applyDiff(patchContent, filePath); 
                services.contextManager.refreshFileInCache(fileUri);
                services.contextManager.getContextStateProvider()?.addFilesToContext([filePath]).catch(() => {});
                if (ChatPanel.currentPanel) {
                    await ChatPanel.currentPanel.unmuteFiles([filePath]);
                    ChatPanel.currentPanel.updateContextAndTokens({ isBackgroundSync: false });
                }

                if (!options?.silent) {
                    // Scroll to the patch location
                    const editor = await vscode.window.showTextDocument(doc);
                    const pos = new vscode.Position(Math.max(0, firstLine), 0);
                    editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
                }

             } catch (diffErr: any) {
                const fixBtn = "Fix with AI";
                const selection = options?.silent ? fixBtn : await vscode.window.showErrorMessage(
                    `Failed to apply patch to ${filePath}: ${diffErr.message}`,
                    fixBtn, "Cancel"
                );

                if (selection === fixBtn && ChatPanel.currentPanel) {
                    const repairPrompt = `The following unified diff failed to apply to \`${filePath}\`.\n\n` +
                        `**Error:** ${diffErr.message}\n\n` +
                        `**Original File Content:**\n\`\`\`\n${originalContent}\n\`\`\`\n\n` +
                        `**Your failing patch:**\n\`\`\`diff\n${patchContent}\n\`\`\`\n\n` +
                        `Please fix your code. Keep patches very short and focused (1-5 lines). If making many changes in a function/class, use symbol replacement.`;
                    
                    await ChatPanel.currentPanel.sendMessage({ role: 'user', content: repairPrompt });
                    return { success: false, error: "AI repair requested" };
                }
                throw diffErr;
             }
             
             if (!options?.silent) {
                await openDiffView(fileUri, originalContent);
                vscode.window.showInformationMessage(`Patch applied successfully to ${filePath}. Review changes.`);
             }
             return { success: true };
         } catch (e: any) {
             return { success: false, error: e.message };
         }
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.verifyHunks', async (changes: any[]): Promise<Record<string, 'applied' | 'ready' | 'incompatible'>> => {
        const activeWorkspace = getActiveWorkspace();
        if (!activeWorkspace) return {};

        const results: Record<string, 'applied' | 'ready' | 'incompatible'> = {};

        for (const change of changes) {
            const fileUri = vscode.Uri.joinPath(activeWorkspace.uri, change.path);
            const key = `${change.blockIndex}-${change.hunkIndex ?? 'full'}`;
            
            try {
                const doc = await vscode.workspace.openTextDocument(fileUri);
                const currentContent = doc.getText();
                const normalizedDoc = currentContent.replace(/\s+/g, ' ').trim();

                const rawContent = change.content || "";
                const isAider = rawContent.includes('<<<<<<< SEARCH');

                if (isAider) {
                    const normalizedRaw = normalizeAiderContent(rawContent);
                    const hunks = parseAiderHunks(normalizedRaw);
                    const matches = hunks.map((h: any) => [h.fullMatch, h.searchPart, h.replacePart]);
                    
                    // If verifying a specific hunk from the list
                    if (change.hunkIndex !== undefined && matches[change.hunkIndex]) {
                        const searchPart = matches[change.hunkIndex][1].replace(/\s+/g, ' ').trim();
                        const replacePart = matches[change.hunkIndex][2].replace(/\s+/g, ' ').trim();

                        if (normalizedDoc.includes(replacePart)) {
                            results[key] = 'applied';
                        } else if (normalizedDoc.includes(searchPart) || searchPart === "") {
                            results[key] = 'ready';
                        } else {
                            results[key] = 'incompatible';
                        }
                    } else {
                        // Verifying whole block: all hunks must be applied to be 'applied'
                        let allApplied = true;
                        let allReady = true;

                        for (const match of matches) {
                            const s = match[1].replace(/\s+/g, ' ').trim();
                            const r = match[2].replace(/\s+/g, ' ').trim();
                            if (!normalizedDoc.includes(r)) allApplied = false;
                            if (!normalizedDoc.includes(s) && s !== "") allReady = false;
                        }

                        if (allApplied) results[key] = 'applied';
                        else if (allReady) results[key] = 'ready';
                        else results[key] = 'incompatible';
                    }
                } else if (change.type === 'delete_code') {
                    const cleanTarget = rawContent.replace(/```\w*\n?/, '').replace(/\n?```$/, '').replace(/\s+/g, ' ').trim();
                    if (!cleanTarget || !normalizedDoc.includes(cleanTarget)) {
                        results[key] = 'applied';
                    } else {
                        results[key] = 'ready';
                    }
                } else {
                    // Full file or snippet check
                    const cleanTarget = rawContent.replace(/```\w*\n?/, '').replace(/\n?```$/, '').replace(/\s+/g, ' ').trim();
                    if (normalizedDoc.includes(cleanTarget)) {
                        results[key] = 'applied';
                    } else {
                        results[key] = 'ready'; // Snippets are usually ready to be inserted
                    }
                }
            } catch {
                results[key] = 'incompatible';
            }
        }
        return results;
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.setEntryPoint', async (targetPath?: string) => {
        const activeWorkspace = getActiveWorkspace();
        if (!activeWorkspace) {
            vscode.window.showErrorMessage("No active workspace found.");
            return;
        }

        let entryPath = targetPath;
        if (!entryPath) {
            const uris = await vscode.window.showOpenDialog({
                canSelectMany: false,
                openLabel: 'Select Main Entry Point',
                title: 'Set Project Launch File',
                filters: { 'Scripts': ['py', 'js', 'ts', 'sh', 'bat', 'ps1', 'exe'] }
            });
            if (uris && uris[0]) {
                entryPath = vscode.workspace.asRelativePath(uris[0]);
            }
        }

        if (!entryPath) return;

        try {
            const launchJsonPath = vscode.Uri.joinPath(activeWorkspace.uri, '.vscode', 'launch.json');
            let launchConfig: any = { version: '0.2.0', configurations: [] };

            try {
                const content = await vscode.workspace.fs.readFile(launchJsonPath);
                launchConfig = JSON.parse(content.toString());
            } catch (e) {
                await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(activeWorkspace.uri, '.vscode'));
            }

            if (!launchConfig.configurations || !Array.isArray(launchConfig.configurations)) {
                launchConfig.configurations = [];
            }

            const ext = path.extname(entryPath).toLowerCase();
            let type = 'node';
            if (ext === '.py') type = 'python';
            else if (ext === '.sh' || ext === '.bat' || ext === '.ps1') type = 'bashdb';

            const newConfig = {
                name: `Lollms: Run ${path.basename(entryPath)}`,
                request: 'launch',
                type: type,
                program: `\${workspaceFolder}/${entryPath}`,
                console: 'integratedTerminal'
            };

            const existingIndex = launchConfig.configurations.findIndex((c: any) => c.program && c.program.includes(entryPath!));
            if (existingIndex !== -1) {
                launchConfig.configurations[existingIndex] = newConfig;
            } else {
                launchConfig.configurations.unshift(newConfig);
            }

            await vscode.workspace.fs.writeFile(launchJsonPath, Buffer.from(JSON.stringify(launchConfig, null, 4), 'utf8'));
            vscode.window.showInformationMessage(`Main entry point set to: ${entryPath}`);
            return entryPath;
        } catch (e: any) {
            vscode.window.showErrorMessage(`Failed to set entry point: ${e.message}`);
        }
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.executeProject', async () => {
        const activeWorkspace = getActiveWorkspace();
        if (!activeWorkspace) return;

        const launchConfig = vscode.workspace.getConfiguration('launch', activeWorkspace.uri);
        const configs = launchConfig.get<any[]>('configurations');

        if (!configs || configs.length === 0) {
            const setup = await vscode.window.showInformationMessage(
                "No launch configurations found. Would you like to select a main file to run?",
                "Select Main File", "Cancel"
            );

            if (setup === "Select Main File") {
                const result = await vscode.commands.executeCommand<string>('lollms-vs-coder.setEntryPoint');
                if (!result) return;
            } else {
                return;
            }
        }

        const updatedConfigs = vscode.workspace.getConfiguration('launch', activeWorkspace.uri).get<any[]>('configurations');
        if (updatedConfigs && updatedConfigs.length > 0) {
            const configToRun = updatedConfigs[0];
            try {
                await vscode.debug.startDebugging(activeWorkspace, configToRun.name);
            } catch (e: any) {
                vscode.window.showErrorMessage(`Execution failed: ${e.message}`);
            }
        }
    }));
}
