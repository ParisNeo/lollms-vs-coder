import * as vscode from 'vscode';
import * as path from 'path';
import { LollmsServices } from '../lollmsContext';
import { ChatPanel } from '../commands/chatPanel/chatPanel';
import { DiscussionItem, DiscussionGroupItem } from '../commands/discussionTreeProvider';
import { Discussion } from '../discussionManager';
import { ChatMessage } from '../lollmsAPI';
import { Logger } from '../logger';
import { startDiscussionWithInitialPrompt } from '../utils/discussionUtils';
import { AgentManager } from '../agentManager';
import { AutomationPanel } from '../panels/automationPanel';
import { getProcessedSystemPrompt, stripThinkingTags } from '../utils';
import { getAvailableContextSelections, loadContextSelectionFile } from '../commands/contextCommands';

export async function registerChatCommands(context: vscode.ExtensionContext, services: LollmsServices, getActiveWorkspace: () => vscode.WorkspaceFolder | undefined) {
    const resolveForkSource = async (arg?: any): Promise<{ sourceDiscussion: Discussion | null; activePanel?: ChatPanel }> => {
        if (arg instanceof ChatPanel || (arg && typeof arg.getCurrentDiscussion === 'function')) {
            return { activePanel: arg, sourceDiscussion: arg.getCurrentDiscussion() };
        }
        if (arg && arg.discussion) {
            const openPanel = ChatPanel.panels.get(arg.discussion.id);
            if (openPanel && !openPanel.isDisposed) {
                return {
                    activePanel: openPanel,
                    sourceDiscussion: openPanel.getCurrentDiscussion() || arg.discussion
                };
            }
            const fresh = await services.discussionManager.getDiscussion(arg.discussion.id);
            return {
                activePanel: ChatPanel.currentPanel && !ChatPanel.currentPanel.isDisposed ? ChatPanel.currentPanel : undefined,
                sourceDiscussion: fresh || arg.discussion
            };
        }
        if (ChatPanel.currentPanel && !ChatPanel.currentPanel.isDisposed) {
            return { activePanel: ChatPanel.currentPanel, sourceDiscussion: ChatPanel.currentPanel.getCurrentDiscussion() };
        }
        return { sourceDiscussion: null };
    };

    const openForkedDiscussion = async (discussion: Discussion, preferredColumn?: vscode.ViewColumn): Promise<ChatPanel> => {
        const targetColumn = preferredColumn || (ChatPanel.currentPanel && !ChatPanel.currentPanel.isDisposed ? ChatPanel.currentPanel._panel.viewColumn : undefined);
        const panel = ChatPanel.createOrShow(services, discussion.id, targetColumn);

        panel.setProcessManager(services.processManager);
        panel.setContextManager(services.contextManager);
        panel.setPersonalityManager(services.personalityManager);
        panel.setHerdManager(services.herdManager);

        const agent = new AgentManager(
            panel, services.lollmsAPI, services.contextManager, services.gitIntegration,
            services.discussionManager, services.extensionUri, services.codeGraphManager, services.skillsManager,
            services.toolManager,
            services.rlmDb
        );
        agent.projectMemoryManager = services.projectMemoryManager;
        agent.personalityManager = services.personalityManager;
        agent.setProcessManager(services.processManager);
        panel.setAgentManager(agent);

        panel.adoptDiscussion(discussion);
        panel._panel.reveal(targetColumn, false);

        await panel.loadDiscussion();
        services.treeProviders.discussion?.refresh();
        return panel;
    };
    
    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.copyChatHistory', async (item?: any) => {
        let disc: any = null;
        if (item && item.discussion) {
            disc = item.discussion;
        } else if (ChatPanel.currentPanel) {
            await ChatPanel.currentPanel.copyHistoryToClipboard();
            return;
        } else {
            const all = await services.discussionManager.getAllDiscussions();
            if (all.length > 0) disc = all[0];
        }

        if (!disc) {
            vscode.window.showWarningMessage("No active discussion found.");
            return;
        }

        let historyText = `## 🕒 CHAT HISTORY\n\n`;
        (disc.messages || []).filter((m: any) => !m.skipInPrompt).forEach((m: any) => {
            let raw = Array.isArray(m.content) ? m.content.map((c: any) => c.type === 'text' ? c.text : '[Image]').join('\n') : (m.content || '');
            const cleaned = stripThinkingTags(raw)
                .replace(/<lollms_tool\b[^>]*>[\s\S]*?<\/lollms_tool>/gi, '')
                .replace(/<agent_git_diff\b[^>]*\/?>/gi, '')
                .replace(/<details\s+class=["']processing-block["']>[\s\S]*?<\/details>/gi, '')
                .replace(/<details\s+class=["']lollms-form-block["']>[\s\S]*?<\/details>/gi, '')
                .replace(/<harness_stats\b[^>]*\/?>/gi, '')
                .trim();
            if (cleaned) {
                historyText += `### ${m.role.toUpperCase()}\n${cleaned}\n\n`;
            }
        });
        await vscode.env.clipboard.writeText(historyText.trim() + '\n');
        vscode.window.showInformationMessage("✅ Chat history copied to clipboard.");
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.refreshDiscussions', () => {
        services.treeProviders.discussion?.refresh();
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.searchDiscussions', async () => {
        const panel = ChatPanel.currentPanel;
        if (panel) {
            panel._panel.webview.postMessage({ command: 'showDiscussionSearchModal' }); 
        } else {
            // Fallback for when no chat is open
            const query = await vscode.window.showInputBox({
                prompt: "Search discussions (Wildcards supported: * and ?)",
                placeHolder: "e.g. auth*, bug?"
            });
            if (query !== undefined) {
                services.treeProviders.discussion?.setFilter(query);
            }
        }
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.clearDiscussionSearch', () => {
        services.treeProviders.discussion?.setFilter(undefined);
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.startChat', () => {
        if (!getActiveWorkspace()) {
            // No workspace: Start a temporary chat instead of showing error
            vscode.commands.executeCommand('lollms-vs-coder.newTempDiscussion');
            return;
        }
        vscode.commands.executeCommand('lollms-vs-coder.newDiscussion');
    }));

    // --- HOOKED NEW DISCUSSION: REPLACES BLIND DIRECT WRITING WITH MODAL TRIGGER ---
    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.newDiscussion', async (item?: DiscussionGroupItem) => {
        const panel = ChatPanel.currentPanel || Array.from(ChatPanel.panels.values())[0];
        if (panel && !panel.isDisposed) {
            panel._panel.reveal();
            const savedSelections = await getAvailableContextSelections();
            const activeFiles = services.contextManager.getContextStateProvider()?.getIncludedFiles() || [];
            const activeMuted = panel.getCurrentDiscussion()?.mutedFiles ?? services.discussionManager.getLastMutedFiles();
            panel._panel.webview.postMessage({ 
                command: 'openNewDiscussionWizard',
                selections: savedSelections,
                files: activeFiles,
                mutedFiles: activeMuted
            });
        } else {
            const tempPanel = await vscode.commands.executeCommand<ChatPanel>('lollms-vs-coder.newTempDiscussion');
            if (tempPanel && !tempPanel.isDisposed) {
                const savedSelections = await getAvailableContextSelections();
                await tempPanel.openNewDiscussionWizard(savedSelections);
            }
        }
    }));

    // --- WIZARD COMPILATION HANDLER ---
    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.initializeNewDiscussionWithWizard', async (params: {
        title?: string,
        prompt: any,
        model?: string,
        personalityId: string,
        profileId: string,
        selectedFolders: string[],
        contextSelection?: string,
        userPreferenceProfileId?: string,
        userPreferences?: string,
        reasoningEffort?: 'none' | 'low' | 'medium' | 'high' | 'max',
        mutedFiles?: string[],
        includedFiles?: Array<{ path: string; state?: string; symbols?: string[] }>,
        importedSkills?: string[],
        projectSkills?: string[],
        protocols?: Record<string, boolean>,
        sendToAi: boolean
    }) => {
        const sourcePanel = ChatPanel.currentPanel && !ChatPanel.currentPanel.isDisposed ? ChatPanel.currentPanel : undefined;
        const workspaceFolder = getActiveWorkspace() || (vscode.workspace.workspaceFolders ? vscode.workspace.workspaceFolders[0] : undefined);
        if (!workspaceFolder) {
            sourcePanel?._panel.webview.postMessage({ command: 'hideDiscussionLoader' });
            vscode.window.showErrorMessage("Workspace required to initialize discussion.");
            return;
        }

        const discussion = services.discussionManager.createNewDiscussion(null);
        discussion.title = params.title || "New Discussion";
        discussion.personalityId = params.personalityId;
        if (params.model) {
            discussion.model = params.model;
            await services.discussionManager.context.globalState.update('lollms_last_used_model', params.model);
        }

        // Apply muted files if passed (e.g. from Governor or Wizard)
        if (params.mutedFiles && Array.isArray(params.mutedFiles)) {
            discussion.mutedFiles = [...params.mutedFiles];
            if (discussion.capabilities) {
                discussion.capabilities.mutedFiles = [...params.mutedFiles];
            }
            if (params.contextSelection !== 'empty') {
                await services.discussionManager.saveLastMutedFiles(discussion.mutedFiles);
            }
        }

        if (params.contextSelection !== 'empty' && Array.isArray(params.includedFiles)) {
            (discussion as any).includedFiles = JSON.parse(JSON.stringify(params.includedFiles));
            if (discussion.capabilities) {
                (discussion.capabilities as any).includedFiles = JSON.parse(JSON.stringify(params.includedFiles));
            }
        }

        // Apply selected chat skills
        if (Array.isArray(params.importedSkills)) {
            discussion.importedSkills = Array.from(new Set(
                params.importedSkills.filter((id: string) => id && !id.includes('-lib') && !id.startsWith('zoo-'))
            ));
        }

        // Apply tool/protocol capability flags chosen in the wizard
        // (defaulted from the last saved capabilities; only overrides sent).
        if (params.protocols && typeof params.protocols === 'object' && discussion.capabilities) {
            Object.entries(params.protocols).forEach(([key, value]) => {
                (discussion.capabilities as any)[key] = !!value;
            });
        }

        // Sync custom capabilities chosen in the wizard
        if (discussion.capabilities) {
            discussion.capabilities.responseProfileId = params.profileId;
            discussion.capabilities.selectedFolders = params.selectedFolders;
            if (params.reasoningEffort !== undefined) {
                discussion.capabilities.reasoningEffort = params.reasoningEffort;
            }
            if (params.userPreferenceProfileId !== undefined) {
                discussion.capabilities.userPreferenceProfileId = params.userPreferenceProfileId;
            }
            if (params.userPreferences !== undefined) {
                discussion.capabilities.userPreferences = params.userPreferences;
            }

            // Build localized Folder Settings based on selected folders (default to all active if empty)
            const folderSettings: Record<string, any> = {};
            const allFolders = vscode.workspace.workspaceFolders || [];
            const hasExplicitFolderSelections = Array.isArray(params.selectedFolders) && params.selectedFolders.length > 0;
            allFolders.forEach(f => {
                const uriStr = f.uri.toString();
                const isSelected = hasExplicitFolderSelections ? params.selectedFolders.includes(uriStr) : true;
                folderSettings[uriStr] = { tree: isSelected, content: isSelected };
            });
            discussion.capabilities.folderSettings = folderSettings;
        }

        // Prompt extraction
        let textToSet = "";
        let imagesToSet: any[] = [];
        if (typeof params.prompt === 'string') {
            textToSet = params.prompt;
        } else if (Array.isArray(params.prompt)) {
            textToSet = params.prompt.filter(p => p && p.type === 'text').map(p => p.text).join('\n');
            imagesToSet = params.prompt.filter(p => p && p.type === 'image_url').map((p, idx) => ({
                name: `attached_${idx + 1}.png`,
                data: p.image_url?.url || p.url
            }));
        }

        // Immediately show or promote the target panel BEFORE async disk/state operations
        const sourceDisc = sourcePanel?.getCurrentDiscussion();
        const canReuseSourcePanel = !!(
            sourcePanel &&
            sourceDisc &&
            sourceDisc.id.startsWith('temp-') &&
            (!sourceDisc.messages || sourceDisc.messages.length === 0)
        );

        const panel = canReuseSourcePanel
            ? sourcePanel!
            : ChatPanel.createOrShow(services, discussion.id);

        if (sourcePanel && !canReuseSourcePanel) {
            sourcePanel._panel.webview.postMessage({ command: 'hideDiscussionLoader' });
        }

        panel.setProcessManager(services.processManager);
        panel.setContextManager(services.contextManager);
        panel.setPersonalityManager(services.personalityManager);
        panel.setHerdManager(services.herdManager);

        const agent = new AgentManager(
            panel, services.lollmsAPI, services.contextManager, services.gitIntegration,
            services.discussionManager, services.extensionUri, services.codeGraphManager, services.skillsManager,
            services.toolManager,
            services.rlmDb
        );
        agent.projectMemoryManager = services.projectMemoryManager;
        agent.personalityManager = services.personalityManager;
        agent.setProcessManager(services.processManager);
        panel.setAgentManager(agent);

        panel.adoptDiscussion(discussion);
        panel._panel.reveal();

        if (panel.isWebviewReady) {
            panel._panel.webview.postMessage({
                command: 'showDiscussionLoader',
                title: params.sendToAi ? 'Creating discussion & preparing prompt...' : 'Creating discussion...'
            });
        }

        try {
            // Apply project skills atomically (O(1) single state write)
            if (Array.isArray(params.projectSkills)) {
                const cleanProjSkills = params.projectSkills.filter((id: string) => id && !id.includes('-lib') && !id.startsWith('zoo-'));
                await services.contextManager.setProjectSkills(cleanProjSkills);
            }

            // Apply chosen context selection state
            if (params.contextSelection === 'empty') {
                await services.contextManager.getContextStateProvider()?.softReset();
                discussion.mutedFiles = [];
                if (discussion.capabilities) {
                    discussion.capabilities.mutedFiles = [];
                }
                await services.discussionManager.saveLastMutedFiles([]);
            } else if (params.contextSelection && params.contextSelection !== 'current') {
                try {
                    const loadedSel = await loadContextSelectionFile(params.contextSelection);
                    if (loadedSel && discussion.capabilities) {
                        const allFolders = vscode.workspace.workspaceFolders || [];
                        const newSettings = { ...(discussion.capabilities.folderSettings || {}) };
                        loadedSel.files.forEach((f: string) => {
                            const segments = f.split('/');
                            const projFolder = allFolders.find(fd => fd.name === segments[0]);
                            if (projFolder) {
                                newSettings[projFolder.uri.toString()] = { tree: true, content: true };
                            }
                        });
                        discussion.capabilities.folderSettings = newSettings;
                    }
                } catch {}
                await vscode.commands.executeCommand('lollms-vs-coder.loadContextSelectionDirect', params.contextSelection);
                if (params.fastMode !== undefined && discussion.capabilities) {
                    discussion.capabilities.fastMode = params.fastMode;
                }
            }

            if (!params.sendToAi && (textToSet || imagesToSet.length > 0)) {
                (panel as any)._initialPrompt = textToSet;
                (panel as any)._initialImages = imagesToSet;
            }

            await services.discussionManager.saveDiscussion(discussion);
            await panel.loadDiscussion();
            services.treeProviders.discussion?.refresh();

            if (params.sendToAi) {
                setImmediate(async () => {
                    const initialMessage: ChatMessage = {
                        id: 'msg_' + Date.now(),
                        role: 'user',
                        content: params.prompt,
                        timestamp: Date.now()
                    };

                    await panel.sendMessage(initialMessage);

                    // AUTO-TITLING PASS
                    if (!params.title) {
                        try {
                            const generatedTitle = await services.discussionManager.generateDiscussionTitle({
                                ...discussion,
                                messages: [initialMessage]
                            });
                            if (generatedTitle && generatedTitle.trim()) {
                                const cleanTitle = generatedTitle.trim();
                                discussion.title = cleanTitle;
                                if (panel.getCurrentDiscussion()) {
                                    panel.getCurrentDiscussion()!.title = cleanTitle;
                                }
                                await services.discussionManager.saveDiscussion(discussion);
                                panel._panel.title = cleanTitle;
                                services.treeProviders.discussion?.refresh();
                            }
                        } catch (err) {
                            console.warn("Background auto-titling failed.", err);
                        }
                    }
                });
            } else {
                // PATH 2: "CREATE ONLY" - reflect prompt into input
                await panel.setInputText(textToSet, imagesToSet);

                if (!params.title && (textToSet || imagesToSet.length > 0)) {
                    setImmediate(async () => {
                        try {
                            const generatedTitle = await services.discussionManager.generateDiscussionTitle({
                                ...discussion,
                                messages: [{ role: 'user', content: textToSet || "New Session" } as ChatMessage]
                            });
                            if (generatedTitle) {
                                discussion.title = generatedTitle.trim();
                                await services.discussionManager.saveDiscussion(discussion);
                                panel._panel.title = discussion.title;
                                services.treeProviders.discussion?.refresh();
                            }
                        } catch (e) {}
                    });
                }
            }
        } catch (err: any) {
            panel._panel.webview.postMessage({ command: 'hideDiscussionLoader' });
            vscode.window.showErrorMessage(`Failed to create discussion: ${err?.message || err}`);
        }
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.newAgentDiscussion', async (item?: DiscussionGroupItem) => {
        await vscode.commands.executeCommand('lollms-vs-coder.newDiscussion', item);
    }));
    
    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.newTempDiscussion', async () => {
        const tempId = 'temp-' + Date.now().toString() + Math.random().toString(36).substring(2);

        const panel = ChatPanel.createOrShow(services, tempId);

        const agent = new AgentManager(
            panel, services.lollmsAPI, services.contextManager, services.gitIntegration, 
            services.discussionManager, services.extensionUri, services.codeGraphManager, services.skillsManager
        );
        agent.projectMemoryManager = services.projectMemoryManager;
        agent.personalityManager = services.personalityManager;
        agent.setProcessManager(services.processManager);
        panel.setAgentManager(agent);

        panel.setProcessManager(services.processManager);
        panel.setContextManager(services.contextManager);
        panel.setPersonalityManager(services.personalityManager);
        panel.setHerdManager(services.herdManager); 

        await panel.loadDiscussion();
        return panel;
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.newDiscussionWithSameContext', async (arg?: any) => {
        const { sourceDiscussion, activePanel } = await resolveForkSource(arg);

        if (!sourceDiscussion) {
            vscode.window.showWarningMessage("No active discussion found to replicate context from.");
            return;
        }

        const provider = services.contextManager.getContextStateProvider();
        const providerFiles = provider ? provider.getIncludedFiles() : [];
        const sourceDiscFiles: any[] = Array.isArray((sourceDiscussion as any).includedFiles)
            ? (sourceDiscussion as any).includedFiles
            : [];
        const mergedIncluded: any[] = JSON.parse(JSON.stringify(sourceDiscFiles));
        for (const pf of providerFiles) {
            const pPath = (typeof pf === 'string' ? pf : pf.path || '').replace(/\\/g, '/').toLowerCase();
            if (!pPath) continue;
            const exists = mergedIncluded.some((df: any) => {
                const dPath = (typeof df === 'string' ? df : df.path || '').replace(/\\/g, '/').toLowerCase();
                return dPath === pPath;
            });
            if (!exists) {
                mergedIncluded.push(JSON.parse(JSON.stringify(pf)));
            }
        }
        const includedFiles = mergedIncluded.map((f: any) => typeof f === 'string' ? f : f.path).filter(Boolean);
        const mutedFiles = [...(sourceDiscussion.mutedFiles || [])];
        const allTargetFiles = Array.from(new Set([...includedFiles, ...mutedFiles]));

        const newDiscussion = services.discussionManager.createNewDiscussion(sourceDiscussion.groupId || null);
        newDiscussion.title = 'New Discussion';
        newDiscussion.mutedFiles = mutedFiles;
        (newDiscussion as any).includedFiles = JSON.parse(JSON.stringify(mergedIncluded));
        newDiscussion.model = sourceDiscussion.model;
        newDiscussion.personalityId = sourceDiscussion.personalityId;

        if (sourceDiscussion.capabilities) {
            newDiscussion.capabilities = JSON.parse(JSON.stringify(sourceDiscussion.capabilities));
        }
        if (newDiscussion.capabilities) {
            newDiscussion.capabilities.mutedFiles = [...mutedFiles];
            (newDiscussion.capabilities as any).includedFiles = JSON.parse(JSON.stringify(mergedIncluded));
        }

        await services.discussionManager.saveDiscussion(newDiscussion);

        if (provider && allTargetFiles.length > 0) {
            await provider.addFilesToContext(allTargetFiles);
        }

        await openForkedDiscussion(newDiscussion, activePanel?._panel.viewColumn);

        vscode.window.showInformationMessage(`Created new discussion "${newDiscussion.title}" with ${allTargetFiles.length} files (${mutedFiles.length} muted).`);
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.compressDiscussionHistory', async (arg?: any) => {
        let activePanel: ChatPanel | undefined = undefined;

        if (arg instanceof ChatPanel || (arg && typeof arg.compressCurrentDiscussionHistory === 'function')) {
            activePanel = arg;
        } else if (ChatPanel.currentPanel) {
            activePanel = ChatPanel.currentPanel;
        } else {
            const allDiscussions = await services.discussionManager.getAllDiscussions();
            if (allDiscussions.length > 0) {
                await vscode.commands.executeCommand('lollms-vs-coder.switchDiscussion', allDiscussions[0].id);
                activePanel = ChatPanel.currentPanel;
            }
        }

        if (activePanel) {
            await activePanel.compressCurrentDiscussionHistory();
        } else {
            vscode.window.showWarningMessage("No active discussion found to compress.");
        }
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.forkAndCompressDiscussion', async (arg?: any) => {
        const { sourceDiscussion, activePanel } = await resolveForkSource(arg);

        if (!sourceDiscussion) {
            vscode.window.showWarningMessage("No active discussion found to fork and compress.");
            return;
        }

        await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: "Lollms: Forking and compressing discussion history...",
            cancellable: false
        }, async (progress) => {
            progress.report({ message: "Synthesizing session recap..." });

            const provider = services.contextManager.getContextStateProvider();
            const providerFiles = provider ? provider.getIncludedFiles() : [];
            const sourceDiscFiles: any[] = Array.isArray((sourceDiscussion as any).includedFiles)
                ? (sourceDiscussion as any).includedFiles
                : [];
            const mergedIncluded: any[] = JSON.parse(JSON.stringify(sourceDiscFiles));
            for (const pf of providerFiles) {
                const pPath = (typeof pf === 'string' ? pf : pf.path || '').replace(/\\/g, '/').toLowerCase();
                if (!pPath) continue;
                const exists = mergedIncluded.some((df: any) => {
                    const dPath = (typeof df === 'string' ? df : df.path || '').replace(/\\/g, '/').toLowerCase();
                    return dPath === pPath;
                });
                if (!exists) {
                    mergedIncluded.push(JSON.parse(JSON.stringify(pf)));
                }
            }
            const includedFiles = mergedIncluded.map((f: any) => typeof f === 'string' ? f : f.path).filter(Boolean);
            const mutedFiles = [...(sourceDiscussion.mutedFiles || [])];
            const allTargetFiles = Array.from(new Set([...includedFiles, ...mutedFiles]));

            const meaningfulMessages = (sourceDiscussion.messages || []).filter((m: any) => 
                !m.skipInPrompt && 
                m.role !== 'system' && 
                (typeof m.content === 'string' ? !m.content.startsWith('FORM_SUBMISSION:') && !m.content.startsWith('STOP_REQUESTED') : true)
            );

            let summaryContent = "";

            if (meaningfulMessages.length > 0) {
                const transcript = meaningfulMessages.map((m: any) => {
                    const role = m.role === 'user' ? 'Developer' : 'AI Assistant';
                    let text = typeof m.content === 'string' 
                        ? m.content 
                        : (Array.isArray(m.content) ? m.content.filter((p: any) => p && p.type === 'text').map((p: any) => p.text).join('\n') : JSON.stringify(m.content));
                    text = stripThinkingTags(text).replace(/<[^>]+>/g, '').trim();
                    if (text.length > 1800) {
                        text = text.substring(0, 900) + '\n... [truncated] ...\n' + text.substring(text.length - 900);
                    }
                    return `### [${role}]\n${text}`;
                }).join('\n\n');

                const compressionPrompt = `You are a Senior Lead Architect and technical historian.
Analyze the following development session transcript between a developer and an AI coding assistant.
Synthesize a comprehensive, high-density recap written from the developer's perspective explaining everything accomplished and established in this previous session.

STRUCTURE YOUR RECAP:
1. **Previous Session Objective**: What the task was.
2. **Work Accomplished & Code Changes**: Files modified or created, bug fixes implemented, and architectural logic added.
3. **Key Decisions & Technical Standards**: Architectural decisions and constraints confirmed.
4. **Current Status & Pending Next Steps**: What state the project is in and what should be tackled next.

INSTRUCTIONS:
- Write in a natural developer voice suitable for a user prompt initiating the next phase (e.g., 'In our previous session, we completed...').
- Be concrete and cite specific files, classes, and functions discussed.
- Output ONLY the recap text. Do NOT add conversational meta-chatter like 'Here is the summary'.

TRANSCRIPT:
${transcript}`;

                try {
                    const model = sourceDiscussion.model || services.lollmsAPI.getModelName();
                    const rawSummary = await services.lollmsAPI.sendChat([
                        { role: 'system', content: "You are a concise technical architect synthesizing development progress. Output only the structured recap." },
                        { role: 'user', content: compressionPrompt }
                    ], null, undefined, model, { thinking: false });

                    summaryContent = stripThinkingTags(rawSummary).trim();
                } catch (err: any) {
                    Logger.warn("Failed to generate AI summary for Fork & Compress, using fallback", err);
                }
            }

            if (!summaryContent) {
                summaryContent = `### 📋 PREVIOUS SESSION RECAP\nWe previously discussed: "${sourceDiscussion.title || 'Development Task'}". All active and muted context files have been preserved. We are ready to continue with the next development steps.`;
            }

            const newDiscussion = services.discussionManager.createNewDiscussion(sourceDiscussion.groupId || null);
            newDiscussion.title = `Compressed Fork of ${sourceDiscussion.title || 'Discussion'}`;
            newDiscussion.mutedFiles = mutedFiles;
            (newDiscussion as any).includedFiles = JSON.parse(JSON.stringify(mergedIncluded));
            newDiscussion.mutedTools = [...(sourceDiscussion.mutedTools || [])];
            newDiscussion.mutedSkills = [...(sourceDiscussion.mutedSkills || [])];
            newDiscussion.mutedDiagrams = [...(sourceDiscussion.mutedDiagrams || [])];
            newDiscussion.importedSkills = [...(sourceDiscussion.importedSkills || [])];
            newDiscussion.importedTools = [...(sourceDiscussion.importedTools || [])];
            newDiscussion.activeDiagrams = [...(sourceDiscussion.activeDiagrams || [])];
            newDiscussion.discussion_data_zone = sourceDiscussion.discussion_data_zone;
            newDiscussion.model = sourceDiscussion.model;
            newDiscussion.personalityId = sourceDiscussion.personalityId;

            if (sourceDiscussion.capabilities) {
                newDiscussion.capabilities = JSON.parse(JSON.stringify(sourceDiscussion.capabilities));
            }
            if (newDiscussion.capabilities) {
                newDiscussion.capabilities.mutedFiles = [...mutedFiles];
                (newDiscussion.capabilities as any).includedFiles = JSON.parse(JSON.stringify(mergedIncluded));
            }

            // Create the two alternating messages to preserve user/assistant alternation:
            // 1. User message explaining everything that was done
            // 2. Assistant message acknowledging (roger that)
            const userMsg: ChatMessage = {
                id: 'user_recap_' + Date.now(),
                role: 'user',
                content: summaryContent,
                timestamp: Date.now()
            };

            const assistantMsg: ChatMessage = {
                id: 'assistant_roger_' + (Date.now() + 1),
                role: 'assistant',
                content: "Roger that! I have reviewed and internalized everything accomplished in our previous session, including the modified files, architectural decisions, and current progress. All context and files are synchronized. What would you like us to tackle next?",
                model: newDiscussion.model || services.lollmsAPI.getModelName(),
                personalityName: 'Lollms',
                timestamp: Date.now() + 1
            };

            newDiscussion.messages = [userMsg, assistantMsg];

            await services.discussionManager.saveDiscussion(newDiscussion);

            if (provider && allTargetFiles.length > 0) {
                await provider.addFilesToContext(allTargetFiles);
            }

            await openForkedDiscussion(newDiscussion, activePanel?._panel.viewColumn);

            vscode.window.showInformationMessage(`Forked & compressed into "${newDiscussion.title}" (2 alternating messages initialized).`);
        });
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.newDiscussionFromClipboard', async (textOverride?: any) => {
        // Only use textOverride if it is strictly a string. 
        // If triggered from UI menus, VS Code passes a context object which we should ignore.
        const inputContent = (typeof textOverride === 'string') ? textOverride : await vscode.env.clipboard.readText();
        const textToUse = inputContent?.trim();

        if (!textToUse) {
            vscode.window.showWarningMessage('Your clipboard is empty or does not contain text.');
            return;
        }
        
        // autoExecute=false ensures the user can modify the prompt before calling the AI.
        await startDiscussionWithInitialPrompt(services, textToUse, getActiveWorkspace(), false);
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.deleteDiscussion', async (item: DiscussionItem) => {
        const deleteButton = { title: vscode.l10n.t('command.delete.title'), id: 'delete' };
        const confirm = await vscode.window.showWarningMessage(vscode.l10n.t('prompt.confirmDelete', item.discussion.title), { modal: true }, deleteButton);
        if (confirm?.id === 'delete') {
            const panel = ChatPanel.panels.get(item.discussion.id);
            panel?.dispose(); 
            // Also cleanup any active agents
            if (ChatPanel.activeAgents.has(item.discussion.id)) {
                ChatPanel.activeAgents.delete(item.discussion.id);
            }
            await services.discussionManager.deleteDiscussion(item.discussion.id);
            services.treeProviders.discussion?.refresh();
        }
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.renameDiscussion', async (item: DiscussionItem) => {
        if (!item?.discussion) return;
        const newTitle = await vscode.window.showInputBox({
            prompt: vscode.l10n.t('prompt.renameDiscussion', 'Enter new discussion name'),
            value: item.discussion.title
        });
        const trimmed = newTitle?.trim();
        if (!trimmed || trimmed === item.discussion.title) return;

        item.discussion.title = trimmed;
        await services.discussionManager.saveDiscussion(item.discussion);

        const panel = ChatPanel.panels.get(item.discussion.id);
        if (panel) {
            panel._panel.title = item.discussion.title;
        }
        services.treeProviders.discussion?.refresh();
    }));

    // Handled in discussion tree provider context menu or generic registry

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.generateDiscussionTitle', async (item: DiscussionItem) => {
        await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: vscode.l10n.t('progress.generatingDiscussionTitle'),
            cancellable: false
        }, async () => {
            try {
                const newTitle = await services.discussionManager.generateDiscussionTitle(item.discussion);
                if (newTitle) {
                    item.discussion.title = newTitle;
                    await services.discussionManager.saveDiscussion(item.discussion);
                    
                    const panel = ChatPanel.panels.get(item.discussion.id);
                    if (panel) {
                        panel._panel.title = item.discussion.title;
                    }
                    
                    services.treeProviders.discussion?.refresh();
                } else {
                    vscode.window.showErrorMessage("Failed to generate a title: The AI returned an empty response.");
                }
            } catch (error: any) {
                vscode.window.showErrorMessage(`Title Generation Error: ${error.message}`);
            }
        });
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.switchDiscussion', async (arg: any) => {
        // Robust ID extraction: Arg might be a string (direct call) or a DiscussionItem (tree click)
        let discussionId: string | undefined;

        if (typeof arg === 'string') {
            discussionId = arg;
        } else if (arg && typeof arg === 'object' && arg.discussion) {
            discussionId = arg.discussion.id;
        } else if (arg && typeof arg === 'object' && arg.id) {
            discussionId = arg.id;
        }

        // More aggressive cleaning: remove all leading slashes and whitespace
        const cleanId = discussionId?.trim().replace(/^\/+/, '');

        if (!cleanId) {
            Logger.error("switchDiscussion: Could not resolve discussion ID from argument", arg);
            return;
        }

        // 🛑 COGNITIVE DE-DUPLICATION SHIELD
        // If the current active panel is already displaying this exact discussion ID, 
        // simply reveal it and exit immediately to prevent redundant loading cycles.
        const existingPanel = ChatPanel.panels.get(cleanId);
        if (existingPanel) {
            // Panel already open for this discussion: reveal it as-is. The webview context is
            // retained, so its DOM and discussion state are intact — a reload would only cause
            // a spinner flicker and a redundant disk read for content we already have on screen.
            existingPanel._panel.reveal();
            // Clear any stale loader left behind by an interrupted/aborted earlier load so a
            // reveal never shows a frozen spinner.
            existingPanel._panel.webview.postMessage({ command: 'hideDiscussionLoader' });
            ChatPanel.currentPanel = existingPanel;
            return;
        }

        if (ChatPanel.currentPanel && ChatPanel.currentPanel.getCurrentDiscussion()?.id === cleanId) {
            ChatPanel.currentPanel._panel.reveal();
            ChatPanel.currentPanel._panel.webview.postMessage({ command: 'hideDiscussionLoader' });
            return;
        }

        // NEVER flash a loader on the OUTGOING panel: we are switching away from it, and nothing
        // will ever hide that overlay once the target panel takes focus. It would stay frozen on
        // "Loading discussion..." until the tab is reloaded (reproduced when opening a second
        // discussion then switching back). The incoming panel shows its own loader via loadDiscussion.

        // 1. Create or show panel (sets internal discussionId)
        const panel = ChatPanel.createOrShow(services, cleanId);
        panel._panel.reveal();

        // 2. Inject dependencies BEFORE loading
        panel.setProcessManager(services.processManager);
        panel.setContextManager(services.contextManager);
        panel.setPersonalityManager(services.personalityManager);
        panel.setHerdManager(services.herdManager); 

        // 3. Connect/Create Agent
        if (ChatPanel.activeAgents.has(cleanId)) {
            const agent = ChatPanel.activeAgents.get(cleanId)!;
            panel.setAgentManager(agent);
        } else {
            const agent = new AgentManager(
                panel, services.lollmsAPI, services.contextManager, services.gitIntegration, 
                services.discussionManager, services.extensionUri, services.codeGraphManager, services.skillsManager,
                services.toolManager,
                services.rlmDb 
            );
            agent.projectMemoryManager = services.projectMemoryManager;
            agent.personalityManager = services.personalityManager;
            agent.setProcessManager(services.processManager);
            panel.setAgentManager(agent);
        }

        // 4. Trigger the load asynchronously to ensure the webview reveals instantly without lag
        setTimeout(async () => {
            await panel.loadDiscussion();
        }, 5);
    }));


    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.quickEdit', () => {
        services.quickEditManager.triggerQuickEdit();
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.cleanEmptyDiscussions', async () => {
        const yes = vscode.l10n.t('label.yes') || "Yes";
        const prompt = vscode.l10n.t('prompt.confirmCleanEmptyDiscussions') || "Are you sure you want to delete all empty discussions?";
        
        const selection = await vscode.window.showWarningMessage(prompt, { modal: true }, yes);
        
        if (selection === yes) {
            const count = await services.discussionManager.cleanEmptyDiscussions();
            const message = vscode.l10n.t('info.cleanedEmptyDiscussions', count) || `Cleaned ${count} empty discussions.`;
            vscode.window.showInformationMessage(message);
            services.treeProviders.discussion?.refresh();
        }
    }));

    // --- GROUP MANAGEMENT ---

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.createDiscussionGroup', async () => {
        const title = await vscode.window.showInputBox({ prompt: "Enter group name", placeHolder: "e.g. Research, Project X, Debugging" });
        if (!title) return;

        const groups = await services.discussionManager.getGroups();
        const newGroup = {
            id: 'group-' + Date.now().toString(),
            title: title,
            description: '',
            timestamp: Date.now()
        };

        groups.push(newGroup);
        await services.discussionManager.saveGroups(groups);
        services.treeProviders.discussion?.refresh();
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.renameDiscussionGroup', async (item: DiscussionGroupItem) => {
        const newTitle = await vscode.window.showInputBox({ prompt: "Enter new group name", value: item.group.title });
        if (!newTitle) return;

        const groups = await services.discussionManager.getGroups();
        const group = groups.find(g => g.id === item.group.id);
        if (group) {
            group.title = newTitle;
            await services.discussionManager.saveGroups(groups);
            services.treeProviders.discussion?.refresh();
        }
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.deleteDiscussionGroup', async (item: DiscussionGroupItem) => {
        const confirm = await vscode.window.showWarningMessage(
            `Delete group "${item.group.title}"? Discussions inside will be moved to the root list.`,
            { modal: true }, "Delete"
        );
        if (confirm === "Delete") {
            await services.discussionManager.deleteGroup(item.group.id);
            services.treeProviders.discussion?.refresh();
        }
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.moveDiscussionToGroup', async (item: DiscussionItem) => {
        const groups = await services.discussionManager.getGroups();
        
        const options = [
            { label: "$(archive) (No Group)", id: null },
            ...groups.map(g => ({ label: `$(folder) ${g.title}`, id: g.id }))
        ];

        const selected = await vscode.window.showQuickPick(options, { placeHolder: "Select destination group" });
        if (selected !== undefined) {
            const discussion = await services.discussionManager.getDiscussion(item.discussion.id);
            if (discussion) {
                discussion.groupId = selected.id;
                await services.discussionManager.saveDiscussion(discussion);
                services.treeProviders.discussion?.refresh();
            }
        }
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.fixAllErrors', async () => {
        const { FileRepairStudioPanel } = require('../panels/fileRepairStudioPanel');
        await FileRepairStudioPanel.createOrShowWorkspaceRepair(services.extensionUri, services);
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.showFileSearch', async () => {
        const { SearchPanel } = await import('../commands/searchPanel');
        SearchPanel.createOrShow(services.extensionUri, services.contextManager);
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.runInActiveTerminal', async (code: string) => {
        const terminal = vscode.window.activeTerminal || vscode.window.createTerminal('Lollms Terminal');
        terminal.show(false);
        terminal.sendText(code.trim(), true);
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.runScript', async (code: string, language: string, options?: { reprompt?: boolean }) => {
        const panel = ChatPanel.currentPanel;
        const workspaceFolder = getActiveWorkspace();

        if (!panel) {
            vscode.window.showErrorMessage("No active Lollms chat panel found to display execution output.");
            return;
        }

        if (!workspaceFolder) {
            vscode.window.showErrorMessage("No active workspace folder. Please open a folder to execute scripts.");
            return;
        }

        try {
            await services.scriptRunner.runScript(code, language, panel, workspaceFolder, options?.reprompt === true);
        } catch (error: any) {
            vscode.window.showErrorMessage(`Failed to run script: ${error.message}`);
        }
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.runAndMonitorApp', async (panel: ChatPanel, messageId: string) => {
        const workspaceFolder = getActiveWorkspace();
        if (!workspaceFolder) {
            vscode.window.showErrorMessage("Active workspace required to run and monitor app.");
            return;
        }

        const disc = panel.getCurrentDiscussion();
        if (!disc) return;

        const monitoredLogPaths = disc.capabilities?.monitoredLogPaths || [];

        // 1. Get project launch entry point
        let entryPoint = "main.py"; // default
        try {
            const launchPath = vscode.Uri.joinPath(workspaceFolder.uri, '.vscode', 'launch.json');
            const bytes = await vscode.workspace.fs.readFile(launchPath);
            const launch = JSON.parse(Buffer.from(bytes).toString('utf8'));
            if (launch?.configurations?.[0]?.program) {
                entryPoint = vscode.workspace.asRelativePath(launch.configurations[0].program);
            }
        } catch {}

        const ext = path.extname(entryPoint).toLowerCase();
        let cmd = "";
        if (ext === '.py') {
            cmd = `python -u "${entryPoint}"`;
        } else if (ext === '.js') {
            cmd = `node "${entryPoint}"`;
        } else if (ext === '.ts') {
            cmd = `npx ts-node "${entryPoint}"`;
        } else {
            cmd = `npm start`;
        }

        const { id: procId, controller } = services.processManager.register(disc.id, "Monitoring App Outputs...");
        panel.updateGeneratingState();

        panel.addMessageToDiscussion({
            role: 'system',
            content: `⏳ **Launching Application:** running \`${cmd}\` in stealth mode...`
        });

        try {
            // Run in background stealth mode (capturing stdout/stderr)
            const result = await services.scriptRunner['pythonExtApi'] ? 
                await runCommandInTerminal(cmd, workspaceFolder.uri.fsPath, "App Monitor", controller.signal, { stealth: true }) :
                await runCommandInTerminal(cmd, workspaceFolder.uri.fsPath, "App Monitor", controller.signal, { stealth: true });

            let output = result.output || "";

            // Check and read custom monitored log files
            let extraLogs = "";
            for (const logPath of monitoredLogPaths) {
                try {
                    const logUri = vscode.Uri.joinPath(workspaceFolder.uri, logPath);
                    const logBytes = await vscode.workspace.fs.readFile(logUri);
                    const logText = Buffer.from(logBytes).toString('utf8');
                    if (logText.trim().length > 0) {
                        extraLogs += `\n\n--- MONITORED LOG FILE: ${logPath} ---\n${logText}`;
                    }
                } catch {}
            }

            if (extraLogs) {
                output += extraLogs;
            }

            // --- INTELLIGENT LOG CLEANER & DEDUPLICATOR ---
            const cleanAndDeduplicateLogs = (text: string): string => {
                const { stripAnsiCodes } = require('../utils');
                const cleanText = stripAnsiCodes(text);
                const lines = cleanText.split(/\r?\n/);
                const uniqueLines: string[] = [];
                const counts: Record<string, number> = {};

                for (const line of lines) {
                    // Normalize line to find structural duplicates (ignore timestamps/hashes)
                    const normalizedLine = line
                        .replace(/\d{4}-\d{2}-\d{2}\s\d{2}:\d{2}:\d{2}(,\d{3})?/, '')
                        .replace(/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/, '')
                        .trim();

                    if (!normalizedLine) continue;

                    counts[normalizedLine] = (counts[normalizedLine] || 0) + 1;
                    if (counts[normalizedLine] <= 3) {
                        uniqueLines.push(line);
                    } else if (counts[normalizedLine] === 4) {
                        uniqueLines.push(`... [repeated ${counts[normalizedLine]} times] ...`);
                    }
                }

                const finalOutput = uniqueLines.join('\n');
                const CAP_LIMIT = 4000;
                if (finalOutput.length > CAP_LIMIT) {
                    return finalOutput.substring(0, CAP_LIMIT) + `\n\n... [Log tail truncated to save tokens. Total: ${finalOutput.length} characters]`;
                }
                return finalOutput;
            };

            const processedLogs = cleanAndDeduplicateLogs(output);

            const statusEmoji = result.success ? '✅' : '❌';
            const logHeader = result.success ? "App executed successfully." : "App crashed or exited with error.";

            const finalPrompt = `### 📋 APPLICATION MONITORING REPORT\n${statusEmoji} **${logHeader}**\n\n**CLEANED DIAGNOSTIC LOGS:**\n\`\`\`\n${processedLogs || '[No output or log updates detected]'}\n\`\`\`\n\nAnalyze the logs above. If there is a crash or incorrect behavior, please propose a fix.`;

            services.processManager.unregister(procId);
            panel.updateGeneratingState();

            // Automatically send the cleaned logs back to the LLM
            await panel.sendMessage({
                role: 'user',
                content: finalPrompt
            });

        } catch (e: any) {
            services.processManager.unregister(procId);
            panel.updateGeneratingState();
            vscode.window.showErrorMessage("Failed to run and monitor app: " + e.message);
        }
    }));

    context.subscriptions.push(vscode.commands.registerCommand('lollms-vs-coder.runFile', async (filePath: string) => {
        const workspaceFolder = getActiveWorkspace();
        if (!workspaceFolder) return;

        try {
            const uri = vscode.Uri.joinPath(workspaceFolder.uri, filePath);
            const doc = await vscode.workspace.openTextDocument(uri);
            const code = doc.getText();
            const language = doc.languageId;
            
            // Re-use runScript command logic
            await vscode.commands.executeCommand('lollms-vs-coder.runScript', code, language);
        } catch (e: any) {
            vscode.window.showErrorMessage(`Failed to run file ${filePath}: ${e.message}`);
        }
    }));
}
