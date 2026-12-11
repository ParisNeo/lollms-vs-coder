import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { Worker } from 'worker_threads';

/**
 * ==========================================
 * 🧊 LOLLMS SOURCE CODE ONTOLOGY & WORKER ENGINE
 * ==========================================
 */

export type GraphNode = {
    id: string;
    label: string;
    type: string;
    filePath?: string;
    startLine?: number;
    docstring?: string;
    methods?: string[];
    attributes?: string[];
    signature?: string;
    linesCount?: number;
    isCircular?: boolean;
    parent?: string;
};

export type GraphEdge = {
    id: string;
    source: string;
    target: string;
    label: string;
    isCircular?: boolean;
};

export type GraphData = {
    nodes: GraphNode[];
    edges: GraphEdge[];
};

export type BuildState = 'idle' | 'building' | 'ready' | 'error';
export type ContextSetter = (key: string, value: any) => void;

export const BLOCKED_GRAPH_DIRECTORIES = new Set([
    // Virtual Environments & Package Trees
    'venv', '.venv', 'env', '.env', 'virtualenv', 'conda-env', 'site-packages', 'dist-packages',
    // Build Artifacts & Compiler Outputs
    'dist', 'build', 'out', 'bin', 'obj', 'target', 'release', 'debug', 'pkg', 'generated',
    '.output', 'output', 'coverage', '.nyc_output',
    // Data Workspaces & Storage Caches
    'data', 'data_workspace', 'dataset', 'datasets', 'discussions', 'artefacts', 'artifacts', 'workspace_data', 'artefacts_metadata',
    // System, Editor, & Toolchain Caches
    'node_modules', '.git', '.github', '.lollms', '.lollms_code', 'lollms_code', '.claude', 'claude',
    '.vscode', '.idea', '__pycache__',
    '.pytest_cache', '.mypy_cache', '.ruff_cache', '.tox', '.cache', 'vendor',
    '.next', '.nuxt', '.turbo', '.svelte-kit', 'bower_components', 'jspm_packages', '.yarn'
]);

export function isPathBlockedFromGraph(filePathOrRel: string): boolean {
    if (!filePathOrRel) return true;
    const normalized = filePathOrRel.replace(/\\/g, '/').toLowerCase().trim();

    const basename = path.posix.basename(normalized);
    if (basename.endsWith('.min.js') || basename.endsWith('.min.css') || basename.endsWith('.map') ||
        basename === 'package-lock.json' || basename === 'yarn.lock' || basename === 'pnpm-lock.yaml') {
        return true;
    }

    const segments = normalized.split('/').filter(Boolean);
    for (const seg of segments) {
        if (BLOCKED_GRAPH_DIRECTORIES.has(seg)) {
            return true;
        }
        if (seg.endsWith('.egg-info') || seg.endsWith('.dist-info')) {
            return true;
        }
    }
    return false;
}

// --- INLINE WORKER SOURCE CODE ---
// This code executes entirely inside a separate Node.js worker thread.
// Parses file contents, extracts imports/methods/calls/docstrings, and returns results.
const WORKER_PARSE_SCRIPT = `
const { parentPort, workerData } = require('worker_threads');
const fs = require('fs');

function extractImports(text, ext) {
    const imports = [];
    if (['ts', 'js', 'tsx', 'jsx', 'mjs', 'cjs'].includes(ext)) {
        const esImportRegex = /(?:import|export)\\s+(?:type\\s+)?(?:[\\w\\s{},*]+from\\s+)?['"]([^'"]+)['"]/g;
        let match;
        while ((match = esImportRegex.exec(text)) !== null) {
            imports.push(match[1]);
        }
        const dynamicImportRegex = /import\\s*\\(\\s*['"]([^'"]+)['"]\\s*\\)/g;
        while ((match = dynamicImportRegex.exec(text)) !== null) {
            imports.push(match[1]);
        }
        const requireRegex = /require\\s*\\(\\s*['"]([^'"]+)['"]\\s*\\)/g;
        while ((match = requireRegex.exec(text)) !== null) {
            imports.push(match[1]);
        }
    } else if (ext === 'py') {
        const fromImportRegex = /^from\\s+([\\w\\.]+)\\s+import/gm;
        let match;
        while ((match = fromImportRegex.exec(text)) !== null) {
            imports.push(match[1].replace(/\\./g, '/'));
        }
        const importRegex = /^import\\s+([^\\n]+)/gm;
        while ((match = importRegex.exec(text)) !== null) {
            const modules = match[1].split(',');
            modules.forEach(m => {
                const cleanName = m.trim().split(/\\s+as\\s+/)[0];
                if (cleanName) imports.push(cleanName.replace(/\\./g, '/'));
            });
        }
    }
    return imports;
}

function extractInvocations(text, ext) {
    const calls = [];
    const callRegex = /\\b([a-zA-Z_][a-zA-Z0-9_]*)\\s*\\(/g;
    const reserved = new Set([
        'if', 'for', 'while', 'switch', 'catch', 'return', 'typeof', 'sizeof',
        'require', 'import', 'function', 'class', 'super', 'print', 'len', 'range', 'def'
    ]);
    let match;
    while ((match = callRegex.exec(text)) !== null) {
        const name = match[1];
        if (!reserved.has(name) && name.length > 1) {
            calls.push(name);
        }
    }
    return Array.from(new Set(calls));
}

function extractDocstring(lines, index, ext) {
    if (ext === 'py') {
        // Python: check lines immediately following the def/class declaration
        for (let i = index + 1; i < Math.min(lines.length, index + 8); i++) {
            const trimmed = lines[i].trim();
            if (!trimmed) continue;
            if (trimmed.startsWith('"""') || trimmed.startsWith("'''")) {
                const quote = trimmed.startsWith('"""') ? '"""' : "'''";
                if (trimmed.length > 3 && trimmed.slice(3).includes(quote)) {
                    const inner = trimmed.slice(3);
                    return inner.slice(0, inner.indexOf(quote)).trim();
                }
                const docLines = [trimmed.slice(3)];
                for (let j = i + 1; j < Math.min(lines.length, i + 45); j++) {
                    const nextTrim = lines[j].trim();
                    if (nextTrim.includes(quote)) {
                        docLines.push(nextTrim.slice(0, nextTrim.indexOf(quote)));
                        break;
                    }
                    docLines.push(lines[j]);
                }
                return docLines.join(' ').replace(/\\s+/g, ' ').trim();
            }
            break;
        }
    } else {
        // Doxygen / JSDoc / Javadoc / Rustdoc / C# XML doc comments preceding declaration
        let i = index - 1;
        while (i >= 0 && (lines[i].trim().startsWith('@') || lines[i].trim().startsWith('['))) {
            i--; // Skip decorators or C# attributes
        }
        if (i >= 0 && lines[i].trim().endsWith('*/')) {
            const docLines = [];
            let inBlock = true;
            while (i >= 0 && inBlock) {
                const line = lines[i].trim();
                if (line.startsWith('/**') || line.startsWith('/*!') || line.startsWith('/*')) {
                    inBlock = false;
                    const clean = line.replace(/^\\/\\*[*!]?/, '').replace(/\\*\\/$/, '').trim();
                    if (clean) docLines.unshift(clean);
                } else {
                    const clean = line.replace(/^\\*\\s?/, '').replace(/\\*\\/$/, '').trim();
                    if (clean) docLines.unshift(clean);
                }
                i--;
            }
            return docLines.join(' ').replace(/\\s+/g, ' ').trim();
        } else if (i >= 0 && (lines[i].trim().startsWith('///') || lines[i].trim().startsWith('//!'))) {
            const docLines = [];
            while (i >= 0 && (lines[i].trim().startsWith('///') || lines[i].trim().startsWith('//!'))) {
                const clean = lines[i].trim().replace(/^\\/\\/([/!])?\\s?/, '');
                docLines.unshift(clean);
                i--;
            }
            return docLines.join(' ').replace(/\\s+/g, ' ').trim();
        }
    }
    return '';
}

const { absolutePath, ext, normalizedPath } = workerData;
let text = '';
try {
    text = fs.readFileSync(absolutePath, 'utf8');
} catch (err) {
    text = '';
}

const rawLines = text.split('\\n');
const localNodes = [];
const localEdges = [];
const calls = extractInvocations(text, ext);

let nextNodeIdNum = 1;
let currentClass = null;
let currentClassIndent = 0;

rawLines.forEach((line, index) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    const indent = line.search(/\\S/);

    // Support standard function, arrow function exports (const x = () =>), and Python def
    const fnMatch = line.match(/(?:export\\s+)?(?:async\\s+)?function\\s+([a-zA-Z0-9_]+)\\s*\\(([^)]*)\\)(?:\\s*:\\s*([^\\{]+))?/) ||
                    line.match(/(?:export\\s+)?const\\s+([a-zA-Z0-9_]+)\\s*=\\s*(?:async\\s*)?\\([^)]*\\)\\s*(?::\\s*[^=]+)?=>/);
    const pyMatch = line.match(/^\\s*(?:async\\s+)?def\\s+([a-zA-Z0-9_]+)\\s*\\(([^)]*)\\)(?:\\s*->\\s*([^:]+))?\\s*:/);

    if ((fnMatch || pyMatch) && !currentClass) {
        const name = fnMatch ? fnMatch[1] : pyMatch[1];
        const args = fnMatch ? fnMatch[2] : pyMatch[2];
        const ret = fnMatch ? (fnMatch[3] || 'any') : (pyMatch[3] || 'None');
        const doc = extractDocstring(rawLines, index, ext);

        localNodes.push({
            id: \`fn_\${nextNodeIdNum++}\`,
            label: name,
            type: 'function',
            filePath: normalizedPath,
            startLine: index,
            docstring: doc || undefined,
            signature: \`\${name}(\${args.trim()}) -> \${ret.trim()}\`,
            params: args.trim(),
            returnType: ret.trim()
        });
    }

    const classMatch = line.match(/(?:export\\s+)?(?:abstract\\s+)?class\\s+([a-zA-Z0-9_]+)/);
    if (classMatch) {
        const className = classMatch[1];
        const classNodeId = \`class_\${nextNodeIdNum++}\`;
        const doc = extractDocstring(rawLines, index, ext);

        currentClass = {
            id: classNodeId,
            label: className,
            type: 'class',
            filePath: normalizedPath,
            startLine: index,
            docstring: doc || undefined,
            methods: [],
            attributes: []
        };
        currentClassIndent = indent;
        localNodes.push(currentClass);
        return;
    }

    if (currentClass) {
        if (ext === 'py') {
            if (indent <= currentClassIndent && !trimmed.startsWith('def') && !trimmed.startsWith('class') && !trimmed.startsWith('@')) {
                if (!trimmed.startsWith('#') && trimmed.length > 0) {
                    currentClass = null; 
                }
            }
        } else {
            if (line.match(/^}/) && indent === currentClassIndent) {
                currentClass = null;
            }
        }

        if (currentClass) {
            let methodMatch;
            if (ext === 'py') {
                methodMatch = line.match(/^\\s+def\\s+([a-zA-Z0-9_]+)\\s*\\(([^)]*)\\)(?:\\s*->\\s*([^:]+))?\\s*:/);
                if (methodMatch) {
                    const methodName = methodMatch[1];
                    const methodNodeId = \`method_\${nextNodeIdNum++}\`;
                    const doc = extractDocstring(rawLines, index, ext);

                    localNodes.push({
                        id: methodNodeId,
                        label: methodName,
                        type: 'method',
                        filePath: normalizedPath,
                        startLine: index,
                        docstring: doc || undefined,
                        signature: \`\${methodName}(\${methodMatch[2].trim()}) -> \${methodMatch[3]?.trim() || 'None'}\`,
                        params: methodMatch[2].trim(),
                        returnType: methodMatch[3]?.trim() || 'None'
                    });
                    localEdges.push({ source: currentClass.id, target: methodNodeId, label: 'contains' });
                }
            } else {
                methodMatch = line.match(/(?:public|private|protected|static|async|\\s)*\\s+([a-zA-Z0-9_]+)\\s*\\(([^)]*)\\)(?:\\s*:\\s*([^\\{]+))?/);
                if (methodMatch && !['if', 'for', 'while', 'switch', 'catch', 'constructor'].includes(methodMatch[1])) {
                    const methodName = methodMatch[1];
                    const methodNodeId = \`method_\${nextNodeIdNum++}\`;
                    const doc = extractDocstring(rawLines, index, ext);

                    localNodes.push({
                        id: methodNodeId,
                        label: methodName,
                        type: 'method',
                        filePath: normalizedPath,
                        startLine: index,
                        docstring: doc || undefined,
                        signature: \`\${methodName}(\${methodMatch[2].trim()}) : \${methodMatch[3]?.trim() || 'any'}\`,
                        params: methodMatch[2].trim(),
                        returnType: methodMatch[3]?.trim() || 'any'
                    });
                    localEdges.push({ source: currentClass.id, target: methodNodeId, label: 'contains' });
                }
            }
        }
    }
});

const imports = extractImports(text, ext);

parentPort.postMessage({
    nodes: localNodes,
    edges: localEdges,
    imports,
    calls,
    linesCount: rawLines.length
});
`;

export interface RdfTriple {
    s: string;
    p: string;
    o: string;
}

export interface SparqlBinding {
    [variable: string]: string;
}

export class CodeGraphManager {
    private workspaceRoot?: vscode.Uri;
    private graph: GraphData = { nodes: [], edges: [] };
    private buildState: BuildState = 'idle';
    private lastError?: string;
    private contextSetter?: ContextSetter;
    private abortController?: AbortController;

    private activeBuildPromise: Promise<void> | null = null;
    private activeIncrementalPromises = new Map<string, Promise<void>>();
    private _saveCacheTimer?: NodeJS.Timeout;

    // High-performance caching layers for incremental compiles
    private parsedFilesCache = new Map<string, {
        nodes: GraphNode[];
        edges: GraphEdge[];
        imports: string[];
        calls?: string[];
        linesCount: number;
    }>();

    private fileIdsMap = new Map<string, string>(); // filePath -> File node ID

    constructor() {}

    /**
     * Direct, high-speed in-process AST & symbol parser.
     * Eliminates worker thread eval failures and guarantees 100% reliable parsing across all platforms.
     */
    private parseFileDirect(absolutePath: string, ext: string, normalizedPath: string): any {
            let text = '';
            try {
                text = fs.readFileSync(absolutePath, 'utf8');
            } catch {
                return { nodes: [], edges: [], imports: [], calls: [], linesCount: 0 };
            }

            const normalizedText = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
            const rawLines = normalizedText.split('\n');
            const localNodes: any[] = [];
            const localEdges: any[] = [];
            let nextNodeIdNum = 1;

            const imports: string[] = [];
            const calls: string[] = [];

            // 1. EXTRACT IMPORTS ACROSS LANGUAGES
            if (['ts', 'js', 'tsx', 'jsx', 'mjs', 'cjs', 'vue'].includes(ext)) {
                const importRegex = /(?:import|export)\s+(?:type\s+)?(?:[\w\s{},*]+from\s+)?['"]([^'"]+)['"]/g;
                let m;
                while ((m = importRegex.exec(normalizedText)) !== null) {
                    imports.push(m[1]);
                }
                const dynamicImportRegex = /import\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
                while ((m = dynamicImportRegex.exec(normalizedText)) !== null) {
                    imports.push(m[1]);
                }
                const requireRegex = /require\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
                while ((m = requireRegex.exec(normalizedText)) !== null) {
                    imports.push(m[1]);
                }
            } else if (ext === 'py') {
                const fromImportRegex = /^from\s+([.\w]+)\s+import/gm;
                let m;
                while ((m = fromImportRegex.exec(normalizedText)) !== null) {
                    imports.push(m[1].replace(/\./g, '/'));
                }
                const importRegex = /^import\s+([^\n#]+)/gm;
                while ((m = importRegex.exec(normalizedText)) !== null) {
                    const modules = m[1].split(',');
                    modules.forEach(mod => {
                        const cleanName = mod.trim().split(/\s+as\s+/)[0].trim();
                        if (cleanName) imports.push(cleanName.replace(/\./g, '/'));
                    });
                }
            } else if (['c', 'cc', 'cpp', 'cxx', 'h', 'hpp', 'hxx', 'hh'].includes(ext)) {
                // C / C++ preprocessor includes (both <system> and "local" forms)
                const includeRegex = /^\s*#\s*include\s*[<"]([^>"]+)[>"]/gm;
                let m;
                while ((m = includeRegex.exec(normalizedText)) !== null) {
                    imports.push(m[1].replace(/\\/g, '/'));
                }
            }

            // 2. EXTRACT CALLS (Functions, Methods, and Member Invocations)
            const callRegex = /(?:this\.|self\.|[\w]+\.)?([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/g;
            const reservedKeywords = new Set([
                'if', 'for', 'while', 'switch', 'catch', 'return', 'typeof', 'sizeof',
                'require', 'import', 'function', 'class', 'super', 'print', 'len', 'range',
                'def', 'async', 'await', 'new', 'throw', 'yield', 'console', 'log', 'then',
                'catch', 'finally', 'resolve', 'reject', 'setTimeout', 'setInterval', 'clearTimeout'
            ]);
            let callMatch;
            while ((callMatch = callRegex.exec(normalizedText)) !== null) {
                const name = callMatch[1];
                if (!reservedKeywords.has(name) && name.length > 2) {
                    calls.push(name);
                }
            }
            const uniqueCalls = Array.from(new Set(calls));

            // 3. VUE.JS COMPONENT RECONNAISSANCE (.vue)
            if (ext === 'vue') {
                const componentName = path.posix.basename(normalizedPath, '.vue');
                const componentNodeId = `comp_${nextNodeIdNum++}`;

                const compNode = {
                    id: componentNodeId,
                    label: componentName,
                    type: 'component',
                    filePath: normalizedPath,
                    startLine: 0
                };
                localNodes.push(compNode);

                // Extract script content (both <script> and <script setup>)
                const scriptMatch = normalizedText.match(/<script\b[^>]*>([\s\S]*?)<\/script>/i);
                const scriptContent = scriptMatch ? scriptMatch[1] : '';

                if (scriptContent) {
                    const scriptLines = scriptContent.split('\n');
                    scriptLines.forEach((sLine, sIdx) => {
                        const trimmed = sLine.trim();
                        if (!trimmed) return;

                        // Functions inside Vue script
                        const fnMatch = trimmed.match(/(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([a-zA-Z0-9_]+)/) ||
                                        trimmed.match(/(?:const|let|var)\s+([a-zA-Z0-9_]+)\s*=\s*(?:async\s*)?\([^)]*\)\s*(?::\s*[^=]+)?=>/) ||
                                        trimmed.match(/(?:const|let|var)\s+([a-zA-Z0-9_]+)\s*=\s*(?:async\s*)?function/);

                        if (fnMatch && !reservedKeywords.has(fnMatch[1])) {
                            const fnId = `fn_${nextNodeIdNum++}`;
                            localNodes.push({
                                id: fnId,
                                label: fnMatch[1],
                                type: 'function',
                                filePath: normalizedPath,
                                startLine: sIdx
                            });
                            localEdges.push({ source: componentNodeId, target: fnId, label: 'contains' });
                            return;
                        }

                        // Vue Composables & Reactive State (ref, computed, reactive, store)
                        const compMatch = trimmed.match(/(?:const|let)\s+([a-zA-Z0-9_]+)\s*=\s*(ref|computed|reactive|use[A-Z][a-zA-Z0-9_]*|defineStore)\s*\(/);
                        if (compMatch) {
                            const varName = compMatch[1];
                            const hookType = compMatch[2];
                            const hookId = `state_${nextNodeIdNum++}`;
                            localNodes.push({
                                id: hookId,
                                label: `${varName} (${hookType})`,
                                type: hookType === 'defineStore' ? 'store' : 'method',
                                filePath: normalizedPath,
                                startLine: sIdx
                            });
                            localEdges.push({ source: componentNodeId, target: hookId, label: 'contains' });
                        }
                    });
                }

                return {
                    nodes: localNodes,
                    edges: localEdges,
                    imports,
                    calls: uniqueCalls,
                    linesCount: rawLines.length
                };
            }

            // 4. SHELL & AUTOMATION SCRIPTS (.sh, .bash, .bat, .cmd, .ps1)
            if (['sh', 'bash', 'bat', 'cmd', 'ps1'].includes(ext)) {
                const scriptName = path.posix.basename(normalizedPath);
                const scriptNodeId = `script_${nextNodeIdNum++}`;

                localNodes.push({
                    id: scriptNodeId,
                    label: scriptName,
                    type: 'script',
                    filePath: normalizedPath,
                    startLine: 0
                });

                rawLines.forEach((line, index) => {
                    const trimmed = line.trim();
                    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('::') || trimmed.startsWith('rem ')) return;

                    // Bash / Sh function
                    const shFnMatch = trimmed.match(/^(?:function\s+)?([a-zA-Z0-9_]+)\s*\(\s*\)\s*\{?/) ||
                                      trimmed.match(/^function\s+([a-zA-Z0-9_]+)\s*\{?/);
                    // PowerShell function
                    const psFnMatch = trimmed.match(/^function\s+([a-zA-Z0-9_:-]+)/i);
                    // Batch label
                    const batLabelMatch = trimmed.match(/^:([a-zA-Z0-9_]+)/);

                    const fnName = shFnMatch ? shFnMatch[1] : (psFnMatch ? psFnMatch[1] : (batLabelMatch ? batLabelMatch[1] : null));

                    if (fnName && !reservedKeywords.has(fnName)) {
                        const fnId = `fn_${nextNodeIdNum++}`;
                        localNodes.push({
                            id: fnId,
                            label: fnName,
                            type: 'function',
                            filePath: normalizedPath,
                            startLine: index
                        });
                        localEdges.push({ source: scriptNodeId, target: fnId, label: 'contains' });
                    }
                });

                return {
                    nodes: localNodes,
                    edges: localEdges,
                    imports: [],
                    calls: uniqueCalls,
                    linesCount: rawLines.length
                };
            }

            // 5. PYTHON & TYPESCRIPT/JAVASCRIPT/C#/C++ PARSER
            let currentClass: any = null;
            let currentClassIndent = 0;
            let lastDecorator = '';

            rawLines.forEach((line, index) => {
                const trimmed = line.trim();
                if (!trimmed) return;
                const indent = line.search(/\S/);

                // Capture API Route Decorators in Python (FastAPI, Flask, etc.)
                if (ext === 'py' && trimmed.startsWith('@')) {
                    const routeMatch = trimmed.match(/@(?:app|router|bp|api)\.(get|post|put|delete|patch|options|head)\s*\(\s*['"]([^'"]+)['"]/i);
                    if (routeMatch) {
                        lastDecorator = `${routeMatch[1].toUpperCase()} ${routeMatch[2]}`;
                    }
                    return;
                }

                // Express / Fastify / Router Endpoints in TS/JS
                if (['ts', 'js', 'tsx', 'jsx'].includes(ext)) {
                    const routeMatch = trimmed.match(/(?:app|router|server|api)\.(get|post|put|delete|patch)\s*\(\s*['"]([^'"]+)['"]/i);
                    if (routeMatch) {
                        const httpMethod = routeMatch[1].toUpperCase();
                        const routePath = routeMatch[2];
                        const endpointId = `ep_${nextNodeIdNum++}`;
                        localNodes.push({
                            id: endpointId,
                            label: `${httpMethod} ${routePath}`,
                            type: 'endpoint',
                            filePath: normalizedPath,
                            startLine: index,
                            httpMethod,
                            routePath
                        });
                    }
                }

                // Class & Interface matching
                const isCFamily = ['c', 'cc', 'cpp', 'cxx', 'h', 'hpp', 'hxx', 'hh'].includes(ext);
                const classMatch = line.match(/(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([a-zA-Z0-9_]+)(?:\s+extends\s+([a-zA-Z0-9_]+))?/) ||
                                   line.match(/(?:export\s+)?interface\s+([a-zA-Z0-9_]+)/) ||
                                   line.match(/^\s*class\s+([a-zA-Z0-9_]+)(?:\s*\(\s*([a-zA-Z0-9_.]+)\s*\))?/) ||
                                   (isCFamily ? line.match(/^\s*(?:template\s*<[^>]*>\s*)?(?:typedef\s+)?(?:struct|union|enum(?:\s+class)?)\s+([a-zA-Z0-9_]+)/) : null);

                if (classMatch) {
                    const className = classMatch[1];
                    const parentName = classMatch[2];
                    const classNodeId = `class_${nextNodeIdNum++}`;

                    currentClass = {
                        id: classNodeId,
                        label: className,
                        type: /\binterface\b/.test(classMatch[0]) ? 'interface'
                             : /\b(?:struct|union|enum)\b/.test(classMatch[0]) ? 'class'
                             : 'class',
                        filePath: normalizedPath,
                        startLine: index
                    };
                    currentClassIndent = indent;
                    localNodes.push(currentClass);

                    if (parentName && parentName !== 'object') {
                        localEdges.push({ source: classNodeId, target: parentName, label: 'inherits' });
                    }
                    lastDecorator = '';
                    return;
                }

                if (currentClass) {
                    if (ext === 'py') {
                        if (indent <= currentClassIndent && !trimmed.startsWith('def') && !trimmed.startsWith('class') && !trimmed.startsWith('@') && !trimmed.startsWith('#')) {
                            currentClass = null;
                        }
                    } else if (line.match(/^}/) && indent === currentClassIndent) {
                        currentClass = null;
                    }
                }

                // Method inside active class
                if (currentClass) {
                    const pyMethodMatch = line.match(/^\s+(?:async\s+)?def\s+([a-zA-Z0-9_]+)/);
                    const jsMethodMatch = line.match(/^\s*(?:public|private|protected|static|async|\s)*\s*([a-zA-Z0-9_]+)\s*\(/);

                    const isMethod = ext === 'py' ? pyMethodMatch : (jsMethodMatch && !['if', 'for', 'while', 'switch', 'catch', 'constructor'].includes(jsMethodMatch[1]));

                    if (isMethod) {
                        const methodName = ext === 'py' ? pyMethodMatch![1] : jsMethodMatch![1];
                        const methodNodeId = `method_${nextNodeIdNum++}`;
                        localNodes.push({
                            id: methodNodeId,
                            label: methodName,
                            type: 'method',
                            filePath: normalizedPath,
                            startLine: index
                        });
                        localEdges.push({ source: currentClass.id, target: methodNodeId, label: 'contains' });
                        lastDecorator = '';
                        return;
                    }
                }

                // C / C++ standalone function definitions (return type + name + params, optional trailing brace)
                if (isCFamily && !currentClass) {
                    // Inline `{ ... }` bodies allowed; a bare `;` (prototype/declaration) is NOT a definition and is skipped.
                    const cBody = String.raw`(?:const\s*)?(?:\{[^\n]*\}|\{|\s*)$`;
                    const cFnMatch = line.match(new RegExp(String.raw`^\s*(?:(?:static|inline|extern|virtual|constexpr|unsigned|signed|const|long)\s+)*(?:[A-Za-z_][\w:<>,\s\*&]*?)\s+([A-Za-z_]\w*(?:::[A-Za-z_]\w*)*)\s*\([^;]*\)\s*` + cBody));
                    const cCtorMatch = line.match(new RegExp(String.raw`^\s*([A-Za-z_]\w*)::(~?[A-Za-z_]\w*)\s*\([^;]*\)\s*` + cBody));
                    if (cCtorMatch && !reservedKeywords.has(cCtorMatch[2])) {
                        const fnName = `${cCtorMatch[1]}::${cCtorMatch[2]}`;
                        const fnNodeId = `fn_${nextNodeIdNum++}`;
                        localNodes.push({ id: fnNodeId, label: fnName, type: 'method', filePath: normalizedPath, startLine: index });
                    } else if (cFnMatch && !reservedKeywords.has(cFnMatch[1]) && cFnMatch[1] !== 'if' && cFnMatch[1] !== 'while') {
                        const fnName = cFnMatch[1];
                        const fnNodeId = `fn_${nextNodeIdNum++}`;
                        localNodes.push({ id: fnNodeId, label: fnName, type: 'function', filePath: normalizedPath, startLine: index });
                    }
                }

                // Standalone Functions
                const fnMatch = line.match(/(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([a-zA-Z0-9_]+)/) ||
                                line.match(/(?:export\s+)?(?:const|let|var)\s+([a-zA-Z0-9_]+)\s*=\s*(?:async\s*)?\([^)]*\)\s*(?::\s*[^=]+)?=>/) ||
                                line.match(/(?:export\s+)?(?:const|let|var)\s+([a-zA-Z0-9_]+)\s*=\s*(?:async\s*)?function/);
                const pyMatch = line.match(/^(\s*)(?:async\s+)?def\s+([a-zA-Z0-9_]+)/);

                const isPyTopLevel = pyMatch && pyMatch[1].length === 0;
                const isJsFunction = fnMatch && !currentClass;

                if (isJsFunction || isPyTopLevel) {
                    const name = fnMatch ? fnMatch[1] : pyMatch![2];
                    if (!reservedKeywords.has(name)) {
                        const fnNodeId = `fn_${nextNodeIdNum++}`;
                        localNodes.push({
                            id: fnNodeId,
                            label: name,
                            type: lastDecorator ? 'endpoint' : 'function',
                            filePath: normalizedPath,
                            startLine: index
                        });

                        if (lastDecorator) {
                            const parts = lastDecorator.split(' ');
                            localNodes.push({
                                id: `ep_${nextNodeIdNum++}`,
                                label: lastDecorator,
                                type: 'endpoint',
                                filePath: normalizedPath,
                                startLine: index,
                                httpMethod: parts[0],
                                routePath: parts[1]
                            });
                            localEdges.push({ source: fnNodeId, target: `ep_${nextNodeIdNum - 1}`, label: 'contains' });
                        }
                    }
                }

                lastDecorator = '';
            });

            return {
                nodes: localNodes,
                edges: localEdges,
                imports,
                calls: uniqueCalls,
                linesCount: rawLines.length
            };
        }

    public setWorkspaceRoot(root: vscode.Uri) {
        this.workspaceRoot = root;
    }

    public setContextSetter(setter: ContextSetter) {
        this.contextSetter = setter;
    }

    public getGraphData(): GraphData {
        return this.graph;
    }

    public getBuildState(): BuildState {
        return this.buildState;
    }

    public getLastError(): string | undefined {
        return this.lastError;
    }

    /**
     * Cancels an in-flight build. Idempotent. Resets the active-promise so a new
     * buildGraph() can be started immediately after cancellation.
     */
    public cancel(): boolean {
        const wasBuilding = this.buildState === 'building' || !!this.activeBuildPromise;
        if (this.abortController) {
            this.abortController.abort();
            this.abortController = undefined;
        }
        this.activeBuildPromise = null;
        this.buildState = 'idle';
        this.lastError = undefined;
        if (this.contextSetter) {
            this.contextSetter('buildState', 'idle');
        }
        return wasBuilding;
    }

    public reset() {
        this.graph = { nodes: [], edges: [] };
        this.parsedFilesCache.clear();
        this.fileIdsMap.clear();
        this.buildState = 'idle';
        if (this.contextSetter) {
            this.contextSetter('buildState', 'idle');
        }
        if (this.workspaceRoot) {
            const cacheUri = vscode.Uri.joinPath(this.workspaceRoot, '.lollms', 'graph_cache.json');
            vscode.workspace.fs.delete(cacheUri).then(undefined, () => {});
        }
    }

    /**
     * Persists the compiled graph and parsed file metadata to .lollms/graph_cache.json
     */
    private scheduleSaveToDiskCache(): void {
        if (this._saveCacheTimer) clearTimeout(this._saveCacheTimer);
        this._saveCacheTimer = setTimeout(() => {
            this._saveCacheTimer = undefined;
            this.saveToDiskCache().catch(() => {});
        }, 2000);
    }

    public async saveToDiskCache(): Promise<void> {
        if (!this.workspaceRoot || this.graph.nodes.length === 0) return;
        try {
            const cacheDir = vscode.Uri.joinPath(this.workspaceRoot, '.lollms');
            await vscode.workspace.fs.createDirectory(cacheDir);
            const cacheUri = vscode.Uri.joinPath(cacheDir, 'graph_cache.json');

            const payload = JSON.stringify({
                version: 2,
                timestamp: Date.now(),
                graph: this.graph,
                parsedFiles: Array.from(this.parsedFilesCache.entries())
            });

            await vscode.workspace.fs.writeFile(cacheUri, Buffer.from(payload, 'utf8'));
        } catch (err) {
            console.warn('[CodeGraphManager] Failed to write graph cache:', err);
        }
    }

    /**
     * Fast-loads the cached graph from disk in milliseconds if available.
     */
    public async loadFromDiskCache(): Promise<boolean> {
        if (!this.workspaceRoot) return false;
        try {
            const cacheUri = vscode.Uri.joinPath(this.workspaceRoot, '.lollms', 'graph_cache.json');
            const data = await vscode.workspace.fs.readFile(cacheUri);
            const parsed = JSON.parse(Buffer.from(data).toString('utf8'));

            if (parsed && parsed.graph && Array.isArray(parsed.graph.nodes) && parsed.graph.nodes.length > 0) {
                this.graph = parsed.graph;
                if (Array.isArray(parsed.parsedFiles)) {
                    this.parsedFilesCache = new Map(parsed.parsedFiles);
                }
                this.buildState = 'ready';
                if (this.contextSetter) {
                    this.contextSetter('buildState', 'ready');
                }
                return true;
            }
        } catch (err) {
            // Cache not found or invalid
        }
        return false;
    }

    /**
     * Ensures the graph is ready in memory. Checks disk cache first, or compiles on-demand with user notification.
     */
    public async ensureGraphReady(notifyUser: boolean = true): Promise<void> {
        if (this.buildState === 'ready' && this.graph.nodes.length > 0) {
            return;
        }

        if (this.activeBuildPromise) {
            return this.activeBuildPromise;
        }

        const loaded = await this.loadFromDiskCache();
        if (loaded) {
            return;
        }

        if (notifyUser) {
            await vscode.window.withProgress({
                location: vscode.ProgressLocation.Notification,
                title: "Lollms: Indexing codebase architecture for SPARQL query...",
                cancellable: false
            }, async (progress) => {
                await this.buildGraph(undefined, (p) => {
                    progress.report({ message: `${p.status} (${p.percentage}%)` });
                });
            });
        } else {
            await this.buildGraph();
        }

        await this.saveToDiskCache();
    }

    /**
     * Rebuilds the graph, using thread pools for parallel file reads and parsing.
     */

    public buildGraph(focusPath?: string, progress?: (progress: { percentage: number; status: string }) => void): Promise<void> {
        if (this.activeBuildPromise) {
            return this.activeBuildPromise;
        }

        this.activeBuildPromise = (async () => {
            if (!this.workspaceRoot) {
                this.buildState = 'error';
                this.lastError = "No workspace root configured.";
                return;
            }

            this.buildState = 'building';
            if (this.contextSetter) {
                this.contextSetter('buildState', 'building');
            }

            // Fresh rebuild: clear in-memory caches to guarantee fresh AST connections
            this.parsedFilesCache.clear();
            this.fileIdsMap.clear();

            this.abortController = new AbortController();
            const signal = this.abortController.signal;

            try {
                if (progress) progress({ percentage: 5, status: "Discovering source files..." });

                // Single brace-glob scan is dramatically faster than one findFiles per extension
                // (each findFiles call walks the whole tree; 16 of them was the main build bottleneck).
                const excludePattern = '**/{.git,node_modules,venv,.venv,env,.env,out,dist,bin,build,.lollms,.lollms_code,lollms_code,.claude,claude,__pycache__,.vscode,.idea,.next,.nuxt,.output,coverage}/**';
                const extBrace = '{py,vue,ts,js,tsx,jsx,sh,bash,bat,cmd,ps1,cs,cpp,cc,cxx,c,h,hpp,hxx,hh,rs,go,java}';

                let rawFiles: vscode.Uri[] = [];
                try {
                    rawFiles = await vscode.workspace.findFiles(
                        new vscode.RelativePattern(this.workspaceRoot, `**/*.${extBrace}`),
                        excludePattern,
                        5000
                    );
                } catch {}
                if (signal.aborted) return;

                if (progress) progress({ percentage: 15, status: `Found ${rawFiles.length} source files` });

                // Robust Direct Filesystem Fallback: If findFiles returned 0 files, crawl directory directly
                if (rawFiles.length === 0 && !signal.aborted) {
                    const targetExts = new Set(['.py', '.vue', '.ts', '.js', '.tsx', '.jsx', '.sh', '.bash', '.bat', '.cmd', '.ps1', '.cs', '.cpp', '.cc', '.cxx', '.c', '.h', '.hpp', '.hxx', '.hh', '.rs', '.go', '.java']);
                    const walkDir = (dirFsPath: string): void => {
                        if (signal.aborted) return;
                        try {
                            const entries = fs.readdirSync(dirFsPath, { withFileTypes: true });
                            for (const entry of entries) {
                                const name = entry.name;
                                const fullEntryPath = path.join(dirFsPath, name);
                                const rel = path.relative(this.workspaceRoot!.fsPath, fullEntryPath);
                                if (isPathBlockedFromGraph(rel)) continue;

                                if (entry.isDirectory()) {
                                    walkDir(fullEntryPath);
                                } else if (entry.isFile()) {
                                    const ext = path.extname(name).toLowerCase();
                                    if (targetExts.has(ext)) {
                                        rawFiles.push(vscode.Uri.file(fullEntryPath));
                                    }
                                }
                            }
                        } catch {}
                    };
                    walkDir(this.workspaceRoot.fsPath);
                }

                const seenFsPaths = new Set<string>();
                let files: vscode.Uri[] = [];
                for (const f of rawFiles) {
                    if (seenFsPaths.has(f.fsPath)) continue;
                    seenFsPaths.add(f.fsPath);

                    const rel = path.relative(this.workspaceRoot.fsPath, f.fsPath);
                    if (!isPathBlockedFromGraph(rel)) {
                        files.push(f);
                    }
                }

                const MAX_FILES = 2500;
                if (files.length > MAX_FILES) {
                    files = files.slice(0, MAX_FILES);
                }

                const total = files.length;
                let processed = 0;
                let lastReport = 0;
                const CHUNK = 50;

                for (let i = 0; i < files.length; i++) {
                    if (signal.aborted) return;

                    const fileUri = files[i];
                    const relPath = path.relative(this.workspaceRoot.fsPath, fileUri.fsPath).replace(/\\/g, '/');

                    try {
                        const ext = path.extname(relPath).substring(1);
                        const parsed = this.parseFileDirect(fileUri.fsPath, ext, relPath);
                        this.parsedFilesCache.set(relPath, parsed);
                    } catch (e) {
                        console.error(`Failed to parse ${relPath}:`, e);
                    }

                    processed++;

                    // Throttled progress: at most one message per ~120ms, plus first/last file.
                    const now = Date.now();
                    if (progress && (processed === 1 || processed === total || now - lastReport > 120)) {
                        lastReport = now;
                        const pct = 20 + Math.round((processed / total) * 70);
                        progress({ percentage: pct, status: `Parsing ${path.basename(relPath)} [${processed}/${total}]` });
                    }

                    // Yield to the event loop every CHUNK files so cancel clicks / UI stay responsive.
                    if (i > 0 && i % CHUNK === 0) {
                        await new Promise(r => setTimeout(r, 0));
                        if (signal.aborted) return;
                    }
                }

                if (signal.aborted) return;

                if (progress) progress({ percentage: 92, status: "Establishing graph links & docstrings..." });

                this.linkGraphStructure();

                // Cancellation may have been requested while linkGraphStructure ran (it is synchronous).
                if (signal.aborted) return;

                this.buildState = 'ready';
                if (this.contextSetter) {
                    this.contextSetter('buildState', 'ready');
                }

                // Sync code AST structure to unified TTL Knowledge Graph ABox
                try {
                    const { KnowledgeManager } = require('./knowledgeManager');
                    const activeFolder = vscode.workspace.workspaceFolders?.[0];
                    const km = new KnowledgeManager({} as any);
                    // The ABox sync can stall on large repos; never let it block graph readiness.
                    await Promise.race([
                        km.syncCodeGraph(this.graph.nodes, this.graph.edges, activeFolder),
                        new Promise<void>((_, reject) => setTimeout(() => reject(new Error('syncCodeGraph timeout (15s)')), 15000))
                    ]);
                } catch (syncErr) {
                    console.warn('[CodeGraphManager] Failed to sync to unified TTL graph ABox:', syncErr);
                }

                if (signal.aborted) return;

                if (progress) progress({ percentage: 100, status: "Architecture map synchronized." });

                await this.saveToDiskCache();

            } catch (err: any) {
                if (signal.aborted) return;
                this.buildState = 'error';
                this.lastError = err?.message || String(err);
                if (this.contextSetter) {
                    this.contextSetter('buildState', 'error');
                }
            } finally {
                this.activeBuildPromise = null;
            }
        })();

        return this.activeBuildPromise;
    }


    /**
     * Fast incremental file update. Offloads ONLY the changed file to a worker,
     * invalidates only nodes and edges associated with this file, and updates its links surgically.
     */
    public async updateFileInGraph(fileUri: vscode.Uri) {
        if (!this.workspaceRoot) return;

        const relPath = path.relative(this.workspaceRoot.fsPath, fileUri.fsPath).replace(/\\/g, '/');

        // Instantly ignore files in venv, build, data, or cache folders
        if (isPathBlockedFromGraph(relPath)) {
            return;
        }

        if (this.activeIncrementalPromises.has(relPath)) {
            return this.activeIncrementalPromises.get(relPath);
        }

        const task = (async () => {
            try {
                const stat = await Promise.resolve(vscode.workspace.fs.stat(fileUri)).catch(() => null);
                if (!stat || stat.type === vscode.FileType.Directory) {
                    this.removeFileFromGraph(fileUri);
                    return;
                }

                const ext = path.extname(relPath).substring(1);
                const parsed = this.parseFileDirect(fileUri.fsPath, ext, relPath);
                this.parsedFilesCache.set(relPath, parsed);

                if (this.buildState === 'ready') {
                    this.linkFileInGraph(relPath);
                    this.scheduleSaveToDiskCache();
                }

            } catch (e) {
                console.error(`Failed incremental parse for ${relPath}:`, e);
            } finally {
                this.activeIncrementalPromises.delete(relPath);
            }
        })();

        this.activeIncrementalPromises.set(relPath, task);
        return task;
    }

    public removeFileFromGraph(fileUri: vscode.Uri) {
        if (!this.workspaceRoot) return;
        const relPath = path.relative(this.workspaceRoot.fsPath, fileUri.fsPath).replace(/\\/g, '/');

        this.parsedFilesCache.delete(relPath);
        this.fileIdsMap.delete(relPath);

        if (this.buildState === 'ready') {
            const fileNodeId = `file_${relPath.replace(/[^a-zA-Z0-9_]/g, '_')}`;
            this.graph.nodes = this.graph.nodes.filter(n => n.filePath !== relPath && n.id !== fileNodeId);
            this.graph.edges = this.graph.edges.filter(e => {
                const srcNode = this.graph.nodes.find(n => n.id === e.source);
                const trgNode = this.graph.nodes.find(n => n.id === e.target);
                return srcNode && trgNode;
            });
            this.saveToDiskCache().catch(() => {});
        }
    }

    /**
     * Surgically updates a single file inside the fully compiled active graph,
     * preserving all other unchanged nodes and edge configurations.
     */
    private linkFileInGraph(relPath: string) {
            try {
                const { KnowledgeManager } = require('./knowledgeManager');
                const activeFolder = vscode.workspace.workspaceFolders?.[0];
                const km = new KnowledgeManager({} as any);
                const cached = this.parsedFilesCache.get(relPath);
                if (cached) {
                    km.syncFileToABox(relPath, cached.nodes, cached.edges, activeFolder).catch(() => {});
                } else {
                    km.removeTriplesForFile(relPath);
                }
            } catch {}
            if (this.buildState !== 'ready') return;

            const fileNodeId = `file_${relPath.replace(/[^a-zA-Z0-9_]/g, '_')}`;

            // 1. Evict old nodes and relationships matching this file path
            this.graph.nodes = this.graph.nodes.filter(n => n.filePath !== relPath && n.id !== fileNodeId);

            const activeNodeIds = new Set(this.graph.nodes.map(n => n.id));
            this.graph.edges = this.graph.edges.filter(e => {
                return activeNodeIds.has(e.source) && activeNodeIds.has(e.target);
            });

            const cache = this.parsedFilesCache.get(relPath);
            if (!cache) return;

            // 2. Add File Node
            this.graph.nodes.push({
                id: fileNodeId,
                label: path.posix.basename(relPath),
                type: 'file',
                filePath: relPath,
                startLine: 0,
                linesCount: cache.linesCount
            });

            const classNameToId = new Map<string, string>();
            this.graph.nodes.forEach(n => {
                if (n.type === 'class') {
                    classNameToId.set(n.label, n.id);
                }
            });

            // 3. Inject symbols with hierarchical containment
            cache.nodes.forEach(n => {
                const sysId = `sym_${relPath.replace(/[^a-zA-Z0-9_]/g, '_')}_${n.label}`;
                this.graph.nodes.push({
                    ...n,
                    id: sysId,
                    filePath: relPath,
                    docstring: n.docstring || undefined
                });

                if (n.type === 'class') {
                    classNameToId.set(n.label, sysId);
                    this.graph.edges.push({
                        id: `edge_contains_${fileNodeId}_${sysId}`,
                        source: fileNodeId,
                        target: sysId,
                        label: 'contains'
                    });
                } else if (n.type === 'function') {
                    this.graph.edges.push({
                        id: `edge_contains_${fileNodeId}_${sysId}`,
                        source: fileNodeId,
                        target: sysId,
                        label: 'contains'
                    });
                }
            });

            // Class contains Method
            cache.edges.forEach(e => {
                const srcSymbol = cache.nodes.find(n => n.id === e.source);
                const trgSymbol = cache.nodes.find(n => n.id === e.target);
                if (srcSymbol && trgSymbol) {
                    const srcMapped = `sym_${relPath.replace(/[^a-zA-Z0-9_]/g, '_')}_${srcSymbol.label}`;
                    const trgMapped = `sym_${relPath.replace(/[^a-zA-Z0-9_]/g, '_')}_${trgSymbol.label}`;
                    this.graph.edges.push({
                        id: `edge_${e.label}_${srcMapped}_${trgMapped}`,
                        source: srcMapped,
                        target: trgMapped,
                        label: e.label
                    });
                }
            });

            // 4. Re-link imports
            const fileNodeIds = new Map<string, string>();
            this.graph.nodes.forEach(n => {
                if (n.type === 'file' && n.filePath) {
                    fileNodeIds.set(n.filePath, n.id);
                }
            });

            cache.imports.forEach(imp => {
                const targetPath = this.resolveImportPath(imp, relPath, fileNodeIds);
                if (targetPath) {
                    const targetFileId = fileNodeIds.get(targetPath);
                    if (targetFileId && targetFileId !== fileNodeId) {
                        this.graph.edges.push({
                            id: `edge_imports_${fileNodeId}_${targetFileId}`,
                            source: fileNodeId,
                            target: targetFileId,
                            label: 'imports'
                        });
                    }
                } else if (!imp.startsWith('.')) {
                    const libName = imp.split('/')[0].replace(/['"]/g, '').trim();
                    if (libName.length > 1) {
                        const libId = `lib_${libName.replace(/[^a-zA-Z0-9_]/g, '_')}`;
                        if (!this.graph.nodes.some(n => n.id === libId)) {
                            this.graph.nodes.push({
                                id: libId,
                                label: libName,
                                type: 'library'
                            });
                        }
                        this.graph.edges.push({
                            id: `edge_imports_${fileNodeId}_${libId}`,
                            source: fileNodeId,
                            target: libId,
                            label: 'imports'
                        });
                    }
                }
            });

            this.detectCircularImports();
        }

    /**
     * Resolves local symbols, imports, calls, docstrings, and inheritances.
     */
    private linkGraphStructure() {
            const nodes: GraphNode[] = [];
            const edges: GraphEdge[] = [];
            const edgeIdsSet = new Set<string>();
            const pushEdge = (edge: GraphEdge) => {
                if (!edgeIdsSet.has(edge.id)) {
                    edgeIdsSet.add(edge.id);
                    edges.push(edge);
                }
            };

            const fileNodeIds = new Map<string, string>();
            const fileNodesById = new Map<string, GraphNode>();
            const classNameToId = new Map<string, string>();
            const libraryNodesMap = new Map<string, string>();
            const callablesByFile = new Map<string, GraphNode[]>();
            const callablesByName = new Map<string, GraphNode[]>();

            const indexCallable = (node: GraphNode) => {
                const lower = node.label.toLowerCase();
                const addKey = (k: string) => {
                    let arr = callablesByName.get(k);
                    if (!arr) {
                        arr = [];
                        callablesByName.set(k, arr);
                    }
                    arr.push(node);
                };
                addKey(lower);
                const dotIdx = lower.lastIndexOf('.');
                if (dotIdx !== -1 && dotIdx + 1 < lower.length) {
                    addKey(lower.substring(dotIdx + 1));
                }
            };

            // 1. First Pass: Instantiate nodes with stable IDs (Files and nested Symbols)
            for (const [relPath, cache] of this.parsedFilesCache.entries()) {
                const fileNodeId = `file_${relPath.replace(/[^a-zA-Z0-9_]/g, '_')}`;
                fileNodeIds.set(relPath, fileNodeId);

                const fileNode: GraphNode = {
                    id: fileNodeId,
                    label: path.posix.basename(relPath),
                    type: 'file',
                    filePath: relPath,
                    startLine: 0,
                    linesCount: cache.linesCount
                };
                nodes.push(fileNode);
                fileNodesById.set(fileNodeId, fileNode);

                const localIdToGlobal = new Map<string, string>();
                const fileCallables: GraphNode[] = [];

                cache.nodes.forEach(n => {
                    const sysId = `sym_${relPath.replace(/[^a-zA-Z0-9_]/g, '_')}_${n.type}_${n.label.replace(/[^a-zA-Z0-9_]/g, '_')}`;
                    localIdToGlobal.set(n.id, sysId);

                    const fullNode: GraphNode = {
                        ...n,
                        id: sysId,
                        filePath: relPath,
                        docstring: n.docstring || undefined
                    };
                    nodes.push(fullNode);

                    if (n.type === 'function' || n.type === 'method' || n.type === 'endpoint') {
                        fileCallables.push(fullNode);
                        indexCallable(fullNode);
                    }

                    if (n.type === 'class' || n.type === 'interface') {
                        classNameToId.set(n.label, sysId);
                    }

                    // Top-level entities are contained in the source file
                    if (n.type !== 'method') {
                        pushEdge({
                            id: `edge_contains_${fileNodeId}_${sysId}`,
                            source: fileNodeId,
                            target: sysId,
                            label: 'contains'
                        });
                    }
                });

                callablesByFile.set(relPath, fileCallables);

                // Map Class -> Method containment accurately via unique node IDs
                cache.edges.forEach(e => {
                    const srcMapped = localIdToGlobal.get(e.source);
                    const trgMapped = localIdToGlobal.get(e.target);
                    if (srcMapped && trgMapped) {
                        pushEdge({
                            id: `edge_${e.label}_${srcMapped}_${trgMapped}`,
                            source: srcMapped,
                            target: trgMapped,
                            label: e.label
                        });
                    }
                });
            }

            // 2. Second Pass: Link dependencies (Imports) & Invocations (Calls) in O(N)
            for (const [relPath, cache] of this.parsedFilesCache.entries()) {
                const fileNodeId = fileNodeIds.get(relPath);
                if (!fileNodeId) continue;

                // Link Imports
                cache.imports.forEach(imp => {
                    const targetPath = this.resolveImportPath(imp, relPath, fileNodeIds);
                    if (targetPath) {
                        const targetFileId = fileNodeIds.get(targetPath);
                        if (targetFileId && targetFileId !== fileNodeId) {
                            pushEdge({
                                id: `edge_imports_${fileNodeId}_${targetFileId}`,
                                source: fileNodeId,
                                target: targetFileId,
                                label: 'imports'
                            });
                        }
                    } else if (!imp.startsWith('.')) {
                        const libName = imp.split('/')[0].replace(/['"]/g, '').trim();
                        if (libName.length > 1) {
                            const libId = `lib_${libName.replace(/[^a-zA-Z0-9_]/g, '_')}`;
                            if (!libraryNodesMap.has(libName)) {
                                nodes.push({
                                    id: libId,
                                    label: libName,
                                    type: 'library'
                                });
                                libraryNodesMap.set(libName, libId);
                            }
                            pushEdge({
                                id: `edge_imports_${fileNodeId}_${libId}`,
                                source: fileNodeId,
                                target: libId,
                                label: 'imports'
                            });
                        }
                    }
                });

                // Function/Method Calls: O(1) indexed lookup instead of O(N) node scan
                if (cache.calls && Array.isArray(cache.calls)) {
                    const callablesInFile = callablesByFile.get(relPath) || [];
                    const fallbackFileNode = fileNodesById.get(fileNodeId);
                    const callerSources = callablesInFile.length > 0
                        ? callablesInFile
                        : (fallbackFileNode ? [fallbackFileNode] : []);

                    for (const calledName of cache.calls) {
                        const targetSymbols = callablesByName.get(calledName.toLowerCase());
                        if (!targetSymbols) continue;

                        for (const targetSymbol of targetSymbols) {
                            for (const callerNode of callerSources) {
                                if (callerNode.id !== targetSymbol.id) {
                                    pushEdge({
                                        id: `edge_calls_${callerNode.id}_${targetSymbol.id}`,
                                        source: callerNode.id,
                                        target: targetSymbol.id,
                                        label: 'calls'
                                    });
                                }
                            }
                        }
                    }
                }
            }

            // 3. Establish Inheritance
            const jsInheritance = /class\s+([a-zA-Z0-9_]+)\s+extends\s+([a-zA-Z0-9_.]+)/g;
            const pyInheritance = /class\s+([a-zA-Z0-9_]+)\s*\(\s*([a-zA-Z0-9_.]+)\s*\)/g;

            for (const [relPath, cache] of this.parsedFilesCache.entries()) {
                const ext = path.extname(relPath).toLowerCase();
                const text = cache.nodes.map(n => n.label).join(' ');
                const regex = (ext === '.py') ? pyInheritance : jsInheritance;
                regex.lastIndex = 0;

                let match;
                while ((match = regex.exec(text)) !== null) {
                    const className = match[1];
                    const parentName = match[2];

                    if (parentName && parentName !== 'object') {
                        const childId = classNameToId.get(className);
                        const parentId = classNameToId.get(parentName);

                        if (childId && parentId) {
                            pushEdge({
                                id: `edge_inherits_${childId}_${parentId}`,
                                source: childId,
                                target: parentId,
                                label: 'inherits'
                            });
                        }
                    }
                }
            }

            this.graph = { nodes, edges };
            this.detectCircularImports();
        }

    private resolveImportPath(importPath: string, sourcePath: string, fileNodeIds: Map<string, string>): string | undefined {
            const cleanImport = importPath.replace(/['"]/g, '').trim();
            const currentDir = path.posix.dirname(sourcePath);
            const isWin = process.platform === 'win32';
            const lowerMap = isWin ? new Map(Array.from(fileNodeIds.keys()).map(k => [k.toLowerCase(), k])) : null;

            const extensions = ['', '.ts', '.js', '.tsx', '.jsx', '.py', '.vue', '.cs', '.c', '.cc', '.cpp', '.cxx', '.h', '.hpp', '.hxx', '.hh', '/index.ts', '/index.js', '/__init__.py'];

            const tryCandidate = (candidate: string): string | undefined => {
                for (const ext of extensions) {
                    const tryPath = path.posix.normalize(candidate + ext);
                    if (fileNodeIds.has(tryPath)) return tryPath;
                    if (isWin && lowerMap && lowerMap.has(tryPath.toLowerCase())) {
                        return lowerMap.get(tryPath.toLowerCase());
                    }
                }
                return undefined;
            };

            // 0. C/C++ include with an explicit source extension (e.g. #include "util.h").
            // Must be tried verbatim BEFORE dot→slash normalization, which would corrupt "util.h" → "util/h".
            if (/\.(?:c|cc|cpp|cxx|h|hpp|hxx|hh)$/i.test(cleanImport)) {
                const direct = tryCandidate(path.posix.join(currentDir, cleanImport));
                if (direct) return direct;
                const fromRoot = tryCandidate(cleanImport);
                if (fromRoot) return fromRoot;
            }

            // 1. Python leading dots handling (e.g. .utils, ..services)
            if (cleanImport.startsWith('.')) {
                let dotCount = 0;
                while (dotCount < cleanImport.length && cleanImport[dotCount] === '.') {
                    dotCount++;
                }
                const subModule = cleanImport.substring(dotCount).replace(/\./g, '/');

                // 1 dot = currentDir; 2 dots = parentDir; etc.
                let baseDir = currentDir;
                for (let i = 1; i < dotCount; i++) {
                    baseDir = path.posix.dirname(baseDir);
                }
                const candidate = subModule ? path.posix.join(baseDir, subModule) : baseDir;
                const res = tryCandidate(candidate);
                if (res) return res;
            }

            // 2. Relative path starting with ./ or ../
            if (cleanImport.startsWith('./') || cleanImport.startsWith('../')) {
                const candidate = path.posix.join(currentDir, cleanImport);
                const res = tryCandidate(candidate);
                if (res) return res;
            }

            // 3. Normalized dot notation (e.g. from src.utils or package.sub)
            const dotAsSlash = cleanImport.replace(/\./g, '/');

            // Check relative to currentDir (common in Python: "import utils" inside same directory)
            const relativeToCurrent = tryCandidate(path.posix.join(currentDir, dotAsSlash));
            if (relativeToCurrent) return relativeToCurrent;

            // Check relative to workspace root
            const relativeToRoot = tryCandidate(dotAsSlash);
            if (relativeToRoot) return relativeToRoot;

            // Check with src/ prefix if not already present
            if (!dotAsSlash.startsWith('src/')) {
                const relativeToSrc = tryCandidate(path.posix.join('src', dotAsSlash));
                if (relativeToSrc) return relativeToSrc;
            }

            // 4. Check for aliases like @/ or ~/
            if (cleanImport.startsWith('@/') || cleanImport.startsWith('~/')) {
                const stripped = cleanImport.substring(2);
                const resSrc = tryCandidate(path.posix.join('src', stripped)) || tryCandidate(stripped);
                if (resSrc) return resSrc;
            }

            return undefined;
        }

    /**
     * Circular Import Detection Engine
     * Identifies cycles across all file-to-file import relationships.
     */
    public detectCircularImports(): {
        cycles: Array<{ files: string[]; display: string }>;
        circularEdges: Set<string>;
        circularFileIds: Set<string>;
    } {
        const fileNodeSet = new Set(this.graph.nodes.filter(n => n.type === 'file').map(n => n.id));
        const fileIdToPath = new Map<string, string>();
        this.graph.nodes.forEach(n => {
            if (n.type === 'file') fileIdToPath.set(n.id, n.filePath || n.label);
        });

        const adj = new Map<string, string[]>();
        this.graph.edges.forEach(e => {
            if (e.label === 'imports' && fileNodeSet.has(e.source) && fileNodeSet.has(e.target)) {
                if (!adj.has(e.source)) adj.set(e.source, []);
                adj.get(e.source)!.push(e.target);
            }
        });

        const cycles: Array<{ files: string[]; display: string }> = [];
        const circularEdges = new Set<string>();
        const circularFileIds = new Set<string>();

        const visited = new Set<string>();
        const onStack = new Set<string>();
        const pathStack: string[] = [];
        const seenCycles = new Set<string>();

        const dfs = (nodeId: string) => {
            visited.add(nodeId);
            onStack.add(nodeId);
            pathStack.push(nodeId);

            const neighbors = adj.get(nodeId) || [];
            for (const neighbor of neighbors) {
                if (!visited.has(neighbor)) {
                    dfs(neighbor);
                } else if (onStack.has(neighbor)) {
                    const cycleStartIdx = pathStack.indexOf(neighbor);
                    if (cycleStartIdx !== -1) {
                        const cycleNodeIds = pathStack.slice(cycleStartIdx).concat(neighbor);
                        const cyclePaths = cycleNodeIds.map(id => fileIdToPath.get(id) || id);

                        const coreCycle = cyclePaths.slice(0, cyclePaths.length - 1);
                        const minIdx = coreCycle.indexOf([...coreCycle].sort()[0]);
                        const normalizedSig = coreCycle.slice(minIdx).concat(coreCycle.slice(0, minIdx)).join(' -> ');

                        if (!seenCycles.has(normalizedSig)) {
                            seenCycles.add(normalizedSig);
                            cycles.push({
                                files: cyclePaths,
                                display: cyclePaths.map(p => path.posix.basename(p)).join(' → ')
                            });

                            for (let i = 0; i < cycleNodeIds.length - 1; i++) {
                                const u = cycleNodeIds[i];
                                const v = cycleNodeIds[i + 1];
                                circularFileIds.add(u);
                                circularFileIds.add(v);
                                const edge = this.graph.edges.find(e => e.label === 'imports' && e.source === u && e.target === v);
                                if (edge) {
                                    circularEdges.add(edge.id);
                                    edge.isCircular = true;
                                }
                            }
                        }
                    }
                }
            }

            pathStack.pop();
            onStack.delete(nodeId);
        };

        for (const fileId of fileNodeSet) {
            if (!visited.has(fileId)) {
                dfs(fileId);
            }
        }

        // Tag circular nodes and edges directly in this.graph
        this.graph.nodes.forEach(n => {
            n.isCircular = circularFileIds.has(n.id);
        });
        this.graph.edges.forEach(e => {
            if (circularEdges.has(e.id)) {
                e.isCircular = true;
            }
        });

        return { cycles, circularEdges, circularFileIds };
    }

    /**
     * Primary API providing the interconnected Architecture Graph to the HUD and Webview.
     */
    public getArchitectureGraphElements(): {
        nodes: any[];
        edges: any[];
        circularImports: Array<{ files: string[]; display: string }>;
        stats: {
            filesCount: number;
            classesCount: number;
            functionsCount: number;
            methodsCount: number;
            importsCount: number;
            circularCount: number;
        };
    } {
        const { cycles, circularEdges, circularFileIds } = this.detectCircularImports();

        const activeNodeIds = new Set(this.graph.nodes.map(n => n.id));
        const validEdges = this.graph.edges.filter(e => activeNodeIds.has(e.source) && activeNodeIds.has(e.target));

        const filesCount = this.graph.nodes.filter(n => n.type === 'file').length;
        const classesCount = this.graph.nodes.filter(n => n.type === 'class').length;
        const functionsCount = this.graph.nodes.filter(n => n.type === 'function').length;
        const methodsCount = this.graph.nodes.filter(n => n.type === 'method').length;
        const importsCount = validEdges.filter(e => e.label === 'imports').length;
        const circularCount = cycles.length;

        return {
            nodes: this.graph.nodes.map(n => ({
                id: n.id,
                label: n.label,
                type: n.type,
                filePath: n.filePath,
                startLine: n.startLine,
                signature: n.signature,
                docstring: n.docstring,
                isCircular: !!n.isCircular
            })),
            edges: validEdges.map(e => ({
                id: e.id,
                source: e.source,
                target: e.target,
                label: e.label,
                isCircular: !!e.isCircular
            })),
            circularImports: cycles,
            stats: {
                filesCount,
                classesCount,
                functionsCount,
                methodsCount,
                importsCount,
                circularCount
            }
        };
    }

    public generateCytoscapeJson(): string {
        const activeNodeIds = new Set(this.graph.nodes.map(n => n.id));
        const validatedEdges = this.graph.edges.filter(e => 
            activeNodeIds.has(e.source) && activeNodeIds.has(e.target)
        );

        const elements = {
            nodes: this.graph.nodes.map(n => ({
                data: {
                    id: n.id,
                    label: n.label,
                    type: n.type,
                    filePath: n.filePath || '',
                    startLine: n.startLine || 0,
                    linesCount: n.linesCount || 0,
                    signature: n.signature || '',
                    docstring: n.docstring || ''
                }
            })),
            edges: validatedEdges.map(e => ({
                data: {
                    id: e.id,
                    source: e.source,
                    target: e.target,
                    label: e.label
                }
            }))
        };
        return JSON.stringify(elements, null, 2);
    }

    /**
     * Complete RDF Triplestore Model and SPARQL-lite Engine with Docstrings & File References
     */
    public async executeSparql(query: string, customNodes?: any[], customEdges?: any[]): Promise<string> {
        if (!customNodes && (!this.graph.nodes || this.graph.nodes.length === 0 || this.buildState !== 'ready')) {
            await this.ensureGraphReady(true);
        }

        const nodes: GraphNode[] = customNodes || this.graph.nodes;
        const edges: GraphEdge[] = customEdges || this.graph.edges;

        if (!nodes || nodes.length === 0) {
            return "### 🔍 SPARQL-lite Query Results\n\n*(Graph is currently empty. Build the architecture graph to query code symbols.)*";
        }

        const cleanQuery = query.replace(/#.*/g, '').trim();

        const facts: RdfTriple[] = [];
        const nodeMap = new Map<string, GraphNode>();

        nodes.forEach(n => {
            nodeMap.set(n.id, n);
            const typeCapitalized = n.type ? (n.type.charAt(0).toUpperCase() + n.type.slice(1)) : 'Unknown';
            facts.push({ s: n.id, p: 's:type', o: `s:${typeCapitalized}` });
            facts.push({ s: n.id, p: 's:name', o: `"${n.label}"` });
            facts.push({ s: n.id, p: 's:label', o: `"${n.label}"` });

            // File reference indexing
            if (n.filePath) {
                facts.push({ s: n.id, p: 's:path', o: `"${n.filePath}"` });
                facts.push({ s: n.id, p: 's:filePath', o: `"${n.filePath}"` });
                facts.push({ s: n.id, p: 's:file', o: `"${n.filePath}"` });
            }

            if (n.signature) {
                facts.push({ s: n.id, p: 's:signature', o: `"${n.signature}"` });
            }

            // Docstring & Documentation indexing for classes, functions, and methods
            if (n.docstring) {
                const cleanDoc = n.docstring.replace(/[\r\n]+/g, ' ').replace(/"/g, "'").trim();
                const descNodeId = `${n.id}_desc`;
                facts.push({ s: n.id, p: 's:docstring', o: `"${cleanDoc}"` });
                facts.push({ s: n.id, p: 's:functionDescription', o: `"${cleanDoc}"` });
                facts.push({ s: n.id, p: 's:documentation', o: `"${cleanDoc}"` });
                facts.push({ s: n.id, p: 's:comment', o: `"${cleanDoc}"` });

                // First-class s:FunctionDescription entity
                facts.push({ s: descNodeId, p: 's:type', o: 's:FunctionDescription' });
                facts.push({ s: descNodeId, p: 's:name', o: `"${n.label} Description"` });
                facts.push({ s: descNodeId, p: 's:functionDescription', o: `"${cleanDoc}"` });
                facts.push({ s: descNodeId, p: 's:docstring', o: `"${cleanDoc}"` });
                facts.push({ s: descNodeId, p: 's:describesFunction', o: n.id });
                facts.push({ s: n.id, p: 's:hasFunctionDescription', o: descNodeId });
            }

            if (n.linesCount !== undefined) {
                facts.push({ s: n.id, p: 's:linesCount', o: String(n.linesCount) });
            }
        });

        edges.forEach(e => {
            const rel = e.label.startsWith('s:') ? e.label : `s:${e.label}`;
            facts.push({ s: e.source, p: rel, o: e.target });

            const targetNode = nodeMap.get(e.target);
            if (targetNode) {
                facts.push({ s: e.source, p: rel, o: `"${targetNode.label}"` });
            }
        });

        const selectMatch = cleanQuery.match(/SELECT\s+(DISTINCT\s+)?([\?\*\w\s]+)\s+WHERE\s*\{([\s\S]+?)\}(?:\s*ORDER\s+BY\s+[\?\w]+)?(?:\s*LIMIT\s+(\d+))?/i);
        const constructMatch = cleanQuery.match(/CONSTRUCT\s*\{([\s\S]+?)\}\s*WHERE\s*\{([\s\S]+?)\}/i);
        const askMatch = cleanQuery.match(/ASK\s+WHERE\s*\{([\s\S]+?)\}/i);

        if (!selectMatch && !constructMatch && !askMatch) {
            return `### ❌ SPARQL-lite Syntax Error\nCould not parse query. Supported formats: \`SELECT ?var WHERE { ... }\`, \`CONSTRUCT { ... } WHERE { ... }\`, \`ASK WHERE { ... }\`.\nQuery: \`\`\`sparql\n${query}\n\`\`\``;
        }

        const whereClause = selectMatch ? selectMatch[3].trim() : (constructMatch ? constructMatch[2].trim() : askMatch![1].trim());
        const isDistinct = selectMatch ? Boolean(selectMatch[1]) : false;
        const limit = selectMatch && selectMatch[4] ? parseInt(selectMatch[4], 10) : 50;

        const triplePatterns: RdfTriple[] = [];
        const filters: string[] = [];

        const statements = whereClause.split(/\s*\.\s*(?=(?:[^"']*["'][^"']*["'])*[^"']*$)/).filter(s => s.trim().length > 0);

        for (const stmt of statements) {
            const trimmed = stmt.trim();
            const filterMatch = trimmed.match(/^FILTER\s*\(([\s\S]+)\)$/i);
            if (filterMatch) {
                filters.push(filterMatch[1].trim());
            } else {
                const parts = trimmed.split(/\s+/);
                if (parts.length >= 3) {
                    let s = parts[0];
                    let p = parts[1];
                    let o = parts.slice(2).join(' ');

                    if (p === 'a' || p === 'rdf:type' || p === 'type') {
                        p = 's:type';
                    } else if (!p.startsWith('?') && !p.startsWith('s:')) {
                        p = `s:${p}`;
                    }

                    triplePatterns.push({ s, p, o });
                }
            }
        }

        if (triplePatterns.length === 0 && filters.length === 0) {
            return "SPARQL-lite Notice: WHERE block is empty.";
        }

        const variables = new Set<string>();
        for (const t of triplePatterns) {
            if (t.s.startsWith('?')) variables.add(t.s);
            if (t.p.startsWith('?')) variables.add(t.p);
            if (t.o.startsWith('?')) variables.add(t.o);
        }

        const varList = Array.from(variables);
        const rawSolutions: SparqlBinding[] = [];

        const normPred = (raw: string): string => {
            const c = raw.replace(/^s:/i, '').replace(/^rdf:/i, '').toLowerCase().trim();
            if (c === 'a' || c === 'type') return 'type';
            if (c === 'contains' || c === 'containsentity') return 'contains';
            if (c === 'definedin' || c === 'definedinfile') return 'definedin';
            if (c === 'memberof' || c === 'memberofclass') return 'memberof';
            if (c === 'imports' || c === 'importsmodule') return 'imports';
            if (c === 'calls' || c === 'invokes' || c === 'invokesfunction') return 'calls';
            if (c === 'inherits' || c === 'inheritsfrom') return 'inherits';
            if (c === 'name' || c === 'label' || c === 'rdfs:label') return 'name';
            if (c === 'path' || c === 'filepath') return 'filepath';
            return c;
        };

        const normType = (raw: string): string => {
            const c = raw.replace(/^s:/i, '').toLowerCase().trim();
            if (c === 'function' || c === 'functiondefinition') return 'function';
            if (c === 'method' || c === 'methoddefinition') return 'method';
            if (c === 'functiondescription' || c === 'description') return 'functiondescription';
            if (c === 'class' || c === 'classdefinition') return 'class';
            if (c === 'interface' || c === 'interfacedefinition') return 'interface';
            if (c === 'file' || c === 'sourcefile') return 'file';
            if (c === 'endpoint' || c === 'apiroute') return 'endpoint';
            return c;
        };

        const matchVal = (factVal: string, queryVal: string, isTypeCheck: boolean = false): boolean => {
            if (!factVal || !queryVal) return false;
            if (isTypeCheck) {
                const ta = normType(factVal);
                const tq = normType(queryVal);
                if (ta === tq) return true;
                if (tq === 'function' && (ta === 'method' || ta === 'endpoint')) return true;
                return false;
            }
            const cleanF = factVal.replace(/^s:/i, '').replace(/['"]/g, '').toLowerCase().trim();
            const cleanQ = queryVal.replace(/^s:/i, '').replace(/['"]/g, '').toLowerCase().trim();
            return cleanF === cleanQ;
        };

        const evaluateFilter = (filterStr: string, bindings: SparqlBinding): boolean => {
            const f = filterStr.trim();

            const inMatch = f.match(/(\?[a-zA-Z0-9_]+)\s+(NOT\s+IN|IN)\s*\(([\s\S]+?)\)/i);
            if (inMatch) {
                const varName = inMatch[1];
                const isNotIn = inMatch[2].toUpperCase().includes('NOT');
                const rawList = inMatch[3].split(',').map(s => s.trim());
                const boundVal = bindings[varName] || '';
                const inList = rawList.some(item => matchVal(boundVal, item));
                return isNotIn ? !inList : inList;
            }

            const regexMatch = f.match(/regex\s*\(\s*(\?[a-zA-Z0-9_]+)\s*,\s*['"]([^'"]+)['"](?:\s*,\s*['"]([iI])['"])?\s*\)/i);
            if (regexMatch) {
                const varName = regexMatch[1];
                const pattern = regexMatch[2];
                const flags = regexMatch[3] || '';
                const boundVal = (bindings[varName] || '').replace(/^"|"$/g, '');
                try {
                    const re = new RegExp(pattern, flags);
                    return re.test(boundVal);
                } catch {
                    return false;
                }
            }

            const eqMatch = f.match(/(\?[a-zA-Z0-9_]+)\s*(=|!=|<>)\s*([^\s)]+)/);
            if (eqMatch) {
                const varName = eqMatch[1];
                const op = eqMatch[2];
                const targetVal = eqMatch[3].trim();
                const boundVal = bindings[varName] || '';
                const isEq = matchVal(boundVal, targetVal);
                return (op === '=') ? isEq : !isEq;
            }

            return true;
        };

        let solutions: SparqlBinding[] = [{}];

        // Hard cap on intermediate result rows. Without it a multi-triple join over a large
        // graph explodes combinatorially (and `push(...arr)` later blows the call stack with
        // "Maximum call stack size exceeded"). Truncating keeps the engine responsive and honest.
        const MAX_SOLUTIONS = 5000;

        for (const pattern of triplePatterns) {
            const nextSolutions: SparqlBinding[] = [];

            for (const binding of solutions) {
                const sBound = pattern.s.startsWith('?') ? binding[pattern.s] : pattern.s;
                const pBound = pattern.p.startsWith('?') ? binding[pattern.p] : pattern.p;
                const oBound = pattern.o.startsWith('?') ? binding[pattern.o] : pattern.o;

                for (const fact of facts) {
                    const pNorm = normPred(pattern.p);
                    const isTypeCheck = pNorm === 'type';
                    const factPNorm = normPred(fact.p);

                    let directMatch = false;
                    let inverseMatch = false;

                    if (isTypeCheck && factPNorm === 'type') {
                        directMatch = (!sBound || matchVal(fact.s, sBound)) && (!oBound || matchVal(fact.o, oBound, true));
                    } else if (pNorm === 'contains') {
                        if (factPNorm === 'contains') {
                            directMatch = (!sBound || matchVal(fact.s, sBound)) && (!oBound || matchVal(fact.o, oBound));
                        } else if (factPNorm === 'definedin') {
                            inverseMatch = (!sBound || matchVal(fact.o, sBound)) && (!oBound || matchVal(fact.s, oBound));
                        }
                    } else {
                        directMatch = (pNorm === factPNorm) && (!sBound || matchVal(fact.s, sBound)) && (!oBound || matchVal(fact.o, oBound));
                    }

                    if (directMatch) {
                        const newBinding: SparqlBinding = { ...binding };
                        if (pattern.s.startsWith('?') && !binding[pattern.s]) newBinding[pattern.s] = fact.s;
                        if (pattern.p.startsWith('?') && !binding[pattern.p]) newBinding[pattern.p] = fact.p;
                        if (pattern.o.startsWith('?') && !binding[pattern.o]) newBinding[pattern.o] = fact.o;
                        nextSolutions.push(newBinding);
                    } else if (inverseMatch) {
                        const newBinding: SparqlBinding = { ...binding };
                        if (pattern.s.startsWith('?') && !binding[pattern.s]) newBinding[pattern.s] = fact.o;
                        if (pattern.o.startsWith('?') && !binding[pattern.o]) newBinding[pattern.o] = fact.s;
                        nextSolutions.push(newBinding);
                    }
                    if (nextSolutions.length >= MAX_SOLUTIONS) break;
                }
                if (nextSolutions.length >= MAX_SOLUTIONS) break;
            }

            solutions = nextSolutions;
            if (solutions.length === 0) break;
            if (solutions.length >= MAX_SOLUTIONS) break;
        }

        if (filters.length > 0) {
            solutions = solutions.filter(binding => 
                filters.every(filterStr => evaluateFilter(filterStr, binding))
            );
        }

        // Accumulate via a bounded loop — `push(...solutions)` spreads into call arguments and
        // overflows the stack once the array is large ("Maximum call stack size exceeded").
        for (const sol of solutions) {
            if (rawSolutions.length >= MAX_SOLUTIONS) break;
            rawSolutions.push(sol);
        }

        if (askMatch) {
            const hasResult = rawSolutions.length > 0;
            return `### 🔍 SPARQL ASK Query Result\n\n**Verdict**: \`${hasResult ? 'true (Graph Matches Pattern)' : 'false (No Matches)'}\``;
        }

        if (constructMatch) {
            const templateClause = constructMatch[1].trim();
            const templateStatements = templateClause.split(/\s*\.\s*(?=(?:[^"']*["'][^"']*["'])*[^"']*$)/).filter(s => s.trim().length > 0);
            const templatePatterns: RdfTriple[] = [];

            for (const stmt of templateStatements) {
                const parts = stmt.trim().split(/\s+/);
                if (parts.length >= 3) {
                    templatePatterns.push({ s: parts[0], p: parts[1], o: parts.slice(2).join(' ') });
                }
            }

            const constructedTriples: RdfTriple[] = [];
            const seen = new Set<string>();

            for (const sol of rawSolutions) {
                for (const tp of templatePatterns) {
                    const resolveTerm = (t: string) => (t.startsWith('?') && sol[t] ? sol[t] : t);
                    const s = resolveTerm(tp.s);
                    const p = resolveTerm(tp.p);
                    const o = resolveTerm(tp.o);

                    if (!s.startsWith('?') && !p.startsWith('?') && !o.startsWith('?')) {
                        const key = `${s} ${p} ${o}`;
                        if (!seen.has(key)) {
                            seen.add(key);
                            constructedTriples.push({ s, p, o });
                        }
                    }
                }
            }

            const nodesMap = new Map<string, any>();
            const edgesList: any[] = [];

            for (const ct of constructedTriples) {
                const addNode = (id: string) => {
                    const clean = id.replace(/^s:/, '').replace(/^"|"$/g, '');
                    if (!nodesMap.has(clean)) {
                        const nodeInfo = nodeMap.get(clean);
                        nodesMap.set(clean, {
                            id: clean,
                            label: nodeInfo ? nodeInfo.label : clean,
                            type: nodeInfo ? nodeInfo.type : 'entity'
                        });
                    }
                };

                addNode(ct.s);
                addNode(ct.o);

                const srcClean = ct.s.replace(/^s:/, '').replace(/^"|"$/g, '');
                const trgClean = ct.o.replace(/^s:/, '').replace(/^"|"$/g, '');
                const predClean = ct.p.replace(/^s:/, '');

                edgesList.push({
                    id: `edge_c_${srcClean}_${predClean}_${trgClean}_${edgesList.length}`,
                    source: srcClean,
                    target: trgClean,
                    label: predClean
                });
            }

            const graphData = {
                nodes: Array.from(nodesMap.values()),
                edges: edgesList
            };

            let out = `### 🎨 SPARQL CONSTRUCT Results (${constructedTriples.length} triples, ${graphData.nodes.length} nodes)\n\n`;
            out += `| Subject | Predicate | Object |\n| --- | --- | --- |\n`;
            for (const ct of constructedTriples.slice(0, 50)) {
                out += `| \`${ct.s.replace(/^s:/, '')}\` | \`${ct.p.replace(/^s:/, '')}\` | \`${ct.o.replace(/^s:/, '')}\` |\n`;
            }
            out += `\n\`\`\`json:constructed_graph\n${JSON.stringify(graphData, null, 2)}\n\`\`\`\n`;
            return out;
        }

        if (rawSolutions.length === 0) {
            return `### 🔍 SPARQL-lite Query Results\n\n*(0 matches found across ${nodes.length} nodes and ${edges.length} relations)*`;
        }

        let finalSolutions = rawSolutions;
        if (isDistinct) {
            const seen = new Set<string>();
            finalSolutions = rawSolutions.filter(sol => {
                const key = JSON.stringify(sol);
                if (seen.has(key)) return false;
                seen.add(key);
                return true;
            });
        }

        const cappedLimit = Math.max(1, Math.min(limit, MAX_SOLUTIONS));
        finalSolutions = finalSolutions.slice(0, cappedLimit);

        const selectStr = selectMatch![2].trim();
        let targetColumns: string[] = [];

        if (selectStr === '*' || selectStr.includes('*')) {
            targetColumns = varList;
        } else {
            targetColumns = selectStr.split(/\s+/).filter(v => v.startsWith('?'));
            if (targetColumns.length === 0) targetColumns = varList;
        }

        if (targetColumns.length === 0) {
            return `### 🔍 SPARQL-lite Results\n\nMatches: **${finalSolutions.length}** subgraphs.`;
        }

        let table = `### 🔍 SPARQL-lite Query Results (${finalSolutions.length} matches)\n\n`;
        table += `| ${targetColumns.map(c => `**${c}**`).join(' | ')} |\n`;
        table += `| ${targetColumns.map(() => '---').join(' | ')} |\n`;

        for (const sol of finalSolutions) {
            const rowValues = targetColumns.map(col => {
                const rawVal = sol[col] || '(null)';
                const clean = rawVal.replace(/^"|"$/g, '');
                const nodeInfo = nodeMap.get(clean);
                if (nodeInfo) {
                    return `\`${nodeInfo.label}\` (${nodeInfo.type})`;
                }
                return clean;
            });
            table += `| ${rowValues.join(' | ')} |\n`;
        }

        return table;
    }

    public generateMermaid(type: string): string {
        const header = "%%{init: {'theme': 'dark', 'themeVariables': { 'lineColor': '#569cd6' }}}%%\n";
        let out = "graph TD\n";
        
        if (type === 'class_diagram' || type === 'inheritance_diagram') {
            out = "classDiagram\n";
            this.graph.nodes.filter(n => n.type === 'class').forEach(c => {
                out += `class ${c.id}["${c.label}"]\n`;
            });
            this.graph.edges.filter(e => e.label === 'inherits').forEach(e => {
                out += `${e.target} <|-- ${e.source}\n`;
            });
        } else {
            this.graph.nodes.slice(0, 30).forEach(n => {
                out += `${n.id}["${n.label}"]\n`;
            });
            this.graph.edges.slice(0, 40).forEach(e => {
                out += `${e.source} --> ${e.target}\n`;
            });
        }
        return header + out;
    }

    public generateTextSummary(): string {
        let out = "# 🗺️ ARCHITECTURAL MAP\n";
        const files = this.graph.nodes.filter(n => n.type === 'file');

        files.forEach(f => {
            const namespacedPath = f.filePath || "unknown";
            out += `## FILE: ${namespacedPath}\n`;
            
            const contains = this.graph.edges.filter(e => e.source === f.id && e.label === 'contains').map(e => this.graph.nodes.find(n => n.id === e.target));
            const imports = this.graph.edges.filter(e => e.source === f.id && e.label === 'imports').map(e => this.graph.nodes.find(n => n.id === e.target));
            
            const classes = contains.filter(n => n?.type === 'class').map(n => n ? `${n.label}${n.docstring ? ` ("${n.docstring.slice(0, 60)}...")` : ''}` : '');
            const funcs = contains.filter(n => n?.type === 'function').map(n => n ? `${n.label}${n.docstring ? ` ("${n.docstring.slice(0, 60)}...")` : ''}` : '');
            const imps = imports.map(n => n?.label);
            
            if (classes.length) out += `  Classes: ${classes.join(', ')}\n`;
            if (funcs.length) out += `  Functions: ${funcs.join(', ')}\n`;
            if (imps.length) out += `  Imports: ${imps.join(', ')}\n`;
        });
        return out;
    }

    public getArchitectureAnalysis(target: string, queryType: 'outline' | 'dependencies' | 'usages'): string {
        const normalizedTarget = target.replace(/\\/g, '/');
        const targetNodes = this.graph.nodes.filter(n => 
            n.label === target || 
            (n.filePath && (n.filePath === normalizedTarget || n.filePath.endsWith('/' + normalizedTarget))) ||
            n.id === target
        );

        if (targetNodes.length === 0) return `Target '${target}' not found.`;

        let result = `Architecture Analysis for '${target}':\n\n`;

        targetNodes.forEach(tNode => {
            result += `### [${tNode.type.toUpperCase()}] ${tNode.label} ${tNode.filePath ? `(in ${tNode.filePath})` : ''}\n`;
            if (tNode.docstring) {
                result += `**Docstring:** ${tNode.docstring}\n`;
            }
            
            if (queryType === 'outline') {
                const children = this.graph.edges.filter(e => e.source === tNode.id && e.label === 'contains').map(e => this.graph.nodes.find(n => n.id === e.target));
                result += `Contains:\n`;
                children.forEach(c => {
                    if (c) {
                        const docStr = c.docstring ? ` - "${c.docstring}"` : '';
                        result += `- [${c.type}] ${c.signature || c.label}${docStr}\n`;
                    }
                });
            } else if (queryType === 'dependencies') {
                const outgoing = this.graph.edges.filter(e => e.source === tNode.id && e.label !== 'contains');
                result += `Dependencies:\n`;
                outgoing.forEach(e => {
                    const dest = this.graph.nodes.find(n => n.id === e.target);
                    if (dest) {
                        result += `- [${e.label}] -> [${dest.type}] ${dest.label}\n`;
                    }
                });
            } else if (queryType === 'usages') {
                const incoming = this.graph.edges.filter(e => e.target === tNode.id && e.label !== 'contains');
                result += `Usages:\n`;
                incoming.forEach(e => {
                    const src = this.graph.nodes.find(n => n.id === e.source);
                    if (src) {
                        result += `- [${e.label}] <- [${src.type}] ${src.label}\n`;
                    }
                });
            }
        });

        return result;
    }
}