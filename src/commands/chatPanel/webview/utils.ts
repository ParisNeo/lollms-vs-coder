export function isScrolledToBottom(el: HTMLElement): boolean {
    return el.scrollHeight - el.scrollTop - el.clientHeight < 20;
}

/**
 * Scrolls the messages container to the bottom of the last message without overshooting.
 */
export function scrollMessagesToBottom(messagesDiv: HTMLElement | null, smooth: boolean = false): void {
    if (!messagesDiv) return;

    const maxScroll = Math.max(0, messagesDiv.scrollHeight - messagesDiv.clientHeight);
    let targetTop = maxScroll;

    const lastMsg = messagesDiv.querySelector('#chat-messages-container > .message-wrapper:last-of-type') as HTMLElement | null;
    if (lastMsg) {
        const msgRect = lastMsg.getBoundingClientRect();
        const containerRect = messagesDiv.getBoundingClientRect();
        const relativeBottom = (msgRect.bottom - containerRect.top) + messagesDiv.scrollTop + 12;
        const clampedToLastMsg = Math.max(0, relativeBottom - messagesDiv.clientHeight);
        targetTop = Math.min(maxScroll, clampedToLastMsg);
    }

    if (smooth) {
        messagesDiv.scrollTo({ top: targetTop, behavior: 'smooth' });
    } else {
        messagesDiv.scrollTop = targetTop;
    }
}

/**
 * Collapses a details block while preserving its exact vertical position in the viewport.
 * Prevents the scroll viewport from jumping disorientingly when height changes.
 */
export function collapseBlockWithScrollPreservation(blockEl: HTMLDetailsElement, messagesDiv: HTMLElement | null) {
    if (!blockEl) return;
    if (!messagesDiv) {
        blockEl.open = false;
        return;
    }

    const summary = blockEl.querySelector('summary') || blockEl;
    const rectBefore = summary.getBoundingClientRect();

    blockEl.open = false;

    const rectAfter = summary.getBoundingClientRect();
    const diffY = rectBefore.top - rectAfter.top;

    if (diffY !== 0) {
        messagesDiv.scrollTop += diffY;
    }
}

/**
 * Executes an action that modifies DOM height while anchoring the scrollbar 
 * to a reference element so the viewport stays perfectly stationary.
 */
export function preserveScrollPosition(refElement: HTMLElement | null, container: HTMLElement | null, action: () => void) {
    if (!refElement || !container) {
        action();
        return;
    }
    const rectBefore = refElement.getBoundingClientRect().top;

    action();

    const rectAfter = refElement.getBoundingClientRect().top;
    const diffY = rectBefore - rectAfter;
    if (diffY !== 0) {
        container.scrollTop += diffY;
    }
}

/**
 * Calculates a similarity score between two strings (0.0 to 1.0).
 * Uses a simple character-based overlap metric for fuzzy matching.
 */
export function calculateLineSimilarity(a: string, b: string): number {
    if (a === b) return 1.0;
    if (!a || !b) return 0.0;

    const aTrim = a.trim();
    const bTrim = b.trim();
    if (aTrim === bTrim) return 0.95; // Nearly identical, just whitespace diff

    const maxLen = Math.max(aTrim.length, bTrim.length);
    if (maxLen === 0) return 1.0;

    // Simple Levenshtein distance calculation
    const matrix: number[][] = [];
    for (let i = 0; i <= bTrim.length; i++) {
        matrix[i] = [i];
    }
    for (let j = 0; j <= aTrim.length; j++) {
        matrix[0][j] = j;
    }

    for (let i = 1; i <= bTrim.length; i++) {
        for (let j = 1; j <= aTrim.length; j++) {
            if (bTrim.charAt(i - 1) === aTrim.charAt(j - 1)) {
                matrix[i][j] = matrix[i - 1][j - 1];
            } else {
                matrix[i][j] = Math.min(
                    matrix[i - 1][j - 1] + 1, // substitution
                    matrix[i][j - 1] + 1,     // insertion
                    matrix[i - 1][j] + 1      // deletion
                );
            }
        }
    }

    const distance = matrix[bTrim.length][aTrim.length];
    return 1.0 - (distance / maxLen);
}


function isMetaPlaceholder(line: string): boolean {
    const trimmed = line.trim();
    // 1. Just ellipses
    if (/^(\.{3,}|#\s*\.{3,}|(\/\/|--|;)\s*\.{3,})$/.test(trimmed)) return true;
    // 2. Comments containing "existing", "rest of", "..."
    if (/(#|\/\/|--)\s*(\.{3,}|existing|rest of|same as)/i.test(trimmed)) return true;
    return false;
}

function escapeRegexChar(ch: string): string {
    return ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function splitTopLevel(input: string, delimiter: string): string[] {
    const parts: string[] = [];
    let current = '';
    let parenDepth = 0;
    let braceDepth = 0;
    let bracketDepth = 0;
    let quote: string | null = null;

    for (let i = 0; i < input.length; i++) {
        const ch = input[i];
        if (ch === '\\' && i + 1 < input.length) {
            current += ch + input[i + 1];
            i++;
            continue;
        }
        if (quote) {
            if (ch === quote) quote = null;
            current += ch;
            continue;
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
            current += ch;
            continue;
        }
        if (ch === '(') parenDepth++;
        else if (ch === ')' && parenDepth > 0) parenDepth--;
        else if (ch === '{') braceDepth++;
        else if (ch === '}' && braceDepth > 0) braceDepth--;
        else if (ch === '[') bracketDepth++;
        else if (ch === ']' && bracketDepth > 0) bracketDepth--;

        if (parenDepth === 0 && braceDepth === 0 && bracketDepth === 0 && ch === delimiter) {
            parts.push(current);
            current = '';
        } else {
            current += ch;
        }
    }
    parts.push(current);
    return parts;
}

function splitWhitespaceTopLevel(input: string): string[] {
    const tokens: string[] = [];
    let current = '';
    let parenDepth = 0;
    let braceDepth = 0;
    let bracketDepth = 0;
    let quote: string | null = null;

    for (let i = 0; i < input.length; i++) {
        const ch = input[i];
        if (ch === '\\' && i + 1 < input.length) {
            current += ch + input[i + 1];
            i++;
            continue;
        }
        if (quote) {
            if (ch === quote) quote = null;
            current += ch;
            continue;
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
            current += ch;
            continue;
        }
        if (ch === '(') parenDepth++;
        else if (ch === ')' && parenDepth > 0) parenDepth--;
        else if (ch === '{') braceDepth++;
        else if (ch === '}' && braceDepth > 0) braceDepth--;
        else if (ch === '[') bracketDepth++;
        else if (ch === ']' && bracketDepth > 0) bracketDepth--;

        if (parenDepth === 0 && braceDepth === 0 && bracketDepth === 0 && /\s/.test(ch)) {
            if (current.length > 0) {
                tokens.push(current);
                current = '';
            }
        } else {
            current += ch;
        }
    }
    if (current.length > 0) {
        tokens.push(current);
    }
    return tokens;
}

function globToRegexBody(pattern: string): string {
    let out = '';
    for (let i = 0; i < pattern.length; i++) {
        const ch = pattern[i];

        if (ch === '*') {
            if (pattern[i + 1] === '*') {
                while (pattern[i + 1] === '*') i++;
                if (pattern[i + 1] === '/') {
                    i++;
                    out += '(?:.*/)?';
                } else {
                    out += '.*';
                }
            } else {
                out += '[^/]*';
            }
            continue;
        }

        if (ch === '?') {
            out += '[^/]';
            continue;
        }

        if (ch === '{') {
            let depth = 1;
            let j = i + 1;
            while (j < pattern.length && depth > 0) {
                if (pattern[j] === '{') depth++;
                else if (pattern[j] === '}') depth--;
                j++;
            }
            if (depth === 0) {
                const inner = pattern.slice(i + 1, j - 1);
                const alts = splitTopLevel(inner, ',').map(a => globToRegexBody(a.trim()));
                out += `(?:${alts.join('|')})`;
                i = j - 1;
                continue;
            }
        }

        if (ch === '[') {
            let j = i + 1;
            if (pattern[j] === '!' || pattern[j] === '^') j++;
            if (pattern[j] === ']') j++;
            while (j < pattern.length && pattern[j] !== ']') {
                j++;
            }
            if (j < pattern.length && pattern[j] === ']') {
                let inner = pattern.slice(i + 1, j);
                if (inner.startsWith('!')) {
                    inner = '^' + inner.slice(1);
                }
                out += `[${inner}]`;
                i = j;
                continue;
            }
        }

        out += escapeRegexChar(ch);
    }
    return out;
}

function compileSingleFilePattern(rawToken: string): (normPath: string, normName: string) => boolean {
    let cleanToken = rawToken.trim();
    if ((cleanToken.startsWith('"') && cleanToken.endsWith('"')) || (cleanToken.startsWith("'") && cleanToken.endsWith("'"))) {
        cleanToken = cleanToken.slice(1, -1).trim();
    }
    if (!cleanToken) return () => true;

    // 1. Explicit /regex/flags literal
    const regexLiteralMatch = cleanToken.match(/^\/(.+)\/([gimsuy]*)$/);
    if (regexLiteralMatch) {
        try {
            const flags = (regexLiteralMatch[2] || 'i').replace(/g/g, '');
            const re = new RegExp(regexLiteralMatch[1], flags);
            return (normPath: string, normName: string) => re.test(normPath) || re.test(normName);
        } catch {
            // Fall back to literal/glob matching while typing incomplete regex
        }
    }

    // 2. Regex-specific grep syntax (^, $, grouping, +, \d/\w/\., .*, .+, {m,n})
    const hasRegexMarkers =
        /[\^$()+]|\\[dDwWsSbBnrt.^$+?()[\]{}|\\]|(?:\.\*|\.\+)|\{\d+(?:,\d*)?\}/.test(cleanToken);

    if (hasRegexMarkers) {
        try {
            const re = new RegExp(cleanToken, 'i');
            return (normPath: string, normName: string) => re.test(normPath) || re.test(normName);
        } catch {
            const lower = cleanToken.toLowerCase();
            return (normPath: string, normName: string) =>
                normPath.toLowerCase().includes(lower) || normName.toLowerCase().includes(lower);
        }
    }

    // 3. Glob wildcard syntax (*, **, ?, {a,b}, [abc])
    const hasGlobChars = /[*?\[\]{}]/.test(cleanToken);
    if (hasGlobChars) {
        const normalizedGlob = cleanToken.replace(/\\/g, '/').replace(/^\.\//, '');
        const startsWithSlash = normalizedGlob.startsWith('/');
        const cleanGlob = startsWithSlash ? normalizedGlob.slice(1) : normalizedGlob;
        const hasSlash = cleanGlob.includes('/');

        try {
            const body = globToRegexBody(cleanGlob);
            let regexSrc: string;
            if (startsWithSlash) {
                regexSrc = cleanGlob.endsWith('/') ? `^${body}` : `^${body}$`;
            } else if (hasSlash) {
                regexSrc = cleanGlob.endsWith('/') ? `(?:^|/)${body}` : `(?:^|/)${body}$`;
            } else {
                regexSrc = `(?:^|/)${body}(?:$|/)`;
            }
            const re = new RegExp(regexSrc, 'i');
            return (normPath: string, normName: string) => re.test(normPath) || re.test(normName);
        } catch {
            const lower = cleanToken.toLowerCase();
            return (normPath: string, normName: string) =>
                normPath.toLowerCase().includes(lower) || normName.toLowerCase().includes(lower);
        }
    }

    // 4. Plain substring fallback
    const lower = cleanToken.replace(/\\/g, '/').toLowerCase();
    return (normPath: string, normName: string) =>
        normPath.toLowerCase().includes(lower) || normName.toLowerCase().includes(lower);
}

/**
 * Compiles a grep/glob-style file search query into a reusable predicate.
 * Supports wildcards (*, **, ?, {a,b}, [abc]), regex (/pattern/ or ^$),
 * OR alternatives (| or ,), space-separated AND terms, and exclusions (! or - prefix).
 */
export function createFilePatternMatcher(query: string): (filePath: string, fileName?: string) => boolean {
    const trimmed = (query || '').trim();
    if (!trimmed) return () => true;

    // Preserve explicit single /regex/flags literal without splitting internal spaces
    if (/^\/.+\/[gimsuy]*$/.test(trimmed)) {
        const single = compileSingleFilePattern(trimmed);
        return (filePath: string, fileName?: string) => {
            const normPath = (filePath || '').replace(/\\/g, '/');
            const normName = fileName || normPath.split('/').pop() || normPath;
            return single(normPath, normName);
        };
    }

    const rawTokens = splitWhitespaceTopLevel(trimmed);
    const groups: { negated: boolean; alternatives: ((p: string, n: string) => boolean)[] }[] = [];
    let expectOr = false;

    for (const rawTok of rawTokens) {
        if (rawTok === '|' || rawTok === ',') {
            expectOr = true;
            continue;
        }

        const startsWithOr = rawTok.startsWith('|') || rawTok.startsWith(',');
        const endsWithOr = rawTok.endsWith('|') || rawTok.endsWith(',');
        if (startsWithOr) expectOr = true;

        const alts: string[] = [];
        for (const pipePart of splitTopLevel(rawTok, '|')) {
            for (const commaPart of splitTopLevel(pipePart, ',')) {
                const part = commaPart.trim();
                if (part) alts.push(part);
            }
        }
        if (alts.length === 0) {
            if (endsWithOr) expectOr = true;
            continue;
        }

        if (expectOr && groups.length > 0 && !groups[groups.length - 1].negated) {
            for (const a of alts) {
                groups[groups.length - 1].alternatives.push(compileSingleFilePattern(a));
            }
            expectOr = endsWithOr;
        } else {
            expectOr = endsWithOr;
            if (alts.length === 1) {
                const tok = alts[0];
                if ((tok.startsWith('!') || tok.startsWith('-')) && tok.length > 1) {
                    groups.push({
                        negated: true,
                        alternatives: [compileSingleFilePattern(tok.slice(1))]
                    });
                    continue;
                }
                if (tok === '!' || tok === '-') {
                    continue;
                }
            }
            groups.push({
                negated: false,
                alternatives: alts.map(compileSingleFilePattern)
            });
        }
    }

    if (groups.length === 0) return () => true;

    return (filePath: string, fileName?: string) => {
        const normPath = (filePath || '').replace(/\\/g, '/');
        const normName = fileName || normPath.split('/').pop() || normPath;

        for (const grp of groups) {
            const matched = grp.alternatives.some(fn => fn(normPath, normName));
            if (grp.negated ? matched : !matched) {
                return false;
            }
        }
        return true;
    };
}

export function matchesFilePattern(filePath: string, query: string, fileName?: string): boolean {
    return createFilePatternMatcher(query)(filePath, fileName);
}

export function isValidFilePath(filePath: string, options?: { allowExtensionless?: boolean }): boolean {
    if (!filePath || typeof filePath !== 'string') return false;
    let clean = filePath.trim().replace(/^['"`]|['"`]$/g, '');

    if (clean.includes(':') && !/^[a-zA-Z]:[\\/]/.test(clean)) {
        clean = clean.split(':')[0].trim();
    }
    if (/^[a-zA-Z]:[\\/]/.test(clean)) {
        clean = clean.substring(2);
    }

    clean = clean.replace(/\\/g, '/');
    if (clean.length < 2) return false;
    if (/\s/.test(clean)) return false;

    // Next.js App Router uses bracket segments (`[slug]`, `[...slug]`,
    // `[[...slug]]`) and route groups (`(marketing)`, `(auth)`). Validate them
    // per-segment so they pass through, while still forbidding dangerous
    // characters in regular path segments.
    for (const seg of clean.split('/')) {
        if (!seg) continue;
        if (seg.startsWith('[')) {
            if (!/^\[{1,2}(?:\.{0,3})[\w\-]+\]{1,2}$/.test(seg)) return false;
            continue;
        }
        if (seg.startsWith('(')) {
            if (!/^\([\w\-]+\)$/.test(seg)) return false;
            continue;
        }
        if (/[\[\](){}<>"'`;=*?|,\!@\$^\t\n\r]/.test(seg)) return false;
    }

    if (clean.endsWith('/') || clean.endsWith('.')) return false;

    if (/^(?:block\s*\d+|file\.ext|path\/to\/file.*|filename\.ext|code_block|snippet|undefined|null|none)$/i.test(clean)) {
        return false;
    }

    const base = clean.split('/').pop() || '';
    if (!base || base === '.' || base === '..') return false;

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

    const extMatch = base.match(/\.([a-zA-Z0-9_\-]+)$/);
    if (!extMatch) return false;

    const ext = extMatch[1].toLowerCase();
    if (ext.length > 10 || /^\d+$/.test(ext)) return false;

    const forbidden = new Set([
        'def', 'class', 'function', 'return', 'import', 'export', 'from', 'const',
        'let', 'var', 'if', 'else', 'while', 'for', 'true', 'false', 'null', 'undefined',
        'dict', 'list', 'str', 'int', 'float', 'bool', 'self', 'this'
    ]);
    const baseWithoutExt = base.substring(0, base.lastIndexOf('.')).toLowerCase();
    if (!clean.includes('/') && forbidden.has(baseWithoutExt) && (ext === 'path' || ext === 'get' || ext === 'set')) {
        return false;
    }

    return true;
}

export function sanitizeAiderMarkers(text: string): string {
    if (!text) return '';
    return text
        .split('\n')
        .filter(line => {
            const trimmed = line.trim();
            if (/^<{5,}\s*search\b/i.test(trimmed)) return false;
            if (/^={5,}(?:\s*.*)?$/.test(trimmed)) return false;
            if (/^>{5,}\s*replace\b/i.test(trimmed)) return false;
            if (/^(<{5,}|>{5,})$/.test(trimmed)) return false;
            return true;
        })
        .join('\n');
}

/**
 * Normalizes Aider Search/Replace block content in the webview.
 * Handles standard Aider, indented markers, and lone "=======" separators.
 */
export function normalizeAiderContent(rawBlock: string): string {
    if (!rawBlock || typeof rawBlock !== 'string') return '';

    let text = rawBlock.replace(/\r\n/g, '\n');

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

export interface AiderHunk {
    fullMatch: string;
    searchPart: string;
    replacePart: string;
    startIndex: number;
    endIndex: number;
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

export function applySearchReplace(content: string, searchBlock: string, replaceBlock: string): { success: boolean, result: string, error?: string, strategy?: string } {
    const isCrlf = content.includes('\r\n');
    const cleanUnicode = (str: string) => str.replace(/[\u00A0\u2000-\u200B\u202F\uFEFF]/g, ' ');

    const normalizedContent = cleanUnicode(content.replace(/\r\n/g, '\n'));
    let normalizedSearch = cleanUnicode(sanitizeAiderMarkers((searchBlock || "").replace(/\r\n/g, '\n')));
    let normalizedReplace = cleanUnicode(sanitizeAiderMarkers((replaceBlock || "").replace(/\r\n/g, '\n')));

    // Strip any residual marker lines from replaceBlock to prevent leaks
    normalizedReplace = normalizedReplace
        .split('\n')
        .filter(l => !/^<{5,}\s*search\b|^={5,}(?:\s*.*)?$|^>{5,}\s*replace\b/i.test(l.trim()))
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

    return { 
        success: false, 
        result: content, 
        error: "The SEARCH block was not found in the file. Ensure the code you are trying to match is identical to the file content, including indentation and blank lines." 
    };
}

export interface FileTagAttributes {
    path: string;
    action: 'write' | 'patch' | 'update_symbol' | 'delete_code';
    symbol?: string;
}

/**
 * Parses attributes from <file ...> tags resiliently.
 * Handles synonymous attribute names like file="...", filepath="...", target="...",
 * unquoted values, or missing actions.
 */
export function parseFileTagAttributes(attrStr: string, rawContent?: string): FileTagAttributes | null {
    if (!attrStr && !rawContent) return null;
    const cleanAttr = (attrStr || "").trim();

    // 1. Extract path with all common synonyms
    const pathRegex = /(?:^|\s+)(?:path|file_path|filepath|file|target|name|filename)\s*=\s*(?:["']([^"']+)["']|([^\s>]+))/i;
    const pathMatch = cleanAttr.match(pathRegex);
    let filePath = pathMatch ? (pathMatch[1] || pathMatch[2] || "").trim() : "";
    const hasExplicitPathAttr = !!filePath;

    // Fallback: Check if attribute string starts with unkeyed path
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

    // 3. Extract symbol
    const symbolRegex = /(?:^|\s+)(?:symbol|function|method|class)\s*=\s*(?:["']([^"']+)["']|([^\s>]+))/i;
    const symbolMatch = cleanAttr.match(symbolRegex);
    let symbol = symbolMatch ? (symbolMatch[1] || symbolMatch[2] || "").trim() : "";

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
    } else if (actionRaw === 'write' || actionRaw === 'create' || actionRaw === 'overwrite' || actionRaw === 'new') {
        action = 'write';
    } else if (actionRaw === 'update_symbol' || (symbol && actionRaw !== 'patch')) {
        action = 'update_symbol';
    } else if (actionRaw === 'patch' || (rawContent && rawContent.includes('<<<<<<< SEARCH'))) {
        action = 'patch';
    }

    return { path: filePath, action, symbol: symbol || undefined };
}

/**
 * Pure-string heuristic: does a shell command body look like PowerShell rather than POSIX shell?
 * Browser-safe (no Node built-ins) so it can be used inside the webview bundle.
 */
export function looksLikePowerShell(body: string): boolean {
    const b = (body || '').trim();
    if (!b) return false;
    // Unambiguous PowerShell cmdlets / aliases / syntax.
    const psPatterns = /\b(Get|Set|New|Remove|Move|Copy|Test|Invoke|Start|Stop|Select|Where|ForEach|Sort|Measure|Write|Out|Add|Clear|Import|Export|ConvertTo|ConvertFrom|Join|Split|Resolve|Push|Pop|Format)-[A-Z][A-Za-z]+\b|\$[A-Za-z_][A-Za-z0-9_]*\s*=|Select-String\b|\bWhere-Object\b|\bForEach-Object\b/i;
    if (psPatterns.test(b)) return true;
    // Explicit PowerShell interpreter invocation or .ps1 script.
    if (/\b(pwsh|powershell)(\.exe)?\b/i.test(b)) return true;
    if (/\.ps1\b/i.test(b)) return true;
    // PowerShell-style parameters (e.g. -Path, -NoProfile, -Filter, -Recurse).
    if (/(^|\s)-(?:NoProfile|NonInteractive|ExecutionPolicy|Path|Filter|Recurse|Include|Exclude|Depth|ErrorAction|Verbose|Force|Raw|Name|Value|ComputerName)\b/i.test(b)) return true;
    return false;
}

/**
 * Picks the `lang` for a normalized <execute_code> block: `powershell` on Windows
 * (or whenever the body looks like PowerShell), otherwise `bash`.
 */
export function detectDefaultShellLang(body: string): 'powershell' | 'bash' {
    const isWindows = typeof navigator !== 'undefined' && /win/i.test(navigator.platform || '');
    if (looksLikePowerShell(body)) return 'powershell';
    return isWindows ? 'powershell' : 'bash';
}