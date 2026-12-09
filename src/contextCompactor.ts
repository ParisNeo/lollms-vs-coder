
import * as vscode from 'vscode';
import { LollmsAPI, ChatMessage } from './lollmsAPI';
import { DiscussionManager, Discussion } from './discussionManager';
import { stripThinkingTags, applySearchReplace, normalizeAiderContent, parseAiderHunks } from './utils';
import { Logger } from './logger';

/**
 * Load-bearing context-compaction & structure-guide persistence utilities.
 * Extracted from the former ContextLibrarian module so that Librarian scouting
 * can be removed while history compression and .lollms/KNOWLEDGE.md management survive.
 */
export class ContextCompactor {

    public static async getStructureGuide(): Promise<string> {
        const folders = vscode.workspace.workspaceFolders || [];
        if (folders.length === 0) return "";
        try {
            const rootKnowledge = vscode.Uri.joinPath(folders[0].uri, '.lollms', 'KNOWLEDGE.md');
            const bytes = await vscode.workspace.fs.readFile(rootKnowledge);
            const text = Buffer.from(bytes).toString('utf8');
            const cleaned = this.cleanStructureContent(text);
            if (cleaned.trim()) return cleaned;
        } catch {}

        try {
            const structUri = vscode.Uri.joinPath(folders[0].uri, '.lollms', 'structure.md');
            const bytes = await vscode.workspace.fs.readFile(structUri);
            return this.cleanStructureContent(Buffer.from(bytes).toString('utf8'));
        } catch {
            return "";
        }
    }

    public static cleanStructureContent(content: string): string {
        if (!content) return "";
        const lines = content.split('\n');
        const cleanedLines: string[] = [];
        let skippingMuteSection = false;

        for (const line of lines) {
            const lower = line.toLowerCase().trim();
            if (lower.match(/^#+\s*(?:muted\s+files|active\s+files|files\s+kept|files\s+to\s+edit|priority\s+edit\s+files|evicted\s+files|token\s+budget|governor\s+selection|librarian\s+selection|session\s+events|.*verified\s+findings|.*previous\s+task|.*task\s+archive)/i)) {
                skippingMuteSection = true;
                continue;
            }
            if (skippingMuteSection && lower.startsWith('#')) {
                skippingMuteSection = false;
            }
            if (skippingMuteSection) continue;

            if (lower.match(/^(?:-\s*)?(?:i(?:'ll| will)\s+keep\s+.*(?:muted|active)|priority\s+edit\s+files|files?\s+kept\s+active|muted\s+files?|total\s+budget:|budget\s+remaining:|\*\*task\*\*:)/i)) {
                continue;
            }
            if (lower.includes('kept with structure') || lower.includes('muted with structure') || lower.includes('keep active or reference')) {
                continue;
            }

            cleanedLines.push(line);
        }
        return cleanedLines.join('\n').trim();
    }

    public static async saveStructureGuide(content: string): Promise<boolean> {
        const folders = vscode.workspace.workspaceFolders || [];
        if (folders.length === 0 || !content.trim()) return false;
        try {
            const cleaned = this.cleanStructureContent(content);
            if (!cleaned.trim()) return false;
            const lollmsDir = vscode.Uri.joinPath(folders[0].uri, '.lollms');
            await vscode.workspace.fs.createDirectory(lollmsDir);

            const knowledgeUri = vscode.Uri.joinPath(lollmsDir, 'KNOWLEDGE.md');
            await vscode.workspace.fs.writeFile(knowledgeUri, Buffer.from(cleaned, 'utf8'));

            const structUri = vscode.Uri.joinPath(lollmsDir, 'structure.md');
            await vscode.workspace.fs.writeFile(structUri, Buffer.from(cleaned, 'utf8'));
            return true;
        } catch (err: any) {
            Logger.warn("Failed to write .lollms/KNOWLEDGE.md", err);
            return false;
        }
    }

    /**
     * Surgically patches or updates .lollms/structure.md so obsolete findings are replaced.
     */
    public static async updateStructureGuide(
        content: string,
        action: 'write' | 'patch' = 'write'
    ): Promise<{ success: boolean; content: string; error?: string }> {
        const folders = vscode.workspace.workspaceFolders || [];
        if (folders.length === 0 || !content.trim()) {
            return { success: false, content: '', error: 'No workspace folder open or empty content.' };
        }

        const currentStructure = await this.getStructureGuide();
        let updatedText = "";

        const isPatch = action === 'patch' || content.includes('<<<<<<< SEARCH');

        if (isPatch && currentStructure.trim().length > 0) {
            const normalizedAider = normalizeAiderContent(content);
            const hunks = parseAiderHunks(normalizedAider);

            if (hunks.length > 0) {
                updatedText = currentStructure;
                let anyHunkApplied = false;
                for (const hunk of hunks) {
                    const res = applySearchReplace(updatedText, hunk.searchPart, hunk.replacePart);
                    if (res.success) {
                        updatedText = res.result;
                        anyHunkApplied = true;
                    }
                }
                if (!anyHunkApplied) {
                    const additions = hunks.map((h: any) => h.replacePart || '').filter(Boolean).join('\n\n');
                    updatedText = `${currentStructure.trim()}\n\n${additions}`.trim();
                }
            } else {
                updatedText = currentStructure ? `${currentStructure.trim()}\n\n${content.trim()}` : content.trim();
            }
        } else {
            updatedText = content.trim();
        }

        const saved = await this.saveStructureGuide(updatedText);
        return { success: saved, content: updatedText };
    }

    /**
     * Compresses earlier chat turns into a high-density recap to reserve context for code files.
     */
    public static async compressHistory(
        history: ChatMessage[],
        lollmsAPI: LollmsAPI,
        targetModel: string,
        signal: AbortSignal,
        currentDiscussion: Discussion,
        discussionManager: DiscussionManager
    ): Promise<{ newHistory: ChatMessage[]; liberatedTokens: number; newHistoryTokens: number; croppedCount: number } | null> {
        const meaningful = history.filter(m => !m.skipInPrompt && m.role !== 'system');
        if (meaningful.length <= 1) return null;

        let splitIdx = meaningful.length - (meaningful.length > 4 ? 2 : 1);
        const lastUserRevIdx = [...meaningful].reverse().findIndex(m => m.role === 'user');
        if (lastUserRevIdx !== -1) {
            const lastUserIdx = meaningful.length - 1 - lastUserRevIdx;
            if (lastUserIdx < splitIdx) {
                splitIdx = lastUserIdx;
            }
        }
        const olderHistory = meaningful.slice(0, splitIdx);
        const recentHistory = meaningful.slice(splitIdx);

        if (olderHistory.length === 0) return null;

        const getCleanHistoryText = (msgs: ChatMessage[]) => msgs
            .filter(m => !m.skipInPrompt)
            .map(m => {
                const c = m.content;
                if (typeof c === 'string') return stripThinkingTags(c);
                if (Array.isArray(c)) return c.filter((p: any) => p && p.type === 'text').map((p: any) => stripThinkingTags(p.text)).join('\n');
                return '';
            }).filter(t => t.trim().length > 0).join('\n');

        const olderTokens = Math.ceil(getCleanHistoryText(olderHistory).length / 3.5);

        const transcript = olderHistory.map(m => {
            const role = m.role.toUpperCase();
            const c = m.content;
            let txt = typeof c === 'string' ? stripThinkingTags(c) : (Array.isArray(c) ? c.filter((p: any) => p && p.type === 'text').map((p: any) => stripThinkingTags(p.text)).join('\n') : JSON.stringify(c));
            if (txt.length > 1500) {
                txt = txt.substring(0, 750) + '\n... [truncated] ...\n' + txt.substring(txt.length - 750);
            }
            return `[${role}]: ${txt}`;
        }).join('\n\n');

        const summaryPrompt = this.getHistoryCompressionPrompt(transcript);

        let summaryText = "";
        try {
            const summaryRes = await lollmsAPI.sendChat([
                { role: 'system', content: "You are a concise technical summarizer. Output only the structured summary." },
                { role: 'user', content: summaryPrompt }
            ], null, signal, targetModel, { thinking: false, reasoningEffort: 'none' });

            summaryText = stripThinkingTags(summaryRes).trim();
        } catch (err: any) {
            Logger.warn(`[ContextCompactor] LLM history summarization failed: ${err.message}`);
        }

        if (!summaryText) {
            const userObjectives = olderHistory
                .filter(m => m.role === 'user')
                .map(m => typeof m.content === 'string' ? m.content.trim().slice(0, 100) : '')
                .filter(Boolean)
                .map(t => `- ${t}`)
                .join('\n');
            summaryText = `**Accomplished:** Progressed development in earlier turns.\n\n**Pending Objectives:**\n${userObjectives || '- Continue fulfilling active requests.'}`;
        }

        const now = Date.now();
        const summaryUserMsg: ChatMessage = {
            id: 'user_history_recap_' + now,
            role: 'user',
            content: `### 🗂️ PREVIOUS CONVERSATION RECAP & OBJECTIVES\n*Earlier conversation turns were compressed to free context tokens for files.*\n\n${summaryText}`,
            timestamp: now
        };

        const summaryAssistantMsg: ChatMessage = {
            id: 'assistant_history_ack_' + (now + 1),
            role: 'assistant',
            content: "Understood! I have reviewed and internalized the summary of our earlier work, architectural decisions, and pending objectives. All context is aligned and I am ready to continue.",
            model: targetModel,
            personalityName: 'Lollms',
            timestamp: now + 1
        };

        const newHistory = [summaryUserMsg, summaryAssistantMsg, ...recentHistory];
        currentDiscussion.llmHistory = newHistory;

        const newHistoryTokens = Math.ceil(getCleanHistoryText(newHistory).length / 3.5);
        const liberatedTokens = Math.max(0, olderTokens - Math.ceil((summaryUserMsg.content.length + summaryAssistantMsg.content.length) / 3.5));

        if (!currentDiscussion.id.startsWith('temp-')) {
            await discussionManager.saveDiscussion(currentDiscussion);
        }

        return {
            newHistory,
            liberatedTokens,
            newHistoryTokens,
            croppedCount: olderHistory.length
        };
    }

    public static getHistoryCompressionPrompt(transcript: string): string {
        return `You are a concise technical summarizer.
The conversation history has grown large and must be compressed to reserve context budget for code files.
Analyze the following earlier discussion transcript and synthesize a concise, high-density technical recap:
1. **Accomplished**: Key architectural decisions made, files created or modified, and problems resolved.
2. **Current State & Next Steps**: Outstanding tasks, pending requirements, and constraints.

STRICT INSTRUCTIONS:
- Keep the summary under 200 words.
- Format with clear, high-density bullet points.
- Output ONLY the summary text. Do NOT add conversational preamble.

TRANSCRIPT:
${transcript}`;
    }
}
