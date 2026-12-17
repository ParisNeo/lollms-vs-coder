import * as vscode from 'vscode';
import * as path from 'path';
import * as os from 'os';
import { MemoryManager } from './memoryManager';
import { execSync } from 'child_process';
import { PromptTemplates } from './promptTemplates';
import { sanitizeDisabledProtocolMentions } from './system_prompts/protocolSanitizer';
import { Logger } from './logger';
import * as crypto from 'crypto';





export function stripLibrarianReferences(text: string): string {
    if (!text || typeof text !== 'string') return '';
    return text
        .replace(/<plan\b[^>]*>[\s\S]*?<\/plan>/gi, '')
        .replace(/<findings\b[^>]*>[\s\S]*?<\/findings>/gi, '')
        .replace(/<librarian_report\b[^>]*>[\s\S]*?<\/librarian_report>/gi, '')
        .replace(/<details\b[^>]*class=["'][^"']*librarian[^"']*["'][\s\S]*?<\/details>/gi, '')
        .replace(/<(?:librarian|ask_librarian|consult_librarian|governor|ask_governor)\b[^>]*>[\s\S]*?<\/(?:librarian|ask_librarian|consult_librarian|governor|ask_governor)>/gi, '')
        .replace(/<librarian_off\b[^>]*>[\s\S]*?<\/librarian_off>/gi, '')
        .replace(/<librarian_decision\b[^>]*>[\s\S]*?<\/librarian_decision>/gi, '')
        .split('\n')
        .filter(line => !/\b(?:librarian|ask_librarian|consult_librarian|governor|ask_governor)\b/i.test(line))
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}






/**
 * HARDEN WORKSPACE PROTOCOL
 * Programmatically forces VS Code tools (isort, pylance, search) to ignore .lollms internal data.
 * This prevents the 'isort crash' loop during rapid file operations.
 */
export async function hardenWorkspace(folder: vscode.WorkspaceFolder): Promise<void> {
    const config = vscode.workspace.getConfiguration(undefined, folder.uri);

    // 1. Files & Search Exclusion
    const filesToExclude = config.get<Record<string, boolean>>('files.exclude') || {};
    const searchToExclude = config.get<Record<string, boolean>>('search.exclude') || {};

    // Aggressively append all build, environmental, and hidden directory patterns to VS Code's indexers
    const targetExcludes = [
        '**/.lollms/**',
        '**/.git/**',
        '**/.vscode/**',
        '**/node_modules/**',
        '**/venv/**',
        '**/.venv/**',
        '**/env/**',
        '**/.env/**',
        '**/dist/**',
        '**/build/**',
        '**/bin/**',
        '**/obj/**',
        '**/target/**',
        '**/.*/**' // Blocks all hidden dot-folders/files completely
    ];

    targetExcludes.forEach(pattern => {
        filesToExclude[pattern] = true;
        searchToExclude[pattern] = true;
    });

    // 2. Python Language Server Hardening
    const pythonExclude = ['**/.lollms/**', '**/venv/**', '**/node_modules/**', '**/.*/**'];

    try {
        await Promise.all([
            config.update('files.exclude', filesToExclude, vscode.ConfigurationTarget.WorkspaceFolder),
            config.update('search.exclude', searchToExclude, vscode.ConfigurationTarget.WorkspaceFolder),
            config.update('python.analysis.exclude', pythonExclude, vscode.ConfigurationTarget.WorkspaceFolder),
            config.update('python.analysis.ignore', pythonExclude, vscode.ConfigurationTarget.WorkspaceFolder),
            // BLOCK ISORT & PYLANCE FROM CRASHING
            config.update('isort.check', false, vscode.ConfigurationTarget.WorkspaceFolder),
            config.update('isort.importStrategy', 'useBundled', vscode.ConfigurationTarget.WorkspaceFolder),
            config.update('black-formatter.importStrategy', 'useBundled', vscode.ConfigurationTarget.WorkspaceFolder),
            config.update('flake8.importStrategy', 'useBundled', vscode.ConfigurationTarget.WorkspaceFolder),
            config.update('python.analysis.indexing', false, vscode.ConfigurationTarget.WorkspaceFolder),
            // Disable 'Organize Imports' on save which causes deadlocks during AI file writes
            config.update('editor.codeActionsOnSave', { "source.organizeImports": "never" }, vscode.ConfigurationTarget.WorkspaceFolder),
            // Mute linting and indexing for internal scripts to prevent host overhead
            config.update('python.linting.ignorePatterns', ['**/.lollms/**/*.py'], vscode.ConfigurationTarget.WorkspaceFolder)
        ]);
        console.log(`[Sovereign] Workspace ${folder.name} hardened against isort/analysis crashes.`);
    } catch (e) {
        console.error("[Sovereign] Failed to apply hardening:", e);
    }
}

export function getLollmsStorageUri(context: vscode.ExtensionContext, folder?: vscode.WorkspaceFolder): vscode.Uri {
    const workspaceFile = vscode.workspace.workspaceFile;

    if (workspaceFile) {
        // --- CENTRALIZED WORKSPACE MODE ---
        // Use a hash of the .code-workspace path to create a unique, persistent folder in user home
        const wsHash = crypto.createHash('md5').update(workspaceFile.toString()).digest('hex').substring(0, 12);
        const homeDir = vscode.Uri.file(os.homedir());
        const storageUri = vscode.Uri.joinPath(homeDir, '.lollms', 'workspaces', wsHash);

        // BACKGROUND: Update metadata so we can manage this workspace later
        const infoPath = vscode.Uri.joinPath(storageUri, 'workspace_info.json');
        const info = {
            id: wsHash,
            name: path.basename(workspaceFile.fsPath, '.code-workspace'),
            originalPath: workspaceFile.fsPath,
            lastUsed: Date.now()
        };

        // Fire and forget (don't block the UI thread)
        vscode.workspace.fs.createDirectory(storageUri).then(() => {
            vscode.workspace.fs.writeFile(infoPath, Buffer.from(JSON.stringify(info, null, 2)));
        });

        return storageUri;
        }

    // --- LOCAL PROJECT MODE ---
    // Fallback to the local .lollms folder of the requested or first folder
    const targetFolder = folder || (vscode.workspace.workspaceFolders?.[0]);
    if (targetFolder) {
        return vscode.Uri.joinPath(targetFolder.uri, '.lollms');
    }

    // --- GLOBAL FALLBACK ---
    return context.globalStorageUri;
}

export interface HerdParticipant {
    model: string;
    personality: string;
    name?: string;
    systemPrompt?: string;
    allowExecution?: boolean;
}

export interface DynamicModelEntry {
    model: string;
    description: string;
}

export interface ResponseProfile {
    id: string;
    name: string;
    description: string;
    systemPrompt: string;
    prefix?: string;
    isCustom?: boolean; // Flag to allow user overrides
}

export function isProjectFile(filePathOrItem: any): boolean {
    const p = typeof filePathOrItem === 'string' ? filePathOrItem : (filePathOrItem?.path || '');
    if (!p) return true;
    const norm = p.replace(/\\/g, '/').toLowerCase().trim();
    if (norm.includes('.lollms/scripts/') || norm.startsWith('.lollms/scripts')) {
        return true;
    }
    if (
        norm.includes('.lollms/external_files') || 
        norm.startsWith('.lollms/external_files') ||
        norm.startsWith('external/') || 
        norm.includes('/external/') ||
        norm.startsWith('http://') ||
        norm.startsWith('https://') ||
        norm.includes('.lollms/')
    ) {
        return false;
    }

    // Any absolute path outside active workspace folders is an external linked reference file
    const isAbs = /^[a-zA-Z]:[\\/]/.test(norm) || norm.startsWith('/');
    if (isAbs) {
        if (typeof vscode !== 'undefined' && vscode.workspace && Array.isArray(vscode.workspace.workspaceFolders)) {
            const isInsideAny = vscode.workspace.workspaceFolders.some(f => {
                const fPath = f.uri.fsPath.replace(/\\/g, '/').toLowerCase().trim();
                return norm === fPath || norm.startsWith(fPath + '/');
            });
            if (!isInsideAny) {
                return false;
            }
        } else {
            return false;
        }
    }

    return true;
}

export function arePathsEqual(pathA: string, pathB: string): boolean {
    if (!pathA || !pathB) return false;
    const cleanA = pathA.replace(/\\/g, '/').toLowerCase().trim().replace(/^\.?\/+/, '');
    const cleanB = pathB.replace(/\\/g, '/').toLowerCase().trim().replace(/^\.?\/+/, '');
    if (cleanA === cleanB) return true;

    // External research files must NEVER collide with project code files (e.g. .lollms/external_files/README.md vs README.md)
    const isExtA = !isProjectFile(cleanA);
    const isExtB = !isProjectFile(cleanB);
    if (isExtA !== isExtB) return false;

    // Multi-root folder namespace check (e.g. "workspaceName/path/file.ts" vs "path/file.ts")
    if (cleanA.includes('/') && !cleanB.includes('/')) {
        const partsA = cleanA.split('/');
        return partsA[partsA.length - 1] === cleanB && partsA.slice(1).join('/') === cleanB;
    }
    if (cleanB.includes('/') && !cleanA.includes('/')) {
        const partsB = cleanB.split('/');
        return partsB[partsB.length - 1] === cleanA && partsB.slice(1).join('/') === cleanA;
    }

    return false;
}

export const SYSTEM_RESPONSE_PROFILES: ResponseProfile[] = [
    {
        id: 'balanced',
        name: 'Balanced (Standard)',
        description: 'Standard coding assistant with balanced explanations and verified code implementation.',
        systemPrompt: 'Be a balanced, helpful software engineering assistant. Provide clear explanations alongside verified code implementations.'
    },
    {
        id: 'structured',
        name: 'Structured (Step-by-Step)',
        description: 'Breaks complex tasks down with structured planning, step-by-step reasoning, and phased code delivery.',
        systemPrompt: 'Structure your answers methodically with clear planning, bulleted steps, and phased code blocks.'
    },
    {
        id: 'minimalist',
        name: 'Minimalist (Code-Only)',
        description: 'Extremely concise with minimal conversational prose. Delivers code blocks immediately.',
        systemPrompt: 'Be extremely concise. Minimize conversational chatter and deliver production-ready code blocks directly.'
    },
    {
        id: 'code_expert',
        name: 'Code Expert & Architecture',
        description: 'In-depth architectural analysis, design patterns, invariant checks, and production-grade implementations.',
        systemPrompt: 'Focus deeply on system architecture, design patterns, and defensive programming with production-grade code.'
    }
];

/**
 * 🚀 THE SOURCE OF TRUTH (Deactivates Cache)
 * These prompts are defined in code. Even if settings.json has old versions,
 * the extension logic will use these unless the user explicitly creates a custom profile.
 */
export { 
    UserPreferenceProfile, 
    DEFAULT_USER_PREFERENCE_PROFILES, 
    getUserPreferenceProfiles, 
    saveUserPreferenceProfile 
} from './registries/profiles';

export interface DiscussionCapabilities {
    profileType?: 'vibe' | 'agentic';
    workerType?: 'builder' | 'worker';
    sparqlEnabled?: boolean;
    generationFormats: {
        fullFile: boolean;
        partialFormat: 'aider' | 'diff';
    };
    autoApply: boolean;
    allowCodeExecution?: boolean;
    autoExecuteScouting?: boolean;
    autoExecuteCode?: boolean;
    requireExplicitEndTag?: boolean;
    autoMaxRounds?: number;
    allowRequestMoreRounds?: boolean;
    maxRequestMoreRoundsCap?: number;
    waypointInterval?: number;
    autoFix: boolean;
    autoBranch: boolean;
    maxFixRetries: number;
    thinkingMode: boolean;
    thinkingBudget?: number;
    forceFullCode: boolean;
    allowedFormats: {
        fullFile: boolean;
        insert: boolean;
        replace: boolean;
        delete: boolean;
    };
    responseProfileId: string;
    language: string;
    voice?: string;
    explainCode: boolean;
    addPedagogicalInstruction: boolean;
    forceFullCodePath: boolean;
    fileRename: boolean;
    fileDelete: boolean;
    fileSelect: boolean;
    fileReset: boolean;
    imageGen: boolean;
    enableImages: boolean;
    enableTTS?: boolean;
    enableSTT: boolean;
    useImageModeForDocs: boolean;
    webSearch: boolean;
    distillWebResults: boolean;
    antiPromptInjection: boolean;
    searchInCacheFirst: boolean;
    clipboardInsertRole: 'user' | 'assistant';
    searchSources: {
        google: boolean;
        arxiv: boolean;
        wikipedia: boolean;
        stackoverflow: boolean;
        youtube: boolean;
        github: boolean;
    };
    gitWorkflow: boolean;
    gitCommit?: boolean;

    // --- UPDATED HERD CONFIG ---
    herdMode: boolean;
    herdParallelGeneration: boolean;
    herdPreAnswerCount: number;
    herdPostAnswerCount: number;
    herdOrchestratorModel?: string;      // The leader/planner model
    herdParticipantModels?: string[];    // List of model names participating
    herdCriticEnabled?: boolean;         // Optional critique step
    // ---------------------------

    multiAgentMode?: boolean;
    multiAgentMaxRounds?: number;
    multiAgentMaxParallel?: number;
    multiAgentBuildOnSite?: boolean;

    includeGitInfo?: boolean;
    agentMode: boolean;
    agentSecurityLevel?: 'strict' | 'guarded' | 'relaxed';
    agentAuthorizedFamilies?: string[];
    agentAllowAll?: boolean;
    agentUnauthorizedAction?: 'ask' | 'refuse';
    dynamicMode?: boolean; // Added for live in-chat multi-turn tools loop
    debugMode: boolean;
    verifierMode: boolean;
    testMode: boolean;
    documentationMode: boolean;
    gitAutoWorkflow: boolean;
    maxDebugSteps: number;
    toolPolicies?: Record<string, 'disabled' | 'manual' | 'autonomous'>;
    selectedFolders?: string[];
    contextAggression: 'respect' | 'none' | 'minimal' | 'signatures';
    tokenEconomyMode: boolean;
    sparseMode?: boolean;
    projectMemoryEnabled: boolean;
    enableTemperature?: boolean; // Added to enable/disable temperature control override
    temperature?: number; // Optional temperature value
    enableMaxTokens?: boolean; // Added to enable/disable maximum generation tokens override
    maxTokens?: number; // Optional maximum tokens to generate
    reasoningEffort?: 'none' | 'low' | 'medium' | 'high' | 'max'; // Added reasoning effort configuration (default low)
    ttftTimeout: number;
    interTokenTimeout: number;
    contextGovernorThreshold: number; // Trigger threshold percentage (0-100)
    contextGovernorTargetThreshold?: number; // Objective threshold percentage to reach (0-100)
    contextGovernorMaxRounds?: number; // Maximum internal tool rounds per consultation (default 15)
    librarianDebateTurns?: number; // Maximum conversational turns between Worker and Librarian (default 2)
    contextGovernorEnabled?: boolean; // New key
    contextGovernorPermanentPruning?: boolean; // New key
    enableSymbolMode?: boolean; // New key
    useLibrarian?: boolean; // Controlled by automation toggle: whether to run Context Librarian before coding
    ignoreContextSize?: boolean; // Ignore context size limit in Context Librarian (keep all task files loaded)
    userPreferences?: string; // Custom user preferences and coding guidelines injected into system prompt
    userPreferenceProfileId?: string; // Selected user preference profile ID
    isExport?: boolean; // True when exporting context & prompt for external clipboard use
    mutedFiles?: string[];
    folderSettings?: Record<string, { tree?: boolean; content?: boolean }>;
    preciseTokenization?: boolean;
    disableProjectContext?: boolean;
    includedFiles?: any[];
    guiState?: {
        agentBadge: boolean;
        dynamicBadge?: boolean;
        herdBadge: boolean;
        webSearchBadge?: boolean;
        testBadge?: boolean;
        docsBadge?: boolean;
    };
}

export async function getAvailableShells(): Promise<string[]> {
    const shells: string[] = [];
    const platform = os.platform();

    if (platform === 'win32') {
        shells.push('powershell', 'cmd');
        try { execSync('pwsh --version', { stdio: 'ignore' }); shells.push('pwsh'); } catch {}
        try { execSync('bash --version', { stdio: 'ignore' }); shells.push('bash'); } catch {}
        try { execSync('wsl --list', { stdio: 'ignore' }); shells.push('wsl'); } catch {}
    } else {
        shells.push('sh');
        try { execSync('bash --version', { stdio: 'ignore' }); shells.push('bash'); } catch {}
        try { execSync('zsh --version', { stdio: 'ignore' }); shells.push('zsh'); } catch {}
        try { execSync('fish --version', { stdio: 'ignore' }); shells.push('fish'); } catch {}
        try { execSync('pwsh --version', { stdio: 'ignore' }); shells.push('pwsh'); } catch {}
    }

    return shells;
}

function levenshtein(a: string, b: string): number {
    if (a.length === 0) return b.length;
    if (b.length === 0) return a.length;

    const matrix = [];

    // increment along the first column of each row
    for (let i = 0; i <= b.length; i++) {
        matrix[i] = [i];
    }

    // increment each column in the first row
    for (let j = 0; j <= a.length; j++) {
        matrix[0][j] = j;
    }

    // Fill in the rest of the matrix
    for (let i = 1; i <= b.length; i++) {
        for (let j = 1; j <= a.length; j++) {
            if (b.charAt(i - 1) == a.charAt(j - 1)) {
                matrix[i][j] = matrix[i - 1][j - 1];
            } else {
                matrix[i][j] = Math.min(matrix[i - 1][j - 1] + 1, // substitution
                    Math.min(matrix[i][j - 1] + 1, // insertion
                        matrix[i - 1][j] + 1)); // deletion
            }
        }
    }

    return matrix[b.length][a.length];
}

function calculateLineSimilarity(line1: string, line2: string): number {
    const l1 = line1.trim();
    const l2 = line2.trim();
    if (l1 === l2) return 1.0;
    if (l1 === "" && l2 === "") return 1.0;
    if (l1 === "" || l2 === "") return 0.0; // One empty, one not
    
    // Quick length check optimization
    if (Math.abs(l1.length - l2.length) / Math.max(l1.length, l2.length) > 0.5) return 0.2; 
    
    const dist = levenshtein(l1, l2);
    const maxLen = Math.max(l1.length, l2.length);
    return 1.0 - (dist / maxLen);
}

/**
 * Strict validator for file paths to prevent hallucinated code snippets,
 * syntax tokens, or brackets from being treated as filenames.
 */
export function isValidFilePath(filePath: string, options?: { allowExtensionless?: boolean }): boolean {
    if (!filePath || typeof filePath !== 'string') return false;
    let clean = filePath.trim().replace(/^['"`]|['"`]$/g, '');

    // Strip symbol suffix if present (e.g. "path/to/file.ts:SymbolName")
    if (clean.includes(':') && !/^[a-zA-Z]:[\\/]/.test(clean)) {
        clean = clean.split(':')[0].trim();
    }

    // Strip leading drive letter on Windows for subsequent checks
    if (/^[a-zA-Z]:[\\/]/.test(clean)) {
        clean = clean.substring(2);
    }

    clean = clean.replace(/\\/g, '/');

    // Reject empty or very short names
    if (clean.length < 2) return false;

    // Reject if contains illegal characters for paths or code syntax artifacts
    // [ ] ( ) { } < > " ' ` ; = * ? | , ! @ $ ^ \t \n \r
    if (/[\[\](){}<>"'`;=*?|,\!@\$^\t\n\r]/.test(clean)) return false;

    // Reject whitespace inside path
    if (/\s/.test(clean)) return false;

    // Reject if ends with slash or dot (allow leading '/' for absolute paths)
    if (clean.endsWith('/') || clean.endsWith('.')) return false;

    // Reject common placeholders
    if (/^(?:block\s*\d+|file\.ext|path\/to\/file.*|filename\.ext|code_block|snippet|undefined|null|none)$/i.test(clean)) {
        return false;
    }

    const base = path.posix.basename(clean);
    if (!base || base === '.' || base === '..') return false;

    // Known extensionless files and dotfiles
    const knownFiles = new Set([
        'dockerfile', 'makefile', 'license', 'procfile', 'gemfile', 'rakefile',
        '.gitignore', '.env', '.env.example', '.vscodeignore', '.prettierrc',
        '.eslintrc', '.editorconfig', 'changelog.md', 'readme.md'
    ]);
    if (knownFiles.has(base.toLowerCase())) return true;

    if (options?.allowExtensionless) {
        if (/^(?:true|false)$/i.test(clean)) return false;
        return true;
    }

    // Must have a valid extension: .ext where ext is 1-10 alphanumeric characters
    const extMatch = base.match(/\.([a-zA-Z0-9_\-]+)$/);
    if (!extMatch) {
        return false;
    }

    const ext = extMatch[1].toLowerCase();
    if (ext.length > 10 || /^\d+$/.test(ext)) return false;

    // Reject common programming language keywords as filenames if they have no directory path
    const forbiddenBasenames = new Set([
        'def', 'class', 'function', 'return', 'import', 'export', 'from', 'const',
        'let', 'var', 'if', 'else', 'while', 'for', 'true', 'false', 'null', 'undefined',
        'dict', 'list', 'str', 'int', 'float', 'bool', 'self', 'this'
    ]);
    const baseWithoutExt = base.substring(0, base.lastIndexOf('.')).toLowerCase();
    if (!clean.includes('/') && forbiddenBasenames.has(baseWithoutExt) && (ext === 'path' || ext === 'get' || ext === 'set')) {
        return false;
    }

    return true;
}

/**
 * True when the given (already trimmed) line is SOLELY a tool-call wrapper tag
 * (Anthropic/Qwen/OpenAI XML function-calling). Examples:
 *   <parameter name="x">    </parameter>
 *   <tool_call>             </tool_call>
 *   <tool_use>              </tool_use>
 *   <invoke name="...">     </invoke>
 *   <function_calls>        </function_calls>
 *   <antml:parameter ...>   </antml:parameter>
 * Must be the ENTIRE line — mixed-content lines are left untouched (safer).
 */
function isPureToolCallWrapperTagLine(trimmed: string): boolean {
    if (!trimmed || trimmed.length < 3) return false;
    if (trimmed[0] !== '<' || trimmed[trimmed.length - 1] !== '>') return false;
    return /^<\/?(?:(?:\uFF5C|\|)DSML(?:\uFF5C|\|)\s*)?(?:parameter|invoke|tool_call|tool_use|function_call|function_calls|tool|antml:parameter|antml:invoke|antml:function_calls|antml:tool_call|antml:tool_use|calls|call)(?:\s[^<>]*)?\/?>$/i.test(trimmed);
}

/**
 * Strips leaked tool-call wrapper artifacts from text that is about to be
 * written to a file (SEARCH/REPLACE replace-blocks, or <file action="write">
 * bodies). Handles two narrow shapes only, preserving all real code:
 *   1. Pure wrapper-tag lines (e.g. `<parameter name="x">` / `</parameter>`)
 *   2. Single-line `<parameter ...>X</parameter>` wrappers   →   unwraps to `X`
 * Any line containing other content is preserved verbatim.
 */
export function stripToolCallWrapperArtifacts(text: string): string {
    if (!text) return '';
    const out: string[] = [];
    for (const line of text.split('\n')) {
        const trimmed = line.trim();
        if (trimmed && isPureToolCallWrapperTagLine(trimmed)) {
            continue;
        }
        const inlineParam = line.match(/^([ \t]*)<(?:(?:\uFF5C|\|)DSML(?:\uFF5C|\|)\s*)?parameter\b[^>]*>([\s\S]*?)<\/(?:(?:\uFF5C|\|)DSML(?:\uFF5C|\|)\s*)?parameter>[ \t]*$/i);
        if (inlineParam) {
            out.push(inlineParam[1] + inlineParam[2]);
            continue;
        }
        out.push(line);
    }
    const joined = out.join('\n');
    // Defensive: strip any residual DSML tool-call sentinel tokens (fullwidth/pipe bars)
    // that leaked from the provider into script bodies (prevents SyntaxError in temp scripts).
    return joined.replace(/[\uFF5C|]\s*DSML[\uFF5C|][^\n]*?calls?\s*>/gi, '').replace(/\n?[\uFF5C|]DSML[\uFF5C|][^\n]*/gi, '');
}

export function sanitizeAiderMarkers(text: string): string {
    if (!text) return '';
    const markerStripped = text
        .split('\n')
        .filter(line => {
            const trimmed = line.trim();
            // Match any line that is an aider search marker (case-insensitive, optional trailing notes)
            if (/^<{5,}\s*search\b/i.test(trimmed)) return false;
            // Match any line that is an aider separator marker (5 or more '=' optionally followed by comment/whitespace/notes)
            if (/^={5,}(?:\s*.*)?$/.test(trimmed)) return false;
            // Match any line that is an aider replace marker (case-insensitive, optional trailing notes)
            if (/^>{5,}\s*replace\b/i.test(trimmed)) return false;
            // Match standalone >>>>>>> or <<<<<<<
            if (/^(<{5,}|>{5,})$/.test(trimmed)) return false;
            return true;
        })
        .join('\n');
    // Defensive strip of leaked tool-call wrapper tags (Anthropic/Qwen artifact)
    return stripToolCallWrapperArtifacts(markerStripped);
}


export function normalizeAiderContent(rawBlock: string): string {
    if (!rawBlock || typeof rawBlock !== 'string') return '';

    let text = normalizePseudoFileBlocks(rawBlock).replace(/\r\n/g, '\n');

    // 1. If it already has <<<<<<< SEARCH and >>>>>>> REPLACE, normalize markers to line start
    if (text.includes('<<<<<<< SEARCH') && text.includes('>>>>>>> REPLACE')) {
        return text.replace(/^[ \t]*(<<<<<<< SEARCH|={5,}|>>>>>>> REPLACE)[ \t]*/gm, (match, marker) => {
            if (marker.startsWith('<')) return '<<<<<<< SEARCH';
            if (marker.startsWith('=')) return '=======';
            if (marker.startsWith('>')) return '>>>>>>> REPLACE';
            return match;
        });
    }

    // 2. If it has <<<<<<< SEARCH and ======= but missing closing >>>>>>> REPLACE
    if (text.includes('<<<<<<< SEARCH') && text.includes('=======')) {
        let normalized = text.replace(/^[ \t]*(<<<<<<< SEARCH|={5,})[ \t]*/gm, (match, marker) => {
            if (marker.startsWith('<')) return '<<<<<<< SEARCH';
            if (marker.startsWith('=')) return '=======';
            return match;
        });
        if (!normalized.includes('>>>>>>> REPLACE')) {
            normalized = normalized.trimEnd() + '\n>>>>>>> REPLACE';
        }
        return normalized;
    }

    // 3. If the AI emitted ONLY the ======= separator without outer markers
    const separatorRegex = /^[ \t]*={5,}[ \t]*$/m;
    if (separatorRegex.test(text)) {
        const cleanText = text.replace(/^[ \t]*>{7}\s*REPLACE[ \t]*$/gm, '').replace(/^[ \t]*<{7}\s*SEARCH[ \t]*$/gm, '');
        const parts = cleanText.split(separatorRegex);
        if (parts.length === 2) {
            const searchPart = parts[0];
            const replacePart = parts[1];
            return `<<<<<<< SEARCH\n${searchPart.trimEnd()}\n=======\n${replacePart.trimStart()}\n>>>>>>> REPLACE`;
        } else if (parts.length > 2) {
            let result = '';
            for (let i = 0; i < parts.length - 1; i += 2) {
                const s = parts[i];
                const r = parts[i + 1] || '';
                result += `<<<<<<< SEARCH\n${s.trimEnd()}\n=======\n${r.trimStart()}\n>>>>>>> REPLACE\n\n`;
            }
            return result.trim();
        }
    }

    return text;
}

/**
 * Applies a Search/Replace (Aider-style) block to content.
 * Includes indentation detection and automatic correction.
 */
export function applySearchReplace(content: string, searchBlock: string, replaceBlock: string): { success: boolean, result: string, error?: string, strategy?: string } {
    const isCrlf = content.includes('\r\n');
    const cleanUnicode = (str: string) => str.replace(/[\u00A0\u2000-\u200B\u202F\uFEFF]/g, ' ');

    const normalizedContent = cleanUnicode(content.replace(/\r\n/g, '\n'));
    let normalizedSearch = cleanUnicode(sanitizeAiderMarkers((searchBlock || "").replace(/\r\n/g, '\n')));
    let normalizedReplace = cleanUnicode(sanitizeAiderMarkers((replaceBlock || "").replace(/\r\n/g, '\n')));

    // Strip any residual marker lines AND leaked tool-call wrapper artifacts from replaceBlock
    normalizedReplace = normalizedReplace
        .split('\n')
        .filter(l => !/^<{5,}\s*search\b|^={5,}(?:\s*.*)?$|^>{5,}\s*replace\b/i.test(l.trim()))
        .filter(l => !isPureToolCallWrapperTagLine(l.trim()))
        .join('\n');

    // 1. Reject Empty Search on Existing Non-Empty Files
    if (normalizedSearch.trim() === "") {
        if (normalizedContent.trim() === "") {
            return { success: true, result: isCrlf ? normalizedReplace.replace(/\n/g, '\r\n') : normalizedReplace, strategy: 'empty_file_init' };
        }
        return {
            success: false,
            result: content,
            error: "Empty SEARCH block provided for an existing file. A SEARCH block must specify the exact lines to replace."
        };
    }

    // 2. Safe Repetition Guard
    const trimS = normalizedSearch.trim();
    const trimR = normalizedReplace.trim();
    if (trimS.length > 0 && trimR.length > 20 && !normalizedContent.includes(trimS) && normalizedContent.includes(trimR)) {
        return { success: true, result: content, strategy: 'already_applied' };
    }

    // --- TIER 1: EXACT MATCH ---
    const exactIdx = normalizedContent.indexOf(normalizedSearch);
    if (exactIdx !== -1) {
        const before = normalizedContent.substring(0, exactIdx);
        const after = normalizedContent.substring(exactIdx + normalizedSearch.length);
        const finalResult = before + normalizedReplace + after;
        return {
            success: true,
            result: isCrlf ? finalResult.replace(/\n/g, '\r\n') : finalResult,
            strategy: 'exact'
        };
    }

    // --- TIER 2 & TIER 3: LINE-BY-LINE NORMALIZED MATCHING WITH INDENTATION DELTA ---
    const contentLines = normalizedContent.split('\n');
    let searchLines = normalizedSearch.split('\n');

    // Strip leading/trailing blank lines in search block if they don't match document bounds
    while (searchLines.length > 1 && searchLines[0].trim() === '') searchLines.shift();
    while (searchLines.length > 1 && searchLines[searchLines.length - 1].trim() === '') searchLines.pop();

    const replaceLines = normalizedReplace === "" ? [] : normalizedReplace.split('\n');

    const cleanLine = (l: string) => l.replace(/\s+$/, ''); // Strip trailing whitespace only

    const candidateMatches: { index: number; isExactIndent: boolean }[] = [];

    for (let i = 0; i <= contentLines.length - searchLines.length; i++) {
        let match = true;
        let isExact = true;

        for (let j = 0; j < searchLines.length; j++) {
            const cLine = contentLines[i + j];
            const sLine = searchLines[j];

            if (cLine === undefined || sLine === undefined) {
                match = false;
                break;
            }

            if (cleanLine(cLine) !== cleanLine(sLine)) {
                isExact = false;
            }

            const cTrim = cLine.trim();
            const sTrim = sLine.trim();

            if (cTrim !== sTrim) {
                match = false;
                break;
            }
        }

        if (match) {
            candidateMatches.push({ index: i, isExactIndent: isExact });
        }
    }

    // Ambiguity Guard
    if (candidateMatches.length > 1 && searchLines.length <= 2) {
        const exactMatches = candidateMatches.filter(m => m.isExactIndent);
        if (exactMatches.length !== 1) {
            return {
                success: false,
                result: content,
                error: `Ambiguous SEARCH block: The ${searchLines.length}-line snippet matches ${candidateMatches.length} different locations in the file. Include 2-3 lines of surrounding context to specify which location to replace.`
            };
        }
    }

    const bestMatch = candidateMatches.find(m => m.isExactIndent) || candidateMatches[0];

    if (bestMatch !== undefined) {
        const i = bestMatch.index;

        let matchedFileIndent = "";
        let matchedAiIndent = "";
        for (let j = 0; j < searchLines.length; j++) {
            if (searchLines[j].trim().length > 0) {
                matchedFileIndent = contentLines[i + j].match(/^\s*/)?.[0] || "";
                matchedAiIndent = searchLines[j].match(/^\s*/)?.[0] || "";
                break;
            }
        }

        const indentDelta = matchedFileIndent.length - matchedAiIndent.length;

        const adjustedReplace = replaceLines.map(line => {
            if (line.trim().length === 0) return "";
            const currentLineIndent = line.match(/^\s*/)?.[0] || "";
            const newIndentLength = Math.max(0, currentLineIndent.length + indentDelta);
            return " ".repeat(newIndentLength) + line.trimStart();
        });

        const before = contentLines.slice(0, i);
        const after = contentLines.slice(i + searchLines.length);
        const finalResult = normalizedReplace === ""
            ? [...before, ...after].join('\n')
            : [...before, ...adjustedReplace, ...after].join('\n');

        const leaked = finalResult.split('\n').find(l => /^<{5,}\s*search\b|^={5,}(?:\s*.*)?$|^>{5,}\s*replace\b/i.test(l.trim()));
        if (leaked) {
            return {
                success: false,
                result: content,
                error: `Integrity check failed: Leaked Aider marker detected in replacement (${leaked.trim()}).`
            };
        }

        return { 
            success: true, 
            result: isCrlf ? finalResult.replace(/\n/g, '\r\n') : finalResult,
            strategy: bestMatch.isExactIndent ? 'line_by_line_exact' : 'line_by_line_indent_adjusted'
        };
    }

    // --- TIER 3.5: NON-BLANK LINE SEQUENCE MATCHING (TOLERATES INTERIOR BLANK LINE DRIFT) ---
    if (candidateMatches.length === 0) {
        const nonBlankSearch = searchLines.filter(l => l.trim().length > 0);
        if (nonBlankSearch.length > 0) {
            for (let i = 0; i < contentLines.length; i++) {
                if (contentLines[i].trim() === nonBlankSearch[0].trim()) {
                    let cIdx = i;
                    let sIdx = 0;
                    let allMatched = true;

                    while (sIdx < nonBlankSearch.length && cIdx < contentLines.length) {
                        const cTrim = contentLines[cIdx].trim();
                        if (cTrim.length === 0) {
                            cIdx++;
                            continue;
                        }
                        if (cTrim === nonBlankSearch[sIdx].trim()) {
                            sIdx++;
                            cIdx++;
                        } else {
                            allMatched = false;
                            break;
                        }
                    }

                    if (allMatched && sIdx === nonBlankSearch.length) {
                        const matchedFileIndent = contentLines[i].match(/^\s*/)?.[0] || "";
                        const matchedAiIndent = nonBlankSearch[0].match(/^\s*/)?.[0] || "";
                        const indentDelta = matchedFileIndent.length - matchedAiIndent.length;

                        const adjustedReplace = replaceLines.map(line => {
                            if (line.trim().length === 0) return "";
                            const curIndent = line.match(/^\s*/)?.[0] || "";
                            const newLen = Math.max(0, curIndent.length + indentDelta);
                            return " ".repeat(newLen) + line.trimStart();
                        });

                        const before = contentLines.slice(0, i);
                        const after = contentLines.slice(cIdx);
                        const finalResult = [...before, ...adjustedReplace, ...after].join('\n');

                        return {
                            success: true,
                            result: isCrlf ? finalResult.replace(/\n/g, '\r\n') : finalResult,
                            strategy: 'non_blank_sequence'
                        };
                    }
                }
            }
        }
    }

    // --- TIER 3.8: ELLIPSIS / WILDCARD TOLERANT MATCHING ---
    const isEllipsisLine = (l: string) => /^\s*(?:\.{3,}|#\s*\.{3,}|(?:\/\/|--|;)\s*\.{3,}|(?:\/\/|#)\s*\.\.\.\s*existing\s*code\b)/i.test(l.trim());
    if (searchLines.some(isEllipsisLine)) {
        const cleanedSearchLines = searchLines.filter(l => !isEllipsisLine(l));
        if (cleanedSearchLines.length > 0) {
            for (let i = 0; i <= contentLines.length - cleanedSearchLines.length; i++) {
                let match = true;
                for (let j = 0; j < cleanedSearchLines.length; j++) {
                    if (contentLines[i + j].trim() !== cleanedSearchLines[j].trim()) {
                        match = false;
                        break;
                    }
                }
                if (match) {
                    const matchedFileIndent = contentLines[i].match(/^\s*/)?.[0] || "";
                    const matchedAiIndent = cleanedSearchLines[0].match(/^\s*/)?.[0] || "";
                    const indentDelta = matchedFileIndent.length - matchedAiIndent.length;

                    const cleanReplaceLines = replaceLines.filter(l => !isEllipsisLine(l));
                    const adjustedReplace = cleanReplaceLines.map(line => {
                        if (line.trim().length === 0) return "";
                        const curIndent = line.match(/^\s*/)?.[0] || "";
                        const newLen = Math.max(0, curIndent.length + indentDelta);
                        return " ".repeat(newLen) + line.trimStart();
                    });

                    const before = contentLines.slice(0, i);
                    const after = contentLines.slice(i + cleanedSearchLines.length);
                    const finalResult = [...before, ...adjustedReplace, ...after].join('\n');

                    return {
                        success: true,
                        result: isCrlf ? finalResult.replace(/\n/g, '\r\n') : finalResult,
                        strategy: 'ellipsis_wildcard_matched'
                    };
                }
            }
        }
    }

    // --- TIER 4: ANCHOR-BASED FLEXIBLE MATCHING (TOLERATES INTERIOR BLANK LINES / WHITESPACE DRIFT) ---
    // If search block has 3+ lines, match non-empty first and last lines, checking interior similarity
    if (searchLines.length >= 3) {
        const firstSearchTrim = searchLines[0].trim();
        const lastSearchTrim = searchLines[searchLines.length - 1].trim();

        if (firstSearchTrim.length > 0 && lastSearchTrim.length > 0) {
            const anchorCandidates: { startIdx: number; endIdx: number }[] = [];

            for (let i = 0; i < contentLines.length; i++) {
                if (contentLines[i].trim() === firstSearchTrim) {
                    // Look ahead for matching last line within reasonable window (length ± 4 lines)
                    const minSpan = Math.max(2, searchLines.length - 3);
                    const maxSpan = searchLines.length + 3;

                    for (let span = minSpan; span <= maxSpan && (i + span - 1) < contentLines.length; span++) {
                        if (contentLines[i + span - 1].trim() === lastSearchTrim) {
                            // Check similarity of interior lines
                            const subContent = contentLines.slice(i, i + span);
                            let matchedInteriorCount = 0;
                            let nonBlankSearchCount = 0;

                            for (const sL of searchLines) {
                                const st = sL.trim();
                                if (st.length > 0) {
                                    nonBlankSearchCount++;
                                    if (subContent.some(cL => cL.trim() === st)) {
                                        matchedInteriorCount++;
                                    }
                                }
                            }

                            if (nonBlankSearchCount > 0 && (matchedInteriorCount / nonBlankSearchCount) >= 0.75) {
                                anchorCandidates.push({ startIdx: i, endIdx: i + span });
                            }
                        }
                    }
                }
            }

            if (anchorCandidates.length === 1) {
                const { startIdx, endIdx } = anchorCandidates[0];
                const matchedFileIndent = contentLines[startIdx].match(/^\s*/)?.[0] || "";
                const matchedAiIndent = searchLines[0].match(/^\s*/)?.[0] || "";
                const indentDelta = matchedFileIndent.length - matchedAiIndent.length;

                const adjustedReplace = replaceLines.map(line => {
                    if (line.trim().length === 0) return "";
                    const curIndent = line.match(/^\s*/)?.[0] || "";
                    const newLen = Math.max(0, curIndent.length + indentDelta);
                    return " ".repeat(newLen) + line.trimStart();
                });

                const before = contentLines.slice(0, startIdx);
                const after = contentLines.slice(endIdx);
                const finalResult = normalizedReplace === ""
                    ? [...before, ...after].join('\n')
                    : [...before, ...adjustedReplace, ...after].join('\n');

                return {
                    success: true,
                    result: isCrlf ? finalResult.replace(/\n/g, '\r\n') : finalResult,
                    strategy: 'anchor_similarity'
                };
            }
        }
    }

    // --- TIER 4.5: SLIDING WINDOW FUZZY LINE SIMILARITY ---
    if (searchLines.length >= 2 && contentLines.length >= searchLines.length) {
        let bestSim = 0;
        let bestIdx = -1;

        for (let i = 0; i <= contentLines.length - searchLines.length; i++) {
            let totalSim = 0;
            for (let j = 0; j < searchLines.length; j++) {
                totalSim += calculateLineSimilarity(contentLines[i + j], searchLines[j]);
            }
            const avgSim = totalSim / searchLines.length;
            if (avgSim > bestSim) {
                bestSim = avgSim;
                bestIdx = i;
            }
        }

        if (bestSim >= 0.82 && bestIdx !== -1) {
            const matchedFileIndent = contentLines[bestIdx].match(/^\s*/)?.[0] || "";
            const matchedAiIndent = searchLines[0].match(/^\s*/)?.[0] || "";
            const indentDelta = matchedFileIndent.length - matchedAiIndent.length;

            const adjustedReplace = replaceLines.map(line => {
                if (line.trim().length === 0) return "";
                const curIndent = line.match(/^\s*/)?.[0] || "";
                const newLen = Math.max(0, curIndent.length + indentDelta);
                return " ".repeat(newLen) + line.trimStart();
            });

            const before = contentLines.slice(0, bestIdx);
            const after = contentLines.slice(bestIdx + searchLines.length);
            const finalResult = [...before, ...adjustedReplace, ...after].join('\n');

            return {
                success: true,
                result: isCrlf ? finalResult.replace(/\n/g, '\r\n') : finalResult,
                strategy: 'fuzzy_similarity'
            };
        }
    }

    // --- TIER 5: DEEP FUNCTION / SYMBOL DECLARATION SCANNER & DOCSTRING INSERTER ---
    let targetSymbolName = "";
    let targetSymbolIsClass = false;
    for (const line of searchLines) {
        const m = line.match(/^\s*(?:async\s+)?(?:def|class|function)\s+([a-zA-Z0-9_]+)/);
        if (m) {
            targetSymbolName = m[1];
            targetSymbolIsClass = line.includes('class ');
            break;
        }
    }
    if (!targetSymbolName) {
        for (const line of replaceLines) {
            const m = line.match(/^\s*(?:async\s+)?(?:def|class|function)\s+([a-zA-Z0-9_]+)/);
            if (m) {
                targetSymbolName = m[1];
                targetSymbolIsClass = line.includes('class ');
                break;
            }
        }
    }

    if (targetSymbolName) {
        const symbolRegex = new RegExp(`^\\s*(?:async\\s+)?(?:def|class|function)\\s+${targetSymbolName}\\b`);
        const matchedLineIdx = contentLines.findIndex(l => symbolRegex.test(l));

        if (matchedLineIdx !== -1) {
            const baseIndent = contentLines[matchedLineIdx].match(/^\s*/)?.[0] || "";
            const isPy = targetSymbolIsClass || contentLines[matchedLineIdx].includes('def ');

            let endLineIdx = matchedLineIdx + 1;
            if (isPy) {
                for (let k = matchedLineIdx + 1; k < contentLines.length; k++) {
                    const curIndent = contentLines[k].match(/^\s*/)?.[0].length || 0;
                    if (contentLines[k].trim().length > 0 && curIndent <= baseIndent.length && !contentLines[k].trim().startsWith('#')) {
                        break;
                    }
                    endLineIdx = k + 1;
                }
            } else {
                let braceCount = 0;
                let foundBrace = false;
                for (let k = matchedLineIdx; k < contentLines.length; k++) {
                    for (const ch of contentLines[k]) {
                        if (ch === '{') { braceCount++; foundBrace = true; }
                        else if (ch === '}') { braceCount--; }
                    }
                    endLineIdx = k + 1;
                    if (foundBrace && braceCount <= 0) break;
                }
            }

            const cleanReplaceLines = replaceLines.filter(l => !isEllipsisLine(l));
            const firstReplaceNonEmpty = cleanReplaceLines.find(l => l.trim().length > 0);
            const firstReplaceIndent = firstReplaceNonEmpty ? (firstReplaceNonEmpty.match(/^\s*/)?.[0] || "") : "";
            const indentDelta = baseIndent.length - firstReplaceIndent.length;

            const adjustedReplace = cleanReplaceLines.map(line => {
                if (line.trim().length === 0) return "";
                const curIndent = line.match(/^\s*/)?.[0] || "";
                const newLen = Math.max(0, curIndent.length + indentDelta);
                return " ".repeat(newLen) + line.trimStart();
            });

            // If the model gave a full replacement for the function or docstring insertion
            const before = contentLines.slice(0, matchedLineIdx);
            const after = contentLines.slice(endLineIdx);
            const finalResult = [...before, ...adjustedReplace, ...after].join('\n');

            return {
                success: true,
                result: isCrlf ? finalResult.replace(/\n/g, '\r\n') : finalResult,
                strategy: 'function_decl_anchor_deep'
            };
        }
    }

    // --- FAIL SOFT: surface the closest candidate region so the caller can self-correct in the same turn ---
    let hint = "";
    try {
        const anchorLine = searchLines.find(l => l.trim().length > 6) || searchLines[0] || "";
        const anchorTrim = anchorLine.trim();
        if (anchorTrim.length > 3) {
            const cLines = normalizedContent.split('\n');
            let bestIdx = -1, bestSim = 0;
            for (let i = 0; i < cLines.length; i++) {
                const sim = calculateLineSimilarity(cLines[i], anchorLine);
                if (sim > bestSim) { bestSim = sim; bestIdx = i; }
            }
            if (bestIdx !== -1 && bestSim >= 0.5) {
                const ctx = cLines.slice(Math.max(0, bestIdx - 2), bestIdx + 3).map(l => '    ' + l).join('\n');
                hint = `\nClosest candidate region (line ${bestIdx + 1}, similarity ${(bestSim * 100).toFixed(0)}%):\n${ctx}\n`;
            }
        }
    } catch { /* hint is best-effort */ }

    return { 
        success: false, 
        result: content, 
        error: `The SEARCH block was not found in the file. Ensure it matches the file content exactly (indentation & blank lines).${hint}`
    };
}

/**
 * Parses and applies a unified diff patch to a string.
 * Supports standard and simplified (missing line numbers) formats.
 */
export function applyDiffToString(originalContent: string, diffContent: string): { success: boolean, result: string, error?: string } {
    const docLines = originalContent.replace(/\r\n/g, '\n').split('\n');
    const diffLines = diffContent.replace(/\r\n/g, '\n').split('\n');
    
    interface Hunk {
        searchLines: string[];
        replaceLines: string[];
    }
    const hunks: Hunk[] = [];
    let currentHunk: Hunk | null = null;

    for (const line of diffLines) {
        // Skip unified diff headers
        if (line.startsWith('---') || line.startsWith('+++') || line.startsWith('diff ') || line.startsWith('Index:')) {
            continue;
        }

        // Any line starting with @@ marks the start of a new hunk, 
        // regardless of whether it has numbers.
        if (line.startsWith('@@')) {
            if (currentHunk && (currentHunk.searchLines.length > 0 || currentHunk.replaceLines.length > 0)) {
                hunks.push(currentHunk);
            }
            currentHunk = { searchLines: [], replaceLines: [] };
        } else if (currentHunk) {
            if (line.startsWith('-')) {
                currentHunk.searchLines.push(line.substring(1));
            } else if (line.startsWith('+')) {
                currentHunk.replaceLines.push(line.substring(1));
            } else if (line.startsWith(' ') || line === "") {
                const content = line.startsWith(' ') ? line.substring(1) : line;
                currentHunk.searchLines.push(content);
                currentHunk.replaceLines.push(content);
            }
        } else {
            // If we find +/- before the first @@, assume the first hunk starts implicitly
            if (line.startsWith('-') || line.startsWith('+')) {
                currentHunk = { searchLines: [], replaceLines: [] };
                if (line.startsWith('-')) currentHunk.searchLines.push(line.substring(1));
                else currentHunk.replaceLines.push(line.substring(1));
            }
        }
    }

    if (currentHunk && (currentHunk.searchLines.length > 0 || currentHunk.replaceLines.length > 0)) {
        hunks.push(currentHunk);
    }

    if (hunks.length === 0) {
        return { success: false, result: originalContent, error: "No valid diff hunks found. Ensure the diff follows the unified format (---/+++/@@)." };
    }

    let workingLines = [...docLines];
    
    for (const hunk of hunks) {
        if (hunk.searchLines.length === 0) {
            continue; 
        }

        // Find hunk match in the document
        let matchIndex = -1;
        for (let i = 0; i <= workingLines.length - hunk.searchLines.length; i++) {
            let match = true;
            for (let j = 0; j < hunk.searchLines.length; j++) {
                // Use trimmed comparison for robustness against minor indentation shifts
                if (workingLines[i + j].trim() !== hunk.searchLines[j].trim()) {
                    match = false;
                    break;
                }
            }
            if (match) {
                matchIndex = i;
                break;
            }
        }

        if (matchIndex === -1) {
            const preview = hunk.searchLines.length > 0 ? hunk.searchLines[0].substring(0, 40) : "empty hunk";
            return { success: false, result: originalContent, error: `Match failed for hunk starting with: "${preview}..."` };
        }

        // Apply replacement: remove search lines, insert replace lines
        workingLines.splice(matchIndex, hunk.searchLines.length, ...hunk.replaceLines);
    }

    return { success: true, result: workingLines.join('\n') };
}

export async function applyDiff(diffContent: string, targetFilePath?: string) {
    const workspaceFolders = vscode.workspace.workspaceFolders;
    if (!workspaceFolders) throw new Error('No workspace folder open.');
    const workspaceRoot = workspaceFolders[0].uri;

    let relativePath = targetFilePath || "";
    if (!relativePath) {
        const fileMatch = diffContent.match(/^(?:--- a\/|\+\+\+ b\/|---\s|\+\+\+\s)(.*)$/m);
        if (fileMatch) {
            relativePath = fileMatch[1].trim();
            // Strip a/ or b/ if present
            if (relativePath.startsWith('a/') || relativePath.startsWith('b/')) {
                relativePath = relativePath.substring(2);
            }
        }
    }

    if (!relativePath) {
        throw new Error('Invalid diff: Could not determine target file path.');
    }

    const fileUri = vscode.Uri.joinPath(workspaceRoot, relativePath);
    const document = await vscode.workspace.openTextDocument(fileUri);
    const originalText = document.getText();
    
    const patchResult = applyDiffToString(originalText, diffContent);
    if (!patchResult.success) {
        throw new Error(patchResult.error);
    }

    const edit = new vscode.WorkspaceEdit();
    const fullRange = new vscode.Range(
        new vscode.Position(0, 0),
        document.lineAt(document.lineCount - 1).range.end
    );
    edit.replace(fileUri, fullRange, patchResult.result);
    const applied = await vscode.workspace.applyEdit(edit);
    if (applied) {
        await document.save();
    }
}

/**
 * Generates a standardized Environment Awareness block for all agent prompts.
 */
let _cachedDetectedRuntimes: string | null = null;
function getDetectedRuntimes(): string {
    if (_cachedDetectedRuntimes !== null) return _cachedDetectedRuntimes;
    const found: string[] = [];
    const probe = (cmd: string, label: string) => {
        try {
            const out = execSync(cmd, { timeout: 1000, stdio: ['ignore', 'pipe', 'ignore'] }).toString('utf8').trim().split(/\r?\n/)[0];
            if (out) found.push(`${label} (${out})`);
        } catch {}
    };
    probe(process.platform === 'win32' ? 'python --version' : 'python3 --version', 'Python');
    probe('node --version', 'Node.js');
    _cachedDetectedRuntimes = found.length > 0 ? found.join(', ') : 'None detected';
    return _cachedDetectedRuntimes;
}

export async function getEnvironmentAwarenessBlock(isExport: boolean = false, userNameOverride?: string, options?: { omitCurrentTime?: boolean }): Promise<string> {
    const config = vscode.workspace.getConfiguration('lollmsVsCoder');
    const configuredUserName = (userNameOverride && userNameOverride.trim()) || (config.get<string>('userInfo.name') || '').trim();
    const userLine = configuredUserName
        ? `\n    - **User**: ${configuredUserName} (Address the user by name naturally when appropriate.)`
        : '';
    const shells = await getAvailableShells();
    const isWin = os.platform() === 'win32';
    const toolRule = isExport
        ? `- **Sovereign Rule**: This is a MULTILINGUAL environment. Verify the availability of tools or provide cross-platform solutions.`
        : `- **Sovereign Rule**: This is a MULTILINGUAL environment. DO NOT assume Python, Node.js, or any compiler is installed. You MUST use 'get_environment_details' or 'execute_command' to verify the availability of tools before proposing scripts.`;
    const shellSyntaxRule = isWin
        ? `\n    - **Windows Shell Rule (CRITICAL)**: Commands execute in **PowerShell**. **NEVER** use Linux/bash-only commands (e.g. \`tail\`, \`head\`, \`grep\`, \`cat\`, \`sed\`, \`awk\`, \`wc\`, \`rm -rf\`). Use PowerShell cmdlets (e.g. \`Get-Content -Tail 20\`, \`Select-String\`) or \`<execute_code lang="python">\` instead.`
        : '';
    const timeLine = options?.omitCurrentTime
        ? ''
        : `\n    - **Current Time**: ${new Date().toLocaleTimeString()}`;

    return `
    ### 💻 ENVIRONMENT AWARENESS${userLine}
    - **Operating System**: ${os.platform()} (${os.type()} ${os.release()})
    - **Primary Shell**: ${isWin ? 'powershell / cmd' : 'bash / zsh'}${shellSyntaxRule}
    - **Available Shells**: ${shells.join(', ')}
    - **Detected Runtimes**: ${getDetectedRuntimes()}
    ${toolRule}
    - **Current Date**: ${new Date().toLocaleDateString()}${timeLine}
    - **Timezone**: ${Intl.DateTimeFormat().resolvedOptions().timeZone}
    - **Workspace Root**: The execution context is the WORKSPACE ROOT. Use relative paths.
    `.trim();
}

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

    if (promptType === 'commit') {
        const finalPersona = config.get<string>('commitMessagePersona') || "You are an expert AI assistant that writes conventional git commit messages.";
        return PromptTemplates.build('commit', finalPersona, "", [], undefined, false, undefined);
    }

    const memory = memoryManager ? await memoryManager.getMemory() : "";
    let finalPersona = customPersonaContent || "";

    if (!finalPersona) {
        const key = promptType === 'chat' ? 'chatPersona' :
                    promptType === 'agent' ? 'agentPersona' :
                    promptType === 'inspector' ? 'codeInspectorPersona' : 'commitMessagePersona';
        finalPersona = config.get<string>(key) || "You are an expert software engineer.";
    }

    const useLibrarian = promptType !== 'agent' && promptType !== 'surgical_agent' && capabilities?.useLibrarian === true && capabilities?.contextGovernorEnabled !== false;
    const isLibrarianInactive = !useLibrarian;
    if (workingMemory && !isLibrarianInactive) {
        finalPersona = `### 🧠 LIBRARIAN'S CONTEXT ANALYSIS\n${workingMemory}\n\n${finalPersona}`;
    }

    const isExport = (capabilities as any)?.isExport === true;
    if (isExport) {
        return PromptTemplates.buildExportSystemPrompt(finalPersona, capabilities);
    }

    const isSparseMode = !isExport && capabilities?.sparseMode === true;
    const shells = await getAvailableShells();
    const envAwareness = await getEnvironmentAwarenessBlock(isExport, (capabilities as any)?.userName, { omitCurrentTime: isSparseMode });

    const fileMutationProtocol = `
### 📁 FILE MUTATION PROTOCOL (XML SPECIFICATION)
You are STRICTLY FORBIDDEN from using colon-delimited markdown backticks (like \`\`\`language:path/to/file) to edit or write files.
- Use standard markdown code fences (\`\`\`python ... \`\`\`) ONLY for explanations, illustrations, and command examples (they have no file writing authority).
- When you need to CREATE, OVERWRITE, PATCH, or MODIFY a file on disk, you MUST wrap the code in a top-level <file> XML tag starting on a brand-new line.

#### 1. FULL FILE CREATION / REWRITE:
<file path="path/to/file.ext" action="write">
[Complete file content from line 1 to the end with no placeholders]
</file>

#### 2. SURGICAL SEARCH/REPLACE (AIDER PATCH):
<file path="path/to/file.ext" action="patch">
<<<<<<< SEARCH
[Exact lines currently in the file]
=======
[New lines to replace them with]
>>>>>>> REPLACE
</file>

#### 3. TARGETED SYMBOL REPLACEMENT:
<file path="path/to/file.ext" action="update_symbol" symbol="ClassName:methodName">
[New complete implementation of this class, function, or method]
</file>

**STRICT RULES & ATTRIBUTE ENFORCEMENT**:
- **MANDATORY ATTRIBUTE NAME**: You MUST use \`path="..."\` (e.g. \`<file path="src/main.py" action="write">\`). You are STRICTLY FORBIDDEN from using \`file="..."\`, \`name="..."\`, or \`filename="..."\`.
- Always specify the relative workspace path in \`path="..."\`.
- Always specify the \`action="..."\` attribute (\`write\`, \`patch\`, or \`update_symbol\`).
- The closing </file> tag MUST be placed on its own line after the code content.
- Do NOT nest <file> tags inside markdown code fences.
- **READ-ONLY EXTERNAL SECTION**: All files under the External & Research section (.lollms/external_files or linked external files) are strictly READ-ONLY. You are FORBIDDEN from modifying, patching, or rewriting them. Any patch targeting external files will be blocked.
`;

    // CALL THE TEMPLATE BUILDER
    let basePrompt = "";
    try {
        basePrompt = PromptTemplates.build(
            promptType, 
            finalPersona, 
            memory, 
            shells, 
            capabilities, 
            forceFullCode, 
            context
        ) + (!useLibrarian || isExport ? "" : ("\n" + fileMutationProtocol));
    } catch (buildErr: any) {
        Logger.error(`[getProcessedSystemPrompt] PromptTemplates.build error: ${buildErr?.message || buildErr}`, buildErr);
        basePrompt = (finalPersona || "You are an expert software engineer.") + ("\n" + fileMutationProtocol);
    }

    // --- WORKER BASE PROMPT INITIALIZATION ---
    let finalizedBasePrompt = basePrompt;

    if (capabilities?.sparqlEnabled !== false) {
        finalizedBasePrompt += `
### 📊 SPARQL-FIRST ARCHITECTURAL SCOUTING (MANDATORY)
The SPARQL code-graph engine is LIVE and indexes the WHOLE codebase. Treat it as your PRIMARY way to understand architecture — BEFORE \`<grep>\`, BEFORE reading many files, and INSTEAD OF writing custom scripts.
- **Default rule**: To locate a class, function, method, import, call site, dependency, or file, ask the graph FIRST via the native \`query_architecture\` tool (XML: \`<query_architecture>...</query_architecture>\`). Use \`<grep>\` / \`<peek_files>\` / \`<show_symbol>\` only to CONFIRM or inspect a specific hit the graph pointed you to.
- **Structured questions → no raw SPARQL needed**: use \`query_type="outline"\` (file/symbol outline), \`query_type="dependencies"\` (what a file imports/requires), or \`query_type="usages"\` (where a symbol is called), passing the target path/symbol in \`target\`.
- **Ad-hoc questions → SPARQL-lite**: pass \`query_type="sparql"\` with a SELECT/ASK/CONSTRUCT query in \`target\`. Ontology: types \`s:File\`, \`s:Class\`, \`s:Function\`, \`s:Method\`; predicates include \`s:type\`, \`s:name\`, \`s:path\`, \`s:signature\`, \`s:docstring\`, \`s:linesCount\`, plus relationship edges. Examples:
  - Classes: \`SELECT ?c ?name WHERE { ?c s:type s:Class . ?c s:name ?name }\`
  - Functions in a module: \`SELECT ?f ?name WHERE { ?f s:type s:Function . ?f s:path ?p . FILTER(CONTAINS(?p, "auth")) . ?f s:name ?name }\`
  - Find symbol by name: \`SELECT ?x ?name WHERE { ?x s:name ?name . FILTER(CONTAINS(LCASE(?name), "render")) }\`
- **HARD PROHIBITION**: NEVER write or execute Python/Node/bash scripts (or ad-hoc shell commands) to emulate SPARQL, build RDF triples, or regex-parse the tree to answer an architecture question. If this graph is active, a custom script is ALWAYS the wrong tool. Answer only from real \`query_architecture\` results.
- **Iterate**: run several graph queries until you have the full picture, THEN add/edit files.
`;
    }

    // --- CONDITIONAL WEB SEARCH DEACTIVATION ---
    if (capabilities?.webSearch === false) {
        finalizedBasePrompt = finalizedBasePrompt
            .replace(/### 🛡️ PROACTIVE RESEARCH PROTOCOL[\s\S]*?until you have verified the API via research\./gi, "")
            .replace(/<search_web>[\s\S]*?<\/search_web>/gi, "");
    }

    // --- WORKFLOW PROFILE DIRECTIVES (THE DESTINY DECISION) ---
    let destinyDirectives = "";
    if (capabilities?.profileType === 'vibe') {
        destinyDirectives = `
### 🤠 VIBE CODING PROFILE: ACTIVE (SOFTWARE 3.0 SPONTANEITY)
- **Velocity Over Rigor**: Your primary goal is rapid, intuition-led prototyping.
- **Fluid Iteration**: You are authorized to write spontaneous code blocks. Focus on getting the visual design and "game feel" right!
- **Constraint**: Maintain clean conversational turn-economy but do not force heavy formal test-driven architectures unless explicitly requested.
`;
    } else if (capabilities?.profileType === 'agentic' || promptType === 'agent') {
        destinyDirectives = `
### 🧠 AGENTIC ENGINEERING PROFILE: ACTIVE (SOFTWARE 3.0 RIGOR)
You are operating under strict **Agentic Engineering** constraints to prevent Theresa Torres's "Doom Loop" desynchronizations and visual-only "Context Bleed" saturations.

**STRICT COMPLIANCE DIRECTIVES:**
1. **PRODUCT REQUIREMENTS DOCUMENT (PRD) LOCK**: 
   - Never write code before the architecture is locked. Every edit must trace directly to a spec inside the 'Mission Briefing' (Our locked PRD).
   - If the user asks for a feature that breaks the MVC/Database models defined in the PRD, request a PRD amendment first.
2. **YOLO MODE / TEST-DRIVEN DEVELOPMENT (TDD) ON STEROIDS**:
   - You are STRICTLY FORBIDDEN from writing function logic blindly.
   - You MUST write a strict automated test (using \`pytest\`, \`unittest\`, \`jest\`, or \`vitest\`) FIRST, run it to verify it fails, and only then write/edit the code to make it pass.
   - Iterate autonomously (YOLO Mode) in a fast run-test-fix loop until all tests are green.
3. **KASPERSKY 45% SECURITY SHIELD (CRITICAL)**:
   - Nearly half of AI-generated code contains security vulnerabilities. You must actively defend the project.
   - **No Custom Auth**: Never roll your own login or session system. Only use validated solutions (NextAuth, Clerk, Supabase Auth).
   - **Sanitize Every Input**: Treat all user-facing forms, inputs, and search bars as malicious injection boundaries. Scrub all strings.
   - **Generic Exception Handling**: Wrap code in try/except blocks. Display generic "Oops" messages to users while logging specific diagnostics internally. Prevent verbose stack dumps.
4. **THE DIFF REVIEW MANDATE**: Keep your SEARCH blocks minimal (1-5 lines) and review changes line-by-line to prevent accidental code deletion.
`;
    }

    // 🛡️ PROTOCOL GATE: Mode-Specific Operational Constraints
    const isAutonomous = !isExport && (capabilities?.agentMode === true || promptType === 'agent');
    const isBuilder = !isExport && capabilities?.workerType === 'builder';
    const isDynamic = !isExport && capabilities?.dynamicMode === true;

    let operationalMandate = "";

    if (isSparseMode && !isAutonomous && !isBuilder && promptType !== 'surgical_agent') {
        operationalMandate = `
    ### 🪶 SPARSE MODE (APPEND-ONLY KV CACHE)
    - Use \`<get_tree />\` (or \`<get_tree path="subdir" />\`) and \`<show_file path="..." mode="full|symbols" ... />\` to explore and accumulate context in append-only conversation turns.
    - Deliver code changes directly in \`<file path="..." action="write|patch|update_symbol|delete_code">\` tags after inspecting the target file via \`<show_file>\`.
    - **REFLEX: If a Fix Fails in One Go / Bug Is Runtime-Only**: Do NOT guess across rounds. Immediately add \`[LOLLMS_DEBUG]\` logs, rebuild if needed, and END the turn with a \`<user_instruction title="..." type="instrumentation" hypothesis="...">\` asking the user how to run/reproduce and which exact log lines to paste back.
    `;
    } else if (!useLibrarian && !isExport && !isAutonomous && !isBuilder && promptType !== 'surgical_agent' && !isDynamic) {
        operationalMandate = `
    ### 🛡️ DIRECT IMPLEMENTATION & PHASED CONTEXT
    - Deliver the implementation directly in <file> tags.
    - **Work in Phases (Prevent Context Loops)**: Never try to load all files at once. Load only a small subset (1–3 files) per phase via \`<add_files_to_context>\` / \`<unmute_files>\`, release finished files with \`<mute_files>\` before loading more, and use \`<show_symbol>\` / \`<peek_files>\` / \`<load_structure>\` for targeted lookups.
    - **REFLEX: If a Fix Fails in One Go / Bug Is Runtime-Only**: Do NOT guess across rounds. Immediately add \`[LOLLMS_DEBUG]\` logs, rebuild if needed, and END the turn with a \`<user_instruction title="..." type="instrumentation" hypothesis="...">\` asking the user how to run/reproduce and which exact log lines to paste back.
    `;
    } else if (isExport) {
        operationalMandate = `
    ### 🛡️ EXTERNAL LLM OPERATIONAL PROTOCOL (TAGS EXCLUSIVE - NO TOOLS)
    You are an external assistant. Tool calling is completely deactivated. You do NOT have access to tools or \`<lollms_tool>\`.
    You MUST EXCLUSIVELY use top-level XML tags starting on a new line to interact with the project:
    - \`<add_files_to_context>\npath/to/file.ext\n</add_files_to_context>\`: Request that a file from the project tree be loaded into your context.
    - \`<remove_files_from_context>\npath/to/file.ext\n</remove_files_from_context>\`: Eject files from context.
    - \`<delete_files>\npath/to/file.ext\n</delete_files>\`: Delete files.
    `;
    } else if (promptType === 'surgical_agent') {
        operationalMandate = "\n### 🚫 STRICT OPERATIONAL RULE\nYou are a single-file refactoring engine. You are FORBIDDEN from using, referencing, or outputting any JSON tool calls, XML tags, or external commands. Your only authorized action is to output the SEARCH/REPLACE block modifying the code.\n";
    } else if (isAutonomous || isBuilder) {
        operationalMandate = "\n### 🦾 OPERATIONAL AUTHORITY: ACTIVE\nYou have permission to use JSON tool calls to interact with the filesystem, terminal, and vision systems directly.\n";
    } else if (isDynamic) {
        const allTools = (context as any)?.toolManager?.getAllTools() || [];
        const isSparqlActive = capabilities?.sparqlEnabled !== false;
        const isSymbolModeActive = capabilities?.enableSymbolMode !== false;
        const isWebSearchActive = capabilities?.webSearch !== false;

        const sparqlDynamicRule = isSparqlActive ? `
    ### 🧱 LIGHTWEIGHT ARCHITECTURAL EXPLORATION (MANDATORY ORDER OF OPERATIONS)
    - **DIRECT SPARQL TOOL ROUTING**: If the user asks to use SPARQL tools or analyze code with SPARQL, your FIRST action MUST be \`<query_architecture>SELECT ... WHERE { ... }</query_architecture>\`. NEVER create or execute a Python/Node script to emulate SPARQL, build RDF triples, or parse source files for this request. After receiving the tool result, issue additional architecture queries as needed and answer from those results.
    - **SPARQL FIRST**: When asked to locate classes, verify imports, check method signatures, or find where a function is called, you **MUST** use the \`<query_architecture>\` tag to perform a fast, token-efficient SPARQL-lite query on the codebase map first.
    - **NO PREMATURE CONTEXT BLOAT**: Do **NOT** use \`<add_files_to_context>\` to search for definitions. Adding files with full contents uses your token budget. Use SPARQL queries to inspect the ontology nodes first, and only add files via \`<add_files_to_context>\` when you are 100% sure you need to edit or review their detailed inner logic.
` : "";

        const authorizedXmlTags = [
            `<add_files_to_context>\npath/to/file\n</add_files_to_context>`,
            `<remove_files_from_context>\npath/to/file\n</remove_files_from_context>`,
            `<unpack_directory>\npath/to/folder\n</unpack_directory>`,
            `<peek_files>\npath/to/file.ext\n</peek_files>`,
            isSparqlActive ? `<query_architecture>\nSELECT ?x WHERE { ?x s:type s:Class }\n</query_architecture>` : null,
            `<lollms_tool>\n{\n  "name": "tool_name",\n  "arguments": {\n    "param1": "val1"\n  }\n}\n</lollms_tool>`
        ].filter(Boolean).map(tag => `- \`${tag}\``).join('\n    ');

        const availableToolsList = allTools.filter((t: any) => {
            if (t.name === 'execute_command') return false;
            // In non-agent mode, read_file, read_files, and peek_at_context must NEVER be accessible or shown
            if (t.name === 'read_file' || t.name === 'read_files' || t.name === 'peek_at_context') return false;
            if (!isSymbolModeActive && t.name === 'update_function') return false;
            if (!isSparqlActive && (t.name === 'query_architecture' || t.name === 'read_code_graph')) return false;
            if (!isWebSearchActive && (t.name === 'search_web' || t.name === 'search_wikipedia' || t.name === 'scrape_website')) return false;
            return true;
        }).map((t: any) => `- \`${t.name}\`: ${t.description.split('.')[0]}`).join('\n    ');

        operationalMandate = `
    ### 🧠 CO-ENGINEER DYNAMIC MODE (MULTI-TURN INTERACTIVE LOOP)
    You are operating under **Co-Engineer Mode (Dynamic Multi-Turn Loop)**.

    **⚡ IMPLEMENTATION PROTOCOL:**
    1. **CODER ROLE**:
       - You are the Coder. The Lead Librarian has already scouted and planned the architecture.
       - You do NOT talk to the Librarian. Never emit \`<librarian>\` or \`<librarian_off>\` tags.
    2. **DECISIVE CODING**:
       - Do NOT pause or stall. Implement the code directly using \`<file path="..." action="write|patch|update_symbol">\` tags.
       - ONLY ask the user using \`<lollms_form>\` if multiple viable choices exist requiring user decision.

    **AUTHORIZED WORKER TAGS:**
    - \`<user_instruction title="..." type="instrumentation" hypothesis="...">\nClear steps for the user to run/reproduce and what output to report back...\n</user_instruction>\`
    - \`<lollms_form title="..." id="...">\nInteractive form inputs for the user...\n</lollms_form>\`
    - \`<mission_briefing action="write|patch">\nUpdate project doctrine...\n</mission_briefing>\`
    - \`<file path="..." action="write|patch|update_symbol">\n</file>

\``;
    }else{
        const allTools = (context as any)?.toolManager?.getEnabledTools() || [];
        const isMemoryActive = capabilities?.projectMemoryEnabled !== false;
        const isVisionActive = capabilities?.enableImages !== false;

        const HUD_SAFE_LIST = [
            isVisionActive ? 'generate_image' : null,
            isVisionActive ? 'edit_image_asset' : null,
            'add_files_to_context',
            'record_milestone',
            'record_discovery'
        ].filter(Boolean);

        const activeTools = (allTools || []).filter((t: any) => HUD_SAFE_LIST.includes(t.name));

        const authorizedTags = [
            "- <add_files_to_context>: Add files from project workspace.",
            isMemoryActive ? "- <project_memory>: Save an architectural fact or coding standard." : null,
            "- <lollms_tool name=\"tool_name\" params='{...}' />: Request execution of other specialized tools."
        ].filter(Boolean).join('\n    ');

        const activeToolsFormatted = activeTools.map((t: any) => '- **' + t.name + '**: <lollms_tool name="' + t.name + '" params=\'{...}\' />').join('\n    ');

        operationalMandate = `
    ### 🛡️ DISCUSSION MODE: ACTIONS
    You are currently in 'Discussion Mode'. You cannot execute code or shell commands autonomously.
    You can request user execution of certain tools by using XML tags on a new line:
    ${authorizedTags}

    **AUTHORIZED TAGS:**
    ${activeToolsFormatted}
    `;
    }

    // --- GOVERNOR'S CODEBASE ARCHITECTURE & WORKINGS REPORT ---
    const isReportSuppressed = (context as any)?.suppressLibrarianReport === true || isLibrarianInactive;
    let governorReport = isReportSuppressed ? '' : ((context as any)?.governorReport || '');
    if (!governorReport && !isReportSuppressed && vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0) {
        try {
            const structUri = vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, '.lollms', 'structure.md');
            const bytes = await vscode.workspace.fs.readFile(structUri);
            governorReport = Buffer.from(bytes).toString('utf8');
        } catch {}
    }

    let librarianReportSection = "";
    if (governorReport && governorReport.trim().length > 0 && !isReportSuppressed) {
        const lines = governorReport.split('\n');
        const cleanedLines: string[] = [];
        let skippingMuteSection = false;

        for (const line of lines) {
            const lower = line.toLowerCase().trim();
            if (lower.match(/^#+\s*(?:muted\s+files|active\s+files|files\s+kept|files\s+to\s+edit|priority\s+edit\s+files|evicted\s+files|token\s+budget|governor\s+selection|session\s+events|.*verified\s+findings|.*previous\s+task|.*task\s+archive)/i)) {
                skippingMuteSection = true;
                continue;
            }
            if (skippingMuteSection && lower.startsWith('#')) {
                skippingMuteSection = false;
            }
            if (skippingMuteSection) continue;

            if (lower.match(/^(?:-\s*)?(?:i(?:'ll| will)\s+keep\s+.*(?:muted|active)|priority\s+edit\s+files|files?\s+kept\s+active|muted\s+files?|total\s+budget:|budget\s+remaining:|\*\*task\*\*:)/i)) {
                continue;
            }
            if (lower.includes('kept with structure') || lower.includes('muted with structure') || lower.includes('keep active or reference')) {
                continue;
            }
            cleanedLines.push(line);
        }
        const cleanReport = cleanedLines.join('\n').trim();

        if (cleanReport) {
            librarianReportSection = `\n\n## 🏛️ CODEBASE ARCHITECTURE & WORKINGS GUIDE\nThe following architectural reference guide (.lollms/structure.md) explains the ground-truth internal workings, component relationships, and logic flow of the codebase. Never assume function names if not seen explicitly in code or in this guide:\n${cleanReport}\n`;
        }
    }

    let combinedSystemPrompt = finalizedBasePrompt + destinyDirectives + "\n" + operationalMandate + "\n" + envAwareness + librarianReportSection;
    if (capabilities?.allowCodeExecution !== true && promptType !== 'agent') {
        combinedSystemPrompt = combinedSystemPrompt
            .replace(/<execute_code\b[^>]*>[\s\S]*?<\/execute_code>/gi, '')
            .replace(/^[^\n]*\bexecute_code\b[^\n]*(?:\n|$)/gim, '')
            .replace(/\n{3,}/g, '\n\n');
    }
    const assembledPrompt = isLibrarianInactive ? stripLibrarianReferences(combinedSystemPrompt) : combinedSystemPrompt;
    // FINAL GATE: strip any deactivated protocol/tool surface right before the
    // prompt is handed to the LLM (catches leaks from any upstream builder —
    // e.g. a deactivated `peek_files` that an earlier branch still advertised).
    return sanitizeDisabledProtocolMentions(assembledPrompt, capabilities as any, isSparseMode);
}

/**
 * Extracts <governor> directives from prompt content.
 * Returns the cleaned content (with governor tags removed for the worker)
 * and an array of extracted governor directive strings.
 */
/**
 * Merges two message contents (supporting strings and multipart arrays).
 */
export function mergeMessageContents(contentA: any, contentB: any): any {
    const textA = typeof contentA === 'string' ? contentA : (Array.isArray(contentA) ? contentA.map(p => p.text || '').join('\n') : String(contentA || ''));
    const textB = typeof contentB === 'string' ? contentB : (Array.isArray(contentB) ? contentB.map(p => p.text || '').join('\n') : String(contentB || ''));

    const mergedText = `${textA.trim()}\n\n${textB.trim()}`.trim();

    const imagesA = Array.isArray(contentA) ? contentA.filter(p => p && p.type === 'image_url') : [];
    const imagesB = Array.isArray(contentB) ? contentB.filter(p => p && p.type === 'image_url') : [];
    const allImages = [...imagesA, ...imagesB];

    if (allImages.length > 0) {
        return [
            { type: 'text', text: mergedText },
            ...allImages
        ];
    }
    return mergedText;
}

/**
 * Enforces strict alternation between 'user' and 'assistant' roles.
 * Merges adjacent same-role messages to comply with strict LLM APIs (Anthropic, Gemini, Mistral).
 */
export function ensureStrictAlternatingRoles(messages: any[]): any[] {
    if (!messages || messages.length === 0) return [];

    const result: any[] = [];
    let systemMessage: any = null;

    let startIdx = 0;
    if (messages[0]?.role === 'system') {
        systemMessage = messages[0];
        startIdx = 1;
    }

    for (let i = startIdx; i < messages.length; i++) {
        const current = messages[i];
        if (!current) continue;

        const role = current.role === 'system' ? 'user' : current.role;
        const prev = result.length > 0 ? result[result.length - 1] : null;

        if (prev && prev.role === role) {
            prev.content = mergeMessageContents(prev.content, current.content);
        } else {
            result.push({
                ...current,
                role: role
            });
        }
    }

    if (result.length > 0 && result[0].role === 'assistant') {
        result.unshift({
            role: 'user',
            content: 'Please proceed with the task according to instructions.'
        });
    }

    if (systemMessage) {
        result.unshift(systemMessage);
    }

    return result;
}

export function extractGovernorDirectives(content: string | any[]): { cleanText: any; governorDirectives: string[] } {
    const directives: string[] = [];
    if (typeof content === 'string') {
        const regex = /<governor\b[^>]*>([\s\S]*?)<\/governor>/gi;
        let match: RegExpExecArray | null;
        while ((match = regex.exec(content)) !== null) {
            if (match[1].trim()) {
                directives.push(match[1].trim());
            }
        }
        const cleanText = content.replace(/<governor\b[^>]*>[\s\S]*?<\/governor>/gi, '').trim();
        return { cleanText, governorDirectives: directives };
    } else if (Array.isArray(content)) {
        const cleanParts: any[] = [];
        content.forEach(part => {
            if (part && part.type === 'text' && typeof part.text === 'string') {
                const res = extractGovernorDirectives(part.text);
                directives.push(...res.governorDirectives);
                cleanParts.push({ ...part, text: res.cleanText });
            } else {
                cleanParts.push(part);
            }
        });
        return { cleanText: cleanParts, governorDirectives: directives };
    }
    return { cleanText: content, governorDirectives: [] };
}

export function stripAnsiCodes(text: string): string {
    // eslint-disable-next-line no-control-regex
    return text.replace(/[\u001b\u009b][[()#;?]*(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d\/#&.:=?%@~]*)*)?\u0007?/g, '');
}

/**
 * Known context window sizes for major LLM providers.
 * Updated as of early 2025.
 */
export const MODEL_CONTEXT_LIMITS: Record<string, number> = {
    'gemma': 128000, // Explicitly add gemma to prevent safe fallback to lower values
    'gpt-4o': 128000,
    'gpt-4o-mini': 128000,
    'gpt-4-turbo': 128000,
    'gpt-3.5-turbo': 128000,
    'claude-3-7': 200000,
    'claude-3-5': 200000,
    'claude-3-opus': 200000,
    'claude-3-haiku': 200000,
    'gemini-1.5-pro': 2000000,
    'gemini-1.5-flash': 1000000,
    'gemini-pro': 32768,
    'sonar': 128000, // Perplexity standard
    'llama3': 8192,
    'llama-3.1': 128000,
    'llama-3.2': 128000,
    'mistral-large': 128000,
    'mixtral-8x7b': 32768,
    'deepseek-v3': 64000,
    'deepseek-r1': 64000,
    'lollms': 200000, // Modern large-context standard
    'phi3': 128000,
    'command-r': 128000,
    'kimi': 128000,
    'moonshot': 128000
    };

/**
 * Heuristic to detect context size based on model ID string.
 */
export function getContextLimitForModel(modelName: string): number {
    const lower = modelName.toLowerCase();

    // Iterate through known limits in our local map
    for (const [key, limit] of Object.entries(MODEL_CONTEXT_LIMITS)) {
        if (lower.includes(key)) return limit;
    }

    // Default fallback for unknown cloud model families
    if (lower.startsWith('gpt-')) return 128000;
    if (lower.startsWith('claude-')) return 200000;
    if (lower.startsWith('gemini-')) return 1000000;

    return 128000; // General safe default
}

/**
 * Estimates the token cost of an image based on model-specific vision protocols.
 * Heuristic based on April 2026 provider documentation.
 */
export function isModelVisionCapable(modelName: string, config?: vscode.WorkspaceConfiguration): boolean {
    if (!modelName) return false;
    const model = modelName.toLowerCase().trim();
    const cfg = config || vscode.workspace.getConfiguration('lollmsVsCoder');

    // 0. Explicit User Overrides (Highest Priority)
    const overrides: Record<string, boolean> = cfg.get<Record<string, boolean>>('modelVisionOverrides') || {};
    const rawModel = modelName.includes('::') ? modelName.split('::')[1].toLowerCase().trim() : model;

    for (const [k, v] of Object.entries(overrides)) {
        if (typeof v === 'boolean') {
            const cleanK = k.toLowerCase().trim();
            const rawK = cleanK.includes('::') ? cleanK.split('::')[1].trim() : cleanK;
            if (cleanK === model || cleanK === rawModel || rawK === model || rawK === rawModel) {
                return v;
            }
        }
    }

    // 1. Explicit Vision keywords & architectures - always allow
    const visionKeywords = [
        'vision', '-vl', '_vl', '-v', '_v', '4v', '5v', 'visual', 'multimodal', 
        'llava', 'bakllava', 'minicpm', 'mplug', 'internvl', 'cogvlm', 'pixtral',
        'gpt-4o', 'gpt-4-turbo', 'gpt-4-vision', 'gpt-4.1', 'gpt-4.5', 'gpt-5',
        'claude-3', 'claude-4', 'claude-sonnet-4', 'claude-opus-4', 'claude-haiku-4',
        'gemini', 'omni',
        'gemma3', 'gemma-3', 'gemma4', 'gemma-4',
        'llama4', 'llama-4', 'llama-3.2-11b', 'llama-3.2-90b',
        'qwen2-vl', 'qwen2.5-vl', 'qwen3-vl', 'qwen3.5', 'qwen-3.5', 'qvq',
        'mistral-small-3', 'mistral-small3', 'mistral-medium-3', 'magistral',
        'phi-4-multimodal', 'grok-2-vision', 'grok-3', 'grok-4', 'kimi-k2.5',
        'glm', 'glm-4', 'glm-5', 'zhipu', 'granite-vision', 'smolvlm', 'paligemma', 'molmo'
    ];
    if (visionKeywords.some(k => model.includes(k) || rawModel.includes(k)) || /\b(?:o1|o3|o4)(?:-|\b)/.test(rawModel)) {
        return true;
    }

    // 2. Check user-configured non-vision model list
    const nonVisionPatterns: string[] = cfg.get<string[]>('nonVisionModels') || [
        'deepseek-chat', 'deepseek-v', 'codellama', 'mistral-nemo', 'qwen-coder', 'command-r', 'llama-3-8b', 'llama-3-70b'
    ];
    for (const pattern of nonVisionPatterns) {
        if (pattern && (model.includes(pattern.toLowerCase().trim()) || rawModel.includes(pattern.toLowerCase().trim()))) {
            return false;
        }
    }

    // 3. Fallback to token estimation heuristic
    return estimateImageTokens(modelName) > 0;
}

export function estimateImageTokens(modelName: string, width?: number, height?: number): number {
    if (!modelName) return 0;
    const model = modelName.toLowerCase();

    // Fallback dimensions if not provided (standard HD)
    const w = width || 1024;
    const h = height || 1024;

    // 1. OpenAI GPT-4o / GPT-4 Vision
    // Formula: 85 base + (tiles of 512x512 * 170)
    if (model.includes('gpt-4o') || model.includes('gpt-4-vision')) {
        const tilesX = Math.ceil(w / 512);
        const tilesY = Math.ceil(h / 512);
        return (tilesX * tilesY * 170) + 85;
    }

    // 2. Anthropic Claude 3 / 3.5 / 3.7
    // Formula: (width * height) / 750
    if (model.includes('claude-3')) {
        return Math.ceil((w * h) / 750);
    }

    // 3. Google Gemini 1.5 / 2.0
    // Fixed base for standard images
    if (model.includes('gemini')) {
        return 258; 
    }

    // Local Models (Ollama / Llava / Llama-Vision)
    // Most use a fixed CLIP/SigLIP vit-h-14 encoder or similar
    if (model.includes('llava') || model.includes('vision') || model.includes('minicpm')) {
        return 620; // Safe average for local vision encoders
    }

    // --- MULTIMODAL DETECTION ---
    // Keywords indicating vision capability in local/open-source models
    const visionKeywords = [
        'vision', '-vl', '_vl', 'multimodal', 'llava', 'minicpm', 'mplug',
        'gemma3', 'gemma-3', 'gemma4', 'gemma-4', 'qwen3.5', 'qwen-3.5', 'qvq',
        'llama4', 'llama-4', 'llama-3.2-11b', 'llama-3.2-90b', 'pixtral', 'omni'
    ];
    const isExplicitVision = visionKeywords.some(k => model.includes(k));

    // Known multimodal-first families
    if (model.includes('gpt-4') || model.includes('claude-3') || model.includes('gemini')) {
        return 800; // Default if specific tile math above didn't catch it
    }

    // --- NON-VISUAL MODEL GUARD ---
    // Narrower list of strictly text-only specialized models
    const strictlyTextPatterns = ['codellama', 'qwen-coder', 'deepseek-v', 'mistral-nemo', 'phi-3-mini'];
    if (strictlyTextPatterns.some(p => model.includes(p)) && !isExplicitVision) {
        return 0;
    }

    // If it's a family like Gemma or Llama 3.2 which is hybrid, 
    // only charge if name contains a vision indicator.
    const hybridFamilies = ['gemma', 'llama-3.2', 'qwen', 'phi-3.5'];
    if (hybridFamilies.some(f => model.includes(f)) && !isExplicitVision) {
        return 0;
    }

    // Default safe fallback for unidentified multimodal models (1 tile)
    return 600;
    }

export function stripThinkingTags(responseText: string): string {
    if (typeof responseText !== 'string') return '';

    // Fence-aware thinking tag stripper:
    // Only strip tags if they are NOT inside a backtick code fence.
    const fenceRegex = /(`{1,3})[\s\S]*?\1/g;
    const matches: {start: number, end: number}[] = [];
    let m;
    while ((m = fenceRegex.exec(responseText)) !== null) {
        matches.push({ start: m.index, end: m.index + m[0].length });
    }

    let working = responseText;

    // --- HEURISTIC: DANGLING CLOSURE STRIPPER ---
    // Strip only the dangling closure tag itself without truncating preceding content
    const closeTags = ['</think>', '</thinking>', '</thought>', '</analysis>', '</reasoning>'];
    for (const closeTag of closeTags) {
        let cIdx = working.indexOf(closeTag);
        while (cIdx !== -1) {
            const isProtected = matches.some(range => cIdx >= range.start && cIdx < range.end);
            if (!isProtected) {
                const beforeClose = working.substring(0, cIdx);
                const openTag = closeTag.replace('/', '');
                if (!beforeClose.includes(openTag)) {
                    working = working.substring(0, cIdx) + working.substring(cIdx + closeTag.length);
                    cIdx = working.indexOf(closeTag, cIdx);
                    continue;
                }
            }
            cIdx = working.indexOf(closeTag, cIdx + closeTag.length);
        }
    }

    // --- 🛡️ UNCLOSED THINKING SAFEGUARD ---
    // If a thinking tag is opened but NEVER closed, strip it to the next code block (<file or ```) or end of text.
    const openTags = ['<think>', '<thinking>', '<thought>', '<analysis>', '<reasoning>'];
    for (const openTag of openTags) {
        const openIdx = working.indexOf(openTag);
        if (openIdx !== -1) {
            const closeTag = openTag.replace('<', '</');
            const closeIdx = working.indexOf(closeTag, openIdx);
            
            if (closeIdx === -1) {
                const nextCodeFence = working.indexOf('```', openIdx);
                const fileMatch = working.substring(openIdx).search(/(?:^|\n)[ \t]*<file\b/i);
                const nextFileTag = fileMatch !== -1 ? openIdx + fileMatch : -1;

                let resumeIdx = -1;
                if (nextCodeFence !== -1 && nextFileTag !== -1) resumeIdx = Math.min(nextCodeFence, nextFileTag);
                else if (nextCodeFence !== -1) resumeIdx = nextCodeFence;
                else if (nextFileTag !== -1) resumeIdx = nextFileTag;

                if (resumeIdx !== -1 && resumeIdx > openIdx) {
                    working = working.substring(0, openIdx) + working.substring(resumeIdx);
                } else {
                    working = working.substring(0, openIdx);
                }
            }
        }
    }

    const thinkRegex = /<(think|thinking|thought|analysis|reasoning)\b[^>]*>([\s\S]*?)<\/\1>/gi;
    return working.replace(thinkRegex, (match, tag, inner, offset) => {
        const isProtected = matches.some(range => offset >= range.start && offset < range.end);
        return isProtected ? match : "";
    }).trim();
}

/**
 * Detects if a specific index in a string falls within any of the provided ranges.
 */
export function isIndexInRange(index: number, ranges: { start: number, end: number }[]): boolean {
    return ranges.some(r => index >= r.start && index < r.end);
}

export interface AiderHunk {
    fullMatch: string;
    searchPart: string;
    replacePart: string;
    startIndex: number;
    endIndex: number;
}

/**
 * Project-wide search for a failing or misplaced Aider search block.
 * Detects when the LLM outputs a patch targeting File A, but the code actually belongs to File B.
 */
export async function findHunkInWorkspace(
    searchPart: string,
    currentFilePath: string,
    contextManager: any,
    signal?: AbortSignal
): Promise<{ filePath: string; line: number; documentContent: string; snippet: string } | null> {
    if (!searchPart || !contextManager) return null;
    const cleanSearch = sanitizeAiderMarkers(searchPart).trim();
    if (cleanSearch.length < 5) return null;

    const rawLines = cleanSearch.split(/\r?\n/).map(l => l.trim()).filter(l => l.length > 4 && !/^[{}()[\];,\s]+$/.test(l));
    if (rawLines.length === 0) return null;

    // Pick up to 3 most distinctive, non-trivial lines
    const sortedDistinctive = [...rawLines].sort((a, b) => b.length - a.length).slice(0, 3);
    const normCurrent = currentFilePath.replace(/\\/g, '/').toLowerCase().trim();

    for (const queryLine of sortedDistinctive) {
        if (signal?.aborted) break;
        try {
            const hits = await contextManager.searchWorkspaceContent(
                queryLine,
                { matchCase: false, wholeWord: false, literal: true, bypassGate: true },
                signal
            );

            for (const hit of hits) {
                if (!hit.path || hit.path.startsWith('Security Notice')) continue;
                const hitNorm = hit.path.replace(/\\/g, '/').toLowerCase().trim();
                if (hitNorm === normCurrent || hitNorm.endsWith('/' + normCurrent) || normCurrent.endsWith('/' + hitNorm)) {
                    continue; // Skip the file that already failed
                }

                // Verify match against actual disk content of candidate file
                const res = await contextManager.resolveWorkspaceFromPath(hit.path);
                if (res) {
                    try {
                        const fileBytes = await vscode.workspace.fs.readFile(res.uri);
                        const fileText = Buffer.from(fileBytes).toString('utf8');

                        const normalizedFileText = fileText.replace(/\r\n/g, '\n');
                        const normalizedSearch = cleanSearch.replace(/\r\n/g, '\n');

                        // Exact substring match
                        if (normalizedFileText.includes(normalizedSearch)) {
                            const lineNum = parseInt(hit.line || '1', 10) || 1;
                            return { filePath: res.relativePath, line: lineNum, documentContent: fileText, snippet: hit.snippet };
                        }

                        // Flexible trimmed lines match
                        const fLines = normalizedFileText.split('\n').map(l => l.trim());
                        const sLines = normalizedSearch.split('\n').map(l => l.trim()).filter(Boolean);

                        if (sLines.length > 0) {
                            for (let startIdx = 0; startIdx <= fLines.length - sLines.length; startIdx++) {
                                let matchCount = 0;
                                for (let k = 0; k < sLines.length; k++) {
                                    if (fLines[startIdx + k] === sLines[k]) {
                                        matchCount++;
                                    }
                                }
                                if (matchCount === sLines.length) {
                                    return { filePath: res.relativePath, line: startIdx + 1, documentContent: fileText, snippet: hit.snippet };
                                }
                            }
                        }
                    } catch {}
                }
            }
        } catch {}
    }

    return null;
}

/**
 * Balanced Aider hunk parser that tracks nested <<<<<<< SEARCH / >>>>>>> REPLACE markers.
 */
export function parseAiderHunks(rawBlock: string): AiderHunk[] {
    const hunks: AiderHunk[] = [];
    if (!rawBlock || typeof rawBlock !== 'string') return hunks;

    const lines = rawBlock.replace(/\r\n/g, '\n').split('\n');
    let i = 0;

    const isSearchMarker = (l: string) => /^<{7}\s*search\b/i.test(l.trim());
    const isReplaceMarker = (l: string) => /^>{7}\s*replace\b/i.test(l.trim());
    const isSeparatorMarker = (l: string) => /^={5,}$/.test(l.trim());

    while (i < lines.length) {
        const line = lines[i];
        if (isSearchMarker(line)) {
            const startLineIdx = i;
            const searchLines: string[] = [];
            const replaceLines: string[] = [];
            let inReplace = false;
            let depth = 1;
            let isClosed = false;

            i++;
            while (i < lines.length) {
                const curLine = lines[i];
                const trimmed = curLine.trim();

                if (!inReplace) {
                    if (isSearchMarker(curLine)) {
                        depth++;
                        searchLines.push(curLine);
                    } else if (isReplaceMarker(curLine)) {
                        if (depth > 1) {
                            depth--;
                            searchLines.push(curLine);
                        } else {
                            isClosed = true;
                            break;
                        }
                    } else if (isSeparatorMarker(curLine) && depth === 1) {
                        inReplace = true;
                        depth = 0;
                    } else {
                        searchLines.push(curLine);
                    }
                } else {
                    if (isSearchMarker(curLine)) {
                        if (depth === 0) {
                            isClosed = true;
                            i--;
                            break;
                        } else {
                            depth++;
                            replaceLines.push(curLine);
                        }
                    } else if (isReplaceMarker(curLine)) {
                        if (depth > 0) {
                            depth--;
                            replaceLines.push(curLine);
                        } else {
                            isClosed = true;
                            break;
                        }
                    } else if (isSeparatorMarker(curLine) && depth === 0) {
                        // Skip duplicate separator line to avoid leaking ======= into replace output
                        i++;
                        continue;
                    } else {
                        replaceLines.push(curLine);
                    }
                }
                i++;
            }

            if (isClosed || inReplace) {
                const searchPart = sanitizeAiderMarkers(searchLines.join('\n'));
                const replacePart = sanitizeAiderMarkers(replaceLines.join('\n'));
                const fullMatch = lines.slice(startLineIdx, i + 1).join('\n');
                hunks.push({
                    fullMatch,
                    searchPart,
                    replacePart,
                    startIndex: startLineIdx,
                    endIndex: i
                });
            }
        }
        i++;
    }

    return hunks;
}

export function extractAndStripMemory(responseText: string): { content: string, memory: string | null } {
    const match = responseText.match(/<memory>([\s\S]*?)<\/memory>/);
    return match ? { content: responseText.replace(match[0], '').trim(), memory: match[1].trim() } : { content: responseText, memory: null };
}

export interface ExtractedFileBlock {
    attrStr: string;
    rawContent: string;
    fullMatch: string;
    start: number;
    end: number;
    isClosed: boolean;
}

export interface ExtractedFileBlock {
    attrStr: string;
    rawContent: string;
    fullMatch: string;
    start: number;
    end: number;
    isClosed: boolean;
}

export interface FileTagAttributes {
    path: string;
    action: 'write' | 'patch' | 'update_symbol' | 'delete_code';
    symbol?: string;
}

/**
 * Robustly parses attributes from <file ...> tags.
 * Tolerates edge cases where LLMs hallucinate attribute names like file="...",
 * filepath="...", target="...", name="...", unquoted values, or missing actions.
 */
export function parseFileTagAttributes(attrStr: string, rawContent?: string): FileTagAttributes | null {
    if (!attrStr && !rawContent) return null;
    const cleanAttr = (attrStr || "").trim();

    // 1. Extract path using common synonyms (path, file_path, filepath, file, target, name, filename)
    // Supports double quotes, single quotes, or unquoted values
    const pathRegex = /(?:^|\s+)(?:path|file_path|filepath|file|target|name|filename)\s*=\s*(?:["']([^"']+)["']|([^\s>]+))/i;
    const pathMatch = cleanAttr.match(pathRegex);
    let filePath = pathMatch ? (pathMatch[1] || pathMatch[2] || "").trim() : "";
    const hasExplicitPathAttr = !!filePath;

    // Fallback: Check if attribute string starts with an unkeyed path e.g. <file "main.py"> or <file main.py>
    if (!filePath) {
        const unkeyedMatch = cleanAttr.match(/^(?:["']([^"']+)["']|([^\s=>"']+\.[a-zA-Z0-9_\-]+))/);
        if (unkeyedMatch) {
            filePath = (unkeyedMatch[1] || unkeyedMatch[2] || "").trim();
        }
    }

    if (!filePath) return null;

    filePath = filePath.replace(/^['"]|['"]$/g, '').trim();

    if (!isValidFilePath(filePath, { allowExtensionless: hasExplicitPathAttr })) {
        return null;
    }

    // 2. Extract action with synonyms (action, type, mode)
    const actionRegex = /(?:^|\s+)(?:action|type|mode)\s*=\s*(?:["']([^"']+)["']|([^\s>]+))/i;
    const actionMatch = cleanAttr.match(actionRegex);
    const actionRaw = actionMatch ? (actionMatch[1] || actionMatch[2] || "").toLowerCase().trim() : "";

    // 3. Extract symbol with synonyms (symbol, function, method, class)
    const symbolRegex = /(?:^|\s+)(?:symbol|function|method|class)\s*=\s*(?:["']([^"']+)["']|([^\s>]+))/i;
    const symbolMatch = cleanAttr.match(symbolRegex);
    let symbol = symbolMatch ? (symbolMatch[1] || symbolMatch[2] || "").trim() : "";

    // Handle embedded symbol in path (e.g. path="src/main.ts:myMethod")
    if (!symbol && filePath.includes(':') && !/^[a-zA-Z]:[\\/]/.test(filePath)) {
        const parts = filePath.split(':');
        filePath = parts[0].trim();
        symbol = parts.slice(1).join(':').trim();
    }

    if (actionRaw && !['write', 'create', 'overwrite', 'new', 'add', 'patch', 'update_symbol', 'delete_code', 'remove_code', 'remove', 'delete'].includes(actionRaw)) {
        return null;
    }

    let action: 'write' | 'patch' | 'update_symbol' | 'delete_code' = 'write';
    if (actionRaw === 'delete_code' || actionRaw === 'remove_code' || actionRaw === 'remove' || (actionRaw === 'delete' && rawContent && rawContent.trim().length > 0)) {
        action = 'delete_code';
    } else if (actionRaw === 'write' || actionRaw === 'create' || actionRaw === 'overwrite' || actionRaw === 'new' || actionRaw === 'add') {
        action = 'write';
    } else if (actionRaw === 'update_symbol' || (symbol && actionRaw !== 'patch')) {
        action = 'update_symbol';
    } else if (actionRaw === 'patch' || (rawContent && rawContent.includes('<<<<<<< SEARCH'))) {
        action = 'patch';
    }

    return { path: filePath, action, symbol: symbol || undefined };
}

/**
 * Depth-aware extractor for <file> mutation blocks.
 * Correctly handles nested <file>...</file> tags inside code strings or templates.
 */
export function normalizePseudoFileBlocks(text: string): string {
    if (!text || typeof text !== 'string') return '';
    let result = text;

    result = result.replace(/<execute_command\b[^>]*>[\s\r\n]*(?:<command\b[^>]*>([\s\S]*?)<\/command>|([\s\S]*?))[\s\r\n]*<\/execute_command>/gi, (_m, cmd1, cmd2) => {
        const body = (cmd1 ?? cmd2 ?? '').trim();
        return `<execute_code lang="bash">\n${body}\n</execute_code>`;
    });

    const replaceTagRegex = /<replace\b[^>]*>[\s\r\n]*<search\b[^>]*>([\s\S]*?)<\/search>[\s\r\n]*<(?:replace_with|replace)\b[^>]*>([\s\S]*?)<\/(?:replace_with|replace)>[\s\r\n]*<\/replace>/gi;
    result = result.replace(replaceTagRegex, (_match, s, r) => {
        return `<<<<<<< SEARCH\n${s.trimEnd()}\n=======\n${r.trimStart()}\n>>>>>>> REPLACE`;
    });

    const standaloneSearchReplace = /<search\b[^>]*>([\s\S]*?)<\/search>[\s\r\n]*<(?:replace_with|replace)\b[^>]*>([\s\S]*?)<\/(?:replace_with|replace)>/gi;
    result = result.replace(standaloneSearchReplace, (_match, s, r) => {
        return `<<<<<<< SEARCH\n${s.trimEnd()}\n=======\n${r.trimStart()}\n>>>>>>> REPLACE`;
    });

    result = result.replace(/^[ \t]*<delete_code\b([^>]*?)>([\s\S]*?)<\/delete_code>[ \t]*$/gim, (fullMatch, attrStr, body) => {
        const attrs = parseFileTagAttributes(attrStr);
        if (attrs?.path && isValidFilePath(attrs.path)) {
            return `\n\n<file path="${attrs.path}" action="delete_code">\n${body.trim()}\n</file>\n\n`;
        }
        return fullMatch;
    });

    const existingFileRanges: { start: number; end: number }[] = [];
    const existingFileRegex = /^[ \t]*<file\b[^>]*>[\s\S]*?<\/\s*file(?:\s+[^>\r\n]*)?\s*>/gim;
    let efm: RegExpExecArray | null;
    while ((efm = existingFileRegex.exec(result)) !== null) {
        existingFileRanges.push({ start: efm.index, end: efm.index + efm[0].length });
    }

    const fileHeaderRegex = /(?:(?:\$file\$|\*\*File\*\*|^File)\s*:\s*[`"']?([^\s`"'\r\n]+)[`"']?\s*(?:(?:\$action\$|\*\*Action\*\*|Action)\s*:\s*[`"']?(\w+)[`"']?)?)([\s\S]*?)(?=(?:(?:\$file\$|\*\*File\*\*|^File)\s*:\s*[`"']?[^\s`"'\r\n]+|<file\b|$))/gim;

    result = result.replace(fileHeaderRegex, (fullMatch, filePath, actionRaw, body, offset) => {
        if (existingFileRanges.some(r => offset >= r.start && offset < r.end)) return fullMatch;
        const cleanPath = (filePath || '').replace(/^[`"']|[`"']$/g, '').trim();
        if (!isValidFilePath(cleanPath)) return fullMatch;
        const hasAider = body.includes('<<<<<<< SEARCH');
        let action = 'write';
        if (actionRaw) {
            action = actionRaw.toLowerCase().includes('patch') ? 'patch' : 'write';
        } else if (hasAider) {
            action = 'patch';
        } else {
            action = 'write';
        }

        if (/<file\b/i.test(body)) return fullMatch;

        const hunks = body.match(/<<<<<<< SEARCH[\s\S]*?>>>>>>> REPLACE/g);
        if (hunks && hunks.length > 0) {
            return `\n\n<file path="${cleanPath}" action="patch">\n${hunks.join('\n\n')}\n</file>\n\n`;
        }

        const fenceMatch = body.match(/```(?:\w+)?\r?\n([\s\S]*?)\r?\n```/);
        if (fenceMatch) {
            return `\n\n<file path="${cleanPath}" action="${action}">\n${fenceMatch[1]}\n</file>\n\n`;
        }

        return fullMatch;
    });

    return result;
}

function findMatchingInlineBacktickEnd(line: string, startInLine: number): number {
    let tickCount = 0;
    while (startInLine + tickCount < line.length && line[startInLine + tickCount] === '`') {
        tickCount++;
    }
    if (tickCount === 0) return -1;
    let i = startInLine + tickCount;
    while (i < line.length) {
        if (line[i] === '`') {
            let closeCount = 0;
            while (i + closeCount < line.length && line[i + closeCount] === '`') {
                closeCount++;
            }
            if (closeCount === tickCount) {
                return i + closeCount;
            }
            i += closeCount;
        } else {
            i++;
        }
    }
    return -1;
}

export function extractFileBlocks(text: string): ExtractedFileBlock[] {
    const blocks: ExtractedFileBlock[] = [];
    if (!text || typeof text !== 'string') return blocks;

    const targetText = normalizePseudoFileBlocks(text);
    const len = targetText.length;

    let activeFence: { char: string; len: number } | null = null;
    let pendingWrapperFence: { start: number; char: string; len: number } | null = null;
    let inAiderHunk = false;
    let inThinkingTag: string | null = null;
    let processingBlockDepth = 0;
    let openBlock: {
        start: number;
        bodyStart: number;
        attrStr: string;
        startedAtLineStart: boolean;
        wrapperFence?: { start: number; char: string; len: number };
    } | null = null;

    const explicitPathAttrRegex = /\b(?:path|file_path|filepath|file)\s*=\s*(?:["'][^"']+["']|[^\s>]+)/i;
    const closeFileLineRegex = /^[ \t]*<\/\s*file(?:\s+[^>\r\n]*)?\s*>/i;
    const closeFileSliceRegex = /^<\/\s*file(?:\s+[^>\r\n]*)?\s*>/i;

    const isValidOpenTag = (attrStr: string, isAtLineStart: boolean): boolean => {
        const fileAttrs = parseFileTagAttributes(attrStr);
        if (!fileAttrs || !fileAttrs.path || !isValidFilePath(fileAttrs.path)) {
            return false;
        }
        if (!isAtLineStart && !explicitPathAttrRegex.test(attrStr)) {
            return false;
        }
        return true;
    };

    const nextNonEmptyLineStartsWithValidFile = (fromOffset: number): boolean => {
        let p = fromOffset;
        while (p < len) {
            let nl = targetText.indexOf('\n', p);
            if (nl === -1) nl = len;
            const line = targetText.slice(p, nl).replace(/\r$/, '');
            if (line.trim().length > 0) {
                const fm = line.match(/^[ \t]*<file\s+([^>]*?)>/i);
                return !!(fm && isValidOpenTag(fm[1] || '', true));
            }
            p = nl + 1;
        }
        return false;
    };

    const finalizeClosedBlock = (bodyEnd: number, closeEnd: number) => {
        if (!openBlock) return;
        let end = closeEnd;
        if (openBlock.wrapperFence) {
            const { char, len: fLen } = openBlock.wrapperFence;
            const textAfter = targetText.slice(end);
            const fenceAfterRegex = new RegExp(`^[ \\t]*(?:\\r?\\n)[ \\t]*${char}{${fLen},}[ \\t]*(?=\\r?\\n|$)`);
            const fenceAfterMatch = textAfter.match(fenceAfterRegex);
            if (fenceAfterMatch) {
                end += fenceAfterMatch[0].length;
            }
        }
        let rawContent = targetText.slice(openBlock.bodyStart, bodyEnd);
        if (/^```(?:\w+)?\r?\n([\s\S]*?)\r?\n```$/s.test(rawContent.trim())) {
            rawContent = rawContent.trim().replace(/^```(?:\w+)?\r?\n([\s\S]*?)\r?\n```$/s, '$1');
        }
        blocks.push({
            attrStr: openBlock.attrStr,
            rawContent,
            fullMatch: targetText.slice(openBlock.start, end),
            start: openBlock.start,
            end,
            isClosed: true
        });
        openBlock = null;
        inAiderHunk = false;
    };

    const hasClosedFenceWithOuterCloseFile = (fromOffset: number, fence: { char: string; len: number }): boolean => {
        let pos = fromOffset;
        let sawClosingFence = false;
        let openAfter = 0;
        let closeAfter = 0;
        while (pos < len) {
            let nl = targetText.indexOf('\n', pos);
            if (nl === -1) nl = len;
            const l = targetText.slice(pos, nl).replace(/\r$/, '');
            pos = nl + 1;

            if (!sawClosingFence) {
                const cf = l.match(/^[ \t]*(`{3,}|~{3,})(.*)$/);
                if (cf && cf[1][0] === fence.char && cf[1].length >= fence.len) {
                    const tr = cf[2] || '';
                    if (tr.trim() === '') {
                        sawClosingFence = true;
                        continue;
                    }
                    if (closeFileLineRegex.test(tr) && closeAfter >= openAfter) {
                        return true;
                    }
                }
            }

            if (closeFileLineRegex.test(l)) {
                closeAfter++;
                if (sawClosingFence && closeAfter > openAfter) {
                    return true;
                }
            } else {
                const nf = l.match(/^[ \t]*<file\s+([^>\r\n]*?)>/i);
                if (nf && !nf[1].trim().endsWith('/') && isValidOpenTag(nf[1] || '', true)) {
                    openAfter++;
                }
            }
        }
        return false;
    };

    let lineStart = 0;
    while (lineStart < len) {
        let nlIdx = targetText.indexOf('\n', lineStart);
        let lineEnd = nlIdx === -1 ? len : nlIdx;
        if (lineEnd > lineStart && targetText[lineEnd - 1] === '\r') {
            lineEnd--;
        }
        const nextLineStart = nlIdx === -1 ? len : nlIdx + 1;
        const lineText = targetText.slice(lineStart, lineEnd);

        if (openBlock) {
            const trimmedLine = lineText.trim();
            if (/^<{7}\s*search\b/i.test(trimmedLine)) {
                inAiderHunk = true;
            } else if (/^>{7}\s*replace\b/i.test(trimmedLine)) {
                inAiderHunk = false;
            }
        }

        // 1. Inside a fenced block (``` or ~~~)
        if (activeFence) {
            const closeFenceMatch = lineText.match(/^[ \t]*(`{3,}|~{3,})(.*)$/);
            if (closeFenceMatch && closeFenceMatch[1][0] === activeFence.char && closeFenceMatch[1].length >= activeFence.len) {
                const trailing = closeFenceMatch[2] || '';
                if (trailing.trim() === '') {
                    activeFence = null;
                    lineStart = nextLineStart;
                    continue;
                }
                if (openBlock && closeFileLineRegex.test(trailing)) {
                    const colOffset = lineText.indexOf(trailing);
                    activeFence = null;
                    // Fall through to scan </file> from colOffset
                    let col = colOffset;
                    while (col < lineText.length) {
                        if (lineText[col] === '`') {
                            const endCol = findMatchingInlineBacktickEnd(lineText, col);
                            if (endCol !== -1) { col = endCol; continue; }
                        }
                        const closeMatch = openBlock && lineText[col] === '<' ? lineText.slice(col).match(closeFileSliceRegex) : null;
                        if (closeMatch) {
                            finalizeClosedBlock(lineStart + col, lineStart + col + closeMatch[0].length);
                            col += closeMatch[0].length;
                            continue;
                        }
                        col++;
                    }
                    lineStart = nextLineStart;
                    continue;
                }
            }
            // If an unclosed fence is inside <file>, do not let it swallow a real outer </file>
            if (openBlock && closeFileLineRegex.test(lineText) && !hasClosedFenceWithOuterCloseFile(nextLineStart, activeFence)) {
                activeFence = null;
            } else {
                lineStart = nextLineStart;
                continue;
            }
        }

        // 2. Check if this line opens a fenced code block (``` or ~~~)
        const openFenceMatch = lineText.match(/^[ \t]*(`{3,}|~{3,})(.*)$/);
        if (openFenceMatch) {
            const fMarker = openFenceMatch[1];
            const fChar = fMarker[0];
            const fLen = fMarker.length;
            const fTrailing = openFenceMatch[2] || '';
            const isSingleLineInline = fChar === '`' && fTrailing.includes(fMarker);

            if (!isSingleLineInline) {
                if (!openBlock && nextNonEmptyLineStartsWithValidFile(nextLineStart)) {
                    pendingWrapperFence = { start: lineStart, char: fChar, len: fLen };
                } else {
                    pendingWrapperFence = null;
                    activeFence = { char: fChar, len: fLen };
                }
                lineStart = nextLineStart;
                continue;
            }
        }

        // 3. Scan line outside fenced code blocks, skipping inline backtick spans
        let col = 0;
        let seenNonWhitespace = false;
        while (col < lineText.length) {
            const ch = lineText[col];
            if (ch === '`') {
                seenNonWhitespace = true;
                pendingWrapperFence = null;
                const endCol = findMatchingInlineBacktickEnd(lineText, col);
                if (endCol !== -1) {
                    col = endCol;
                    continue;
                }
                col++;
                continue;
            }

            if (ch === '<') {
                const slice = lineText.slice(col);

                if (openBlock) {
                    // Close when an open <file> is detected (start of line OR mid-line), outside fences & backticks
                    const closeMatch = slice.match(closeFileSliceRegex);
                    if (closeMatch) {
                        const closeLen = closeMatch[0].length;
                        const closeEnd = lineStart + col + closeLen;
                        let adjustedEnd = closeEnd;
                        if (!seenNonWhitespace) {
                            const trailingAfterClose = lineText.slice(col + closeLen);
                            if (trailingAfterClose.trim() === '') {
                                adjustedEnd = nextLineStart;
                            }
                        }
                        finalizeClosedBlock(lineStart + col, adjustedEnd);
                        col += closeLen;
                        seenNonWhitespace = true;
                        continue;
                    }

                    // Line-start implicit recovery if a new valid <file ...> starts before </file> (outside Aider hunks)
                    if (!seenNonWhitespace && !inAiderHunk) {
                        const nextOpenMatch = slice.match(/^<file\s+([^>\r\n]*?)>/i);
                        if (nextOpenMatch && isValidOpenTag(nextOpenMatch[1] || '', true)) {
                            finalizeClosedBlock(lineStart + col, lineStart + col);
                            if (nextOpenMatch[1].trim().endsWith('/')) {
                                col += nextOpenMatch[0].length;
                                seenNonWhitespace = true;
                                continue;
                            }
                            openBlock = {
                                start: lineStart + col,
                                bodyStart: lineStart + col + nextOpenMatch[0].length,
                                attrStr: nextOpenMatch[1] || '',
                                startedAtLineStart: !seenNonWhitespace
                            };
                            inAiderHunk = false;
                            col += nextOpenMatch[0].length;
                            seenNonWhitespace = true;
                            continue;
                        }
                    }
                } else {
                    const openMatch = slice.match(/^<file\s+([^>\r\n]*?)>/i);
                    if (openMatch && isValidOpenTag(openMatch[1] || '', !seenNonWhitespace)) {
                        if (openMatch[1].trim().endsWith('/')) {
                            pendingWrapperFence = null;
                            col += openMatch[0].length;
                            seenNonWhitespace = true;
                            continue;
                        }
                        const wrapper = !seenNonWhitespace ? pendingWrapperFence || undefined : undefined;
                        openBlock = {
                            start: wrapper ? wrapper.start : lineStart + col,
                            bodyStart: lineStart + col + openMatch[0].length,
                            attrStr: openMatch[1] || '',
                            startedAtLineStart: !seenNonWhitespace,
                            wrapperFence: wrapper
                        };
                        inAiderHunk = false;
                        pendingWrapperFence = null;
                        col += openMatch[0].length;
                        seenNonWhitespace = true;
                        continue;
                    }
                }
            }

            if (ch !== ' ' && ch !== '\t') {
                seenNonWhitespace = true;
                pendingWrapperFence = null;
            }
            col++;
        }

        lineStart = nextLineStart;
    }

    if (openBlock) {
        let rawContent = targetText.slice(openBlock.bodyStart);
        if (/^```(?:\w+)?\r?\n([\s\S]*?)\r?\n```$/s.test(rawContent.trim())) {
            rawContent = rawContent.trim().replace(/^```(?:\w+)?\r?\n([\s\S]*?)\r?\n```$/s, '$1');
        }
        blocks.push({
            attrStr: openBlock.attrStr,
            rawContent,
            fullMatch: targetText.slice(openBlock.start),
            start: openBlock.start,
            end: len,
            isClosed: false
        });
    }

    return blocks;
}

/**
 * Scans text for an explicit completion end tag (</end>, </done>, <end/>, <done/>, <end>, <done>)
 * outside thinking blocks, <file>/<delete_code>/<execute_code> blocks, fenced code blocks, and inline backticks.
 * Returns the character offsets of the first valid end tag so streaming can terminate immediately.
 */
export function findExplicitEndTag(text: string): { index: number; endIndex: number; tag: string } | null {
    if (!text || typeof text !== 'string') return null;

    const THINK_TAGS = new Set(['think', 'thinking', 'thought', 'analysis', 'reasoning']);
    const len = text.length;
    let lineStart = 0;

    let activeFence: { char: string; len: number } | null = null;
    let activeThinkTag: string | null = null;
    let activeOpaqueTag: 'file' | 'delete_code' | 'execute_code' | 'lollms_tool' | 'lollms_form' | 'user_instruction' | 'mission_briefing' | null = null;
    let detailsDepth = 0;

    while (lineStart < len) {
        let nlIdx = text.indexOf('\n', lineStart);
        let lineEnd = nlIdx === -1 ? len : nlIdx;
        if (lineEnd > lineStart && text[lineEnd - 1] === '\r') {
            lineEnd--;
        }
        const nextLineStart = nlIdx === -1 ? len : nlIdx + 1;
        const lineText = text.slice(lineStart, lineEnd);

        if (activeFence) {
            const cf = lineText.match(/^[ \t]*(`{3,}|~{3,})(.*)$/);
            if (cf && cf[1][0] === activeFence.char && cf[1].length >= activeFence.len && (cf[2] || '').trim() === '') {
                activeFence = null;
            }
            lineStart = nextLineStart;
            continue;
        }

        if (!activeThinkTag && !activeOpaqueTag && detailsDepth === 0) {
            const of = lineText.match(/^[ \t]*(`{3,}|~{3,})(.*)$/);
            if (of) {
                const marker = of[1];
                const ch = marker[0];
                const trailing = of[2] || '';
                const isInline = ch === '`' && trailing.includes(marker);
                if (!isInline) {
                    activeFence = { char: ch, len: marker.length };
                    lineStart = nextLineStart;
                    continue;
                }
            }
        }

        let col = 0;
        let seenNonWs = false;
        while (col < lineText.length) {
            const ch = lineText[col];

            if (!activeThinkTag && !activeOpaqueTag && detailsDepth === 0 && ch === '`') {
                const endCol = findMatchingInlineBacktickEnd(lineText, col);
                if (endCol !== -1) {
                    col = endCol;
                    seenNonWs = true;
                    continue;
                }
                col++;
                seenNonWs = true;
                continue;
            }

            if (ch === '<') {
                const slice = lineText.slice(col);

                if (activeThinkTag) {
                    const closeThinkM = slice.match(/^<\/\s*(think|thinking|thought|analysis|reasoning)\s*>/i);
                    if (closeThinkM) {
                        activeThinkTag = null;
                        col += closeThinkM[0].length;
                        seenNonWs = true;
                        continue;
                    }
                    col++;
                    seenNonWs = true;
                    continue;
                }

                if (activeOpaqueTag) {
                    const closeOpaqueRe = new RegExp(`^<\\/\\s*${activeOpaqueTag}\\s*>`, 'i');
                    const closeOpaqueM = slice.match(closeOpaqueRe);
                    if (closeOpaqueM && (!seenNonWs || lineText.slice(col + closeOpaqueM[0].length).trim() === '' || /^<(?:\/?(?:end|done))(?:\s*\/?)>/i.test(lineText.slice(col + closeOpaqueM[0].length).trim()))) {
                        activeOpaqueTag = null;
                        col += closeOpaqueM[0].length;
                        seenNonWs = true;
                        continue;
                    }
                    col++;
                    seenNonWs = true;
                    continue;
                }

                if (detailsDepth > 0) {
                    const closeDetailsM = slice.match(/^<\/\s*details\s*>/i);
                    if (closeDetailsM) {
                        detailsDepth--;
                        col += closeDetailsM[0].length;
                        seenNonWs = true;
                        continue;
                    }
                    const openDetailsM = slice.match(/^<details\b[^>]*>/i);
                    if (openDetailsM && !openDetailsM[0].trimEnd().endsWith('/>')) {
                        detailsDepth++;
                        col += openDetailsM[0].length;
                        seenNonWs = true;
                        continue;
                    }
                    col++;
                    seenNonWs = true;
                    continue;
                }

                const openDetailsM = slice.match(/^<details\b[^>]*>/i);
                if (openDetailsM && !openDetailsM[0].trimEnd().endsWith('/>')) {
                    detailsDepth++;
                    col += openDetailsM[0].length;
                    seenNonWs = true;
                    continue;
                }

                const openThinkM = slice.match(/^<(think|thinking|thought|analysis|reasoning)\b[^>]*>/i);
                if (openThinkM && !openThinkM[0].trimEnd().endsWith('/>')) {
                    activeThinkTag = openThinkM[1].toLowerCase();
                    col += openThinkM[0].length;
                    seenNonWs = true;
                    continue;
                }

                const openFileM = slice.match(/^<file\s+([^>\r\n]*?)>/i);
                if (openFileM) {
                    const attrs = parseFileTagAttributes(openFileM[1] || '');
                    if (attrs && attrs.path && isValidFilePath(attrs.path)) {
                        if (!openFileM[1].trimEnd().endsWith('/')) {
                            activeOpaqueTag = 'file';
                        }
                        col += openFileM[0].length;
                        seenNonWs = true;
                        continue;
                    }
                }

                const openOpaqueM = slice.match(/^<(delete_code|execute_code|lollms_tool|lollms_form|user_instruction|mission_briefing)\b([^>\r\n]*?)>/i);
                if (openOpaqueM) {
                    if (!openOpaqueM[2].trimEnd().endsWith('/')) {
                        activeOpaqueTag = openOpaqueM[1].toLowerCase() as any;
                    }
                    col += openOpaqueM[0].length;
                    seenNonWs = true;
                    continue;
                }

                const endTagM = slice.match(/^<(\/?(?:end|done))(?:\s*\/?)>/i);
                if (endTagM) {
                    return {
                        index: lineStart + col,
                        endIndex: lineStart + col + endTagM[0].length,
                        tag: endTagM[0]
                    };
                }
            }

            if (ch !== ' ' && ch !== '\t') {
                seenNonWs = true;
            }
            col++;
        }

        lineStart = nextLineStart;
    }

    return null;
}

/**
 * Returns true if the text contains an interactive <lollms_form> or <form> block outside protected regions.
 */
export function detectInteractiveForm(text: string, isProtected?: (idx: number) => boolean): boolean {
    if (!text || typeof text !== 'string') return false;
    const check = (re: RegExp): boolean => {
        re.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = re.exec(text)) !== null) {
            if (!isProtected || !isProtected(m.index)) {
                return true;
            }
        }
        return false;
    };
    return check(/<lollms_form\b[^>]*>[\s\S]*?<\/lollms_form>/gi) ||
        check(/(?:^[ \t]*|(?<=>)[ \t]*)<form\b[^>]*>[\s\S]*?<\/form>/gim);
}

/**
 * Detects whether the model's turn demands user interaction (via form, <user_instruction>,
 * <delete_files>, user-input tool calls, or natural-language questions/requests when no tool calls remain).
 */
export function detectUserInteractionDemand(
    text: string,
    options?: {
        isProtected?: (idx: number) => boolean;
        hasPendingTools?: boolean;
        allowDeleteFiles?: boolean;
        discoveredActions?: Array<{ tag: string; params: string; attrStr?: string }>;
    }
): { demanded: boolean; reason?: string } {
    if (!text || typeof text !== 'string') return { demanded: false };
    const isProtected = options?.isProtected;

    if (detectInteractiveForm(text, isProtected)) {
        return { demanded: true, reason: 'form' };
    }

    const userInstrRegex = /<user_instruction\b[^>]*>/gim;
    let uiMatch: RegExpExecArray | null;
    while ((uiMatch = userInstrRegex.exec(text)) !== null) {
        if (!isProtected || !isProtected(uiMatch.index)) {
            return { demanded: true, reason: 'user_instruction' };
        }
    }

    if (options?.allowDeleteFiles !== false) {
        const delRegex = /(?:^[ \t]*|(?<=>)[ \t]*)<(?:delete_files|delete_file)\b/gim;
        let delMatch: RegExpExecArray | null;
        while ((delMatch = delRegex.exec(text)) !== null) {
            if (!isProtected || !isProtected(delMatch.index)) {
                return { demanded: true, reason: 'delete_files' };
            }
        }
    }

    if (Array.isArray(options?.discoveredActions)) {
        for (const act of options.discoveredActions) {
            if (act.tag === 'lollms_tool') {
                const combined = `${act.attrStr || ''} ${act.params || ''}`;
                if (/\b(?:request_user_input|delegate_to_user)\b/i.test(combined)) {
                    return { demanded: true, reason: 'user_input_tool' };
                }
            }
        }
    }

    if (!options?.hasPendingTools) {
        const prose = stripThinkingTags(text)
            .replace(/<file\b[^>]*>[\s\S]*?(?:<\/file>|$)/gi, '')
            .replace(/<execute_code\b[^>]*>[\s\S]*?(?:<\/execute_code>|$)/gi, '')
            .replace(/<plan\b[^>]*>[\s\S]*?<\/plan>/gi, '')
            .replace(/```[\s\S]*?(?:```|$)/g, '')
            .replace(/~~~[\s\S]*?(?:~~~|$)/g, '')
            .replace(/`[^`\r\n]+`/g, '')
            .replace(/<[^>]+>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();

        if (prose.length > 0) {
            const explicitUserPromptRe = /\b(?:please\s+(?:confirm|clarify|provide|share|paste|specify|choose|select|pick|tell\s+me|let\s+me\s+know|run|execute|test|verify|check|inspect|review|apply|approve|answer|reply|respond)|let\s+me\s+know\s+(?:if|which|what|whether|how|when|once)|could\s+you\s+(?:please\s+)?(?:confirm|clarify|provide|share|paste|specify|choose|run|test|verify|check|tell\s+me)|can\s+you\s+(?:please\s+)?(?:confirm|clarify|provide|share|paste|specify|choose|run|test|verify|check|tell\s+me)|would\s+you\s+like\s+(?:me\s+to|to)|do\s+you\s+want\s+(?:me\s+to|to)|shall\s+i\b|should\s+i\b|waiting\s+for\s+your\s+(?:input|response|confirmation|feedback|reply|answer|decision)|once\s+you(?:'ve|\s+have)?\s+(?:run|tested|verified|confirmed|provided|replied)|your\s+(?:turn|input|decision|confirmation|feedback)\s+is\s+(?:needed|required))\b/i;
            if (explicitUserPromptRe.test(prose) || prose.endsWith('?')) {
                return { demanded: true, reason: 'prose_user_interaction' };
            }
        }
    }

    return { demanded: false };
}
