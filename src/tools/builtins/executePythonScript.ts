import * as vscode from 'vscode';
import { ToolDefinition, ToolExecutionEnv } from '../tool';
import { AgentSecurityGuard } from '../../security/agentSecurityGuard';
import { ContextPoisoningGate } from '../../security/contextPoisoningGate';
import { normalizeScriptType, logScriptExecution } from './scriptType';
import * as path from 'path';
import * as os from 'os';
import * as fs from 'fs';

/**
 * Split a raw CLI arg string into tokens while respecting single and double
 * quotes, then re-emit each token safe for injection into a PowerShell or
 * POSIX shell command. Tokens that only contain "safe" characters are left
 * unquoted (so things like `--flag` stay readable); everything else is
 * single-quoted so shell metacharacters can never escape into a new command.
 */
function tokenizeArgs(argsStr: string): string[] {
    const tokens: string[] = [];
    let cur = '';
    let quote: string | null = null;
    for (let i = 0; i < argsStr.length; i++) {
        const ch = argsStr[i];
        if (quote) {
            if (ch === quote) { quote = null; } else { cur += ch; }
        } else if (ch === '"' || ch === "'") {
            quote = ch;
        } else if (/\s/.test(ch)) {
            if (cur) { tokens.push(cur); cur = ''; }
        } else {
            cur += ch;
        }
    }
    if (cur) tokens.push(cur);
    return tokens;
}

const SAFE_ARG_TOKEN = /^[A-Za-z0-9_./:=@%+,\-]+$/;
const SAFE_POSIX_ARG_TOKEN = /^[A-Za-z0-9_./:=@%+,\-]+$/;

function quoteArgsForShell(argsStr: string, isWin: boolean): string {
    if (!argsStr || !argsStr.trim()) return '';
    const tokens = tokenizeArgs(argsStr);
    if (isWin) {
        // PowerShell: wrap in single quotes, escaping internal ' as ''.
        return tokens.map(t => SAFE_ARG_TOKEN.test(t) ? t : `'${t.replace(/'/g, "''")}'`).join(' ');
    }
    // POSIX: wrap in single quotes, escaping internal ' as '\'' .
    return tokens.map(t => SAFE_POSIX_ARG_TOKEN.test(t) ? t : `'${t.replace(/'/g, `'\\''`)}'`).join(' ');
}

export const executePythonScriptTool: ToolDefinition = {
    name: "execute_python_script",
    description: "Executes a Python script using a specified virtual environment. This is the preferred way to run python files instead of execute_command.",
    isAgentic: true,
    isDefault: true,
    permissionGroup: 'shell_execution',
    parameters:[
        { name: "env_name", type: "string", description: "The name of the virtual environment folder (e.g., 'venv').", required: true },
        { name: "script_path", type: "string", description: "The relative path to the Python script to execute.", required: true },
        { name: "args", type: "string", description: "Optional: Command line arguments to pass to the script.", required: false },
        { name: "timeout_s", type: "number", description: "Optional: Execution timeout in seconds. Default is 900s (15 minutes). For model training or heavy data processing, set this to 3600 or higher.", required: false },
        { name: "script_type", type: "string", description: "Optional: The intent of this script execution: 'scouting' (probing/exploring), 'patching' (applying changes), 'verification' (tests/build checks), or 'debug' (diagnostics). Improves log classification; does not change behavior.", required: false }
        ],
        async execute(params: { env_name?: string, script_path: string, args?: string, timeout_s?: number, is_gui?: boolean, script_type?: string }, env: ToolExecutionEnv, signal: AbortSignal): Promise<{ success: boolean; output: string; }> {
            if (!params.script_path) {
                return { success: false, output: "Error: 'script_path' is required." };
            }

            const scriptType = normalizeScriptType(params.script_type);

            const workspaceRoots = (vscode.workspace.workspaceFolders || []).map(f => f.uri.fsPath);
            if (env.workspaceRoot && !workspaceRoots.includes(env.workspaceRoot.uri.fsPath)) {
                workspaceRoots.unshift(env.workspaceRoot.uri.fsPath);
            }
            const secLevel = env.agentManager?.getSecurityLevel?.() || 'guarded';
            const guardOptions = typeof (env.agentManager as any)?.buildGuardOptions === 'function'
                ? (env.agentManager as any).buildGuardOptions()
                : { workspaceRoots, level: secLevel };
            // FULL ACCESS: the user has pre-authorized every execution for this
            // discussion. Bypass the whole sandbox — no path/args/script blocks,
            // no confirmation prompts, no LLM audit.
            const isFullAccess = guardOptions?.allowAll === true;

            const pathCheck = AgentSecurityGuard.validateWorkspacePath(params.script_path, env.workspaceRoot);
            if (!pathCheck.valid && !isFullAccess) {
                return { success: false, output: `🛑 SECURITY VIOLATION: ${pathCheck.reason}` };
            }

            if (params.env_name && !isFullAccess) {
                const envCheck = AgentSecurityGuard.validateWorkspacePath(params.env_name, env.workspaceRoot);
                if (!envCheck.valid) {
                    return { success: false, output: `🛑 SECURITY VIOLATION: ${envCheck.reason}` };
                }
            }
            if (params.args && !isFullAccess) {
                const argsCheck = AgentSecurityGuard.analyzeShellCommand(params.args, secLevel, workspaceRoots, guardOptions);
                if (argsCheck.decision === 'block') {
                    return { success: false, output: `🛑 SECURITY VIOLATION in args: ${argsCheck.reason}` };
                }
            }

            if (env.workspaceRoot && env.agentManager && !isFullAccess) {
                const resolved = await env.contextManager?.resolveWorkspaceFromPath?.(params.script_path);
                const scriptUri = resolved?.uri || (path.isAbsolute(params.script_path) ? vscode.Uri.file(params.script_path) : vscode.Uri.joinPath(env.workspaceRoot.uri, params.script_path));
                let scriptContent = '';
                try {
                    const bytes = await vscode.workspace.fs.readFile(scriptUri);
                    scriptContent = Buffer.from(bytes).toString('utf8');
                } catch (readErr: any) {
                    return { success: false, output: `🛑 Error: Cannot read script '${params.script_path}' inside workspace: ${readErr?.message || readErr}` };
                }

                const analysis = AgentSecurityGuard.analyzeScriptContent(scriptContent, params.script_path, secLevel, workspaceRoots, guardOptions);
                if (analysis.decision === 'block') {
                    return { success: false, output: `🛑 SECURITY VIOLATION: ${analysis.reason}` };
                }
                if (analysis.decision === 'confirm') {
                    const detail = analysis.matchedLines.length > 0
                        ? `${analysis.reason}\n\nFlagged lines:\n${analysis.matchedLines.slice(0, 8).join('\n')}`
                        : analysis.reason;
                    const decision = await env.agentManager.requestSecurityApproval(
                        `Authorize Python Script Execution: ${params.script_path}`,
                        detail,
                        'execute_python_script',
                        params.script_path,
                        signal
                    );
                    if (decision === 'block') {
                        return { success: false, output: `🛑 Execution of '${params.script_path}' was denied by the user.` };
                    }
                }
            }

            let actualEnvName = params.env_name || "";
            const rootPath = env.workspaceRoot?.uri.fsPath || "";

            // --- SMART VENV DETECTION ---
            if (!actualEnvName && rootPath) {
                const possibleEnvs = ['.venv', 'venv', 'env', 'virtualenv'];
                const fs = require('fs/promises');
                for (const e of possibleEnvs) {
                    try {
                        await fs.access(path.join(rootPath, e));
                        actualEnvName = e;
                        break;
                    } catch {}
                }
            }

            // If still no venv found, fallback to system python
            const pythonScriptExec = actualEnvName 
                ? (os.platform() === 'win32' ? path.join(actualEnvName, 'Scripts', 'python.exe') : path.join(actualEnvName, 'bin', 'python'))
                : 'python';

            // --- HEADLESS / GUI SAFETY ---
            let commandPrefix = "";
            if (params.is_gui) {
                if (process.platform === 'linux') commandPrefix = "xvfb-run ";
                // On Windows/Mac, we assume the environment has a display unless specified
            } else {
                // Force dummy driver for Pygame/SDL to prevent timeouts in headless environments
                commandPrefix = os.platform() === 'win32' ? "$env:SDL_VIDEODRIVER='dummy'; " : "export SDL_VIDEODRIVER=dummy; ";
            }
            
        // Quote each user-supplied argument safely so spaces, quotes and
        // metacharacters (e.g. `;`, `$`, backticks) never break the wrapper
        // command line or leak shell operators.
        const argsStr = params.args ? ` ${quoteArgsForShell(params.args, os.platform() === 'win32')}` : '';
        const timeoutMs = params.timeout_s ? params.timeout_s * 1000 : 900000; // 15 minute default

        const scriptAbsPath = path.isAbsolute(params.script_path)
            ? params.script_path
            : path.resolve(rootPath, params.script_path);

        // Pre-flight existence check: fail loudly instead of letting the wrapper
        // run a missing script and return an empty/opaque result.
        if (!fs.existsSync(scriptAbsPath)) {
            return {
                success: false,
                output: `[LOLLMS_EXEC] execute_python_script: script not found at "${params.script_path}" (resolved: ${scriptAbsPath}).\n` +
                        `This tool runs an EXISTING .py file; it does not accept an inline script body. ` +
                        `Write the file first (e.g. via <file action="write">) and pass its path as script_path.`
            };
        }
        // On Windows the wrapper runs the script through PowerShell, where a leading
        // quoted token is treated as a STRING, not a command. The `&` call operator is
        // required to actually invoke the quoted interpreter path (e.g. a venv python.exe).
        const callOperator = os.platform() === 'win32' ? '& ' : '';
        logScriptExecution('execute_python_script', scriptType, params.script_path);
        const runRes = await env.agentManager!.runCommand(`${callOperator}"${pythonScriptExec}" "${scriptAbsPath}"${argsStr}`, signal, { timeoutMs });
        const gateRes = await ContextPoisoningGate.sanitizeExecutionOutput(runRes.output || '', `execute_python_script://${params.script_path}`, { signal });
        // Non-empty guarantee: empty output is indistinguishable from dropped output.
        const rawOutput = (gateRes.sanitizedOutput || '').trim();
        const finalOutput = rawOutput.length > 0
            ? gateRes.sanitizedOutput
            : `[LOLLMS_EXEC] execute_python_script "${params.script_path}" completed (success=${runRes.success}) with EMPTY stdout/stderr.`;
        return {
            success: runRes.success && !gateRes.blocked,
            output: finalOutput
        };
    }
};
