
import * as path from 'path';
import { ToolDefinition, ToolExecutionEnv } from '../tool';
import { resolveAuthorizedScoutPath, buildScoutTree } from '../../utils/authorizedScoutRoots';

export const listFilesTool: ToolDefinition = {
    name: "list_files",
    description: "Lists files and directories recursively from a specified path within the workspace, or from an authorized external scout folder (read-only library source).",
    isAgentic: false,
    isDefault: true,
    parameters: [
        { name: "path", type: "string", description: "The relative path to list files from. Defaults to the workspace root '.'.", required: false }
    ],
    async execute(params: { path?: string }, env: ToolExecutionEnv, signal: AbortSignal): Promise<{ success: boolean; output: string; }> {
        const listPath = (params.path || '.').trim();

        // Authorized external scout folders (read-only libraries) are listed directly from disk.
        const scoutRes = resolveAuthorizedScoutPath(listPath);
        if (scoutRes) {
            const tree = buildScoutTree(scoutRes.absolutePath);
            return {
                success: true,
                output: `### 📚 External Scout Folder (read-only): ${scoutRes.absolutePath}\n\`\`\`text\n${listPath}/:\n${tree}\n\`\`\``
            };
        }

        if (!env.workspaceRoot) {
            return { success: false, output: "Error: No active workspace folder." };
        }
        const targetPath = path.join(env.workspaceRoot.uri.fsPath, listPath);

        try {
            const resolvedPath = path.resolve(targetPath);
            const resolvedWorkspaceRoot = path.resolve(env.workspaceRoot.uri.fsPath);
            if (!resolvedPath.startsWith(resolvedWorkspaceRoot)) {
                return { success: false, output: "Error: Access to paths outside the workspace is not allowed." };
            }

            if (!env.agentManager) {
                return { success: false, output: "Error: Agent manager unavailable for directory listing." };
            }
            const fileTree = await env.agentManager.generateFileTree(targetPath);
            const output = `### 📁 Project Structure: ${listPath}\n\n` +
                          `**Notice**: Large dependency folders (venv, node_modules, etc.) are truncated in this list for safety.\n` +
                          `**Rule**: If you need to check installed libraries, DO NOT list the venv folder. Use 'get_environment_details' or 'execute_command' with 'pip list' or 'npm list'.\n\n` +
                          `\`\`\`text\n${fileTree}\n\`\`\``;

            return { success: true, output };
        } catch (error: any) {
            return { success: false, output: `Error listing files: ${error.message}` };
        }
    }
};
