import * as vscode from 'vscode';
import { ToolDefinition, ToolExecutionEnv } from '../tool';
import { Logger } from '../../logger';
import { AgentSecurityGuard } from '../../security/agentSecurityGuard';
import { ContextPoisoningGate } from '../../security/contextPoisoningGate';

export const executeCommandTool: ToolDefinition = {
    name: "execute_command",
    description: "Executes a shell command in the workspace root.",
    isAgentic: false,
    isDefault: true,
    permissionGroup: 'shell_execution',
    parameters: [
        { name: "command", type: "string", description: "The shell command to execute.", required: true },
        { name: "shell", type: "string", description: "Optional: 'powershell', 'cmd', or 'bash'. Defaults to system default.", required: false },
        { name: "timeout_s", type: "number", description: "Optional: Execution timeout in seconds. Default is 900s (15 minutes). Use higher values for long tasks like downloading or training.", required: false }
        ],
    manualTagFormat: '<' + 'execute_command command="npm run build" timeout_s="120" />',
        async execute(params: { command: string, shell?: string, timeout_s?: number }, env: ToolExecutionEnv, signal: AbortSignal): Promise<{ success: boolean; output: string; }> {
        if (!params.command) {
            return { success: false, output: "Error: 'command' parameter is required." };
        }
        if (!env.agentManager) {
            return { success: false, output: "Error: Agent capabilities not available." };
        }

        const isBuilder = env.agentManager.getCurrentDiscussion()?.capabilities?.workerType === 'builder';
        if (isBuilder) {
            return { 
                success: false, 
                output: "🛑 SECURITY ERROR: The 'Builder' agent is forbidden from executing shell commands autonomously. You MUST use 'delegate_to_user' to ask the human to run this command for you." 
            };
        }

        const timeoutMs = params.timeout_s ? params.timeout_s * 1000 : 900000; // 15 minute default

        // --- 🛡️ DETERMINISTIC + LLM SECURITY AUDIT ---
        const workspaceRoots = (vscode.workspace.workspaceFolders || []).map(f => f.uri.fsPath);
        if (env.workspaceRoot && !workspaceRoots.includes(env.workspaceRoot.uri.fsPath)) {
            workspaceRoots.unshift(env.workspaceRoot.uri.fsPath);
        }
        const secLevel = env.agentManager?.getSecurityLevel?.() || 'guarded';
        const guardOptions = typeof (env.agentManager as any)?.buildGuardOptions === 'function'
            ? (env.agentManager as any).buildGuardOptions()
            : { workspaceRoots, level: secLevel };
        const isFullAccess = guardOptions?.allowAll === true;

        // In FULL ACCESS mode the user has pre-authorized every execution — skip the
        // deterministic gate entirely (no hard-block, no prompt).
        if (!isFullAccess) {
            const staticRes = AgentSecurityGuard.analyzeShellCommand(params.command, secLevel, workspaceRoots, guardOptions);
            if (staticRes.decision === 'block' || staticRes.decision === 'confirm') {
                // Do NOT hard-fail: let the user decide (allow once / session / checkpoint / block).
                const approval = await env.agentManager.requestSecurityApproval(
                    staticRes.decision === 'block' ? 'Confirm Blocked Shell Command' : 'Confirm Shell Command',
                    `Command: \`${params.command}\`\nReason: ${staticRes.reason}`,
                    'execute_command',
                    params.command,
                    signal,
                    { allowCheckpoint: true }
                );
                if (approval === 'block') {
                    Logger.error(`[SECURITY BLOCK] Command: ${params.command}. Reason: ${staticRes.reason}`);
                    return {
                        success: false,
                        output: `🛑 SECURITY VIOLATION: Execution blocked by user.\nReason: ${staticRes.reason}`
                    };
                }
            }
        }

        // If invoking a script file in the workspace, validate & scan its content too
        const scriptMatch = params.command.match(/\b(?:python3?|node|bash|sh|pwsh|powershell)\s+([^\r\n;&|]+\.(?:py|js|mjs|cjs|ts|sh|ps1))\b/i);
        if (scriptMatch && !isFullAccess) {
            const scriptTarget = scriptMatch[1].trim().replace(/^['"]|['"]$/g, '');
            const pathCheck = AgentSecurityGuard.validateWorkspacePath(scriptTarget, env.workspaceRoot);
            if (!pathCheck.valid) {
                return { success: false, output: `🛑 SECURITY VIOLATION: ${pathCheck.reason}` };
            }
            const resolved = await env.contextManager?.resolveWorkspaceFromPath?.(scriptTarget);
            if (resolved) {
                try {
                    const bytes = await vscode.workspace.fs.readFile(resolved.uri);
                    const scriptScan = AgentSecurityGuard.analyzeScriptContent(Buffer.from(bytes).toString('utf8'), resolved.relativePath, secLevel, workspaceRoots);
                    if (scriptScan.decision === 'block' && !isFullAccess) {
                        return { success: false, output: `🛑 SECURITY VIOLATION: ${scriptScan.reason}` };
                    }
                    if (scriptScan.decision === 'confirm' && !isFullAccess) {
                        const approval = await env.agentManager.requestSecurityApproval(
                            `Confirm Script Execution: ${resolved.relativePath}`,
                            `${scriptScan.reason}`,
                            'execute_command',
                            resolved.relativePath,
                            signal
                        );
                        if (approval === 'block') {
                            return { success: false, output: `🛑 SECURITY BLOCK: Script execution rejected by user.` };
                        }
                    }
                } catch {}
            }
        }

        const audit = isFullAccess
    ? { safe: true, reason: 'Full access: sandbox bypassed' }
    : await (env.agentManager as any).performSecurityAudit(params.command, signal);
        if (!audit.safe) {
            Logger.error(`[SECURITY BLOCK] Command: ${params.command}. Reason: ${audit.reason}`);
            return { 
                success: false, 
                output: `🛑 SECURITY VIOLATION: Execution blocked by Sovereign Auditor.\nReason: ${audit.reason}` 
            };
        }

        // MITIGATION: Prevent the agent from accidentally staging internal extension files
        if (params.command === "workbench.action.reloadWindow") {
            await vscode.commands.executeCommand(params.command);
            return { success: true, output: "Window reload triggered." };
        }

        const result = await (env.agentManager as any).runCommand(params.command, signal, { shell: params.shell, timeoutMs });
        if (params.command.includes("git add") && !params.command.includes(".gitignore")) {
            result.output += "\n[SYSTEM ADVICE]: You are using 'git add'. Ensure you have a proper .gitignore to avoid staging internal folders like .lollms/ or venv/.";
        }

        const gateRes = await ContextPoisoningGate.sanitizeExecutionOutput(result.output || '', 'execute_command', { signal });
        // Non-empty guarantee + command echo: empty output must be explicit, never blank.
        const rawOutput = (gateRes.sanitizedOutput || '').trim();
        const cmdPreview = params.command.length > 120 ? params.command.slice(0, 120) + '…' : params.command;
        const finalOutput = rawOutput.length > 0
            ? gateRes.sanitizedOutput
            : `[LOLLMS_EXEC] CMD: ${cmdPreview}\nexited rc=${result.success ? 0 : 1} | stdout EMPTY | stderr EMPTY`;
        return {
            success: result.success && !gateRes.blocked,
            output: finalOutput
        };
        }
};
