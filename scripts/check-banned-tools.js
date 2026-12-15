
'use strict';
/**
 * Guard: fail if the removed legacy code-mutation tools are re-introduced.
 *
 * The LLM MUST patch exclusively through the file-tag surface
 * (<file action="write|patch|update_symbol|delete_code">).
 * The `edit_code` (Aider SEARCH/REPLACE tool) and `generate_code` builtins were
 * removed and must not come back. This guard makes the removal sticky:
 *   - no builtin file named editCode.ts / generateCode.ts
 *   - no `editCodeTool` / `generateCodeTool` registered in src/tools/builtins/index.ts
 *   - no module-level import of the removed tool modules anywhere under src/
 *
 * Exit code 1 (with a clear report) when a violation is found, so it can gate CI / prepublish.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const BUILTINS_DIR = path.join(ROOT, 'src', 'tools', 'builtins');
const BANNED_MODULE_FILES = ['editCode.ts', 'generateCode.ts'];
const BANNED_SYMBOLS = ['editCodeTool', 'generateCodeTool'];
const BANNED_IMPORT_TARGETS = ['editCode', 'generateCode'];

const violations = [];

// 1. Forbidden builtin files must not exist.
for (const file of BANNED_MODULE_FILES) {
    const full = path.join(BUILTINS_DIR, file);
    if (fs.existsSync(full)) {
        violations.push(`Forbidden builtin file present: src/tools/builtins/${file}`);
    }
}

// 2. Registry must not reference the removed tool symbols.
const indexFile = path.join(BUILTINS_DIR, 'index.ts');
if (fs.existsSync(indexFile)) {
    const src = fs.readFileSync(indexFile, 'utf8');
    for (const symbol of BANNED_SYMBOLS) {
        if (new RegExp(`\\b${symbol}\\b`).test(src)) {
            violations.push(`Registry src/tools/builtins/index.ts still references "${symbol}".`);
        }
    }
}

// 3. No module import of the removed tools anywhere under src/.
function walk(dir, out) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            walk(full, out);
        } else if (entry.isFile() && entry.name.endsWith('.ts')) {
            out.push(full);
        }
    }
    return out;
}

const importRe = new RegExp(
    `import\\s[^;]*from\\s+['"\`][^'"\`]*(?:${BANNED_IMPORT_TARGETS.join('|')})['"\`]`
);

const srcDir = path.join(ROOT, 'src');
if (fs.existsSync(srcDir)) {
    for (const file of walk(srcDir, [])) {
        const content = fs.readFileSync(file, 'utf8');
        if (importRe.test(content)) {
            violations.push(`Forbidden import of a removed code-mutation tool in: ${path.relative(ROOT, file)}`);
        }
    }
}

if (violations.length > 0) {
    console.error('[check-banned-tools] FAILED - legacy code-mutation tools must stay removed:');
    for (const v of violations) {
        console.error('  - ' + v);
    }
    console.error('\nPatch exclusively via file tags (write|patch|update_symbol|delete_code).');
    process.exit(1);
}

console.log('[check-banned-tools] OK - no edit_code/generate_code tools, symbols, or imports found.');
process.exit(0);
