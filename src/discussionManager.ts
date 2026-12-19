import * as vscode from 'vscode';
import * as path from 'path';
import { LollmsAPI, ChatMessage } from './lollmsAPI';
import { getProcessedSystemPrompt, stripThinkingTags, DiscussionCapabilities, HerdParticipant } from './utils';
import { ProcessManager } from './processManager';
import { Plan } from './tools/tool';
import { Logger } from './logger';

export interface Discussion {
    id: string;
    title: string;
    messages: ChatMessage[];
    llmHistory?: ChatMessage[];
    timestamp: number;
    groupId: string | null;
    plan?: Plan | null; 
    model?: string;
    capabilities?: DiscussionCapabilities; 
    personalityId?: string;
    gitState?: { originalBranch: string, tempBranch: string, startCommitHash?: string };
    importedSkills?: string[];
    selectedFolders?: string[]; // URIs of selected workspace folders
    activeDiagrams?: string[]; // e.g., ['class_diagram', 'call_graph']
    importedTools?: string[]; // List of tool names explicitly added to context
    mutedFiles?: string[]; // List of file paths deactivated specifically for this discussion
    mutedTools?: string[]; // List of tool names deactivated specifically for this discussion
    mutedSkills?: string[]; // List of skill IDs deactivated specifically for this discussion
    mutedDiagrams?: string[]; // List of diagram types deactivated specifically for this discussion
    appliedState?: Record<string, Record<number, number[]>>;
    discussion_data_zone?: string;
    tokenUsage?: {
        totalInputTokens: number;
        totalOutputTokens: number;
        totalTokens: number;
        totalDurationMs: number;
        taskCount: number;
    };
    lastTokenMetrics?: {
        total: number;
        contextSize: number;
        activeTools?: { name: string, description: string }[];
        activeSkills?: any[];
        segments: {
            system: number;
            tree: number;
            skills: number;
            memory: number;
            files: number;
            history: number;
            images: number;
        }
    };
    agentSession?: {
        replVariables: Record<string, any>;
        workingMemory: string[];
        completedActionsHistory: string[]; // This stores the raw technical logs
        secureCredentials?: Record<string, string>;
        isSafetyCheckPassed?: boolean;
        startCommitHash?: string;
        startBranch?: string;
        extensionVersion: string;
        blacklistedTools: string[];
    };
}

export interface DiscussionGroup {
    id: string;
    title: string;
    description: string;
    timestamp: number;
}

export class DiscussionManager {
    private discussionsDir!: vscode.Uri;
    private groupsFile!: vscode.Uri;
    private lollmsAPI: LollmsAPI;
    private processManager: ProcessManager;
    public readonly context: vscode.ExtensionContext;

    private _onDidChangeDiscussions = new vscode.EventEmitter<void>();
    public readonly onDidChangeDiscussions = this._onDidChangeDiscussions.event;

    constructor(lollmsAPI: LollmsAPI, processManager: ProcessManager, context: vscode.ExtensionContext) {
        this.lollmsAPI = lollmsAPI;
        this.processManager = processManager;
        this.context = context;
    }

    public async switchWorkspace(workspaceRoot: vscode.Uri) {
        // We no longer rely on a single discussionsDir.
        // We initialize for all workspace folders.
        await this.initialize();
        this._onDidChangeDiscussions.fire();
    }

    public async initialize() {
        const { getLollmsStorageUri } = require('./utils');
        const storageRoot = getLollmsStorageUri(this.context);
        const dir = vscode.Uri.joinPath(storageRoot, 'discussions');
        try {
            await vscode.workspace.fs.createDirectory(dir);
            Logger.info(`Discussion storage initialized at: ${dir.fsPath}`);
        } catch (e) {}
    }

    public async saveLastCapabilities(caps: DiscussionCapabilities) {
        const sanitized = { ...caps };
        delete (sanitized as any).mutedFiles;
        delete (sanitized as any).includedFiles;
        await this.context.globalState.update('lollms_last_capabilities', sanitized);
    }

    public getLastMutedFiles(): string[] {
        const last = this.context.workspaceState.get<string[]>('lollms_last_muted_files');
        if (Array.isArray(last)) {
            return [...last];
        }
        return [];
    }

    public async saveLastMutedFiles(mutedFiles: string[]): Promise<void> {
        if (Array.isArray(mutedFiles)) {
            await this.context.workspaceState.update('lollms_last_muted_files', [...mutedFiles]);
        }
    }

    public getDefaultCapabilities(): DiscussionCapabilities {
        const config = vscode.workspace.getConfiguration('lollmsVsCoder');
        const defaultProfileId = config.get<string>('defaultResponseProfileId') || 'balanced';
        const defaultPrefProfileId = config.get<string>('defaultUserPreferenceProfileId') || 'clean_craftsman';
        const { getUserPreferenceProfiles } = require('./registries/profiles');
        const prefProfiles = getUserPreferenceProfiles(config);
        const matchedProfile = prefProfiles.find((p: any) => p.id === defaultPrefProfileId) || prefProfiles[0];
        const globalPreferences = config.get<string>('userPreferences') || matchedProfile?.preferences || config.get<string>('userInfo.codingStyle') || '';

        return {
            userPreferenceProfileId: defaultPrefProfileId,
            userPreferences: globalPreferences,
            workerType: 'discussion',
            responseProfileId: defaultProfileId,
            forceFullCode: false,
            generationFormats: {
                fullFile: true,
                partialFormat: 'aider'
            },
            allowedFormats: {
                fullFile: true,
                insert: true,
                replace: true,
                delete: true
            },
            fileRename: true,
            fileDelete: true,
            fileSelect: true,
            fileReset: true,
            imageGen: true,
            enableImages: true,
            useImageModeForDocs: false,
            webSearch: false,
            distillWebResults: config.get<boolean>('distillWebResults') ?? true,
            antiPromptInjection: config.get<boolean>('antiPromptInjection') ?? true,
            searchInCacheFirst: config.get<boolean>('searchInCacheFirst') ?? true,
            clipboardInsertRole: config.get<string>('clipboardInsertRole') as 'user' | 'assistant' || 'user',
            // Librarian removed (superseded by multi-agent mode).
            searchSources: {
                google: true,
                arxiv: true,
                wikipedia: true,
                stackoverflow: true,
                youtube: true,
                github: false
            },
            herdMode: false,
            herdParallelGeneration: false,
            herdPreAnswerCount: 3,
            herdPostAnswerCount: 2,
            herdOrchestratorModel: undefined,
            herdParticipantModels: [],
            herdCriticEnabled: false,
            agentMode: false,
            agentSecurityLevel: (config.get<string>('agent.securityLevel') as ('strict' | 'guarded' | 'relaxed')) || 'guarded',
            agentAuthorizedFamilies: [],
            agentAllowAll: false,
            agentUnauthorizedAction: 'ask',
            dynamicMode: false,
            debugMode: false,
            verifierMode: false,
            testMode: config.get<boolean>('testMode') ?? false,
            documentationMode: config.get<boolean>('documentationMode') ?? false,
            maxDebugSteps: 10, 
            autoSkillMode: false,
            enableTemperature: false,
            temperature: config.get<number>('temperature') ?? 0.7,
            enableMaxTokens: false,
            maxTokens: config.get<number>('maxGenerationTokens') ?? 4096,
            reasoningEffort: (config.get<string>('reasoningEffort') as ('none' | 'low' | 'medium' | 'high' | 'max')) || 'none',
            ttftTimeout: 0,
            interTokenTimeout: 0,
            contextGovernorThreshold: config.get<number>('contextGovernorThreshold') ?? 95,
            contextGovernorTargetThreshold: config.get<number>('contextGovernorTargetThreshold') ?? 70,
            contextGovernorMaxRounds: config.get<number>('contextGovernorMaxRounds') ?? 15,
            librarianDebateTurns: config.get<number>('librarianDebateTurns') ?? 2,
            contextGovernorCropHistory: config.get<boolean>('contextGovernorCropHistory') ?? true,
            contextAggression: 'respect',
            tokenEconomyMode: false,
            sparseMode: true,
            disableProjectContext: false,
            projectMemoryEnabled: true,
            gitWorkflow: false,
            gitAutoWorkflow: true,
            includeGitInfo: config.get<boolean>('git.includeGitInfo') ?? false,
            peekEnabled: true,
            autoApply: false,
            autoExecuteScouting: false,
            autoExecuteCode: false,
            requireExplicitEndTag: false,
            autoMaxRounds: 12,
            allowRequestMoreRounds: true,
            maxRequestMoreRoundsCap: 36,
            waypointInterval: 4,
            autoFix: true,
            autoBranch: false,
            maxFixRetries: 5,
            explainCode: true,
            addPedagogicalInstruction: false,
            forceFullCodePath: false,
            guiState: {
                agentBadge: true,
                dynamicBadge: true,
                debugBadge: true,
                autoContextBadge: true,
                herdBadge: true,
                testBadge: true,
                docsBadge: true
            }
        };
    }

    public getLastCapabilities(): DiscussionCapabilities {
        const defaults = this.getDefaultCapabilities();
        const saved = this.context.globalState.get<DiscussionCapabilities>('lollms_last_capabilities');

        // Pull Workspace-wide matrix settings
        const globalFolderSettings = this.context.workspaceState.get<any>('lollms_global_folder_settings');
        const isGlobalMuted = this.context.workspaceState.get<boolean>('lollms_global_context_muted');

        if (saved) {
            const merged = { ...defaults, ...saved };
            if (saved.userPreferences === undefined) {
                merged.userPreferences = defaults.userPreferences;
            }
            if (globalFolderSettings && typeof globalFolderSettings === 'object') {
                const allVals = Object.values(globalFolderSettings);
                const hasAnyActive = allVals.some((v: any) => v && (v.content !== false || v.tree !== false));
                if (hasAnyActive) {
                    merged.folderSettings = globalFolderSettings;
                } else {
                    merged.folderSettings = {};
                }
            }
            if (isGlobalMuted !== undefined) merged.disableProjectContext = isGlobalMuted;
            if ((!merged.herdPreAnswerParticipants || merged.herdPreAnswerParticipants.length === 0) && (merged as any).herdPreCodeParticipants) {
                merged.herdPreAnswerParticipants = (merged as any).herdPreCodeParticipants;
            }
            if ((!merged.herdPostAnswerParticipants || merged.herdPostAnswerParticipants.length === 0) && (merged as any).herdPostCodeParticipants) {
                merged.herdPostAnswerParticipants = (merged as any).herdPostCodeParticipants;
            }
            // Ensure responseProfileId exists if loading old capability object
            if (!merged.responseProfileId) {
                merged.responseProfileId = defaults.responseProfileId;
            }
            delete (merged as any).includedFiles;
            merged.agentMode = false;
            merged.mutedFiles = this.getLastMutedFiles();
            return merged;
        }
        return defaults;
    }

    createNewDiscussion(groupId: string | null = null): Discussion {
        const id = Date.now().toString() + Math.random().toString(36).substring(2);
        const caps = this.getLastCapabilities();

        // Force standard mode for new discussions to prevent agent mode bleeding from global state
        if (caps) {
            caps.agentMode = false;
        }

        // Project-wide personality persistence lookup
        const activePersonality = this.context.workspaceState.get<string>('lollms_project_active_personality_id', 'default_coder');

        // Check if the model has a bound optimal temperature setting
        const config = vscode.workspace.getConfiguration('lollmsVsCoder');
        // A brand-new discussion must start with the configured DEFAULT model profile,
        // never the last-used model nor the first entry of the model list.
        const configuredDefaultModel = config.get<string>('modelName') || '';
        const lastUsedModel = this.context.globalState.get<string>('lollms_last_used_model');
        const defaultModel = configuredDefaultModel || lastUsedModel || '';
        const optimalSettings = config.get<Record<string, { enableTemperature: boolean, temperature?: number }>>('modelOptimalSettings') || {};
        const rawModelName = defaultModel.includes('::') ? defaultModel.split('::')[1] : defaultModel;
        const bound = optimalSettings[defaultModel] || optimalSettings[rawModelName];
        if (bound && caps) {
            caps.enableTemperature = bound.enableTemperature;
            if (bound.enableTemperature && bound.temperature !== undefined) {
                caps.temperature = bound.temperature;
            }
        }

        const inheritedMutedFiles = this.getLastMutedFiles();
        if (caps) {
            caps.mutedFiles = [...inheritedMutedFiles];
        }

        return {
            id,
            title: 'New Discussion',
            messages:[],
            timestamp: Date.now(),
            groupId,
            plan: null,
            model: defaultModel || undefined,
            capabilities: caps,
            personalityId: activePersonality,
            importedSkills: [],
            mutedFiles: [...inheritedMutedFiles],
            mutedTools: [],
            mutedSkills: [],
            mutedDiagrams: []
        };
    }

    private saveMutex: Promise<void> = Promise.resolve();
    private _refreshDiscussionsTimer?: NodeJS.Timeout;

    async saveDiscussion(discussion: Discussion): Promise<void> {
        if (discussion.id.startsWith('temp-') || discussion.id.startsWith('remote-')) return;

        if (Array.isArray(discussion.mutedFiles)) {
            this.saveLastMutedFiles(discussion.mutedFiles).catch(() => {});
        }

        if (this._refreshDiscussionsTimer) {
            clearTimeout(this._refreshDiscussionsTimer);
        }
        this._refreshDiscussionsTimer = setTimeout(() => {
            this._refreshDiscussionsTimer = undefined;
            this._onDidChangeDiscussions.fire();
        }, 350);

        this.saveMutex = this.saveMutex.then(async () => {
            // Keep final librarian reports persistent in discussion history while filtering ephemeral loading spinners
            const cleanMessages = (discussion.messages || []).filter(m => {
                const id = m.id || '';
                const c = typeof m.content === 'string' ? m.content : '';
                // Filter out intermediate loading animations that did not receive final reports
                if (c.includes('class="waiting-animation"') || c.includes('class="spinner"')) return false;
                if (id.startsWith('user_librarian_recall_') || id.startsWith('prune_')) return false;
                return true;
            });
            const discussionToSave = { ...discussion, messages: cleanMessages };
            const content = Buffer.from(JSON.stringify(discussionToSave), 'utf8');
            const { getLollmsStorageUri } = require('./utils');
            const dir = vscode.Uri.joinPath(getLollmsStorageUri(this.context), 'discussions');
            const filePath = vscode.Uri.joinPath(dir, `${discussion.id}.json`);
            const tempPath = vscode.Uri.joinPath(dir, `${discussion.id}.tmp`);

            try {
                await vscode.workspace.fs.createDirectory(dir);
                await vscode.workspace.fs.writeFile(tempPath, content);
                await vscode.workspace.fs.rename(tempPath, filePath, { overwrite: true });
            } catch (e) {
                Logger.error(`Failed to save discussion ${discussion.id}`, e);
            }
        });

        return this.saveMutex;
    }

    async getDiscussion(id: string): Promise<Discussion | null> {
        const { getLollmsStorageUri } = require('./utils');
        const filePath = vscode.Uri.joinPath(getLollmsStorageUri(this.context), 'discussions', `${id}.json`);
        try {
            const content = await vscode.workspace.fs.readFile(filePath);
            const jsonString = Buffer.from(content).toString('utf8').trim();

            if (!jsonString) {
                throw new Error("File is empty");
            }

            const data = JSON.parse(jsonString);

            // Migration: Ensure mandatory arrays exist
                if (!Array.isArray(data.messages)) data.messages = [];
                if (!Array.isArray(data.importedSkills)) data.importedSkills = [];
                if (!Array.isArray(data.importedTools)) data.importedTools = [];
                if (!Array.isArray(data.mutedFiles)) data.mutedFiles = [];
                if (!Array.isArray(data.mutedTools)) data.mutedTools = [];
                if (!Array.isArray(data.mutedSkills)) data.mutedSkills = [];
                if (!Array.isArray(data.mutedDiagrams)) data.mutedDiagrams = [];
                if (!data.capabilities) data.capabilities = this.getLastCapabilities();
                // Ensure the capabilities' array fields are real arrays so downstream spreads never hit `undefined`.
                if (!Array.isArray(data.capabilities.mutedFiles)) {
                    data.capabilities.mutedFiles = [...data.mutedFiles];
                }

                return data;
        } catch (error) { 
            // Skip to next folder if not found
        }
        Logger.warn(`Discussion file ${id}.json not found. Returning recovery skeleton.`);
        return this.createRecoverySkeleton(id);
    }

    private createRecoverySkeleton(id: string): Discussion {
        return {
            id,
            title: 'Recovered Discussion',
            messages: [{ role: 'system', content: '⚠️ This discussion file was corrupted or empty. Data has been reset to prevent UI crashes.' }],
            timestamp: Date.now(),
            groupId: null,
            capabilities: this.getLastCapabilities(),
            importedSkills: []
        };
    }

    async getAllDiscussions(): Promise<Discussion[]> {
        const { getLollmsStorageUri } = require('./utils');
        const dir = vscode.Uri.joinPath(getLollmsStorageUri(this.context), 'discussions');
        const results: Discussion[] = [];

        try {
            const entries = await vscode.workspace.fs.readDirectory(dir);
            const jsonFiles = entries.filter(([name, type]) => 
                type !== vscode.FileType.Directory && name.endsWith('.json')
            );

            // Read all discussion JSON files in parallel to prevent sequential blocking of the event loop
            const promises = jsonFiles.map(async ([name]) => {
                const id = path.parse(name).name;
                return this.getDiscussion(id);
            });

            const resolvedDiscussions = await Promise.all(promises);
            for (const d of resolvedDiscussions) {
                if (d) results.push(d);
            }
        } catch (error) {
            // Directory doesn't exist yet
        }

        return results.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
    }

    /**
     * Lightweight listing used by tree views/dashboards. Reads discussions sequentially
     * and immediately drops the heavy `messages`/`llmHistory` arrays after parse so the
     * retained heap stays small. Full history is only loaded on demand or during search.
     */
    async getAllDiscussionSummaries(): Promise<Discussion[]> {
        const { getLollmsStorageUri } = require('./utils');
        const dir = vscode.Uri.joinPath(getLollmsStorageUri(this.context), 'discussions');
        const results: Discussion[] = [];

        try {
            const entries = await vscode.workspace.fs.readDirectory(dir);
            const jsonFiles = entries.filter(([name, type]) =>
                type !== vscode.FileType.Directory && name.endsWith('.json')
            );

            // Sequential (not Promise.all) to avoid a huge simultaneous parse peak.
            for (const [name] of jsonFiles) {
                const id = path.parse(name).name;
                const summary = await this.getDiscussionSummary(id);
                if (summary) results.push(summary);
            }
        } catch (error) {
            // Directory doesn't exist yet
        }

        return results.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
    }

    /**
     * Parses a single discussion file but returns it without the message bodies.
     */
    async getDiscussionSummary(id: string): Promise<Discussion | null> {
        const { getLollmsStorageUri } = require('./utils');
        const filePath = vscode.Uri.joinPath(getLollmsStorageUri(this.context), 'discussions', `${id}.json`);
        try {
            const content = await vscode.workspace.fs.readFile(filePath);
            const jsonString = Buffer.from(content).toString('utf8').trim();
            if (!jsonString) throw new Error("File is empty");

            const data = JSON.parse(jsonString);
            // Drop the heavy arrays; keep only metadata the tree needs.
            return {
                ...data,
                messages: [],
                llmHistory: undefined,
            } as Discussion;
        } catch {
            return this.createRecoverySkeleton(id);
        }
    }

    /**
     * Advanced search across all discussions with wildcard support and snippets.
     */
    async searchDiscussionsAdvanced(query: string): Promise<{id: string, title: string, snippet: string}[]> {
        const discussions = await this.getAllDiscussions();
        const results: {id: string, title: string, snippet: string}[] = [];
        
        // Convert glob-style wildcards to Regex
        // * -> .* , ? -> .
        const escaped = query.replace(/[.+^${}()|[\]\\]/g, '\\$&');
        const regexStr = escaped.replace(/\\\*/g, '.*').replace(/\\\?/g, '.');
        const regex = new RegExp(regexStr, 'gi');

        for (const d of discussions) {
            let matchText = d.title || "";
            const content = d.messages.map(m => typeof m.content === 'string' ? m.content : "").join(" ");
            
            const titleMatch = regex.test(d.title);
            const contentMatch = regex.test(content);

            if (titleMatch || contentMatch) {
                let snippet = "";
                if (contentMatch) {
                    regex.lastIndex = 0;
                    const m = regex.exec(content);
                    if (m) {
                        const start = Math.max(0, m.index - 40);
                        const end = Math.min(content.length, m.index + m[0].length + 40);
                        snippet = (start > 0 ? "..." : "") + 
                                  content.substring(start, end).replace(/\n/g, ' ') + 
                                  (end < content.length ? "..." : "");
                        
                        // Highlight the match in snippet for the UI
                        snippet = snippet.replace(regex, (match) => `<mark>${match}</mark>`);
                    }
                } else {
                    snippet = d.messages.length > 0 ? "Match found in title..." : "Empty discussion.";
                }

                results.push({
                    id: d.id,
                    title: d.title.replace(regex, (match) => `<mark>${match}</mark>`),
                    snippet: snippet
                });
            }
        }
        return results;
    }

    async deleteDiscussion(id: string): Promise<void> {
        this.processManager.cancelForDiscussion(id);
        const folders = vscode.workspace.workspaceFolders ||[];
        for (const folder of folders) {
            const filePath = vscode.Uri.joinPath(folder.uri, '.lollms', 'discussions', `${id}.json`);
            try { 
                await vscode.workspace.fs.delete(filePath); 
            } catch (error) {}
        }
        this._onDidChangeDiscussions.fire();
    }

    async cleanEmptyDiscussions(): Promise<number> {
        const allDiscussions = await this.getAllDiscussions();
        let deletedCount = 0;
        for (const discussion of allDiscussions) {
            if (!discussion.messages || discussion.messages.length === 0) {
                await this.deleteDiscussion(discussion.id);
                deletedCount++;
            }
        }
        return deletedCount;
    }
    
    async getGroups(): Promise<DiscussionGroup[]> {
        const folders = vscode.workspace.workspaceFolders ||[];
        const groupsMap = new Map<string, DiscussionGroup>();

        for (const folder of folders) {
            const groupsFile = vscode.Uri.joinPath(folder.uri, '.lollms', 'discussion_groups.json');
            try {
                const content = await vscode.workspace.fs.readFile(groupsFile);
                const jsonString = Buffer.from(content).toString('utf8');
                const groups: DiscussionGroup[] = JSON.parse(jsonString);
                for (const g of groups) {
                    if (!groupsMap.has(g.id)) {
                        groupsMap.set(g.id, g);
                    }
                }
            } catch (error) { }
        }
        return Array.from(groupsMap.values());
    }

    async saveGroups(groups: DiscussionGroup[]): Promise<void> {
        const content = Buffer.from(JSON.stringify(groups, null, 2), 'utf8');
        const folders = vscode.workspace.workspaceFolders || [];
        for (const folder of folders) {
            const groupsFile = vscode.Uri.joinPath(folder.uri, '.lollms', 'discussion_groups.json');
            try {
                const dir = vscode.Uri.joinPath(folder.uri, '.lollms');
                await vscode.workspace.fs.createDirectory(dir);
                await vscode.workspace.fs.writeFile(groupsFile, content);
            } catch (e) {
                console.error(`Failed to sync groups to ${folder.name}`, e);
            }
        }
    }

    async deleteGroup(groupId: string): Promise<void> {
        const groups = await this.getGroups();
        const updatedGroups = groups.filter(g => g.id !== groupId);
        await this.saveGroups(updatedGroups);
        const allDiscussions = await this.getAllDiscussions();
        for (const discussion of allDiscussions) {
            if (discussion.groupId === groupId) {
                discussion.groupId = null;
                await this.saveDiscussion(discussion);
            }
        }
    }

    async generateDiscussionTitle(discussion: Discussion): Promise<string | null> {
        if (!discussion.messages || discussion.messages.length === 0) return null;

        const firstUserMessage = discussion.messages.find(m => 
            m.role === 'user' && 
            !m.skipInPrompt && 
            (typeof m.content === 'string' ? m.content.trim().length > 0 && !m.content.startsWith('FORM_SUBMISSION:') && !m.content.startsWith('STOP_REQUESTED') : true)
        ) || discussion.messages.find(m => m.role === 'user');

        if (!firstUserMessage) return null;

        let contentSnippet = "";
        if (typeof firstUserMessage.content === 'string') {
            contentSnippet = firstUserMessage.content.substring(0, 2000);
        } else if (Array.isArray(firstUserMessage.content)) {
            contentSnippet = firstUserMessage.content
                .filter((part: any) => part && part.type === 'text')
                .map((part: any) => part.text || "")
                .join('\n')
                .substring(0, 2000);
        }

        if (!contentSnippet.trim()) return null;

        const systemPrompt: ChatMessage = {
            role: 'system',
            content: `You are a concise discussion titling AI. Create a short, highly descriptive 3 to 6 word title summarizing the user's request. Output ONLY valid JSON: {"title": "Short Title"}. No explanations.`
        };

        try {
            const config = vscode.workspace.getConfiguration('lollmsVsCoder');
            const titlingModel = config.get<string>('titlingModelName') || discussion.model;

            const rawResponse = await this.lollmsAPI.sendChat([
                systemPrompt, 
                { role: 'user', content: `Generate a short title for this request:\n"${contentSnippet}"` }
            ], null, undefined, titlingModel, { thinking: false });

            let cleanResponse = stripThinkingTags(rawResponse).trim();

            // 1. Try regex extraction of "title": "..."
            const titleFieldMatch = cleanResponse.match(/"title"\s*:\s*"([^"]+)"/i);
            if (titleFieldMatch && titleFieldMatch[1]) {
                const candidate = titleFieldMatch[1].trim().replace(/[#{}"']/g, '');
                if (candidate && candidate.toLowerCase() !== 'json' && candidate.toLowerCase() !== 'new discussion') {
                    return candidate.substring(0, 60);
                }
            }

            // 2. Try JSON.parse
            const jsonMatch = cleanResponse.match(/\{[\s\S]*?\}/);
            if (jsonMatch) {
                try {
                    const parsed = JSON.parse(jsonMatch[0]);
                    if (parsed.title && typeof parsed.title === 'string') {
                        const candidate = parsed.title.trim().replace(/[#{}"']/g, '');
                        if (candidate && candidate.toLowerCase() !== 'json' && candidate.toLowerCase() !== 'new discussion') {
                            return candidate.substring(0, 60);
                        }
                    }
                } catch (e) {}
            }

            // 3. Fallback: Take first clean text line
            const lines = cleanResponse
                .replace(/```[\s\S]*?```/g, '')
                .replace(/```\w*/g, '')
                .split('\n')
                .map(l => l.trim().replace(/^(title|subject)\s*:\s*/i, '').replace(/[#{}"']/g, '').trim())
                .filter(l => l.length > 0 && !l.startsWith('<') && !l.startsWith('{') && l.toLowerCase() !== 'json');

            if (lines.length > 0) {
                const candidate = lines[0].substring(0, 60);
                if (candidate && candidate.toLowerCase() !== 'new discussion') {
                    return candidate;
                }
            }

            // 4. Ultimate Fallback: Derive title from first words of snippet
            const cleanSnippet = contentSnippet.replace(/[#*`\r\n]/g, ' ').replace(/\s+/g, ' ').trim();
            const words = cleanSnippet.split(' ').slice(0, 6).join(' ');
            return words ? (words.length > 50 ? words.substring(0, 47) + '...' : words) : "New Discussion";

        } catch (error: any) {
            Logger.warn("generateDiscussionTitle failed", error);
            return null; 
        }
    }
}
