import * as vscode from 'vscode';
import { ToolDefinition, ToolExecutionEnv } from '../tool';

export const getTreeTool: ToolDefinition = {
    name: 'get_tree',
    description: 'Returns the clean project directory tree without loading file contents. Optionally pass a subdirectory path to inspect a specific folder in full detail.',
    isAgentic: true,
    isDefault: true,
    permissionGroup: 'filesystem_read',
    parameters: [
        {
            name: 'path',
            type: 'string',
            description: 'Optional relative directory path to scope and expand the tree (e.g. "src/commands"). Leave empty for the full workspace tree.',
            required: false
        }
    ],
    async execute(params: { path?: string; dir?: string; folder?: string }, env: ToolExecutionEnv, signal: AbortSignal): Promise<{ success: boolean; output: string }> {
        if (signal?.aborted) {
            return { success: false, output: 'Operation cancelled.' };
        }
        const targetPath = (params?.path || params?.dir || params?.folder || '').trim();
        const res = await env.contextManager.getCleanProjectTree({
            path: targetPath || undefined,
            signal
        });
        if (!res.success) {
            return { success: false, output: res.error || `Failed to get tree for "${targetPath}".` };
        }
        const header = targetPath
            ? `### 🌳 PROJECT TREE: \`${targetPath}\``
            : `### 🌳 PROJECT TREE`;
        return {
            success: true,
            output: `${header}\n${res.tree}`
        };
    }
};