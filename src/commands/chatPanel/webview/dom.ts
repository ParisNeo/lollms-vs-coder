import { EditorView } from "@codemirror/view";

export interface VsCodeApi {
    postMessage(message: any): void;
    getState(): any;
    setState(state: any): void;
}

export const vscode = new Proxy({} as VsCodeApi, {
    get: (target, prop) => {
        const api = (window as any).vscode;
        if (api) {
            const value = api[prop as keyof VsCodeApi];
            if (typeof value === 'function') {
                return value.bind(api);
            }
            return value;
        }
        return () => console.warn(`Ignored call to ${String(prop)} because API is missing.`);
    }
});

export interface ResponseProfile {
    id: string;
    name: string;
    description: string;
    systemPrompt: string;
    prefix?: string;
}

export interface DiscussionCapabilities {
    generationFormats: {
        fullFile: boolean;
        diff: boolean;
        aider: boolean;
    };
    allowedFormats: {
        fullFile: boolean;
        insert: boolean;
        replace: boolean;
        delete: boolean;
    };
    responseProfileId: string;
    language: string;
    voice?: string;
    explainCode: boolean;
    fileRename: boolean;
    fileDelete: boolean;
    fileSelect: boolean;
    fileReset: boolean;
    imageGen: boolean;
    enableImages: boolean;
    enableTTS?: boolean;
    enableSTT: boolean;
    webSearch: boolean;
    distillWebResults: boolean;
    antiPromptInjection: boolean;
    contextPoisoningGateEnabled?: boolean;
    contextPoisoningGateMode?: 'quarantine_and_sanitize' | 'block_suspicious' | 'prompt_user';
    contextPoisoningLlmAudit?: boolean;
    waypointInterval?: number;
    searchInCacheFirst: boolean;
    searchSources: {
        google: boolean;
        arxiv: boolean;
        wikipedia: boolean;
        stackoverflow: boolean;
        youtube: boolean;
        github: boolean;
        [key: string]: boolean;
    };
    gitWorkflow: boolean;
    herdMode: boolean;
    herdParallelGeneration: boolean;
    multiAgentMode?: boolean;
    multiAgentMaxRounds?: number;
    multiAgentMaxParallel?: number;
    multiAgentBuildOnSite?: boolean;
    thinkingMode: boolean;
    thinkingBudget?: number;
    herdOrchestratorModel?: string;
    herdParticipantModels?: string[];
    herdCriticEnabled?: boolean;
    agentMode: boolean;
    agentSecurityLevel?: 'strict' | 'guarded' | 'relaxed';
    agentAuthorizedFamilies?: string[];
    agentAllowAll?: boolean;
    agentUnauthorizedAction?: 'ask' | 'refuse';
    agentMutationCount?: number;
    debugMode: boolean;
    verifierMode: boolean;
    maxDebugSteps: number;
    autoFix: boolean;
    autoBranch: boolean;
    maxFixRetries: number;
    autoApply: boolean;
    allowCodeExecution?: boolean;
    autoExecuteScouting?: boolean;
    autoExecuteCode?: boolean;
    requireExplicitEndTag?: boolean;
    autoMaxRounds?: number;
    autoSkillMode?: boolean;
    autoToolMode?: boolean;
    disableProjectContext?: boolean;
    ttftTimeout: number;
    interTokenTimeout: number;
    contextGovernorThreshold: number;
    contextGovernorTargetThreshold?: number;
    contextGovernorMaxRounds?: number;
    librarianDebateTurns?: number;
    contextGovernorPermanentPruning?: boolean;
    contextGovernorCropHistory?: boolean;
    selectedFolders?: string[];
    contextAggression: 'respect' | 'none' | 'minimal' | 'signatures';
    clipboardInsertRole: 'user' | 'assistant';
    monitoredLogPaths?: string[]; // Custom log files to monitor
    profileType?: 'vibe' | 'agentic';
    sparqlEnabled?: boolean; // Control background code graph indexing
    grepEnabled?: boolean;   // Control background ripgrep indexing
    enableTemperature?: boolean; // Enabled state for custom temperature override
    temperature?: number;
    enableMaxTokens?: boolean; // Enabled state for max generation tokens override
    maxTokens?: number;
    reasoningEffort?: 'none' | 'low' | 'medium' | 'high' | 'max';
    mutedFiles?: string[];
    userPreferences?: string;
    userPreferenceProfileId?: string;
    isExport?: boolean;
    forceFullCode?: boolean;
    addPedagogicalInstruction?: boolean;
    forceFullCodePath?: boolean;
    useImageModeForDocs?: boolean;
    herdPreAnswerCount?: number;
    herdPostAnswerCount?: number;
    gitAutoWorkflow?: boolean;
    tokenEconomyMode?: boolean;
    sparseMode?: boolean;
    fastMode?: boolean;
    ignoreContextSize?: boolean;
    guiState?: {
        agentBadge: boolean;
        debugBadge: boolean;
        autoContextBadge: boolean;
        herdBadge: boolean;
        webSearchBadge?: boolean;
        autoSkillBadge?: boolean;
    };
    [key: string]: any;
}

export const state: {
    searchMatches: HTMLElement[],
    currentMatchIndex: number,
    isInspectorEnabled: boolean,
    streamingMessages: { [key: string]: { buffer: string, timer: any } },
    isGenerating: boolean,
    isHudExpanded: boolean,
    isLlmHistoryView?: boolean,
    appliedState: Record<string, Record<number, number[]>>, // Persistent applied hunks
    failedPatches: Record<string, Record<string, { error: string; filePath: string }>>, // Failed hunks/files per messageId
    excludedPatches: Record<string, Set<string>>, // Excluded hunks/files from Apply All per messageId
    matrixStats: Record<string, { tree: number, files: number }>, // Per-folder token stats
    usageData: { project: any[], extra: any[] },
    currentUsageSort: { column: 'name' | 'tokens', direction: 'asc' | 'desc' },
    lastContextData: { context: string, files: (string | { path: string, tokens?: number, state?: string })[], skills: any[], tools: any[], diagrams: any[], briefing: string, skillIds?: string[], mutedFiles?: string[], governorReport?: string } | null,
    fileTokensMap: Record<string, number>,
    fileMtimeMap: Record<string, number>,
    workspaceFiles: string[],
    showUnloadedFiles: boolean,
    fileSortOrder: 'heavy-to-light' | 'light-to-heavy' | 'name' | 'modified' | 'tree' | 'visible-first' | 'muted-first',
    capabilities: DiscussionCapabilities | null,
    currentBranch: string,
    lastCommitHash: string,
    currentPersonalityId: string,
    currentModelName: string,
    models: any[],
    personalities: any[],
    agentProfiles: any[],
    mutedFiles: string[],
    mutedTools: string[],
    mutedSkills: string[],
    mutedDiagrams: string[],
    wizardMutedFiles?: string[],
    governorCaller?: 'chat' | 'wizard',
    profiles: any[],
    userPreferenceProfiles: any[],
    pendingImages: { name: string; data: string }[],
    lastTokenMetrics?: {
        totalTokens: number;
        contextSize: number;
        isApproximate?: boolean;
        segments?: Record<string, number>;
    }
} = {
    isHudExpanded: false,
    isLlmHistoryView: false,
    searchMatches: [],
    currentMatchIndex: -1,
    isInspectorEnabled: false,
    streamingMessages: {},
    isGenerating: false,
    appliedState: {},
    failedPatches: {},
    excludedPatches: {},
    searchScope: 'discussion', // 'discussion' (default: text/prose only) | 'all' (includes code/files)
    usageData: { project: [], extra: [] },
    currentUsageSort: { column: 'tokens', direction: 'desc' }, // Default to biggest first
    lastContextData: { context: "", files: [], skills: [], tools: [], diagrams: [], briefing: "" },
    fileTokensMap: {},
    fileMtimeMap: {},
    workspaceFiles: [],
    showUnloadedFiles: false,
    fileSortOrder: (typeof localStorage !== 'undefined' ? (localStorage.getItem('lollms_file_sort_order') as any) : null) || 'heavy-to-light',
    capabilities: null,
    currentBranch: '',
    lastCommitHash: '',
    currentPersonalityId: 'default_coder',
    currentModelName: 'Loading...',
    models: [],
    personalities: [],
    agentProfiles: [],
    mutedFiles: [],
    mutedTools: [],
    mutedSkills: [],
    mutedDiagrams: [],
    profiles: [],
    userPreferenceProfiles: [],
    pendingImages: []
};

// Global attachment for decoupled sub-plugins and event listeners
(window as any).state = state;

export const dom = {
    get personalitySelector() { return document.getElementById('personality-selector') as HTMLSelectElement; },
    get messagesDiv() { return document.getElementById('messages') as HTMLDivElement; },
    get chatMessagesContainer() { return document.getElementById('chat-messages-container') as HTMLDivElement; },
    get agentPlanZone() { return document.getElementById('agent-plan-zone') as HTMLDivElement; },
    get planResizer() { return document.getElementById('plan-resizer') as HTMLDivElement; },
    get chatContentWrapper() { return document.querySelector('.chat-content-wrapper') as HTMLDivElement; },
    get thinkingIndicator() { return document.getElementById('thinking-indicator') as HTMLDivElement; },
    get webSearchIndicator() { return document.getElementById('websearch-indicator') as HTMLDivElement; },
    get messageInput() { return document.getElementById('messageInput') as HTMLTextAreaElement; },
    get sendButton() { return document.getElementById('sendButton') as HTMLButtonElement; },
    get stopButton() { return document.getElementById('stopButton') as HTMLButtonElement; },
    get moreActionsButton() { return document.getElementById('moreActionsButton') as HTMLButtonElement; },
    get moreActionsMenu() { return document.getElementById('more-actions-menu') as HTMLDivElement; },
    get attachButton() { return document.getElementById('attachButton') as HTMLButtonElement; },
    get importSkillsButton() { return document.getElementById('importSkillsButton') as HTMLButtonElement; },
    get copyFullPromptButton() { return document.getElementById('copyFullPromptButton') as HTMLButtonElement; },
    get copyHistoryButton() { return document.getElementById('copyHistoryButton') as HTMLButtonElement; },
    get copySystemPromptButton() { return document.getElementById('copySystemPromptButton') as HTMLButtonElement; },
    get copyTreeAndContentButton() { return document.getElementById('copyTreeAndContentButton') as HTMLButtonElement; },
    get executeButton() { return document.getElementById('executeButton') as HTMLButtonElement; },
    get setEntryPointButton() { return document.getElementById('setEntryPointButton') as HTMLButtonElement; },
    get debugRestartButton() { return document.getElementById('debugRestartButton') as HTMLButtonElement; },
    get showDebugLogButton() { return document.getElementById('showDebugLogButton') as HTMLButtonElement; },
    get fileInput() { return document.getElementById('fileInput') as HTMLInputElement; },
    
    get agentModeCheckbox() { return document.getElementById('agentModeCheckbox') as HTMLInputElement; },
    get dynamicModeCheckbox() { return document.getElementById('dynamicModeCheckbox') as HTMLInputElement; },
    get testModeCheckbox() { return document.getElementById('testModeCheckbox') as HTMLInputElement; },
    get docsModeCheckbox() { return document.getElementById('docsModeCheckbox') as HTMLInputElement; },
    get contextAggressionSelect() { return document.getElementById('modal-context-aggression') as HTMLSelectElement; },
    get herdModeCheckbox() { return document.getElementById('herdModeCheckbox') as HTMLInputElement; },
    get activeBadges() { return document.getElementById('active-badges') as HTMLDivElement; },
    
    get subMenuTriggers() { return document.querySelectorAll('.has-submenu'); },
    get backButtons() { return document.querySelectorAll('.back-btn'); },
    
    get modelSelector() { return document.getElementById('model-selector') as HTMLSelectElement; },
    get refreshModelsBtn() { return document.getElementById('refresh-models-btn') as HTMLButtonElement; },
    get contextContainer() { return document.getElementById('context-container') as HTMLDivElement; },
    get attachmentsContainer() { return document.getElementById('attachments-container') as HTMLDivElement; },
    get welcomeMessage() { return document.getElementById('welcome-message') as HTMLDivElement; },
    get scrollToBottomBtn() { return document.getElementById('scrollToBottomBtn') as HTMLButtonElement; },
    get usageModal() { return document.getElementById('usage-modal') as HTMLDivElement; },
    get usageListContainer() { return document.getElementById('usage-list-container') as HTMLDivElement; },
    get usageCloseBtn() { return document.getElementById('usage-close-btn') as HTMLSpanElement; },
    get usageRefreshBtn() { return document.getElementById('usage-refresh-btn') as HTMLButtonElement; },
    get tokenProgressBar() { return document.getElementById('token-progress-bar') as HTMLDivElement; },
    get tokenProgressContainer() { return document.getElementById('token-progress-container') as HTMLDivElement; },
    get tokenCountLabel() { return document.getElementById('token-count-label') as HTMLSpanElement; },
    get refreshContextBtn() { return document.getElementById('refresh-context-btn') as HTMLButtonElement; },
    get cancelTokensBtn() { return document.getElementById('cancel-tokens-btn') as HTMLButtonElement; },
    get contextStatusContainer() { return document.getElementById('context-status-container') as HTMLDivElement; },
    get contextLoadingSpinner() { return document.getElementById('context-loading-spinner') as HTMLDivElement; },
    get searchBar() { return document.getElementById('search-bar') as HTMLDivElement; },
    get searchButton() { return document.getElementById('searchButton') as HTMLButtonElement; },
    get searchInput() { return (document.getElementById('hud-search-input') || document.getElementById('searchInput')) as HTMLInputElement; },
    get searchResultsCount() { return (document.getElementById('hud-search-count') || document.getElementById('search-results-count')) as HTMLSpanElement; },
    get searchPrevBtn() { return (document.getElementById('hud-search-prev') || document.getElementById('search-prev')) as HTMLButtonElement; },
    get searchNextBtn() { return (document.getElementById('hud-search-next') || document.getElementById('search-next')) as HTMLButtonElement; },
    get searchCloseBtn() { return (document.getElementById('hud-search-clear') || document.getElementById('search-close')) as HTMLButtonElement; },
    get hudSearchInput() { return document.getElementById('hud-search-input') as HTMLInputElement; },
    get hudSearchCount() { return document.getElementById('hud-search-count') as HTMLSpanElement; },
    get hudSearchPrev() { return document.getElementById('hud-search-prev') as HTMLButtonElement; },
    get hudSearchNext() { return document.getElementById('hud-search-next') as HTMLButtonElement; },
    get hudSearchClear() { return document.getElementById('hud-search-clear') as HTMLButtonElement; },
    get hudSearchAllBtn() { return document.getElementById('hud-search-all-btn') as HTMLButtonElement; },
    get discussionToolsButton() { return document.getElementById('discussionToolsButton') || document.getElementById('discussion-tools-btn'); },
    get agentToolsButton() { return document.getElementById('agentToolsButton') || document.getElementById('agent-tools-btn'); },
    get agentSettingsModal() { return document.getElementById('agent-settings-modal') as HTMLDivElement; },
    get toolsModal() { return document.getElementById('agent-settings-modal') as HTMLDivElement; },
    get discussionToolsModal() { return document.getElementById('discussion-tools-modal') as HTMLDivElement; },
    get closeAgentSettingsModal() { return document.getElementById('close-agent-settings-modal') as HTMLSpanElement; },
    get closeToolsModal() { return document.getElementById('close-agent-settings-modal') as HTMLSpanElement; },
    get closeDiscussionToolsModal() { return document.getElementById('close-discussion-tools-modal') as HTMLSpanElement; },
    get saveToolsBtn() { return document.getElementById('save-agent-settings-btn') as HTMLButtonElement; },
    get saveDiscussionToolsBtn() { return document.getElementById('save-discussion-tools-btn') as HTMLButtonElement; },
    get toolsListDiv() { return document.getElementById('tools-list') as HTMLDivElement; },
    get attachmentPreviewArea() { return document.getElementById('attachment-preview-area') as HTMLDivElement; },
    get addDrawingButton() { return document.getElementById('addDrawingButton') as HTMLButtonElement; },
    get editorModal() { return document.getElementById('image-editor-modal') as HTMLDivElement; },
    get editorCanvas() { return document.getElementById('image-editor-canvas') as HTMLCanvasElement; },
    get editorSaveBtn() { return document.getElementById('editor-save') as HTMLButtonElement; },
    get editorCancelBtn() { return document.getElementById('editor-cancel') as HTMLButtonElement; },
    get editorClearBtn() { return document.getElementById('editor-clear') as HTMLButtonElement; },
    get editorTextInput() { return document.getElementById('canvas-text-input') as HTMLInputElement; },
    get toolWebcam() { return document.getElementById('tool-webcam') as HTMLButtonElement; },
    get webcamContainer() { return document.getElementById('webcam-container') as HTMLDivElement; },
    get webcamFeed() { return document.getElementById('webcam-feed') as HTMLVideoElement; },
    get webcamCaptureBtn() { return document.getElementById('webcam-capture') as HTMLButtonElement; },
    get webcamCancelBtn() { return document.getElementById('webcam-cancel') as HTMLButtonElement; },
    get addUserMessageBtn() { return document.getElementById('add-user-message-btn') as HTMLButtonElement; },
    get addAiMessageBtn() { return document.getElementById('add-ai-message-btn') as HTMLButtonElement; },
    get fastModeInputBtn() { return document.getElementById('fastModeInputBtn') as HTMLButtonElement; },
    get toggleReasoningEffortBtn() { return document.getElementById('toggleReasoningEffortBtn') as HTMLButtonElement; },
    get inputReasoningEffortContainer() { return document.getElementById('inputReasoningEffortContainer') as HTMLDivElement; },
    get reasoningEffortSelector() { return document.getElementById('reasoning-effort-select') as HTMLSelectElement; },
    get capReasoningEffort() { return document.getElementById('cap-reasoningEffort') as HTMLSelectElement; },
    get tempSlider() { return document.getElementById('temp-slider') as HTMLInputElement; },
    get tempValDisplay() { return document.getElementById('temp-val-display') as HTMLDivElement; },
    get toggleTempSliderBtn() { return document.getElementById('toggleTempSliderBtn') as HTMLButtonElement; },
    get inputTempContainer() { return document.getElementById('inputTempContainer') as HTMLDivElement; },
    get maxTokensSlider() { return document.getElementById('max-tokens-slider') as HTMLInputElement; },
    get maxTokensValDisplay() { return document.getElementById('max-tokens-val-display') as HTMLDivElement; },
    get toggleMaxTokensSliderBtn() { return document.getElementById('toggleMaxTokensSliderBtn') as HTMLButtonElement; },
    get inputMaxTokensContainer() { return document.getElementById('inputMaxTokensContainer') as HTMLDivElement; },
    get copyContextButton() { return document.getElementById('copyContextButton') as HTMLButtonElement; },
    get statusLabel() { return document.getElementById('status-label') as HTMLDivElement; },
    get hudMatrixBtn() { return document.getElementById('hud-matrix-btn') as HTMLButtonElement; },
    get statusText() { return document.getElementById('status-text') as HTMLSpanElement; },
    get statusSpinner() { return document.getElementById('status-spinner') as HTMLDivElement; },
    get tokenCountingOverlay() { return document.getElementById('token-counting-overlay') as HTMLDivElement; },
    get tokenCountingText() { return document.querySelector('#token-counting-overlay span') as HTMLSpanElement; },
    get inputAreaWrapper() { return document.querySelector('.input-area-wrapper') as HTMLDivElement; },
    get inputArea() { return document.querySelector('.input-area') as HTMLDivElement; },
    get generatingOverlay() { return document.getElementById('generating-overlay') as HTMLDivElement; },
    get activeToolsIndicator() { return document.getElementById('active-tools-indicator') as HTMLDivElement; },
    
    get capUserPreferences() { return document.getElementById('cap-userPreferences') as HTMLTextAreaElement; },
    get capPreferencesProfile() { return document.getElementById('cap-preferences-profile') as HTMLSelectElement; },
    get capSavePrefProfileBtn() { return document.getElementById('cap-save-pref-profile-btn') as HTMLButtonElement; },
    get capContextGovernorCropHistory() { return document.getElementById('cap-contextGovernorCropHistory') as HTMLInputElement; },
    get capForceFullCode() { return document.getElementById('cap-forceFullCode') as HTMLInputElement; },
    get capAllowFullFallback() { return document.getElementById('cap-allowFullFallback') as HTMLInputElement; },
    get capExplainCode() { return document.getElementById('cap-explainCode') as HTMLInputElement; },
    get capAutoFix() { return document.getElementById('cap-autoFix') as HTMLInputElement; },
    get capAutoApply() { return document.getElementById('cap-autoApply') as HTMLInputElement; },
    get capAutoBranch() { return document.getElementById('cap-autoBranch') as HTMLInputElement; },
    get capAddPedagogicalInstruction() { return document.getElementById('cap-addPedagogicalInstruction') as HTMLInputElement; },
    get capForceFullCodePath() { return document.getElementById('cap-forceFullCodePath') as HTMLInputElement; },
    get capProjectMemory() { return document.getElementById('cap-projectMemoryEnabled') as HTMLInputElement; },
    get capDebugMode() { return document.getElementById('cap-debugMode') as HTMLInputElement; },
    get capMaxDebugSteps() { return document.getElementById('cap-maxDebugSteps') as HTMLInputElement; },
    get capClipboardRole() { return document.getElementById('cap-clipboardInsertRole') as HTMLSelectElement; },

    get allowedFormats() { return document.querySelector('.checkbox-grid') as HTMLElement; },
    get fmtFullFile() { return document.getElementById('fmt-fullFile') as HTMLInputElement; },

    get fmtInsert() { return document.getElementById('fmt-insert') as HTMLInputElement; },
    get fmtReplace() { return document.getElementById('fmt-replace') as HTMLInputElement; },
    get fmtDelete() { return document.getElementById('fmt-delete') as HTMLInputElement; },

    get capFileRename() { return document.getElementById('cap-fileRename') as HTMLInputElement; },
    get capFileDelete() { return document.getElementById('cap-fileDelete') as HTMLInputElement; },
    get capFileSelect() { return document.getElementById('cap-fileSelect') as HTMLInputElement; },
    get capFileReset() { return document.getElementById('cap-fileReset') as HTMLInputElement; },

    get capImageGen() { return document.getElementById('cap-imageGen') as HTMLInputElement; },
    get capEnableImages() { return document.getElementById('cap-enableImages') as HTMLInputElement; },
    get capUseImageModeForDocs() { return document.getElementById('cap-useImageModeForDocs') as HTMLInputElement; },
    get capWebSearch() { return document.getElementById('cap-webSearch') as HTMLInputElement; },
    get capDistillWebResults() { return document.getElementById('cap-distillWebResults') as HTMLInputElement; },
    get capAntiPromptInjection() { return document.getElementById('cap-antiPromptInjection') as HTMLInputElement; },
    get capSearchInCacheFirst() { return document.getElementById('cap-searchInCacheFirst') as HTMLInputElement; },
    get capArxivSearch() { return document.getElementById('cap-arxivSearch') as HTMLInputElement; },
    get capGitWorkflow() { return document.getElementById('cap-gitWorkflow') as HTMLInputElement; },
    get capIncludeGitInfo() { return document.getElementById('cap-includeGitInfo') as HTMLInputElement; },
    get capGitWorkflowContainer() { return document.getElementById('cap-gitWorkflowContainer') as HTMLDivElement; },

    get modeFunMode() { return document.getElementById('mode-funMode') as HTMLInputElement; },
    get inputAreaWrapperDiv() { return document.querySelector('.input-area-wrapper') as HTMLDivElement; },

    get capHerdMode() { return document.getElementById('cap-herdMode') as HTMLInputElement; },
    get capHerdRounds() { return document.getElementById('cap-herdRounds') as HTMLInputElement; },
    get capHerdPreCount() { return document.getElementById('cap-herdPreCount') as HTMLInputElement; },
    get capHerdPostCount() { return document.getElementById('cap-herdPostCount') as HTMLInputElement; },
    get capHerdOrchestrator() { return document.getElementById('cap-herdOrchestrator') as HTMLSelectElement; },
    get capHerdParticipants() { return document.getElementById('herd-models-list') as HTMLDivElement; },
    get capHerdCritic() { return document.getElementById('cap-herdCritic') as HTMLInputElement; },
    get capHerdParallelGeneration() { return document.getElementById('cap-herdParallelGeneration') as HTMLInputElement; },
    get herdConfigSection() { return document.getElementById('herd-config-section') as HTMLDivElement; },
    get herdModelsList() { return document.getElementById('herd-models-list') as HTMLDivElement; },

    get gitBadgeWrapper() { return document.getElementById('git-badge-wrapper') as HTMLDivElement; },
    get gitMenu() { return document.getElementById('git-menu') as HTMLDivElement; },
    get gitMenuCommit() { return document.getElementById('git-menu-commit') as HTMLDivElement; },
    get gitMenuBranch() { return document.getElementById('git-menu-branch') as HTMLDivElement; },
    get gitMenuMerge() { return document.getElementById('git-menu-merge') as HTMLDivElement; },
    get gitMenuRevert() { return document.getElementById('git-menu-revert') as HTMLDivElement; },

    get stagingModal() { return document.getElementById('staging-modal') as HTMLDivElement; },
    get stagingList() { return document.getElementById('staging-list') as HTMLDivElement; },
    get stagingNextBtn() { return document.getElementById('staging-next-btn') as HTMLButtonElement; },
    get stagingCloseBtn() { return document.getElementById('staging-close-btn') as HTMLSpanElement; },

    get commitModal() { return document.getElementById('commit-modal') as HTMLDivElement; },
    get commitMessageInput() { return document.getElementById('commit-message-input') as HTMLTextAreaElement; },
    get commitConfirmBtn() { return document.getElementById('commit-confirm-btn') as HTMLButtonElement; },
    get commitCancelBtn() { return document.getElementById('commit-cancel-btn') as HTMLButtonElement; },

    get historyModal() { return document.getElementById('history-modal') as HTMLDivElement; },
    get historyList() { return document.getElementById('history-list') as HTMLDivElement; },
    get historyCloseBtn() { return document.getElementById('history-close-btn') as HTMLButtonElement; },

    // File Search Modal
    get fileSearchModal() { return document.getElementById('file-search-modal') as HTMLDivElement; },
    get fileSearchInput() { return document.getElementById('file-search-input') as HTMLInputElement; },
    get fileSearchResults() { return document.getElementById('file-search-results') as HTMLDivElement; },
    get fileSearchAddBtn() { return document.getElementById('file-search-add-btn') as HTMLButtonElement; },
    get fileSearchCloseBtn() { return document.getElementById('file-search-close-btn') as HTMLSpanElement; },
    get fileSearchSelectAll() { return document.getElementById('file-search-select-all') as HTMLInputElement; },

    // Governor Filter Modal Elements
    get governorFilterModal() { return document.getElementById('governor-filter-modal') as HTMLDivElement; },
    get governorFilterBtn() { return document.getElementById('governor-filter-btn') as HTMLButtonElement; },
    get governorFilterPrompt() { return document.getElementById('governor-filter-prompt') as HTMLTextAreaElement; },
    get governorFilterRunBtn() { return document.getElementById('governor-filter-run-btn') as HTMLButtonElement; },
    get governorFilterCancelBtn() { return document.getElementById('governor-filter-cancel-btn') as HTMLButtonElement; },
    get governorFilterCloseBtn() { return document.getElementById('governor-filter-close-btn') as HTMLSpanElement; },
    get governorValidateBtn() { return document.getElementById('governor-validate-btn') as HTMLButtonElement; },
    get govChatMessages() { return document.getElementById('gov-chat-messages') as HTMLDivElement; },
    get govStepIndicator() { return document.getElementById('gov-step-indicator') as HTMLDivElement; },
    get govStepText() { return document.getElementById('gov-step-text') as HTMLSpanElement; },
    get govFileFilterInput() { return document.getElementById('gov-file-filter-input') as HTMLInputElement; },
    get govFilesList() { return document.getElementById('gov-files-list') as HTMLDivElement; },
    get govActiveCount() { return document.getElementById('gov-active-count') as HTMLSpanElement; },
    get govMutedCount() { return document.getElementById('gov-muted-count') as HTMLSpanElement; },
    get govTokenLoadLabel() { return document.getElementById('gov-token-load-label') as HTMLSpanElement; },
    get govTopStats() { return document.getElementById('gov-top-stats') as HTMLSpanElement; },
    get govIgnoreContextSize() { return document.getElementById('gov-ignore-context-size') as HTMLInputElement; },
    get capIgnoreContextSize() { return document.getElementById('cap-ignoreContextSize') as HTMLInputElement; },
    get govFooterSummary() { return document.getElementById('gov-footer-summary') as HTMLSpanElement; },
    get govClearChatBtn() { return document.getElementById('gov-clear-chat-btn') as HTMLButtonElement; },
    get govSaveCurrentPresetBtn() { return document.getElementById('gov-save-current-preset-btn') as HTMLButtonElement; },
    get govUnmuteAllBtn() { return document.getElementById('gov-unmute-all-btn') as HTMLButtonElement; },
    get govMuteAllBtn() { return document.getElementById('gov-mute-all-btn') as HTMLButtonElement; },
    get hudVisibilityPresetSelect() { return document.getElementById('hud-visibility-preset-select') as HTMLSelectElement; },
    get modalVisibilityPresetSelect() { return document.getElementById('modal-visibility-preset-select') as HTMLSelectElement; },
    get modalApplyPresetBtn() { return document.getElementById('modal-apply-preset-btn') as HTMLButtonElement; },
    get modalDeletePresetBtn() { return document.getElementById('modal-delete-preset-btn') as HTMLButtonElement; },

    // Skills Modal Elements
    get skillsModal() { return document.getElementById('skills-modal') as HTMLDivElement; },
    get skillsSearchInput() { return document.getElementById('skills-search-input') as HTMLInputElement; },
    get skillsTreeContainer() { return document.getElementById('skills-tree-container') as HTMLDivElement; },
    get skillsImportBtn() { return document.getElementById('skills-import-btn') as HTMLButtonElement; },
    get skillsCloseBtn() { return document.getElementById('skills-close-btn') as HTMLSpanElement; },

    // Web Discovery
    get customExternalTextModal() { return document.getElementById('custom-external-text-modal') as HTMLDivElement; },
    get webContextBtn() { return document.getElementById('web-context-btn') as HTMLButtonElement; },
    get webModal() { return document.getElementById('web-modal') as HTMLDivElement; },
    get webModalCloseBtn() { return document.getElementById('web-modal-close-btn') as HTMLSpanElement; },
    get webTabBtns() { return document.querySelectorAll('.web-tab-btn'); },
    get webTabContents() { return document.querySelectorAll('.web-tab-content'); },
    get webSubmitBtns() { return document.querySelectorAll('.web-submit-btn'); },

    // Mission Briefing Modal
    get missionBriefingModal() { return document.getElementById('mission-briefing-modal') as HTMLDivElement; },
    get missionBriefingCloseBtn() { return document.getElementById('mission-briefing-close-btn') as HTMLSpanElement; },
    get briefingUploadBtn() { return document.getElementById('briefing-upload-btn') as HTMLButtonElement; },
    get briefingClipboardBtn() { return document.getElementById('briefing-clipboard-btn') as HTMLButtonElement; },
    get briefingContentInput() { return document.getElementById('briefing-content-input') as HTMLTextAreaElement; },
    get briefingDnaPreview() { return document.getElementById('briefing-dna-preview') as HTMLDivElement; },
    get briefingClearBtn() { return document.getElementById('briefing-clear-btn') as HTMLButtonElement; },
    get briefingSaveBtn() { return document.getElementById('briefing-save-btn') as HTMLButtonElement; },

    // Global Discussion Search
    get discussionSearchModal() { return document.getElementById('discussion-search-modal') as HTMLDivElement; },
    get discussionSearchInput() { return document.getElementById('discussion-search-input') as HTMLInputElement; },
    get discussionSearchRunBtn() { return document.getElementById('discussion-search-run-btn') as HTMLButtonElement; },
    get discussionSearchResults() { return document.getElementById('discussion-search-results') as HTMLDivElement; },
    get discussionSearchCloseBtn() { return document.getElementById('discussion-search-close-btn') as HTMLSpanElement; },

    // Raw Code Preview
    get rawCodeModal() { return document.getElementById('raw-code-modal') as HTMLDivElement; },
    get rawCodeDisplay() { return document.getElementById('raw-code-display') as HTMLElement; },
    get rawCodeFilename() { return document.getElementById('raw-code-filename') as HTMLElement; },
    get rawCodeCloseBtn() { return document.getElementById('raw-code-close-btn') as HTMLSpanElement; },
    get rawSearchInput() { return document.getElementById('raw-search-input') as HTMLInputElement; },
    get rawSearchCount() { return document.getElementById('raw-search-count') as HTMLElement; },
    get rawSearchPrev() { return document.getElementById('raw-search-prev') as HTMLButtonElement; },
    get rawSearchNext() { return document.getElementById('raw-search-next') as HTMLButtonElement; },
    get copySearchBtn() { return document.getElementById('copy-search-btn') as HTMLButtonElement; },
    get copyReplaceBtn() { return document.getElementById('copy-replace-btn') as HTMLButtonElement; },
    get copyRawBtn() { return document.getElementById('copy-raw-btn') as HTMLButtonElement; },
    get rawFixAiBtn() { return document.getElementById('raw-fix-ai-btn') as HTMLButtonElement; },
    get rawApplyHunkBtn() { return document.getElementById('raw-apply-hunk-btn') as HTMLButtonElement; },
    get markAppliedBtn() { return document.getElementById('mark-applied-btn') as HTMLButtonElement; },
    get searchSelectionBtn() { return document.getElementById('search-selection-btn') as HTMLButtonElement; },
    get rawSearchResultsMini() { return document.getElementById('raw-search-results') as HTMLDivElement; },
    get bulkDeleteSkillsRunBtn() { return document.getElementById('bulk-delete-skills-run-btn') as HTMLButtonElement; },
    get bulkDeleteSkillsList() { return document.getElementById('bulk-delete-skills-list') as HTMLDivElement; },

    // Context Viewer Modal
    get contextViewerModal() { return document.getElementById('context-viewer-modal') as HTMLDivElement; },
    get contextViewerDisplay() { return document.getElementById('context-viewer-display') as HTMLDivElement; },
    get contextViewerTitle() { return document.getElementById('context-viewer-title') as HTMLElement; },
    get contextViewerCloseBtn() { return document.getElementById('context-viewer-close-btn') as HTMLSpanElement; },
    get contextViewerCopyBtn() { return document.getElementById('context-viewer-copy-btn') as HTMLButtonElement; },
    get contextViewerDoneBtn() { return document.getElementById('context-viewer-done-btn') as HTMLButtonElement; },

    // Workspace Matrix Modal
    get matrixModal() { return document.getElementById('workspace-matrix-modal') as HTMLDivElement; },
    get matrixRowsContainer() { return document.getElementById('matrix-rows-container') as HTMLDivElement; },
    get matrixCloseBtn() { return document.getElementById('matrix-close-btn') as HTMLSpanElement; },
    get matrixDoneBtn() { return document.getElementById('matrix-done-btn') as HTMLButtonElement; },

    // New Discussion Wizard Modal
    get wizardModal() { return document.getElementById('new-discussion-wizard-modal') as HTMLDivElement; },
    get wizardTitle() { return document.getElementById('wizard-title') as HTMLInputElement; },
    get wizardPrompt() { return document.getElementById('wizard-prompt') as HTMLTextAreaElement; },
    get wizardPersonality() { return document.getElementById('wizard-personality') as HTMLSelectElement; },
    get wizardProfile() { return document.getElementById('wizard-profile') as HTMLSelectElement; },
    get wizardPreferencesProfile() { return document.getElementById('wizard-preferences-profile') as HTMLSelectElement; },
    get wizardUserPreferences() { return document.getElementById('wizard-user-preferences') as HTMLTextAreaElement; },
    get wizardSavePrefProfileBtn() { return document.getElementById('wizard-save-pref-profile-btn') as HTMLButtonElement; },
    get wizardMatrixContainer() { return document.getElementById('wizard-matrix-container') as HTMLDivElement; },
    get wizardGovernorBtn() { return document.getElementById('wizard-governor-btn') as HTMLButtonElement; },
    get wizardGovernorStatus() { return document.getElementById('wizard-governor-status') as HTMLDivElement; },
    get wizardGovernorStatusText() { return document.getElementById('wizard-governor-status-text') as HTMLSpanElement; },
    get wizardGovernorClearBtn() { return document.getElementById('wizard-governor-clear-btn') as HTMLButtonElement; },
    get wizardCancelBtn() { return document.getElementById('wizard-cancel-btn') as HTMLButtonElement; },
    get wizardSubmitBtn() { return document.getElementById('wizard-submit-btn') as HTMLButtonElement; },
    get wizardReasoningEffort() { return document.getElementById('wizard-reasoning-effort') as HTMLSelectElement; },
    get wizardFastMode() { return document.getElementById('wizard-fast-mode') as HTMLInputElement; }
};
