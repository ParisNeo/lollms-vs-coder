
import * as fs from 'fs';
import * as path from 'path';

/**
 * Tier-1 edit safety validators.
 *
 * These run *synchronously* right after a file mutation is applied so a broken
 * edit is caught in the same tool round (not three rounds later at an unrelated
 * line). They are intentionally dependency-light: esbuild is used for the fast
 * parse check because it is already a dev/runtime dependency and parses ~200x
 * faster than a full type check.
 */

export interface BraceDeltaResult {
    balanced: boolean;
    delta: number;
    /** 1-based line of the first unmatched opener ('{'), if any. */
    unmatchedOpenLine?: number;
    /** 1-based line of the first stray closer ('}'), if any. */
    strayCloserLine?: number;
}

/**
 * Scans source text with a real lexer-ish pass that skips // and /* *\/ comments
 * as well as single/double/template string bodies (respecting \ escapes and
 * template ${ } nesting) so string content never skews the brace count.
 */
export function countBraces(source: string): { open: number; close: number } {
    let open = 0;
    let close = 0;
    let i = 0;
    const n = source.length;
    let mode: 'code' | 'line' | 'block' | 'single' | 'double' | 'template' = 'code';
    const templateStack: number[] = [];

    while (i < n) {
        const ch = source[i];
        const next = source[i + 1];

        if (mode === 'code') {
            if (ch === '/' && next === '/') { mode = 'line'; i += 2; continue; }
            if (ch === '/' && next === '*') { mode = 'block'; i += 2; continue; }
            if (ch === '\'') { mode = 'single'; i++; continue; }
            if (ch === '"') { mode = 'double'; i++; continue; }
            if (ch === '`') { mode = 'template'; i++; continue; }
            if (ch === '{') { open++; i++; continue; }
            if (ch === '}') {
                close++;
                // Closing a template interpolation returns to template string mode.
                if (templateStack.length && templateStack[templateStack.length - 1] === open + close) {
                    templateStack.pop();
                    mode = 'template';
                }
                i++; continue;
            }
            i++; continue;
        }

        if (mode === 'line') {
            if (ch === '\n') mode = 'code';
            i++; continue;
        }
        if (mode === 'block') {
            if (ch === '*' && next === '/') { mode = 'code'; i += 2; continue; }
            i++; continue;
        }
        if (mode === 'single' || mode === 'double') {
            const quote = mode === 'single' ? '\'' : '"';
            if (ch === '\\') { i += 2; continue; }
            if (ch === quote) mode = 'code';
            i++; continue;
        }
        if (mode === 'template') {
            if (ch === '\\') { i += 2; continue; }
            if (ch === '`') { mode = 'code'; i++; continue; }
            if (ch === '$' && next === '{') {
                templateStack.push(open + close + 1);
                mode = 'code';
                i += 2; continue;
            }
            i++; continue;
        }
    }
    return { open, close };
}

/** Result of checking brace balance before/after a mutation. */
export function checkBraceDelta(previousSource: string, nextSource: string): BraceDeltaResult {
    const prev = countBraces(previousSource);
    const next = countBraces(nextSource);
    const prevDelta = prev.open - prev.close;
    const nextDelta = next.open - next.close;
    return {
        balanced: nextDelta === 0,
        delta: nextDelta - prevDelta
    };
}

export interface ParseErrorInfo {
    ok: boolean;
    /** Human readable first error, e.g. `Expected ";" but found "else"`. */
    message?: string;
    /** 1-based line if esbuild reported one. */
    line?: number;
    /** The offending source line, trimmed, for context. */
    snippet?: string;
}

/**
 * Fast parse-only check via esbuild `transform`. No bundling, no type checking —
 * typically < 60ms. Returns ok:true for non-script files or if esbuild cannot
 * be loaded (we never want a missing tool to block edits).
 *
 * NOTE: esbuild's transformSync is synchronous; we deliberately avoid the async
 * API so the validator can sit inline in the mutation path without awaiting.
 */
export function parseCheckSource(filePath: string, source: string): ParseErrorInfo {
    const ext = path.extname(filePath).toLowerCase();
    if (!['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts'].includes(ext)) {
        return { ok: true };
    }
    if (source.length > 3_000_000) {
        // Guard against pathological files; skip rather than hang the round.
        return { ok: true };
    }
    try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const esbuild = require('esbuild');
        const loader = ext === '.tsx' ? 'tsx' : ext === '.ts' || ext === '.mts' || ext === '.cts' ? 'ts' : ext === '.jsx' ? 'jsx' : 'js';
        esbuild.transformSync(source, {
            loader,
            sourcefile: filePath,
            logLevel: 'silent',
            jsx: 'transform'
        });
        return { ok: true };
    } catch (err: any) {
        const errors = Array.isArray(err?.errors) ? err.errors : [];
        const first = errors[0];
        if (first) {
            const text = String(first.text || err?.message || 'parse error');
            const line = first.location?.line as number | undefined;
            const snippet = line
                ? (source.split('\n')[line - 1] || '').trim().slice(0, 160)
                : undefined;
            return { ok: false, message: text, line, snippet };
        }
        return { ok: false, message: String(err?.message || err), };
    }
}

export interface BraceGuardResult {
    allowed: boolean;
    reason?: string;
}

/**
 * Guard that rejects "unscoped brace edits": when a patch's SEARCH/REPLACE hunks
 * add or remove a bare `}` or `{` line WITHOUT carrying at least one line of
 * enclosing context, the edit is almost always an accidental block closer
 * removal (the exact failure that broke chatPanel.ts this past session).
 *
 * This inspects the raw mutation body (aider SEARCH/REPLACE blocks, or a full
 * file write). It is conservative: writes are always allowed, and any brace
 * change that keeps net balance intact passes.
 */
export function validateScopedBraceEdit(fileBody: string, isFullWrite: boolean): BraceGuardResult {
    if (isFullWrite) return { allowed: true }; // full rewrites are self-evidently scoped
    if (!/<<<<<<<\s*SEARCH/i.test(fileBody)) return { allowed: true };

    // Parse each SEARCH/REPLACE hunk.
    const hunks = fileBody.split(/<<<<<<<\s*SEARCH/i).slice(1);
    for (const rawHunk of hunks) {
        const parts = rawHunk.split(/\n?={7,}\s*\n?/);
        const searchText = parts[1] ?? '';
        const replaceText = rawHunk.split(/={7,}\s*REPLACE/i)[1] ?? '';
        const searchLines = searchText.split('\n').filter(l => l.trim().length > 0);
        const hasBareBrace = (txt: string) => /^\s*[{}]\s*$/.test(txt);
        const removesBareBrace = searchLines.some(hasBareBrace) && !replaceText.split('\n').some(hasBareBrace);

        if (removesBareBrace) {
            // Require at least 2 enclosing-context lines in SEARCH to authorize it.
            const ctxLines = searchLines.filter(l => !hasBareBrace(l));
            if (ctxLines.length < 2) {
                return {
                    allowed: false,
                    reason: 'Unscoped brace edit rejected: a bare "}" line is being removed without enclosing context. Include the enclosing `if/for/class {` and surrounding lines in the SEARCH block so the block boundary is unambiguous.'
                };
            }
        }
    }
    return { allowed: true };
}

/** Reads a workspace-relative file safely; returns null when unreadable. */
export function safeReadSource(absPath: string): string | null {
    try {
        return fs.readFileSync(absPath, 'utf8');
    } catch {
        return null;
    }
}
