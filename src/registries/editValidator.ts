
/**
 * Pre-write edit validation (Tier 1 harness hardening).
 *
 * Guards every source-file write against the two failure classes that cost the
 * most auto-mode rounds:
 *   1. Syntax errors (a bad patch silently breaks the build until esbuild fails).
 *   2. Brace/paren/bracket imbalance (removing one stray `}` cascades into a
 *      parse error hundreds of lines later).
 *
 * Both checks are fast (~50ms) and parse-only. They run BEFORE the write,
 * returning a rejection with an actionable message so the model can correct
 * itself in the same turn instead of hunting for the real error location.
 */

import * as ts from 'typescript';

export interface EditValidationResult {
    ok: boolean;
    /** Human-readable, model-facing rejection reason when ok === false. */
    error?: string;
    /** First syntax diagnostic (file line/col + message) when a parse error exists. */
    diagnostic?: { line: number; col: number; message: string; excerpt: string };
    /** Net delimiter balance delta (new - old); non-zero means an edit changed structure. */
    balanceDelta?: { curly: number; paren: number; bracket: number };
}

const TS_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);

function isScriptFile(filePath: string): boolean {
    const lower = (filePath || '').toLowerCase();
    for (const ext of TS_EXTENSIONS) {
        if (lower.endsWith(ext)) return true;
    }
    return false;
}

/**
 * Counts delimiter balance while ignoring the contents of strings, template
 * literals, comments and regex-ish text — via the TypeScript scanner, so it is
 * immune to the false positives a naive regex counter hits.
 */
function computeBalance(text: string): { curly: number; paren: number; bracket: number } {
    let curly = 0, paren = 0, bracket = 0;
    const scanner = ts.createScanner(ts.ScriptTarget.Latest, /*skipTrivia*/ false, ts.LanguageVariant.Standard, text);
    let token = scanner.scan();
    while (token !== ts.SyntaxKind.EndOfFileToken) {
        switch (token) {
            case ts.SyntaxKind.OpenBraceToken: curly++; break;
            case ts.SyntaxKind.CloseBraceToken: curly--; break;
            case ts.SyntaxKind.OpenParenToken: paren++; break;
            case ts.SyntaxKind.CloseParenToken: paren--; break;
            case ts.SyntaxKind.OpenBracketToken: bracket++; break;
            case ts.SyntaxKind.CloseBracketToken: bracket--; break;
            default: break;
        }
        token = scanner.scan();
    }
    return { curly, paren, bracket };
}

/**
 * Parses `content` and returns the first syntactic diagnostic, if any.
 * Uses the same parser esbuild effectively expects (TS grammar for .ts).
 */
function firstSyntaxDiagnostic(filePath: string, content: string): EditValidationResult['diagnostic'] | undefined {
    const sf = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, /*setParentNodes*/ false, ts.ScriptKind.TS);
    const diags = (sf as any).parseDiagnostics as ts.Diagnostic[] | undefined;
    const syntaxErrors = (diags || []).filter(d => d.category === ts.DiagnosticCategory.Error);
    if (syntaxErrors.length === 0) return undefined;

    const d = syntaxErrors[0];
    const pos = d.start ?? 0;
    const lc = sf.getLineAndCharacterOfPosition(pos);
    const message = ts.flattenDiagnosticMessageText(d.messageText, ' ');
    const lines = content.split('\n');
    const lineText = lines[lc.line] || '';
    const excerpt = lineText.length > 160 ? lineText.slice(0, 160) + '…' : lineText;
    return { line: lc.line + 1, col: lc.character + 1, message, excerpt };
}

function formatDiagnostic(filePath: string, d: NonNullable<EditValidationResult['diagnostic']>): string {
    return [
        `[EDIT VALIDATOR] Syntax error in ${filePath}:${d.line}:${d.col} — ${d.message}`,
        `  ${d.line} | ${d.excerpt}`,
        `The file was NOT written. Fix the syntax error before re-applying.`
    ].join('\n');
}

/**
 * Validates a proposed write to `filePath`.
 *
 * @param filePath      Workspace-relative path (used for extension + error text).
 * @param originalContent Content currently on disk (may be '' for a new file).
 * @param proposedContent The content about to be written.
 */
export function validateProposedEdit(filePath: string, originalContent: string, proposedContent: string): EditValidationResult {
    if (!isScriptFile(filePath)) {
        return { ok: true };
    }

    // 1. Parse check — catch syntax errors at the moment of edit.
    const diag = firstSyntaxDiagnostic(filePath, proposedContent);
    if (diag) {
        return { ok: false, error: formatDiagnostic(filePath, diag), diagnostic: diag };
    }

    // 2. Delimiter balance delta — catch a stray/removed brace even when the
    //    parser (for a still-valid prefix) hasn't reported an error yet.
    if (originalContent && originalContent.trim().length > 0) {
        const before = computeBalance(originalContent);
        const after = computeBalance(proposedContent);
        const curly = after.curly - before.curly;
        const paren = after.paren - before.paren;
        const bracket = after.bracket - before.bracket;

        // Only flag a CHANGE in structural balance that is not a matched edit.
        // (A balanced add/remove yields delta 0.)
        if (curly !== 0 || paren !== 0 || bracket !== 0) {
            return {
                ok: false,
                balanceDelta: { curly, paren, bracket },
                error: [
                    `[EDIT VALIDATOR] Unbalanced delimiter edit rejected for ${filePath}.`,
                    `  Net change: curly ${curly >= 0 ? '+' : ''}${curly}, paren ${paren >= 0 ? '+' : ''}${paren}, bracket ${bracket >= 0 ? '+' : ''}${bracket}`,
                    `This edit added or removed a brace/paren/bracket without its counterpart — the likely cause of a cascading syntax error.`,
                    `The file was NOT written. Re-apply with matched delimiters (include enclosing context).`
                ].join('\n')
            };
        }
    }

    return { ok: true };
}

/**
 * Lightweight log-side helper: classifies a validation failure so callers can
 * surface a short tag in the tool result.
 */
export function describeValidationFailure(res: EditValidationResult): string {
    if (res.diagnostic) {
        return `syntax error at ${res.diagnostic.line}:${res.diagnostic.col}`;
    }
    if (res.balanceDelta) {
        return `unbalanced delimiters ({}${res.balanceDelta.curly} ()${res.balanceDelta.paren} []${res.balanceDelta.bracket})`;
    }
    return res.error || 'validation failed';
}
