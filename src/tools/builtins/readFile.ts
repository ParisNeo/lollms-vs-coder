import * as vscode from 'vscode';
import * as path from 'path';
import { ToolDefinition, ToolExecutionEnv } from '../tool';
import { AgentSecurityGuard } from '../../security/agentSecurityGuard';

export const readFileTool: ToolDefinition = {
    name: "read_file",
    description: "Reads the content of a file from the workspace without permanently adding it to context. Use this for temporary inspection or peeking.",
    isAgentic: true,
    isDefault: true,
    permissionGroup: 'filesystem_read',
    parameters: [
        { name: "path", type: "string", description: "The relative path to the file to be read.", required: true },
        { name: "offset", type: "number", description: "Optional: 0-based line offset to start reading from. Use together with 'limit' to read a large file in parts (e.g. a spilled grep result).", required: false },
        { name: "limit", type: "number", description: "Optional: maximum number of lines to return starting at 'offset'. If omitted, the rest of the file is returned.", required: false }
    ],
    async execute(params: { path: string; offset?: number; limit?: number }, env: ToolExecutionEnv, signal: AbortSignal): Promise<{ success: boolean; output: string; }> {
        const rawPath = params.path || (params as any).file_path || (params as any).filePath || (params as any).file || "";
        if (!rawPath) {
            return { success: false, output: "Error: 'path' parameter is required." };
        }
        if (!env.workspaceRoot) {
            return { success: false, output: "Error: No active workspace folder." };
        }
        
        const authorizedExternal = await env.contextManager.resolveAuthorizedExternalFile(rawPath);
        const pathCheck = AgentSecurityGuard.validateWorkspacePath(rawPath, env.workspaceRoot);
        if (!pathCheck.valid && !authorizedExternal) {
            return { success: false, output: `🛑 SECURITY VIOLATION: ${pathCheck.reason}` };
        }

        let filePath = rawPath.trim();
        let fileUri: vscode.Uri;
        if (authorizedExternal) {
            fileUri = authorizedExternal.uri;
            filePath = authorizedExternal.path;
        } else {
            if (filePath.startsWith('/') || filePath.startsWith('\\')) filePath = filePath.substring(1);
            const res = await env.contextManager.resolveWorkspaceFromPath(filePath);
            fileUri = res ? res.uri : vscode.Uri.joinPath(env.workspaceRoot.uri, filePath);
        }
        let retries = 3;
        let lastError = "";

        while (retries > 0) {
            if (signal?.aborted) {
                return { success: false, output: "Read file operation cancelled." };
            }

            try {
                const fileContent = await vscode.workspace.fs.readFile(fileUri);
                const ext = path.extname(filePath).toLowerCase();

                let outputText = "";
                const docExtensions = new Set(['.pdf', '.docx', '.xlsx', '.xls', '.pptx', '.msg', '.odt', '.rtf', '.ipynb']);
                const binaryExtensions = new Set(['.exe', '.dll', '.so', '.dylib', '.bin', '.pkl', '.onnx', '.pt', '.pth', '.pyc']);

                if (binaryExtensions.has(ext)) {
                    return { success: false, output: `Error: File '${filePath}' is a binary artifact and cannot be read as text.` };
                }

                if (docExtensions.has(ext)) {
                    outputText = await env.contextManager.processFile(filePath, Buffer.from(fileContent).toString('base64'));
                } else {
                    outputText = Buffer.from(fileContent).toString('utf8');
                }

                // Optional line-range slicing so the agent can read a file in parts
                // (e.g. paging through a spilled .lollms/grep_result.md without bloating context).
                const offsetNum = Number(params.offset);
                const limitNum = Number(params.limit);
                const hasOffset = Number.isFinite(offsetNum);
                const hasLimit = Number.isFinite(limitNum);
                if (hasOffset || hasLimit) {
                    const allLines = outputText.split('\n');
                    const totalLines = allLines.length;
                    const start = hasOffset ? Math.max(0, Math.min(totalLines, Math.floor(offsetNum))) : 0;
                    const end = hasLimit ? Math.min(totalLines, start + Math.max(0, Math.floor(limitNum))) : totalLines;
                    const slice = allLines.slice(start, end).join('\n');
                    const more = end < totalLines ? `; pass offset=${end} to continue` : '';
                    const header = `[lines ${start + 1}-${end} of ${totalLines}${more}]\n`;
                    return { success: true, output: header + slice };
                }

                return { success: true, output: outputText };
            } catch (error: any) {
                lastError = error.message;
                retries--;
                if (retries > 0) {
                    await new Promise(resolve => setTimeout(resolve, 500));
                }
            }
        }
        return { success: false, output: `Error reading file ${filePath} after retries: ${lastError}` };
    }
};