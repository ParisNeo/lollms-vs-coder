
import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';

export interface ScoutRoot {
    /** Human-friendly alias (folder basename), used to address files as "<name>/sub/path". */
    name: string;
    /** Resolved absolute directory path. */
    absolutePath: string;
}

export interface ScoutResolution {
    root: ScoutRoot;
    absolutePath: string;
    uri: vscode.Uri;
}

const CONFIG_SECTION = 'lollmsVsCoder';
const CONFIG_KEY = 'agent.authorizedScoutFolders';

/** Directory names always skipped when rendering an external scout tree. */
const BLOCKED_DIRS = new Set([
    'node_modules', '.git', '.svn', '.hg', '__pycache__', '.pytest_cache',
    '.mypy_cache', '.ruff_cache', '.tox', '.idea', '.vs', 'dist', 'build', 'out'
]);

function normalizeForCompare(p: string): string {
    const normalized = path.normalize(p);
    return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

/** Reads, normalizes, and validates the configured scout folders. Non-existent or non-absolute entries are dropped. */
export function getAuthorizedScoutRoots(): ScoutRoot[] {
    const raw = vscode.workspace.getConfiguration(CONFIG_SECTION).get<string[]>(CONFIG_KEY, []) || [];
    const roots: ScoutRoot[] = [];
    const seen = new Set<string>();

    for (const entry of raw) {
        if (!entry || typeof entry !== 'string') continue;
        let candidate = entry.trim().replace(/^['"`]|['"`]$/g, '');
        if (!candidate) continue;
        if (/^file:\/\//i.test(candidate)) {
            try { candidate = vscode.Uri.parse(candidate).fsPath; } catch { continue; }
        }
        if (!path.isAbsolute(candidate) && !/^[a-zA-Z]:[\\/]/.test(candidate)) continue;

        const resolved = path.resolve(candidate);
        const key = normalizeForCompare(resolved);
        if (seen.has(key)) continue;
        try {
            if (!fs.statSync(resolved).isDirectory()) continue;
        } catch {
            continue;
        }
        seen.add(key);
        roots.push({ name: path.basename(resolved) || resolved, absolutePath: resolved });
    }
    return roots;
}

/** True when `target` resolves to a path equal to or nested under one of the given scout roots. */
export function isPathInsideScoutRoots(target: string, roots: ScoutRoot[] = getAuthorizedScoutRoots()): boolean {
    if (!target) return false;
    const resolved = normalizeForCompare(path.resolve(target));
    return roots.some(root => {
        const normalizedRoot = normalizeForCompare(root.absolutePath);
        if (resolved === normalizedRoot) return true;
        const withSep = normalizedRoot.endsWith(path.sep) ? normalizedRoot : normalizedRoot + path.sep;
        return resolved.startsWith(withSep);
    });
}

/**
 * Resolves a user/LLM supplied path against the authorized scout roots.
 * Supports absolute paths inside a root and "<rootName>/sub/path" aliases.
 * Returns null when the path is not inside any authorized root.
 */
export function resolveAuthorizedScoutPath(
    queryPath: string,
    roots: ScoutRoot[] = getAuthorizedScoutRoots()
): ScoutResolution | null {
    if (!queryPath || typeof queryPath !== 'string' || roots.length === 0) return null;
    const clean = queryPath.trim().replace(/^['"`]|['"`]$/g, '').replace(/\\/g, '/');
    if (!clean) return null;

    // 1. Absolute path inside a root.
    if (path.isAbsolute(clean) || /^[a-zA-Z]:[\\/]/.test(clean)) {
        const resolved = path.resolve(clean);
        const root = roots.find(r => isPathInsideScoutRoots(resolved, [r]));
        if (root) {
            return { root, absolutePath: resolved, uri: vscode.Uri.file(resolved) };
        }
        return null;
    }

    // 2. Alias form: "<rootName>/sub/path".
    const stripped = clean.replace(/^\.?\/+/, '');
    const segments = stripped.split('/');
    const alias = (segments[0] || '').toLowerCase();
    const match = roots.find(r => r.name.toLowerCase() === alias);
    if (match) {
        const sub = segments.slice(1).join('/');
        const resolved = path.resolve(match.absolutePath, sub);
        if (isPathInsideScoutRoots(resolved, [match])) {
            return { root: match, absolutePath: resolved, uri: vscode.Uri.file(resolved) };
        }
    }
    return null;
}

/** Renders a compact indented tree for an external scout directory. */
export function buildScoutTree(rootPath: string, maxDepth = 4, maxFilesPerDir = 40): string {
    const lines: string[] = [];

    const walk = (dirPath: string, relPrefix: string, depth: number) => {
        if (depth > maxDepth) return;
        let entries: fs.Dirent[];
        try {
            entries = fs.readdirSync(dirPath, { withFileTypes: true });
        } catch {
            return;
        }
        entries.sort((a, b) => {
            if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
            return a.name.localeCompare(b.name);
        });

        const files: string[] = [];
        const dirs: string[] = [];
        for (const entry of entries) {
            if (entry.name.startsWith('.') && entry.name !== '.env.example') continue;
            if (entry.isDirectory()) {
                if (BLOCKED_DIRS.has(entry.name.toLowerCase())) continue;
                dirs.push(entry.name);
            } else if (entry.isFile()) {
                files.push(entry.name);
            }
        }

        const indent = '    '.repeat(depth);
        if (files.length > 0) {
            const shown = files.slice(0, maxFilesPerDir);
            const extra = files.length - shown.length;
            lines.push(`${indent}[${shown.join(', ')}${extra > 0 ? `, ... +${extra} more` : ''}]`);
        }
        for (const dir of dirs) {
            lines.push(`${indent}${dir}/`);
            walk(path.join(dirPath, dir), relPrefix ? `${relPrefix}/${dir}` : dir, depth + 1);
        }
    };

    walk(rootPath, '', 0);
    return lines.join('\n') || '(empty)';
}

/** Formats the list of authorized scout roots for inclusion in tool output / environment context. */
export function describeScoutRoots(roots: ScoutRoot[] = getAuthorizedScoutRoots()): string {
    if (roots.length === 0) return '';
    const lines = roots.map(r => `- \`${r.absolutePath}\` (alias: \`${r.name}/\`)`);
    return `### 📚 Authorized External Scout Folders (read-only)\n${lines.join('\n')}\nUse these to inspect third-party libraries. Address them by absolute path or alias (e.g. \`${roots[0].name}/README.md\`).\n`;
}
