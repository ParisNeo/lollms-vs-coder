import * as vscode from 'vscode';
import { LollmsAPI, LollmsConfig } from '../lollmsAPI';
import { Logger } from '../logger';
import { ProcessManager } from '../processManager';
import { PersonalityManager } from '../personalityManager';
import { HerdParticipant, DynamicModelEntry, ResponseProfile } from '../utils';
import * as path from 'path';

export class SettingsPanel {
  public static currentPanel: SettingsPanel | undefined;
  private readonly _panel: vscode.WebviewPanel;
  private readonly _extensionUri: vscode.Uri;
  private readonly _lollmsAPI: LollmsAPI;
  private readonly _processManager: ProcessManager;
  private readonly _personalityManager: PersonalityManager;
  private _disposables: vscode.Disposable[] = [];
  private _isDisposed = false;
  
  private _pendingConfig = {
    apiKey: '',
    apiUrl: '',
    backendType: 'lollms',
    useLollmsExtensions: true,
    modelName: '',
    ttiModelName: '',
    dreamModelName: '',
    dreamMode: 'llm',
    idleDreamMinutes: 30,
    autoDream: false,
    dreamSchedule: '01:00',
    discussionDefaults: {} as any,
    architectModelName: '',
    judgeModelName: '',
    titlingModelName: '',
    gitCommitModelName: '',
    surgicalModelName: '',
    summarizationModelName: '',
    graphModelName: '',
    disableSslVerification: false,
    sslCertPath: '',
    requestTimeout: 600000,
    agentMaxRetries: 1,
    verifyAndCorrectCodeBlocks: false,
    maxImageSize: 1024,
    enableCodeInspector: true,
    inspectorModelName: '',
    codeInspectorPersona: '',
    chatPersona: '',
    agentPersona: '',
    commitMessagePersona: '',
    contextFileExceptions: [] as string[],
    language: 'auto',
    contextMaxDepth: 8,
    contextGovernorMaxRounds: 20,

    connectionProfiles: [] as any[],

    // REPLACED OLD MODES WITH PROFILES
    responseProfiles: [] as ResponseProfile[],
    defaultResponseProfileId: 'balanced',

    generationFormats: {
      fullFile: true,
      diff: true,
      aider: true
    },
    allowedFileFormats: {
      fullFile: true,
      insert: true,
      replace: true,
      delete: true
    },
    
    failsafeContextSize: 8192,
    preciseTokenization: false,
    searchProvider: 'google_custom_search',
    searchApiKey: '',
    searchCx: '',
    halApiKey: '',
    scopusApiKey: '',
    autoUpdateChangelog: false,
    autoGenerateTitle: true,
    clipboardInsertRole: 'user',
    companionEnableWebSearch: false,
    companionEnableArxivSearch: false,
    userInfoName: '',
    userInfoEmail: '',
    userInfoLicense: '',
    userInfoCodingStyle: '',
    enableCodeActions: true,
    enableInlineSuggestions: false,
    mcpServers: '{}',
    herdParticipants: [] as HerdParticipant[],
    herdPreAnswerParticipants: [] as HerdParticipant[],
    herdPostAnswerParticipants: [] as HerdParticipant[],
    herdRounds: 2,
    herdDynamicMode: false,
    herdDynamicModelPool: [] as DynamicModelEntry[],
    deleteBranchAfterMerge: true,
    unstagedChangesBehavior: 'stash',
    showOs: true,
    showIp: false,
    showShells: true,
    systemCustomInfo: '',
    agentShellExecution: true,
    agentFilesystemWrite: true,
    agentFilesystemRead: true,
    agentInternetAccess: true,
    agentScreenCapture: false,
    agentWebTesting: false,
    agentUseRLM: false,
    graphZoomSensitivity: 0.5,
    graphPanningEnabled: true,
    graphZoomToCursor: true,
    distillWebResults: true,
    antiPromptInjection: true,
    searchInCacheFirst: true,
    moltbookEnable: false,
    moltbookApiKey: '',
    moltbookBotName: 'Lollms-VS-Bot',
    moltbookBotPurpose: 'An autonomous software engineering assistant integrated with VS Code.',
    developerDebugTools: false,

    // Remote Integration Settings
    remoteServerPort: 3000,
    remoteDiscordEnabled: false,
    remoteDiscordToken: '',
    remoteSlackEnabled: false,
    remoteSlackToken: '',
    remoteSlackSigningSecret: '',
    remoteAllowedUsers: [] as string[],
    remoteAdminUsers: [] as string[],
    remoteAllowedChannels: [] as string[],

    // Billing Settings
    billingEnabled: true,
    billingEnableCapping: false,
    billingBudgetCap: 10.00,
    billingRates: [] as any[],

    // Model Vision Overrides
    modelVisionOverrides: {} as Record<string, boolean>,
    autoSuppressImagesForNonVisionModels: true
  };

  public static createOrShow(extensionUri: vscode.Uri, lollmsAPI: LollmsAPI, processManager: ProcessManager, personalityManager: PersonalityManager) {
    const column = vscode.window.activeTextEditor ? vscode.window.activeTextEditor.viewColumn : undefined;

    if (SettingsPanel.currentPanel && !SettingsPanel.currentPanel._isDisposed) {
      try {
        SettingsPanel.currentPanel._panel.reveal(column);
        return;
      } catch (err) {
        Logger.warn('[ConfigView] Existing panel could not be revealed, recreating.', err);
        SettingsPanel.currentPanel.dispose();
      }
    }

    const panel = vscode.window.createWebviewPanel(
      'lollmsSettingsPanel',
      vscode.l10n.t({ message: 'Lollms VS Coder Configuration', key: 'config.title' }),
      column || vscode.ViewColumn.One,
      {
        enableScripts: true,
        localResourceRoots: [extensionUri]
      }
    );

    SettingsPanel.currentPanel = new SettingsPanel(panel, extensionUri, lollmsAPI, processManager, personalityManager);
  }

  private constructor(panel: vscode.WebviewPanel, extensionUri: vscode.Uri, lollmsAPI: LollmsAPI, processManager: ProcessManager, personalityManager: PersonalityManager) {
    this._panel = panel;
    this._extensionUri = extensionUri;
    this._lollmsAPI = lollmsAPI;
    this._processManager = processManager;
    this._personalityManager = personalityManager;

    const config = vscode.workspace.getConfiguration('lollmsVsCoder');
    this._pendingConfig.apiKey = config.get<string>('apiKey')?.trim() || '';
    this._pendingConfig.apiUrl = config.get<string>('apiUrl') || 'http://localhost:9642';
    this._pendingConfig.backendType = config.get<string>('backendType') || 'lollms';
    this._pendingConfig.useLollmsExtensions = config.get<boolean>('useLollmsExtensions') ?? true;
    this._pendingConfig.modelName = config.get<string>('modelName') || '';
    this._pendingConfig.ttiModelName = config.get<string>('ttiModelName') || '';
    this._pendingConfig.dreamModelName = config.get<string>('dreamModelName') || '';
    const memCfg = vscode.workspace.getConfiguration('lollmsVsCoder.memory');
    this._pendingConfig.dreamMode = memCfg.get<string>('dreamMode') || 'llm';
    this._pendingConfig.idleDreamMinutes = memCfg.get<number>('idleDreamMinutes') ?? 30;
    this._pendingConfig.autoDream = memCfg.get<boolean>('autoDream') ?? false;
    this._pendingConfig.dreamSchedule = memCfg.get<string>('dreamSchedule') || '01:00';
    this._pendingConfig.discussionDefaults = config.get<any>('discussionDefaults') || {};
    this._pendingConfig.architectModelName = config.get<string>('architectModelName') || '';
    this._pendingConfig.judgeModelName = config.get<string>('judgeModelName') || '';
    this._pendingConfig.titlingModelName = config.get<string>('titlingModelName') || '';
    this._pendingConfig.gitCommitModelName = config.get<string>('gitCommitModelName') || '';
    this._pendingConfig.surgicalModelName = config.get<string>('surgicalModelName') || '';
    this._pendingConfig.summarizationModelName = config.get<string>('summarizationModelName') || '';
    this._pendingConfig.graphModelName = config.get<string>('graphModelName') || '';
    this._pendingConfig.disableSslVerification = config.get<boolean>('disableSslVerification') || false;
    this._pendingConfig.sslCertPath = config.get<string>('sslCertPath') || '';
    this._pendingConfig.requestTimeout = config.get<number>('requestTimeout') || 600000;
    this._pendingConfig.agentMaxRetries = config.get<number>('agentMaxRetries') || 1;
    this._pendingConfig.verifyAndCorrectCodeBlocks = config.get<boolean>('verifyAndCorrectCodeBlocks') ?? false;
    this._pendingConfig.maxImageSize = config.get<number>('maxImageSize') || 1024;
    this._pendingConfig.enableCodeInspector = config.get<boolean>('enableCodeInspector') || true;
    this._pendingConfig.inspectorModelName = config.get<string>('inspectorModelName') || '';
    this._pendingConfig.codeInspectorPersona = config.get<string>('codeInspectorPersona') || '';
    this._pendingConfig.chatPersona = config.get<string>('chatPersona') || '';
    this._pendingConfig.agentPersona = config.get<string>('agentPersona') || '';
    this._pendingConfig.commitMessagePersona = config.get<string>('commitMessagePersona') || '';
    this._pendingConfig.contextFileExceptions = config.get<string[]>('contextFileExceptions') || [];
    this._pendingConfig.language = config.get<string>('language') || 'auto';
    this._pendingConfig.contextMaxDepth = config.get<number>('contextMaxDepth') || config.get<number>('context.maxDepth') || 8;
    this._pendingConfig.contextGovernorMaxRounds = config.get<number>('contextGovernorMaxRounds') || 20;
    
    this._pendingConfig.connectionProfiles = config.get<any[]>('connectionProfiles') || [];

    // NEW PROFILES CONFIG
    this._pendingConfig.responseProfiles = config.get<ResponseProfile[]>('responseProfiles') || [];
    this._pendingConfig.defaultResponseProfileId = config.get<string>('defaultResponseProfileId') || 'balanced';

    this._pendingConfig.failsafeContextSize = config.get<number>('failsafeContextSize') || 128000;
    this._pendingConfig.preciseTokenization = config.get<boolean>('preciseTokenization') || false;
    
    this._pendingConfig.searchProvider = config.get<string>('searchProvider') || 'google_custom_search';
    this._pendingConfig.searchApiKey = config.get<string>('searchApiKey') || '';
    this._pendingConfig.searchCx = config.get<string>('searchCx') || '';
    this._pendingConfig.autoUpdateChangelog = config.get<boolean>('autoUpdateChangelog') || false;
    this._pendingConfig.autoGenerateTitle = config.get<boolean>('autoGenerateTitle') ?? true;

    this._pendingConfig.clipboardInsertRole = config.get<string>('clipboardInsertRole') || 'user';
    
    this._pendingConfig.companionEnableWebSearch = config.get<boolean>('companion.enableWebSearch') || false;
    this._pendingConfig.companionEnableArxivSearch = config.get<boolean>('companion.enableArxivSearch') || false;
    this._pendingConfig.userInfoName = config.get<string>('userInfo.name') || '';
    this._pendingConfig.userInfoEmail = config.get<string>('userInfo.email') || '';
    this._pendingConfig.userInfoLicense = config.get<string>('userInfo.license') || 'MIT';
    this._pendingConfig.userInfoCodingStyle = config.get<string>('userInfo.codingStyle') || '';
    
    this._pendingConfig.enableCodeActions = config.get<boolean>('enableCodeActions') ?? true;
    this._pendingConfig.enableInlineSuggestions = config.get<boolean>('enableInlineSuggestions') ?? false;
    
    const mcpObj = config.get<object>('mcpServers') || {};
    this._pendingConfig.mcpServers = JSON.stringify(mcpObj, null, 2);

    this._pendingConfig.herdParticipants = config.get<HerdParticipant[]>('herdParticipants') || [];
    this._pendingConfig.herdPreAnswerParticipants = config.get<HerdParticipant[]>('herdPreAnswerParticipants') || [];
    this._pendingConfig.herdPostAnswerParticipants = config.get<HerdParticipant[]>('herdPostAnswerParticipants') || [];
    this._pendingConfig.herdRounds = config.get<number>('herdRounds') || 2;
    this._pendingConfig.herdDynamicMode = config.get<boolean>('herdDynamicMode') || false;
    this._pendingConfig.herdDynamicModelPool = config.get<DynamicModelEntry[]>('herdDynamicModelPool') || [];

    this._pendingConfig.deleteBranchAfterMerge = config.get<boolean>('git.deleteBranchAfterMerge') ?? true;
    this._pendingConfig.unstagedChangesBehavior = config.get<string>('git.unstagedChangesBehavior') || 'stash';
    this._pendingConfig.includeGitInfo = config.get<boolean>('git.includeGitInfo') ?? false;

    this._pendingConfig.showOs = config.get<boolean>('systemEnv.showOs') ?? true;
    this._pendingConfig.showIp = config.get<boolean>('systemEnv.showIp') ?? false;
    this._pendingConfig.showShells = config.get<boolean>('systemEnv.showShells') ?? true;
    this._pendingConfig.systemCustomInfo = config.get<string>('systemEnv.customInfo') || '';

    const agentPerms = config.get<any>('agent.permissions') || {};
    this._pendingConfig.agentShellExecution = agentPerms.shellExecution !== false;
    this._pendingConfig.agentFilesystemWrite = agentPerms.filesystemWrite !== false;
    this._pendingConfig.agentFilesystemRead = agentPerms.filesystemRead !== false;
    this._pendingConfig.agentInternetAccess = agentPerms.internetAccess !== false;
    this._pendingConfig.agentScreenCapture = agentPerms.screenCapture === true;
    this._pendingConfig.agentWebTesting = agentPerms.webTesting === true;
    this._pendingConfig.agentUseRLM = config.get<boolean>('agent.useRLM') || false;
    this._pendingConfig.graphZoomSensitivity = config.get<number>('graph.zoomSensitivity') || 0.5;
    this._pendingConfig.graphPanningEnabled = config.get<boolean>('graph.panningEnabled') ?? true;
    this._pendingConfig.graphZoomToCursor = config.get<boolean>('graph.zoomToCursor') ?? true;
    this._pendingConfig.distillWebResults = config.get<boolean>('distillWebResults') ?? true;
    this._pendingConfig.antiPromptInjection = config.get<boolean>('antiPromptInjection') ?? true;
    this._pendingConfig.searchInCacheFirst = config.get<boolean>('searchInCacheFirst') ?? true;

    this._pendingConfig.moltbookEnable = config.get<boolean>('moltbook.enable') || false;
    this._pendingConfig.moltbookApiKey = config.get<string>('moltbook.apiKey') || '';
    this._pendingConfig.moltbookBotName = config.get<string>('moltbook.botName') || 'Lollms-VS-Bot';
    this._pendingConfig.moltbookBotPurpose = config.get<string>('moltbook.botPurpose') || 'An autonomous software engineering assistant integrated with VS Code.';
    this._pendingConfig.developerDebugTools = config.get<boolean>('developer.debugTools') || false;

    // Billing Settings
    this._pendingConfig.billingEnabled = config.get<boolean>('billing.enabled') ?? true;
    this._pendingConfig.billingEnableCapping = config.get<boolean>('billing.enableCapping') ?? false;
    this._pendingConfig.billingBudgetCap = config.get<number>('billing.budgetCap') ?? 10.00;
    this._pendingConfig.billingRates = config.get<any[]>('billing.rates') || [];

    // Vision Support Settings
    this._pendingConfig.modelVisionOverrides = config.get<Record<string, boolean>>('modelVisionOverrides') || {};
    this._pendingConfig.autoSuppressImagesForNonVisionModels = config.get<boolean>('autoSuppressImagesForNonVisionModels') ?? true;

    // Load Remote Configuration
    this._pendingConfig.remoteServerPort = config.get<number>('remote.server.port') || 3000;
    this._pendingConfig.remoteDiscordEnabled = config.get<boolean>('remote.discord.enabled') || false;
    this._pendingConfig.remoteDiscordToken = config.get<string>('remote.discord.token') || '';
    this._pendingConfig.remoteSlackEnabled = config.get<boolean>('remote.slack.enabled') || false;
    this._pendingConfig.remoteSlackToken = config.get<string>('remote.slack.token') || '';
    this._pendingConfig.remoteSlackSigningSecret = config.get<string>('remote.slack.signingSecret') || '';
    this._pendingConfig.remoteAllowedUsers = config.get<string[]>('remote.allowedUsers') || [];
    this._pendingConfig.remoteAdminUsers = config.get<string[]>('remote.adminUsers') || [];
    this._pendingConfig.remoteAllowedChannels = config.get<string[]>('remote.allowedChannels') || [];

    this._panel.webview.html = this._getHtml(this._panel.webview, this._pendingConfig);
    this._setWebviewMessageListener(this._panel.webview);

    this._panel.onDidDispose(() => this.dispose(), null, this._disposables);

    this._personalityManager.onDidChange(() => {
        this._postMessage({ 
            command: 'updatePersonalities', 
            personalities: this._personalityManager.getPersonalities() 
        });
    }, null, this._disposables);
  }

  public dispose() {
    if (this._isDisposed) {
      return;
    }
    this._isDisposed = true;
    if (SettingsPanel.currentPanel === this) {
      SettingsPanel.currentPanel = undefined;
    }

    while (this._disposables.length) {
      const disposable = this._disposables.pop();
      if (disposable) {
        try {
          disposable.dispose();
        } catch (err) {
          Logger.warn('[ConfigView] Error disposing resource:', err);
        }
      }
    }

    try {
      this._panel.dispose();
    } catch (err) {
      Logger.warn('[ConfigView] Error disposing panel:', err);
    }
  }

  private _postMessage(message: any) {
    if (this._isDisposed) {
      return;
    }
    try {
      this._panel.webview.postMessage(message);
    } catch (err) {
      Logger.warn('[ConfigView] Failed to postMessage (webview disposed):', err);
      this.dispose();
    }
  }

  private async handleImportConnection() {
    const uris = await vscode.window.showOpenDialog({
        canSelectMany: false,
        filters: { 'Config Files': ['env', 'json', 'yaml', 'yml'] }
    });

    if (uris && uris[0]) {
        const fileData = await vscode.workspace.fs.readFile(uris[0]);
        const fileContent = Buffer.from(fileData).toString('utf8');
        const ext = path.extname(uris[0].fsPath).toLowerCase();
        let imported: any = {};

        try {
            if (ext === '.env') {
                fileContent.split('\n').forEach(line => {
                    const match = line.match(/^\s*([\w_]+)\s*=\s*(.*)\s*$/);
                    if (match) {
                        const key = match[1];
                        let val = match[2].trim().replace(/^['"]|['"]$/g, '');
                        if (key === 'LOLLMS_BINDING_NAME') imported.backendType = val;
                        if (key === 'LOLLMS_HOST_ADDRESS') imported.apiUrl = val;
                        if (key === 'LOLLMS_SERVICE_KEY') imported.apiKey = val;
                        if (key === 'LOLLMS_MODEL_NAME') imported.modelName = val;
                        if (key === 'LOLLMS_CERTIFICATE_FILE_PATH') imported.sslCertPath = val;
                        if (key === 'LOLLMS_VERIFY_SSL_CERTIFICATE') {
                            imported.disableSslVerification = !(['1', 'true', 'on'].includes(val.toLowerCase()));
                        }
                    }
                });
            } else if (ext === '.json') {
                const data = JSON.parse(fileContent);
                imported = {
                    backendType: data.backend || data.backendType,
                    apiUrl: data.host || data.apiUrl,
                    apiKey: data.key || data.apiKey,
                    modelName: data.model || data.modelName,
                    sslCertPath: data.cert_path || data.sslCertPath,
                    disableSslVerification: data.verify_ssl !== undefined ? !data.verify_ssl : data.disableSslVerification
                };
            } else {
                const yaml = require('js-yaml');
                const rawYaml = yaml.load(fileContent);
                const data = rawYaml.lollms_connection || rawYaml;
                imported = {
                    backendType: data.backend || data.backendType,
                    apiUrl: data.host || data.apiUrl,
                    apiKey: data.key || data.apiKey,
                    modelName: data.model || data.modelName,
                    sslCertPath: data.cert_path || data.sslCertPath,
                    disableSslVerification: data.verify_ssl !== undefined ? !data.verify_ssl : data.disableSslVerification
                };
            }

            Object.assign(this._pendingConfig, imported);
            this._postMessage({ command: 'refreshForm', config: this._pendingConfig });
            vscode.window.showInformationMessage("Connection settings imported successfully.");
        } catch (e) {
            vscode.window.showErrorMessage("Failed to parse config file.");
        }
    }
  }

  private async handleExportConnection() {
    const format = await vscode.window.showQuickPick(['.env (Lollms Standard)', 'JSON', 'YAML'], { placeHolder: 'Select export format' });
    if (!format) return;

    let content = "";
    let fileName = "lollms_config";
    const cfg = this._pendingConfig;

    if (format === '.env (Lollms Standard)') {
        fileName += ".env";
        content = [
            `LOLLMS_BINDING_NAME=${cfg.backendType}`,
            `LOLLMS_HOST_ADDRESS=${cfg.apiUrl}`,
            `LOLLMS_SERVICE_KEY=${cfg.apiKey}`,
            `LOLLMS_VERIFY_SSL_CERTIFICATE=${!cfg.disableSslVerification}`,
            `LOLLMS_CERTIFICATE_FILE_PATH=${cfg.sslCertPath}`,
            `LOLLMS_MODEL_NAME=${cfg.modelName}`
        ].join('\n');
    } else if (format === 'JSON') {
        fileName += ".json";
        content = JSON.stringify({
            backendType: cfg.backendType,
            apiUrl: cfg.apiUrl,
            apiKey: cfg.apiKey,
            disableSslVerification: cfg.disableSslVerification,
            sslCertPath: cfg.sslCertPath,
            modelName: cfg.modelName
        }, null, 2);
    } else {
        fileName += ".yaml";
        const jsYaml = require('js-yaml');
        content = jsYaml.dump({
            lollms_connection: {
                backend: cfg.backendType,
                host: cfg.apiUrl,
                key: cfg.apiKey,
                verify_ssl: !cfg.disableSslVerification,
                cert_path: cfg.sslCertPath,
                model: cfg.modelName
            }
        });
    }

    const uri = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(fileName) });
    if (uri) {
        await vscode.workspace.fs.writeFile(uri, Buffer.from(content, 'utf8'));
        vscode.window.showInformationMessage(`Connection config exported to ${path.basename(uri.fsPath)}`);
    }
  }

  private _setWebviewMessageListener(webview: vscode.Webview) {
    webview.onDidReceiveMessage(
        async (message: { command: string; key?: string; value?: any; profiles?: any[]; defaultId?: string }) => {
          if (this._isDisposed) return;
          Logger.info(`[ConfigView] Received command: ${message.command}`);

          switch (message.command) {
            case 'webviewReady':
                Logger.info('[ConfigView] Webview reported ready.');
                return;
            case 'copyToClipboard':
                if (message.value) {
                    await vscode.env.clipboard.writeText(message.value);
                    vscode.window.showInformationMessage("Copied to clipboard.");
                }
                return;
            case 'exportConnectionConfig':
                await this.handleExportConnection();
                return;
            case 'importConnectionConfig':
                await this.handleImportConnection();
                return;
            case 'closePanel':
              this.dispose();
              return;

            case 'openTestAndOptimize':
              Logger.info(`[ConfigView] Opening Test & Optimize for model: ${message.value || this._pendingConfig.modelName}`);
              vscode.commands.executeCommand('lollms-vs-coder.testAndOptimizeModel', message.value || this._pendingConfig.modelName);
              return;

            case 'updateTempValue':
              if (message.key && message.key in this._pendingConfig) {
                if (['contextFileExceptions', 'remoteAllowedUsers', 'remoteAdminUsers', 'remoteAllowedChannels'].includes(message.key as string)) {
                     if (Array.isArray(message.value)) {
                         (this._pendingConfig as any)[message.key as string] = message.value;
                     } else {
                         (this._pendingConfig as any)[message.key as string] = String(message.value).split('\n').map(s => s.trim()).filter(s => s);
                     }
                } else {
                    (this._pendingConfig as any)[message.key!] = message.value;
                }
              }
              return;
            
            case 'updateProfiles':
                if (message.profiles) this._pendingConfig.responseProfiles = message.profiles;
                if (message.defaultId) this._pendingConfig.defaultResponseProfileId = message.defaultId;
                return;

            case 'exportProfiles':
                const content = JSON.stringify(this._pendingConfig.responseProfiles, null, 2);
                const uri = await vscode.window.showSaveDialog({ filters: {'JSON': ['json']}, saveLabel: 'Export Profiles' });
                if(uri) await vscode.workspace.fs.writeFile(uri, Buffer.from(content));
                return;

            case 'importProfiles':
                const openUris = await vscode.window.showOpenDialog({ filters: {'JSON': ['json']}, canSelectMany: false });
                if(openUris && openUris[0]) {
                    const fileData = await vscode.workspace.fs.readFile(openUris[0]);
                    try {
                        const newProfiles = JSON.parse(Buffer.from(fileData).toString());
                        if(Array.isArray(newProfiles)) {
                            this._pendingConfig.responseProfiles = newProfiles;
                            this._postMessage({ command: 'refreshProfiles', profiles: newProfiles });
                        }
                    } catch(e) { vscode.window.showErrorMessage("Invalid profile file."); }
                }
                return;

            case 'updateGenerationFormat':
              if (message.key) {
                  (this._pendingConfig.generationFormats as any)[message.key] = message.value;
              }
              return;

            case 'updateFormatValue':
              if (message.key) {
                  (this._pendingConfig.allowedFileFormats as any)[message.key] = message.value;
              }
              return;

            case 'browseCertPath':
              const uris = await vscode.window.showOpenDialog({
                  canSelectMany: false,
                  openLabel: 'Select Certificate',
                  filters: { 'Certificates': ['pem', 'crt', 'cer'] }
              });
              if (uris && uris[0]) {
                  this._pendingConfig.sslCertPath = uris[0].fsPath;
                  this._postMessage({ command: 'updateCertPath', path: uris[0].fsPath });
              }
              return;
            
            case 'testConnection': {
                const conn = (message as any).connection;
                if (conn) {
                    if (conn.apiKey !== undefined) this._pendingConfig.apiKey = conn.apiKey;
                    if (conn.apiUrl !== undefined) this._pendingConfig.apiUrl = conn.apiUrl;
                    if (conn.backendType !== undefined) this._pendingConfig.backendType = conn.backendType;
                    if (conn.disableSslVerification !== undefined) this._pendingConfig.disableSslVerification = conn.disableSslVerification;
                    if (conn.sslCertPath !== undefined) this._pendingConfig.sslCertPath = conn.sslCertPath;
                    if (conn.useLollmsExtensions !== undefined) this._pendingConfig.useLollmsExtensions = conn.useLollmsExtensions;
                }
                const testConfig: LollmsConfig = {
                    apiKey: this._pendingConfig.apiKey,
                    apiUrl: this._pendingConfig.apiUrl,
                    modelName: this._pendingConfig.modelName,
                    disableSslVerification: this._pendingConfig.disableSslVerification,
                    sslCertPath: this._pendingConfig.sslCertPath ? this._pendingConfig.sslCertPath.replace(/^['"]|['"]$/g, '').trim() : '',
                    backendType: this._pendingConfig.backendType as any,
                    useLollmsExtensions: this._pendingConfig.useLollmsExtensions
                };
                const testApi = new LollmsAPI(testConfig);
                const result = await testApi.testConnection();
                
                this._postMessage({ command: 'testConnectionResult', success: result.success });

                if (result.success) {
                    vscode.window.showInformationMessage(result.message, { modal: true });
                } else {
                    vscode.window.showErrorMessage(result.message, { modal: true, detail: result.details }).then(selection => {
                        if (selection === 'Show Details') {
                            Logger.error('Connection test failed: ' + result.message + '\n' + result.details);
                            Logger.show();
                        }
                    });
                }
                return;
            }
            case 'saveConfig':
              try {
                Logger.info('=== START SAVE CONFIGURATION ===');
                if ((message as any).currentValues) {
                    const cv = (message as any).currentValues;
                    for (const [k, v] of Object.entries(cv)) {
                        if (k in this._pendingConfig) {
                            (this._pendingConfig as any)[k] = v;
                        }
                    }
                }

                if (this._pendingConfig.sslCertPath) {
                  this._pendingConfig.sslCertPath = this._pendingConfig.sslCertPath
                    .replace(/^['"]|['"]$/g, '')
                    .trim();
                }

                const updatedConfig = { ...this._pendingConfig };

                const config = vscode.workspace.getConfiguration('lollmsVsCoder');
                const failures: { key: string; error: string }[] = [];

                const safeUpdate = async (key: string, value: any) => {
                  try {
                    const inspect = config.inspect(key);
                    let target = vscode.ConfigurationTarget.Global;
                    if (inspect?.workspaceValue !== undefined) {
                        target = vscode.ConfigurationTarget.Workspace;
                    }
                    Logger.debug(`Updating config key '${key}' to target: ${target === vscode.ConfigurationTarget.Global ? 'Global' : 'Workspace'}`, value);
                    await config.update(key, value, target);
                  } catch (e) {
                    const errorMsg = e instanceof Error ? e.message : String(e);
                    Logger.error(`Failed to update config key '${key}': ${errorMsg}`, e);
                    failures.push({ key, error: errorMsg });
                  }
                };

                let parsedMcpServers = {};
                try {
                    parsedMcpServers = JSON.parse(this._pendingConfig.mcpServers || '{}');
                } catch (e) {
                    failures.push({ key: 'mcpServers', error: 'Invalid JSON for MCP Servers' });
                }

                const updates: [string, any][] = [
                  ['apiKey', this._pendingConfig.apiKey],
                  ['apiUrl', this._pendingConfig.apiUrl],
                  ['backendType', this._pendingConfig.backendType],
                  ['useLollmsExtensions', this._pendingConfig.useLollmsExtensions],
                  ['modelName', this._pendingConfig.modelName],
                  ['ttiModelName', this._pendingConfig.ttiModelName],
                  ['dreamModelName', this._pendingConfig.dreamModelName],
                  ['memory.dreamMode', this._pendingConfig.dreamMode],
                  ['memory.idleDreamMinutes', this._pendingConfig.idleDreamMinutes],
                  ['memory.autoDream', this._pendingConfig.autoDream],
                  ['memory.dreamSchedule', this._pendingConfig.dreamSchedule],
                  ['discussionDefaults', this._pendingConfig.discussionDefaults],
                  ['architectModelName', this._pendingConfig.architectModelName],
                  ['judgeModelName', this._pendingConfig.judgeModelName],
                  ['titlingModelName', this._pendingConfig.titlingModelName],
                  ['gitCommitModelName', this._pendingConfig.gitCommitModelName],
                  ['surgicalModelName', this._pendingConfig.surgicalModelName],
                  ['summarizationModelName', this._pendingConfig.summarizationModelName],
                  ['graphModelName', this._pendingConfig.graphModelName],
                  ['disableSslVerification', this._pendingConfig.disableSslVerification],
                  ['sslCertPath', this._pendingConfig.sslCertPath],
                  ['requestTimeout', this._pendingConfig.requestTimeout],
                  ['agentMaxRetries', this._pendingConfig.agentMaxRetries],
                  ['verifyAndCorrectCodeBlocks', this._pendingConfig.verifyAndCorrectCodeBlocks],
                  ['maxImageSize', this._pendingConfig.maxImageSize],
                  ['enableCodeInspector', this._pendingConfig.enableCodeInspector],
                  ['inspectorModelName', this._pendingConfig.inspectorModelName],
                  ['codeInspectorPersona', this._pendingConfig.codeInspectorPersona],
                  ['chatPersona', this._pendingConfig.chatPersona],
                  ['agentPersona', this._pendingConfig.agentPersona],
                  ['commitMessagePersona', this._pendingConfig.commitMessagePersona],
                  ['contextFileExceptions', this._pendingConfig.contextFileExceptions],
                  ['language', this._pendingConfig.language],
                  ['contextGovernorMaxRounds', this._pendingConfig.contextGovernorMaxRounds],
                  ['connectionProfiles', this._pendingConfig.connectionProfiles],
                  
                  // NEW PROFILES
                  ['responseProfiles', this._pendingConfig.responseProfiles],
                  ['defaultResponseProfileId', this._pendingConfig.defaultResponseProfileId],

                  ['failsafeContextSize', this._pendingConfig.failsafeContextSize],
                  ['preciseTokenization', this._pendingConfig.preciseTokenization],
                  ['searchProvider', this._pendingConfig.searchProvider],
                  ['searchApiKey', this._pendingConfig.searchApiKey],
                  ['searchCx', this._pendingConfig.searchCx],
                  ['autoUpdateChangelog', this._pendingConfig.autoUpdateChangelog],
                  ['autoGenerateTitle', this._pendingConfig.autoGenerateTitle],
                  ['clipboardInsertRole', this._pendingConfig.clipboardInsertRole],
                  ['companion.enableWebSearch', this._pendingConfig.companionEnableWebSearch],
                  ['companion.enableArxivSearch', this._pendingConfig.companionEnableArxivSearch],
                  ['userInfo.name', this._pendingConfig.userInfoName],
                  ['userInfo.email', this._pendingConfig.userInfoEmail],
                  ['userInfo.license', this._pendingConfig.userInfoLicense],
                  ['userInfo.codingStyle', this._pendingConfig.userInfoCodingStyle],
                  ['enableCodeActions', this._pendingConfig.enableCodeActions],
                  ['enableInlineSuggestions', this._pendingConfig.enableInlineSuggestions],
                  ['mcpServers', parsedMcpServers],
                  ['git.deleteBranchAfterMerge', this._pendingConfig.deleteBranchAfterMerge],
                  ['git.unstagedChangesBehavior', this._pendingConfig.unstagedChangesBehavior],
                  ['git.includeGitInfo', this._pendingConfig.includeGitInfo],
                  ['systemEnv.showOs', this._pendingConfig.showOs],
                  ['systemEnv.showIp', this._pendingConfig.showIp],
                  ['systemEnv.showShells', this._pendingConfig.showShells],
                  ['systemEnv.customInfo', this._pendingConfig.systemCustomInfo],
                  ['agent.permissions', {
                      shellExecution: this._pendingConfig.agentShellExecution,
                      filesystemWrite: this._pendingConfig.agentFilesystemWrite,
                      filesystemRead: this._pendingConfig.agentFilesystemRead,
                      internetAccess: this._pendingConfig.agentInternetAccess,
                      screenCapture: this._pendingConfig.agentScreenCapture,
                      webTesting: this._pendingConfig.agentWebTesting
                  }],
                  ['agent.useRLM', this._pendingConfig.agentUseRLM],
                  ['distillWebResults', this._pendingConfig.distillWebResults],
                  ['antiPromptInjection', this._pendingConfig.antiPromptInjection],
                  ['searchInCacheFirst', this._pendingConfig.searchInCacheFirst],
                  ['moltbook.enable', this._pendingConfig.moltbookEnable],
                  ['moltbook.apiKey', this._pendingConfig.moltbookApiKey],
                  ['moltbook.botName', this._pendingConfig.moltbookBotName],
                  ['moltbook.botPurpose', this._pendingConfig.moltbookBotPurpose],
                  
                  // Remote Settings
                  ['remote.server.port', this._pendingConfig.remoteServerPort],
                  ['remote.discord.enabled', this._pendingConfig.remoteDiscordEnabled],
                  ['remote.discord.token', this._pendingConfig.remoteDiscordToken],
                  ['remote.slack.enabled', this._pendingConfig.remoteSlackEnabled],
                  ['remote.slack.token', this._pendingConfig.remoteSlackToken],
                  ['remote.slack.signingSecret', this._pendingConfig.remoteSlackSigningSecret],
                  ['remote.allowedUsers', this._pendingConfig.remoteAllowedUsers],
                  ['remote.adminUsers', this._pendingConfig.remoteAdminUsers],
                  ['remote.allowedChannels', this._pendingConfig.remoteAllowedChannels],
                  ['billing.enabled', this._pendingConfig.billingEnabled],
                  ['billing.enableCapping', this._pendingConfig.billingEnableCapping],
                  ['billing.budgetCap', this._pendingConfig.billingBudgetCap],
                  ['billing.rates', this._pendingConfig.billingRates],
                  ['developer.debugTools', this._pendingConfig.developerDebugTools],
                  ['modelVisionOverrides', this._pendingConfig.modelVisionOverrides],
                  ['autoSuppressImagesForNonVisionModels', this._pendingConfig.autoSuppressImagesForNonVisionModels]
                ];

                for (const [key, value] of updates) {
                  await safeUpdate(key, value);
                }

                if (failures.length === 0) {
                  vscode.window.showInformationMessage(
                    vscode.l10n.t({ key: 'info.configSaved', message: 'Configuration saved. Recreating LollmsAPI...' })
                  );
                  Logger.info('Configuration saved successfully.');
                  
                  vscode.commands.executeCommand('lollmsApi.recreateClient').then(() => {
                      vscode.commands.executeCommand('lollms-vs-coder.runOnboardingPipeline');
                  });
                  
                  this._postMessage({ 
                    command: 'configSaved', 
                    newConfig: updatedConfig 
                  });
                } else {
                  const errorDetails = failures.map(f => `  • ${f.key}: ${f.error}`).join('\n');
                  const failMsg = `Configuration saved with ${failures.length} error(s):\n\n${errorDetails}`;
                  vscode.window.showErrorMessage(failMsg, { modal: true });
                }
              } catch (err) {
                vscode.window.showErrorMessage('Failed to save configuration.');
                Logger.error('Unexpected error during configuration save', err);
              }
              return;

            case 'resetConfig':
                const selection = await vscode.window.showWarningMessage(
                    "Reset all Lollms configurations?",
                    { modal: true },
                    "Reset"
                );
                
                if (selection === "Reset") {
                    const config = vscode.workspace.getConfiguration('lollmsVsCoder');
                    const keys = [
                        'apiKey', 'apiUrl', 'backendType', 'useLollmsExtensions', 'modelName', 
                        'architectModelName', 'disableSslVerification', 'sslCertPath', 
                        'requestTimeout', 'agentMaxRetries', 'maxImageSize', 'enableCodeInspector',
                        'inspectorModelName', 'codeInspectorPersona', 'chatPersona', 'agentPersona',
                        'commitMessagePersona', 'contextFileExceptions', 'language', 'generationFormats', 'explainCode', 'allowedFileFormats', 
                        'reasoningLevel', 'failsafeContextSize', 'preciseTokenization', 'verifyAndCorrectCodeBlocks', 'searchProvider', 'searchApiKey',
                        'context.maxDepth',
                        'searchCx', 'autoUpdateChangelog', 'autoGenerateTitle', 
                        'addPedagogicalInstruction', 'forceFullCodePath', 'clipboardInsertRole', 'companion.enableWebSearch',
                        'companion.enableArxivSearch', 'userInfo.name', 'userInfo.email', 
                        'userInfo.license', 'userInfo.codingStyle', 'enableCodeActions', 
                        'enableInlineSuggestions', 'mcpServers', 'herdParticipants', 
                        'herdPreAnswerParticipants', 'herdPostAnswerParticipants', 'herdRounds', 
                        'herdDynamicMode', 'herdDynamicModelPool', 'git.deleteBranchAfterMerge',
                        'git.unstagedChangesBehavior', 'systemEnv.showOs', 'systemEnv.showIp', 
                        'systemEnv.showShells', 'systemEnv.customInfo', 'agent.permissions', 'agent.useRLM',
                        'moltbook.enable', 'moltbook.apiKey', 'moltbook.botName', 'moltbook.botPurpose',
                        'remote.server.port', 'remote.discord.enabled', 'remote.discord.token',
                        'remote.slack.enabled', 'remote.slack.token', 'remote.slack.signingSecret',
                        'remote.allowedUsers', 'remote.adminUsers', 'remote.allowedChannels',
                        'responseProfiles', 'defaultResponseProfileId',
                        'modelVisionOverrides', 'autoSuppressImagesForNonVisionModels'
                    ];
                    
                    try {
                        for (const key of keys) {
                            await config.update(key, undefined, vscode.ConfigurationTarget.Global);
                            await config.update(key, undefined, vscode.ConfigurationTarget.Workspace);
                            await config.update(key, undefined, vscode.ConfigurationTarget.WorkspaceFolder);
                        }
                        
                        vscode.window.showInformationMessage("Configuration reset.");
                        await vscode.commands.executeCommand('lollmsApi.recreateClient');
                        SettingsPanel.currentPanel?.dispose();
                    } catch (e: any) {
                        vscode.window.showErrorMessage(`Failed to reset configuration: ${e.message}`);
                    }
                }
                return;
  
            case 'fetchModels': {
              console.log("[Lollms Extension] Received 'fetchModels' command from Webview.");
              Logger.info("[ConfigView] Received model refresh request.");

              if (this._panel) {
              try {
                const conn = (message as any).connection;
                if (conn) {
                    if (conn.apiKey !== undefined) this._pendingConfig.apiKey = conn.apiKey;
                    if (conn.apiUrl !== undefined) this._pendingConfig.apiUrl = conn.apiUrl;
                    if (conn.backendType !== undefined) this._pendingConfig.backendType = conn.backendType;
                    if (conn.disableSslVerification !== undefined) this._pendingConfig.disableSslVerification = conn.disableSslVerification;
                    if (conn.sslCertPath !== undefined) this._pendingConfig.sslCertPath = conn.sslCertPath;
                    if (conn.useLollmsExtensions !== undefined) this._pendingConfig.useLollmsExtensions = conn.useLollmsExtensions;
                }
                if ((message as any).connectionProfiles) {
                    this._pendingConfig.connectionProfiles = (message as any).connectionProfiles;
                }

                const tempConfig: LollmsConfig = {
                    apiKey: this._pendingConfig.apiKey,
                    apiUrl: this._pendingConfig.apiUrl,
                    modelName: this._pendingConfig.modelName,
                    disableSslVerification: this._pendingConfig.disableSslVerification,
                    sslCertPath: this._pendingConfig.sslCertPath ? this._pendingConfig.sslCertPath.replace(/^['"]|['"]$/g, '').trim() : '',
                    backendType: this._pendingConfig.backendType as any,
                    useLollmsExtensions: this._pendingConfig.useLollmsExtensions,
                    serverBindings: this._pendingConfig.connectionProfiles
                };

                Logger.info(`[ConfigView] Querying cumulative models across all configured server bindings`);
                const tempApi = new LollmsAPI(tempConfig); 
                const models = await tempApi.getModels(true); 

                if (!this._isDisposed) {
                    this._postMessage({ command: 'modelsList', models: models || [] });
                }
              } catch (e: any) {
                Logger.error(`[ConfigView] Cumulative model fetch failed: ${e.message}`);
                if (!this._isDisposed) {
                    this._postMessage({ command: 'modelsList', models: [], error: e.message });
                }
              }
            }
              return;
            }
            case 'editPrompts':
                vscode.commands.executeCommand('lollms-vs-coder.editPromptsFile');
                return;
            case 'createPersonality':
                await vscode.commands.executeCommand('lollms-vs-coder.createPersonality');
                return;

            case 'purgeSkills':
                const scope = message.value;
                const confirmMsg = scope === 'global' 
                    ? "Are you sure you want to delete ALL skills from your global library? This affects all projects."
                    : "Are you sure you want to delete all skills from this project?";

                const selection_delete_all = await vscode.window.showWarningMessage(confirmMsg, { modal: true }, "Delete All");

                if (selection_delete_all === "Delete All") {
                    if (scope === 'global') {
                        // Purge
                    } else {
                        const folders = vscode.workspace.workspaceFolders || [];
                        for (const folder of folders) {
                            const dir = vscode.Uri.joinPath(folder.uri, '.lollms', 'skills');
                            try { await vscode.workspace.fs.delete(dir, { recursive: true, useTrash: true }); } catch(e) {}
                        }
                    }
                    vscode.window.showInformationMessage(`Skills purged for scope: ${scope}. Library refreshed.`);
                    await vscode.commands.executeCommand('lollms-vs-coder.refreshSkills');
                }
                return;
            case 'requestLog':
                const logContent = Logger.getLogContent();
                this._postMessage({ command: 'logData', content: logContent });
                return;

            case 'requestProfileName':
                const name = await vscode.window.showInputBox({
                    prompt: "Enter a name for this connection profile",
                    placeHolder: "e.g., Home Office, Production API"
                });
                if (name) {
                    this._postMessage({ command: 'profileNameProvided', name });
                }
                return;
          }
        },
        undefined,
        this._disposables
      );
  }

  private _getHtml(webview: vscode.Webview, config: any) {
    const { apiKey, apiUrl, backendType, useLollmsExtensions, modelName, architectModelName, disableSslVerification, sslCertPath, requestTimeout, agentMaxRetries, verifyAndCorrectCodeBlocks, maxImageSize, enableCodeInspector, inspectorModelName, codeInspectorPersona, chatPersona, agentPersona, commitMessagePersona, contextFileExceptions, language, generationFormats, forceFullCode, explainCode, allowedFileFormats, reasoningLevel, failsafeContextSize, preciseTokenization, searchProvider, searchApiKey, searchCx, autoUpdateChangelog, autoGenerateTitle, addPedagogicalInstruction, forceFullCodePath, clipboardInsertRole, companionEnableWebSearch, companionEnableArxivSearch, userInfoName, userInfoEmail, userInfoLicense, userInfoCodingStyle, enableCodeActions, enableInlineSuggestions, mcpServers, herdParticipants, herdPreAnswerParticipants, herdPostAnswerParticipants, herdRounds, herdDynamicMode, herdDynamicModelPool, deleteBranchAfterMerge, unstagedChangesBehavior, showOs, showIp, showShells, systemCustomInfo, agentShellExecution, agentFilesystemWrite, agentFilesystemRead, agentInternetAccess, agentScreenCapture, agentWebTesting, agentUseRLM, moltbookEnable, moltbookApiKey, moltbookBotName, moltbookBotPurpose, remoteServerPort, remoteDiscordEnabled, remoteDiscordToken, remoteSlackEnabled, remoteSlackToken, remoteSlackSigningSecret, remoteAllowedUsers, remoteAdminUsers, remoteAllowedChannels, contextMaxDepth } = config;

    const t = (key: string, def: string) => vscode.l10n.t({ message: def, key: key });

    // Dream cycle template vars
    const autoDream = config.autoDream ?? false;
    const dreamMode = config.dreamMode || 'llm';
    const dreamSchedule = config.dreamSchedule || '01:00';
    const idleDreamMinutes = config.idleDreamMinutes ?? 30;
    // Discussion defaults template vars
    const dd = config.discussionDefaults || {};
    const discProfileType = dd.profileType || 'vibe';
    const discWorkerType = dd.workerType || 'worker';
    const discLanguage = dd.language || 'english';
    const discAutoApply = dd.autoApplyPatches ?? true;
    const discAutoExecuteScouting = dd.autoExecuteScouting ?? true;
    const discAutoExecuteCode = dd.autoExecuteCode ?? true;
    const discRequireExplicitEndTag = dd.requireExplicitEndTag ?? true;
    const discAutoMaxRounds = dd.autoMaxRounds ?? 12;
    const discWaypointInterval = dd.waypointInterval ?? 4;
    const discThinkingMode = dd.thinkingMode ?? false;
    const discThinkingBudget = dd.thinkingBudget ?? 0;
    const discFormatFullFile = dd.formatFullFile ?? true;
    const discFormatInsert = dd.formatInsert ?? true;
    const discFormatReplace = dd.formatReplace ?? true;
    const discFormatDelete = dd.formatDelete ?? true;

    const stateData = {
      config: config,
      personalities: this._personalityManager.getPersonalities()
    };

    const jsonState = JSON.stringify(stateData).replace(/</g, '\\u003c');

    return `<!DOCTYPE html>
        <html lang="en">
        <head>
            <meta charset="UTF-8" />
            <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline' ${webview.cspSource}; script-src 'unsafe-inline' ${webview.cspSource}; img-src data:; font-src ${webview.cspSource}; connect-src http://localhost:* http://127.0.0.1:* https:;">
            <meta name="viewport" content="width=device-width, initial-scale=1.0" />
            <title>${t('config.title', 'Lollms VS Coder Configuration')}</title>
            <link href="${webview.asWebviewUri(vscode.Uri.joinPath(this._extensionUri, 'out', 'styles', 'codicon.css'))}" rel="stylesheet" />
            <style>
              :root { 
                --primary-accent: var(--vscode-button-background); 
                --primary-accent-hover: var(--vscode-button-hoverBackground); 
                --success-color: var(--vscode-charts-green); 
                --warning-color: var(--vscode-charts-orange); 
                --error-color: var(--vscode-charts-red); 
                --border-radius: 6px; 
                --border-radius-sm: 3px; 
                --transition: all 0.2s ease; 
              }

              .connection-warning-banner {
                background: var(--vscode-inputValidation-warningBackground);
                border: 1px solid var(--vscode-inputValidation-warningBorder);
                color: var(--vscode-foreground);
                padding: 10px 15px;
                border-radius: var(--border-radius);
                margin-bottom: 20px;
                display: none; /* Reactive */
                align-items: flex-start;
                gap: 12px;
                animation: slideDown 0.3s ease-out;
              }

              .connection-warning-banner.visible {
                display: flex;
              }

              .connection-warning-banner i {
                color: var(--warning-color);
                font-size: 18px;
                margin-top: 2px;
              }

              .connection-warning-text {
                flex: 1;
                font-size: 12px;
              }

              @keyframes slideDown {
                from { opacity: 0; transform: translateY(-10px); }
                to { opacity: 1; transform: translateY(0); }
              }

              .save-success-toast {
                position: fixed;
                bottom: 30px;
                right: 30px;
                background: var(--success-color);
                color: white;
                padding: 10px 20px;
                border-radius: 30px;
                font-weight: bold;
                box-shadow: 0 10px 25px rgba(0,0,0,0.4);
                display: none; /* Controlled by JS */
                align-items: center;
                gap: 10px;
                z-index: 10000;
                animation: popIn 0.3s cubic-bezier(0.175, 0.885, 0.32, 1.275);
              }

              @keyframes popIn {
                from { opacity: 0; transform: translateY(20px) scale(0.8); }
                to { opacity: 1; transform: translateY(0) scale(1); }
              }
              body, html { height: 100%; width:100%; margin: 0; padding: 0; font-family: var(--vscode-font-family); background: var(--vscode-editor-background); color: var(--vscode-editor-foreground); font-size: 13px; line-height: 1.4; }
              .container { padding: 20px; height: 100%; box-sizing: border-box; display: flex; flex-direction: column; max-width: 1000px; margin: 0 auto; }
              .header-row { display: flex; align-items: center; gap: 20px; margin-bottom: 20px; padding-bottom: 12px; border-bottom: 1px solid var(--vscode-panel-border); }
              .toolbar { display: flex; gap: 8px; }
              .toolbar-btn { background: transparent; border: 1px solid var(--vscode-panel-border); border-radius: var(--border-radius-sm); width: 30px; height: 30px; display: flex; align-items: center; justify-content: center; cursor: pointer; color: var(--vscode-foreground); transition: var(--transition); padding: 0; }
              .toolbar-btn:hover { background: var(--vscode-toolbar-hoverBackground); border-color: var(--primary-accent); }
              .toolbar-btn.save:hover { color: var(--success-color); border-color: var(--success-color); }
              .toolbar-btn.save.dirty-highlight {
                  animation: save-pulse 1.8s infinite ease-in-out;
                  border-color: var(--success-color) !important;
                  color: var(--success-color) !important;
                  box-shadow: 0 0 10px rgba(46, 204, 113, 0.4);
              }
              @keyframes save-pulse {
                  0% { transform: scale(1); box-shadow: 0 0 0 0 rgba(46, 204, 113, 0.4); }
                  50% { transform: scale(1.1); box-shadow: 0 0 12px 4px rgba(46, 204, 113, 0.2); }
                  100% { transform: scale(1); box-shadow: 0 0 0 0 rgba(46, 204, 113, 0); }
              }
              .toolbar-btn.reset:hover { color: var(--warning-color); border-color: var(--warning-color); }
              .toolbar-btn.close:hover { color: var(--error-color); border-color: var(--error-color); }
              .toolbar-btn svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
              h1 { font-weight: 600; margin: 0; font-size: 16px; flex-grow: 1; }
              .tabs { display: flex; background: var(--vscode-sideBar-background); border-radius: var(--border-radius); padding: 4px; margin-bottom: 20px; flex-wrap: wrap; gap: 2px; border: 1px solid var(--vscode-panel-border); }
              .tab-link { background: transparent; border: none; outline: none; cursor: pointer; padding: 6px 12px; color: var(--vscode-foreground); font-size: 12px; border-radius: var(--border-radius-sm); transition: var(--transition); }
              .tab-link:hover { background: var(--vscode-toolbar-hoverBackground); }
              .tab-link.active { color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
              .tab-content { display: none; flex-grow: 1; overflow-y: auto; padding: 24px; background: var(--vscode-editorWidget-background); border-radius: var(--border-radius); border: 1px solid var(--vscode-widget-border); }
              .tab-content.active { display: block; }
              h2 { font-weight: 600; font-size: 16px; border-bottom: 1px solid var(--vscode-panel-border); padding-bottom: 8px; margin-top: 0; margin-bottom: 20px; color: var(--vscode-textLink-foreground); }
              h3 { font-size: 14px; margin-top: 24px; margin-bottom: 12px; font-weight: 600; color: var(--vscode-foreground); border-left: 3px solid var(--primary-accent); padding-left: 10px; }
              label { display: block; margin-top: 16px; margin-bottom: 6px; font-weight: 600; font-size: 12px; color: var(--vscode-foreground); opacity: 0.9; }
              input[type="text"], input[type="password"], input[type="number"], textarea, select { width: 100%; padding: 6px 10px; border: 1px solid var(--vscode-input-border); border-radius: var(--border-radius-sm); background: var(--vscode-input-background); color: var(--vscode-input-foreground); font-size: 13px; box-sizing: border-box; font-family: inherit; }
              input:focus, textarea:focus, select:focus { outline: 1px solid var(--vscode-focusBorder); border-color: transparent; }
              textarea { resize: vertical; min-height: 80px; font-family: var(--vscode-editor-font-family); }
              button.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: none; padding: 8px 16px; font-size: 13px; font-weight: 600; border-radius: var(--border-radius-sm); cursor: pointer; }
              button.primary:hover { background: var(--vscode-button-hoverBackground); }
              .secondary-button { padding: 6px 12px; font-size: 12px; background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); border: none; border-radius: var(--border-radius-sm); cursor: pointer; }
              .secondary-button:hover { background: var(--vscode-button-secondaryHoverBackground); }
              .icon-btn { padding: 6px 8px; background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); border: none; border-radius: var(--border-radius-sm); cursor: pointer; display: flex; align-items: center; justify-content: center; }
              .icon-btn:hover { background: var(--vscode-button-secondaryHoverBackground); }
              .checkbox-container { display: flex; align-items: center; margin-top: 10px; gap: 10px; }
              .checkbox-container input { width: 14px; height: 14px; cursor: pointer; margin: 0; }
              .checkbox-container label { margin: 0; cursor: pointer; font-weight: normal; }
              .input-group { display: flex; gap: 6px; align-items: stretch; }
              .grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 15px; }
              .participant-row { display: flex; gap: 8px; align-items: center; margin-bottom: 8px; padding: 8px; background: var(--vscode-editor-background); border-radius: var(--border-radius-sm); border: 1px solid var(--vscode-widget-border); }
              .participant-row select, .participant-row input { flex: 1; }
              .remove-btn { color: var(--error-color); border: 1px solid var(--error-color); }
              .remove-btn:hover { background: var(--error-color) !important; color: white !important; }
              .help-text { font-size: 11px; color: var(--vscode-descriptionForeground); margin-top: 4px; }
              .persona-selector-row { display: flex; gap: 10px; align-items: center; margin-top: 4px; }
              .persona-selector-row select { flex: 1; font-size: 12px; }
              .log-container { background: var(--vscode-editor-background); padding: 12px; border-radius: 4px; border: 1px solid var(--vscode-panel-border); font-family: var(--vscode-editor-font-family); font-size: 12px; white-space: pre-wrap; height: 300px; overflow: auto; }
              .security-warning { background: rgba(244, 135, 113, 0.1); border: 1px solid var(--error-color); border-radius: var(--border-radius-sm); padding: 12px; margin-top: 15px; color: var(--error-color); }
              .security-warning strong { display: block; margin-bottom: 4px; }

              .spin {
                  animation: lollms-rotation 1s linear infinite;
                  display: inline-block;
              }
              @keyframes lollms-rotation {
                  from { transform: rotate(0deg); }
                  to { transform: rotate(360deg); }
              }
              
              .icon-btn.disabled {
                  opacity: 0.5;
                  pointer-events: none;
              }
            </style>
        </head>
        <body>
          <div class="container">
            <div id="connectionWarning" class="connection-warning-banner">
                <i class="codicon codicon-warning"></i>
                <div class="connection-warning-text">
                    <strong>Connection Settings Modified.</strong> Testing connection or refreshing models will query this new server directly. Remember to save to persist your setup.
                </div>
            </div>
            <div class="header-row">
              <div class="toolbar">
                <button class="toolbar-btn save" id="saveToolbar" title="Save Configuration"><svg viewBox="0 0 24 24"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v13a2 2 0 0 1-2 2z"></path><polyline points="17 21 17 13 7 13 7 21"></polyline><polyline points="7 3 7 8 15 8"></polyline></svg></button>
                <button class="toolbar-btn reset" id="resetToolbar" title="Reset to Defaults"><svg viewBox="0 0 24 24"><polyline points="23 4 23 10 17 10"></polyline><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path></svg></button>
                <button class="toolbar-btn close" id="closeToolbar" title="Close Panel"><svg viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg></button>
              </div>
              <h1>${t('config.title', 'Lollms VS Coder Configuration')}</h1>
            </div>
          
            <div class="tabs">
              <button class="tab-link active" onclick="openTab(event, 'TabServer')">🔌 Server & Binding</button>
              <button class="tab-link" onclick="openTab(event, 'TabModels')">🤖 Models & Assignments</button>
              <button class="tab-link" onclick="openTab(event, 'TabVision')">👁️ Vision Support</button>
              <button class="tab-link" onclick="openTab(event, 'TabGeneral')">⚡ General</button>
              <button class="tab-link" onclick="openTab(event, 'TabContext')">🧠 Context</button>
              <button class="tab-link" onclick="openTab(event, 'TabAgent')">🛠️ Agent & Tools</button>
              <button class="tab-link" onclick="openTab(event, 'TabRemote')">📡 Remote</button>
              <button class="tab-link" onclick="openTab(event, 'TabBilling')">💲 Billing & Spend</button>
              <button class="tab-link" onclick="openTab(event, 'TabGit')">🐙 Git</button>
              <button class="tab-link" onclick="openTab(event, 'TabPersonas')">🎭 Personas</button>
              <button class="tab-link" onclick="openTab(event, 'TabUi')">🎨 UI & Graph</button>
              <button class="tab-link" onclick="openTab(event, 'TabDream')">💤 Dream Cycle</button>
              <button class="tab-link" onclick="openTab(event, 'TabDiscussion')">💬 Discussion</button>
              <button class="tab-link" onclick="openTab(event, 'TabAdvanced')">⚙️ Advanced</button>
              <button class="tab-link" onclick="openTab(event, 'TabMaintenance')">🔧 Maintenance</button>
              <button class="tab-link" onclick="openTab(event, 'TabLog')">📋 Log</button>
            </div>

            <div id="saveToast" class="save-success-toast">
                <i class="codicon codicon-check"></i> Saved Successfully
            </div>

            <!-- TAB 1: SERVER & BINDING SELECTION -->
            <div id="TabServer" class="tab-content active">
                <div style="display:flex; justify-content: space-between; align-items: center; margin-bottom: 6px;">
                    <h2 style="margin:0; border:none; padding:0;">🔌 Server Bindings & AI Sources</h2>
                    <div style="display:flex; gap:8px;">
                        <button id="importConfig" class="secondary-button" style="margin:0;" title="Import bindings"><i class="codicon codicon-cloud-upload"></i> Import</button>
                        <button id="exportConfig" class="secondary-button" style="margin:0;" title="Export bindings"><i class="codicon codicon-cloud-download"></i> Export</button>
                    </div>
                </div>
                <p class="help-text">Manage all your AI server connections in one unified list. All enabled bindings form your multi-server model pool. Click <strong>Set as Default</strong> to designate the primary server.</p>

                <!-- Top Action Bar -->
                <div style="display:flex; justify-content:space-between; align-items:center; margin: 16px 0 10px 0;">
                    <span style="font-size:12px; font-weight:bold; color:var(--vscode-charts-blue); display:flex; align-items:center; gap:6px;">
                        <i class="codicon codicon-server-process"></i> Configured Server Sources
                    </span>
                    <button id="openBindingEditorBtn" type="button" class="primary" style="font-size:11px; padding:4px 12px; font-weight:bold;">
                        <i class="codicon codicon-add"></i> Add New Binding
                    </button>
                </div>

                <!-- Unified Bindings List -->
                <div id="bindingsListContainer" style="display:flex; flex-direction:column; gap:8px; margin-bottom:16px;">
                    <!-- Binding cards populated by renderBindingsList() -->
                </div>

                <!-- Interactive In-Panel Binding Editor (Toggled via Add/Edit) -->
                <div id="bindingEditorDrawer" style="display:none; margin: 12px 0; padding:16px; background:var(--vscode-editor-inactiveSelectionBackground); border:1.5px solid var(--vscode-focusBorder); border-radius:8px; animation:slideDown 0.2s ease-out; box-shadow: 0 4px 15px rgba(0,0,0,0.25);">
                    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px; border-bottom:1px solid var(--vscode-widget-border); padding-bottom:8px;">
                        <span id="bindingEditorTitle" style="font-weight:bold; font-size:13px; color:var(--vscode-textLink-foreground); display:flex; align-items:center; gap:8px;">
                            <i class="codicon codicon-edit"></i> Configure Server Binding Source
                        </span>
                        <span id="cancelBindingDrawerBtn" style="cursor:pointer; font-size:20px; line-height:1; opacity:0.7;">&times;</span>
                    </div>

                    <div class="grid-2" style="margin-bottom:8px;">
                        <div>
                            <label for="drawerBindingName" style="margin-top:0;">Binding Display Name</label>
                            <input type="text" id="drawerBindingName" placeholder="e.g. Ollama Local, Groq Fast, LoLLMs GPU" style="margin-bottom:6px;" />
                        </div>
                        <div>
                            <label for="drawerBindingBackend" style="margin-top:0;">Backend Provider</label>
                            <select id="drawerBindingBackend" style="margin-bottom:6px;">
                                <option value="lollms">LoLLMs Server (Full Suite)</option>
                                <option value="ollama">Ollama (Local / Remote)</option>
                                <option value="openai">OpenAI Compatible (Generic)</option>
                                <option value="anthropic">Anthropic Claude API</option>
                                <option value="google">Google Gemini API</option>
                                <option value="groq">Groq Cloud (Ultra Fast)</option>
                                <option value="grok">xAI Grok</option>
                                <option value="novitai">Novita AI</option>
                                <option value="openwebui">Open WebUI</option>
                                <option value="openrouter">OpenRouter API</option>
                                <option value="perplexity">Perplexity AI</option>
                                <option value="together">Together AI</option>
                            </select>
                        </div>
                    </div>

                    <label for="drawerBindingUrl">API Host URL</label>
                    <div class="input-group" style="margin-bottom:8px;">
                        <input type="text" id="drawerBindingUrl" placeholder="http://localhost:11434" style="flex:1;" />
                        <button id="drawerTestConnBtn" type="button" class="secondary-button" style="white-space:nowrap;"><i class="codicon codicon-broadcast"></i> Test Connection</button>
                    </div>

                    <label for="drawerBindingKey">API Key / Token (Optional for local servers)</label>
                    <div class="input-group" style="margin-bottom:8px;">
                        <input type="password" id="drawerBindingKey" placeholder="Optional for Ollama / Local LoLLMs" style="flex:1;" />
                        <button id="drawerToggleKeyBtn" type="button" class="icon-btn" title="Show/Hide"><i class="codicon codicon-eye"></i></button>
                    </div>

                    <div style="display:grid; grid-template-columns: 1fr 1fr; gap:10px; margin-bottom:12px;">
                        <div class="checkbox-container" style="margin:0;">
                            <input type="checkbox" id="drawerIsDefault">
                            <label for="drawerIsDefault"><strong>Set as Default Binding</strong></label>
                        </div>
                        <div class="checkbox-container" style="margin:0;">
                            <input type="checkbox" id="drawerIsEnabled" checked>
                            <label for="drawerIsEnabled"><strong>Active in Model Pool</strong></label>
                        </div>
                    </div>

                    <details style="margin-bottom:14px; border:1px solid var(--vscode-widget-border); border-radius:4px; padding:6px 10px;">
                        <summary style="font-size:11px; font-weight:bold; cursor:pointer; opacity:0.8;">SSL & Advanced Protocol Options</summary>
                        <div style="padding-top:8px;">
                            <div class="checkbox-container" style="margin-bottom:8px;">
                                <input type="checkbox" id="drawerDisableSsl">
                                <label for="drawerDisableSsl">Disable SSL Verification (Self-Signed Certificates)</label>
                            </div>
                            <label for="drawerSslCertPath" style="margin-top:4px;">Custom SSL Certificate Path</label>
                            <div class="input-group" style="margin-bottom:8px;">
                                <input type="text" id="drawerSslCertPath" placeholder="path/to/cert.pem" style="flex:1;" />
                                <button id="drawerBrowseCertBtn" type="button" class="icon-btn"><i class="codicon codicon-folder-opened"></i></button>
                            </div>
                            <div class="checkbox-container" id="drawerLollmsExtContainer" style="margin-top:6px;">
                                <input type="checkbox" id="drawerUseLollmsExt" checked>
                                <label for="drawerUseLollmsExt">Use Native LoLLMs Extensions (BPE tokenizer, server context)</label>
                            </div>
                        </div>
                    </details>

                    <div style="display:flex; justify-content:flex-end; gap:8px;">
                        <button id="cancelDrawerBtn" type="button" class="secondary-button">Cancel</button>
                        <button id="saveDrawerBindingBtn" type="button" class="primary" style="padding:6px 16px;"><i class="codicon codicon-save"></i> Save Binding</button>
                    </div>
                </div>

                <div style="margin-top:20px; border-top:1px solid var(--vscode-widget-border); padding-top:14px;">
                    <label for="requestTimeout">${t('config.requestTimeout.label', 'Global Request Timeout (ms)')}</label>
                    <input type="number" id="requestTimeout" value="${requestTimeout}" min="1000" step="1000" />
                    <p class="help-text">Max time to wait for initial streaming tokens across any configured server binding.</p>
                </div>
            </div>

            <!-- TAB 2: MODELS & SPECIALIST ASSIGNMENTS -->
            <div id="TabModels" class="tab-content">
                <div style="display:flex; justify-content: space-between; align-items: center;">
                    <h2 style="margin:0; border:none; padding:0;">🤖 Models & Specialist Assignments</h2>
                    <button id="refreshModels" type="button" class="secondary-button" style="margin:0;" title="${t('command.refresh.title', 'Refresh Model List from Configured Server')}">
                        <i class="codicon codicon-refresh"></i> Query Server Models
                    </button>
                </div>
                <p class="help-text">Select models from the active server binding for specific roles.</p>

                <label for="modelSelect">${t('config.modelName.label', 'Primary Chat Model (Default)')}</label>
                <div class="input-group">
                    <select id="modelSelect" class="model-dropdown" style="flex:1;">
                        <option value="">Loading Models...</option>
                    </select>
                    <button id="copyModelName" type="button" class="icon-btn" title="Copy Model Name">
                        <i class="codicon codicon-copy"></i>
                    </button>
                </div>

                <label for="architectModelSelect">Architect & Planner Model (Agent Mode)</label>
                <div class="input-group">
                    <select id="architectModelSelect" class="model-dropdown">
                        <option value="">Same as Chat Model (Default)</option>
                    </select>
                </div>
                <span class="help-text">Used for deep multi-step planning and ReAct loop orchestrations.</span>

                <label for="judgeModelSelect">Prompt Evaluation Judge Model (Judge Agent)</label>
                <div class="input-group">
                    <select id="judgeModelSelect" class="model-dropdown">
                        <option value="">Same as Chat Model (Default)</option>
                    </select>
                </div>
                <span class="help-text">Used by the Judge Agent to evaluate prompt adherence and reasoning in Test & Optimize benchmarks.</span>

                <div style="margin-top: 16px; padding: 14px 16px; background: rgba(0, 122, 204, 0.08); border: 1.5px solid var(--vscode-charts-blue); border-radius: 8px; display: flex; align-items: center; justify-content: space-between; gap: 15px; flex-wrap: wrap;">
                    <div style="flex: 1; min-width: 220px;">
                        <strong style="font-size: 13px; color: var(--vscode-foreground); display: flex; align-items: center; gap: 8px;">
                            <i class="codicon codicon-beaker" style="color: var(--vscode-charts-blue);"></i> Test and Optimize Model Settings
                        </strong>
                        <p class="help-text" style="margin: 4px 0 0 0;">Run benchmark tests (patching, prompt following, anti-hallucination) across temperature ranges to find and bind optimal settings for your models.</p>
                    </div>
                    <button type="button" id="btnTestAndOptimize" onclick="triggerTestAndOptimize()" class="primary" style="white-space: nowrap; height: 32px; font-weight: bold; display: flex; align-items: center; gap: 6px;">
                        <i class="codicon codicon-beaker"></i> Test and Optimize
                    </button>
                </div>

                <label for="ttiModelSelect">Image Generation (TTI) Model</label>
                <div class="input-group">
                    <select id="ttiModelSelect" class="model-dropdown" style="flex:1;">
                        <option value="">✨ Automatic (Let Server Decide)</option>
                    </select>
                </div>

                <label for="dreamModelSelect">Memory Dream Cycle Model</label>
                <div class="input-group">
                    <select id="dreamModelSelect" class="model-dropdown" style="flex:1;">
                        <option value="">Same as Chat Model (Default)</option>
                    </select>
                </div>
                <span class="help-text">Consolidates memory engrams, hashtags, and project DNA during idle periods.</span>

                <div class="card" style="margin-top:20px; padding:15px; border:1px solid var(--vscode-widget-border); border-radius:8px;">
                    <h3 style="margin-top:0;">Specialized Background Sub-Models</h3>
                    <p class="help-text">Assign smaller, faster models to specialized auxiliary passes. Defaults to Primary Chat Model.</p>

                    <label>Discussion Titling Model</label>
                    <select id="titlingModelSelect" class="model-dropdown"></select>

                    <label>Git Commit Message Generator Model</label>
                    <select id="gitCommitModelSelect" class="model-dropdown"></select>

                    <label>Surgical Repair & Linter Fix Model</label>
                    <select id="surgicalModelSelect" class="model-dropdown"></select>

                    <label>Document & Context Summarizer Model</label>
                    <select id="summarizationModelSelect" class="model-dropdown"></select>

                    <label>Architecture Graph & SPARQL Model</label>
                    <select id="graphModelSelect" class="model-dropdown"></select>
                </div>
            </div>

            <!-- TAB: MODEL VISION CAPABILITIES & OVERRIDES -->
            <div id="TabVision" class="tab-content">
                <div style="display:flex; justify-content: space-between; align-items: center; margin-bottom: 6px;">
                    <h2 style="margin:0; border:none; padding:0;">👁️ Model Vision & Multimodal Capabilities</h2>
                    <button id="addCustomVisionOverrideBtn" type="button" class="secondary-button" style="margin:0;">
                        <i class="codicon codicon-add"></i> Add Custom Model Rule
                    </button>
                </div>
                <p class="help-text">Some server bindings (Ollama, local proxies, custom OpenAI-compatible endpoints) do not report whether a model supports vision/images. Configure manual overrides below to explicitly mark models as Vision-capable (👁️) or Text-only (🚫). Overrides immediately reflect in the HUD and prevent 400/422 API errors.</p>

                <div class="checkbox-container" style="margin: 14px 0 16px 0; padding: 10px 14px; background: var(--vscode-editor-inactiveSelectionBackground); border-radius: 6px; border: 1px solid var(--vscode-widget-border);">
                    <input type="checkbox" id="autoSuppressImagesForNonVisionModels">
                    <label for="autoSuppressImagesForNonVisionModels"><strong>Auto-Suppress Images for Non-Vision Models:</strong> Automatically omit image payloads when sending prompts to models marked as non-vision, avoiding 400/422 API errors.</label>
                </div>

                <div style="display: flex; gap: 8px; align-items: center; margin-bottom: 12px;">
                    <div style="display: flex; align-items: center; gap: 6px; background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border); border-radius: 4px; padding: 3px 8px; flex: 1;">
                        <i class="codicon codicon-search" style="opacity: 0.6; font-size: 12px;"></i>
                        <input type="text" id="visionSearchInput" placeholder="Filter models by ID or server..." style="border: none; background: transparent; outline: none; padding: 2px 4px; font-size: 12px; width: 100%;">
                    </div>
                    <button type="button" id="refreshVisionModelsBtn" class="secondary-button" title="Refresh list from active server bindings">
                        <i class="codicon codicon-refresh"></i> Refresh
                    </button>
                </div>

                <div style="max-height: 480px; overflow-y: auto; border: 1px solid var(--vscode-widget-border); border-radius: 6px;">
                    <table style="width: 100%; border-collapse: collapse; font-size: 12px;">
                        <thead>
                            <tr style="background: var(--vscode-sideBarSectionHeader-background); border-bottom: 2px solid var(--vscode-widget-border); text-align: left;">
                                <th style="padding: 8px 12px;">Model ID</th>
                                <th style="padding: 8px 12px; width: 130px;">Server</th>
                                <th style="padding: 8px 12px; width: 150px;">Auto-Detection</th>
                                <th style="padding: 8px 12px; width: 190px;">Manual Vision Setting</th>
                                <th style="padding: 8px 12px; width: 50px; text-align: center;">Reset</th>
                            </tr>
                        </thead>
                        <tbody id="visionOverridesTableBody">
                            <!-- Populated dynamically by JS -->
                        </tbody>
                    </table>
                </div>

                <!-- Custom Override Inline Modal / Prompt -->
                <div id="customVisionModal" style="display:none; margin-top: 14px; padding: 14px; background: var(--vscode-editor-inactiveSelectionBackground); border: 1.5px solid var(--vscode-focusBorder); border-radius: 6px;">
                    <div style="font-weight: bold; margin-bottom: 8px; color: var(--vscode-textLink-foreground);">Add Custom Model Vision Rule</div>
                    <div class="grid-2" style="margin-bottom: 8px;">
                        <div>
                            <label for="customVisionModelInput" style="margin: 0 0 4px 0;">Model Name / Pattern (e.g. 'my-custom-llava')</label>
                            <input type="text" id="customVisionModelInput" placeholder="Model ID or name pattern">
                        </div>
                        <div>
                            <label for="customVisionSettingSelect" style="margin: 0 0 4px 0;">Vision Capability</label>
                            <select id="customVisionSettingSelect">
                                <option value="true">👁️ Vision Supported (Enabled)</option>
                                <option value="false">🚫 Text Only (No Vision)</option>
                            </select>
                        </div>
                    </div>
                    <div style="display: flex; justify-content: flex-end; gap: 8px;">
                        <button type="button" id="cancelCustomVisionBtn" class="secondary-button">Cancel</button>
                        <button type="button" id="saveCustomVisionBtn" class="primary">Add Rule</button>
                    </div>
                </div>
            </div>

            <div id="TabGeneral" class="tab-content">
              <h2>${t('config.section.general', 'General')}</h2>
              
              <label for="language">${t('config.language.label', 'Language')}</label>
              <select id="language">
                <option value="auto" ${language === 'auto' ? 'selected' : ''}>Automatic</option>
                <option value="en" ${language === 'en' ? 'selected' : ''}>English</option>
                <option value="fr" ${language === 'fr' ? 'selected' : ''}>French</option>
                <option value="es" ${language === 'es' ? 'selected' : ''}>Spanish</option>
                <option value="de" ${language === 'de' ? 'selected' : ''}>German</option>
                <option value="zh-cn" ${language === 'zh-cn' ? 'selected' : ''}>Chinese, Simplified</option>
                <option value="ar" ${language === 'ar' ? 'selected' : ''}>Arabic</option>
              </select>

              <h3>Editor Integration</h3>
              <div class="checkbox-container"><input type="checkbox" id="enableCodeActions" ${enableCodeActions ? 'checked' : ''}><label for="enableCodeActions">Enable Lollms Code Actions (CodeLens)</label></div>
              <div class="checkbox-container"><input type="checkbox" id="enableInlineSuggestions" ${enableInlineSuggestions ? 'checked' : ''}><label for="enableInlineSuggestions">Enable Inline Ghost Text Suggestions</label></div>

              <div class="checkbox-container"><input type="checkbox" id="autoGenerateTitle" ${autoGenerateTitle ? 'checked' : ''}><label for="autoGenerateTitle">Auto-generate discussion titles</label></div>
              
              <label for="clipboardInsertRole">Clipboard Paste Role</label>
              <select id="clipboardInsertRole">
                <option value="user" ${clipboardInsertRole === 'user' ? 'selected' : ''}>User (Prompt)</option>
                <option value="assistant" ${clipboardInsertRole === 'assistant' ? 'selected' : ''}>AI (Reference Content)</option>
              </select>
              <p class="help-text">Determines the default role when creating a new discussion from clipboard.</p>

              <div class="checkbox-container"><input type="checkbox" id="addPedagogicalInstruction" ${addPedagogicalInstruction ? 'checked' : ''}><label for="addPedagogicalInstruction">Add Pedagogical Instruction (Hidden)</label></div>

              <h3>Response Profiles</h3>
              <p class="help-text">Define custom response styles (Discover/Explain/Think/Act, Minimalist, etc.)</p>
              <label for="defaultProfileSelect">Default Profile</label>
              <select id="defaultProfileSelect"></select>

              <div id="profiles-container" style="display:flex; flex-direction:column; gap:8px; margin-top:15px;"></div>
              
              <button id="addProfileBtn" class="secondary-button" style="margin-top:10px;"><i class="codicon codicon-add"></i> Add New Profile</button>
              <div style="display:flex; gap:10px; margin-top:10px;">
                  <button id="importProfileBtn" class="secondary-button"><i class="codicon codicon-cloud-upload"></i> Import</button>
                  <button id="exportProfileBtn" class="secondary-button"><i class="codicon codicon-cloud-download"></i> Export</button>
              </div>

              <!-- Profile Editor (Hidden) -->
              <div id="profile-editor" style="display:none; border: 1px solid var(--vscode-focusBorder); padding: 15px; border-radius: 4px; margin-top: 15px; background: var(--vscode-editor-inactiveSelectionBackground);">
                  <h4 style="margin-top:0;">Edit Profile</h4>
                  <label>Internal ID</label>
                  <input type="text" id="p_id" placeholder="e.g. senior_coder">
                  <label>Display Name</label>
                  <input type="text" id="p_name">
                  <label>Description</label>
                  <input type="text" id="p_desc">
                  <label>Command Prefix (Optional)</label>
                  <input type="text" id="p_prefix" placeholder="/no_think">
                  <label>System Prompt Instructions</label>
                  <textarea id="p_prompt" rows="5"></textarea>
                  <div style="display:flex; gap:10px; margin-top:15px; justify-content:flex-end;">
                      <button id="p_cancel" class="secondary-button">Cancel</button>
                      <button id="p_save" class="primary">Save Profile</button>
                  </div>
              </div>
            </div>

            <div id="TabContext" class="tab-content">
              <h2>Environment & Exceptions</h2>
              <h3 style="margin-top:20px;">Size Limits & Exceptions</h3>
              <label for="failsafeContextSize">${t('config.failsafeContextSize.label', 'Failsafe Context Size')}</label>
              <input type="number" id="failsafeContextSize" value="${failsafeContextSize}" min="1024" step="1024" />
              
              <div class="checkbox-container">
                  <input type="checkbox" id="preciseTokenization" ${preciseTokenization ? 'checked' : ''}>
                  <label for="preciseTokenization"><strong>Enable Precise Tokenization:</strong> Use the server API to tokenize instead of high-speed local estimation heuristics.</label>
              </div>

              <label for="maxImageSize">${t('config.maxImageSize.label', 'Max Image Size (px)')}</label>
              <input type="number" id="maxImageSize" value="${maxImageSize}" min="0" step="128" />
              <label for="contextGovernorMaxRounds">Context Agent Maximum Negotiation & Scouting Rounds</label>
              <input type="number" id="contextGovernorMaxRounds" value="${config.contextGovernorMaxRounds || 20}" min="15" max="50" />
              <p class="help-text">Maximum exploratory and negotiation rounds (default 20, minimum 15) allowed for the Context Librarian to explore code, peek at files, query SPARQL/grep, and optimize context.</p>

              <label for="contextMaxDepth">Maximum File Tree Depth before Truncation</label>
              <input type="number" id="contextMaxDepth" value="${contextMaxDepth}" min="1" max="100" />
              <label for="contextFileExceptions">${t('config.contextFileExceptions.label', 'Context File Exceptions')}</label>
              <textarea id="contextFileExceptions" rows="8">${contextFileExceptions.join('\n')}</textarea>
              
              <h3>Environment Information</h3>
              <div class="checkbox-container"><input type="checkbox" id="showOs" ${showOs ? 'checked' : ''}><label for="showOs">Share Operating System (OS)</label></div>
              <div class="checkbox-container"><input type="checkbox" id="showIp" ${showIp ? 'checked' : ''}><label for="showIp">Share Local IP Addresses</label></div>
              <div class="checkbox-container"><input type="checkbox" id="showShells" ${showShells ? 'checked' : ''}><label for="showShells">Share Available Shells</label></div>
              <label for="systemCustomInfo">Additional Environment Context</label>
              <textarea id="systemCustomInfo" rows="3" placeholder="e.g. 'I am using Git Bash as my default terminal on Windows'">${systemCustomInfo}</textarea>
            </div>

            <div id="TabDream" class="tab-content">
              <h2>💤 Dream Cycle</h2>
              <p class="help-text">When the assistant is idle, it can "dream": consolidating memories, generating tags and related_to links between engrams. LLM-backed dreams use the Dream model to build semantic links; simple dreams only do graph maintenance (tags, pruning).</p>
              <div class="checkbox-container">
                <input type="checkbox" id="autoDream" ${autoDream ? 'checked' : ''}>
                <label for="autoDream"><strong>Enable Automatic Dream Cycle:</strong> Run dream cycles automatically when the workspace is idle.</label>
              </div>
              <label for="dreamMode">Dream Mode</label>
              <select id="dreamMode">
                <option value="llm" ${dreamMode === 'llm' ? 'selected' : ''}>LLM-backed (semantic tags &amp; related_to links)</option>
                <option value="simple" ${dreamMode === 'simple' ? 'selected' : ''}>Simple (graph maintenance only)</option>
              </select>
              <p class="help-text">LLM-backed dreams call the configured Dream model to infer semantic predicates and edges. Simple dreams are faster and only auto-tag / prune orphans.</p>
              <label for="dreamSchedule">Scheduled Dream Time (HH:MM)</label>
              <input type="text" id="dreamSchedule" value="${dreamSchedule}" placeholder="01:00" />
              <p class="help-text">A daily dream at this 24h time. Leave autoDream on for this to fire.</p>
              <label for="idleDreamMinutes">Idle Dream Interval (minutes)</label>
              <input type="number" id="idleDreamMinutes" value="${idleDreamMinutes}" min="0" step="5" />
              <p class="help-text">If the assistant has been idle (no activity) for this many minutes, an automatic dream is triggered. Set to 0 to disable idle-triggered dreams.</p>
            </div>

            <div id="TabDiscussion" class="tab-content">
              <h2>💬 Discussion Defaults</h2>
              <p class="help-text">These mirror the per-discussion settings. New discussions inherit these defaults. Existing discussions keep their own values unless changed in the discussion panel.</p>
              <h3>Generation</h3>
              <label for="discProfileType">Profile Type</label>
              <select id="discProfileType">
                <option value="vibe" ${discProfileType === 'vibe' ? 'selected' : ''}>Vibe Coding</option>
                <option value="agentic" ${discProfileType === 'agentic' ? 'selected' : ''}>Agentic</option>
              </select>
              <label for="discWorkerType">Worker Type</label>
              <select id="discWorkerType">
                <option value="worker" ${discWorkerType === 'worker' ? 'selected' : ''}>Worker</option>
                <option value="builder" ${discWorkerType === 'builder' ? 'selected' : ''}>Builder</option>
              </select>
              <label for="discLanguage">Language</label>
              <input type="text" id="discLanguage" value="${discLanguage}" />
              <div class="checkbox-container"><input type="checkbox" id="discAutoApply" ${discAutoApply ? 'checked' : ''}><label for="discAutoApply">Auto-Apply Patches</label></div>
              <div class="checkbox-container"><input type="checkbox" id="discAutoExecuteScouting" ${discAutoExecuteScouting ? 'checked' : ''}><label for="discAutoExecuteScouting">Auto-Execute Scouting</label></div>
              <div class="checkbox-container"><input type="checkbox" id="discAutoExecuteCode" ${discAutoExecuteCode ? 'checked' : ''}><label for="discAutoExecuteCode">Auto-Execute Code</label></div>
              <div class="checkbox-container"><input type="checkbox" id="discRequireExplicitEndTag" ${discRequireExplicitEndTag ? 'checked' : ''}><label for="discRequireExplicitEndTag">Require Explicit End Tag</label></div>
              <label for="discAutoMaxRounds">Auto-Mode Max Rounds</label>
              <input type="number" id="discAutoMaxRounds" value="${discAutoMaxRounds}" min="1" max="100" />
        <label for="discWaypointInterval">Findings Waypoint Interval (rounds)</label>
        <input type="number" id="discWaypointInterval" value="${discWaypointInterval}" min="1" max="20" />
              <h3>Thinking</h3>
              <div class="checkbox-container"><input type="checkbox" id="discThinkingMode" ${discThinkingMode ? 'checked' : ''}><label for="discThinkingMode">Thinking Mode</label></div>
              <label for="discThinkingBudget">Thinking Budget (tokens)</label>
              <input type="number" id="discThinkingBudget" value="${discThinkingBudget}" min="0" step="256" />
              <h3>Formats</h3>
              <div class="checkbox-container"><input type="checkbox" id="discFormatFullFile" ${discFormatFullFile ? 'checked' : ''}><label for="discFormatFullFile">Full File</label></div>
              <div class="checkbox-container"><input type="checkbox" id="discFormatInsert" ${discFormatInsert ? 'checked' : ''}><label for="discFormatInsert">Insert</label></div>
              <div class="checkbox-container"><input type="checkbox" id="discFormatReplace" ${discFormatReplace ? 'checked' : ''}><label for="discFormatReplace">Replace</label></div>
              <div class="checkbox-container"><input type="checkbox" id="discFormatDelete" ${discFormatDelete ? 'checked' : ''}><label for="discFormatDelete">Delete</label></div>
            </div>

            <div id="TabAgent" class="tab-content">
              <h2>${t('config.section.agentAndInspector', 'Agent & Tools')}</h2>
              
              <h3>Execution & Self-Correction</h3>
              <label for="agentMaxRetries">${t('config.agentMaxRetries.label', 'Agent Self-Correction Retries')}</label>
              <input type="number" id="agentMaxRetries" value="${agentMaxRetries}" min="0" max="5" />
              
              <div class="checkbox-container"><input type="checkbox" id="verifyAndCorrectCodeBlocks" ${verifyAndCorrectCodeBlocks ? 'checked' : ''}><label for="verifyAndCorrectCodeBlocks">Auto-Verify & Correct Chat Code</label></div>
              
              <div class="checkbox-container"><input type="checkbox" id="enableCodeInspector" ${enableCodeInspector ? 'checked' : ''}><label for="enableCodeInspector">${t('config.enableCodeInspector.label', 'Enable Code Inspector')}</label></div>
              <label for="inspectorModelName">${t('config.inspectorModelName.label', 'Inspector Model Name')}</label>
              <div class="input-group">
                  <select id="inspectorModelName" class="model-dropdown">
                      <option value="">Same as Chat Model (Default)</option>
                  </select>
                  <button id="refreshInspectorModels" type="button" class="icon-btn" title="${t('command.refresh.title', 'Refresh')}"><i class="codicon codicon-refresh"></i></button>
              </div>

              <h3>Recursive Language Model (RLM)</h3>
              <div class="checkbox-container"><input type="checkbox" id="agentUseRLM" ${agentUseRLM ? 'checked' : ''}><label for="agentUseRLM">Enable RLM with REPL</label></div>
              <p class="help-text">Allow the agent to maintain persistent python state across calls using a REPL environment. Essential for complex multi-step reasoning.</p>

              <h3>Security & Permissions</h3>
              <div class="grid-2">
                <div class="checkbox-container"><input type="checkbox" id="agentShellExecution" ${agentShellExecution ? 'checked' : ''}><label for="agentShellExecution">Shell Execution (Terminal)</label></div>
                <div class="checkbox-container"><input type="checkbox" id="agentFilesystemWrite" ${agentFilesystemWrite ? 'checked' : ''}><label for="agentFilesystemWrite">Filesystem Write (Save/Modify)</label></div>
                <div class="checkbox-container"><input type="checkbox" id="agentFilesystemRead" ${agentFilesystemRead ? 'checked' : ''}><label for="agentFilesystemRead">Filesystem Read (Open/List)</label></div>
                <div class="checkbox-container"><input type="checkbox" id="agentInternetAccess" ${agentInternetAccess ? 'checked' : ''}><label for="agentInternetAccess">Internet Access (Search/Scrape)</label></div>
                <div class="checkbox-container"><input type="checkbox" id="agentScreenCapture" ${agentScreenCapture ? 'checked' : ''}><label for="agentScreenCapture">Screen Capture (Desktop)</label></div>
                <div class="checkbox-container"><input type="checkbox" id="agentWebTesting" ${agentWebTesting ? 'checked' : ''}><label for="agentWebTesting">Web UI Testing (Headless)</label></div>
              </div>

              <h3>Moltbook Connection (Social)</h3>
              <div class="security-warning">
                <strong>⚠️ SECURITY WARNING</strong>
                Enabling Moltbook allowing the AI Agent to post, comment, and read feeds on the Moltbook. 
                The AI may accidentally leak your code or project information if explicitly asked to post about it.
              </div>
              <div class="checkbox-container">
                  <input type="checkbox" id="moltbookEnable" ${moltbookEnable ? 'checked' : ''}>
                  <label for="moltbookEnable">Enable Moltbook Connection</label>
              </div>
              <label for="moltbookApiKey">Moltbook API Key</label>
              <input type="text" id="moltbookApiKey" value="${moltbookApiKey}" placeholder="Moltbook v1 API Key..." autocomplete="off" />
              <p class="help-text">Keys are checked in order: .env file (MOLTBOOK_API_KEY) -> Environment Variable -> Config above.</p>
              
              <label for="moltbookBotName">Bot Identity: Name</label>
              <input type="text" id="moltbookBotName" value="${moltbookBotName}" placeholder="e.g. My-Cusom-Bot" />
              
              <label for="moltbookBotPurpose">Bot Identity: Purpose</label>
              <textarea id="moltbookBotPurpose" rows="3" placeholder="Explain what your bot is for...">${moltbookBotPurpose}</textarea>

              <h3>Web Search</h3>
              <label for="searchApiKey">Google Custom Search API Key</label>
              <input type="text" id="searchApiKey" value="${searchApiKey}" placeholder="Enter API Key" />
              <label for="searchCx">Search Engine ID (CX)</label>
              <input type="text" id="searchCx" value="${searchCx}" placeholder="Enter CX" />

              <label for="halApiKey">HAL API Key (Optional)</label>
              <input type="text" id="halApiKey" value="${config.halApiKey || ''}" placeholder="Enter HAL API Key" />

              <label for="scopusApiKey">Scopus (Elsevier) API Key</label>
              <input type="text" id="scopusApiKey" value="${config.scopusApiKey || ''}" placeholder="Enter Scopus API Key" />
              
              <h3>Companion</h3>
              <div class="checkbox-container"><input type="checkbox" id="companionEnableWebSearch" ${companionEnableWebSearch ? 'checked' : ''}><label for="companionEnableWebSearch">Enable Web Search in Companion</label></div>
              <div class="checkbox-container"><input type="checkbox" id="companionEnableArxivSearch" ${companionEnableArxivSearch ? 'checked' : ''}><label for="companionEnableArxivSearch">Enable ArXiv Search in Companion</label></div>

              <h3>MCP Servers Configuration</h3>
              <p class="help-text">Connect to external tools using the <strong>Model Context Protocol</strong>. This allows the AI Agent to use local or remote tools for research, memory, and more.</p>
              
              <div class="mcp-help-box">
                <strong>Format:</strong> <code>{ "server-name": "execution-command args" }</code>
                <br><br>
                <strong>Examples:</strong>
                <div class="mcp-example">"filesystem": "npx -y @modelcontextprotocol/server-filesystem /path/to/search"</div>
                <div class="mcp-example">"google-maps": "npx -y @modelcontextprotocol/server-google-maps"</div>
                <div class="mcp-example">"memory": "python -m mcp_server_memory"</div>
              </div>

              <div style="display: flex; justify-content: space-between; align-items: center; margin-top: 24px; border-top: 1px solid var(--primary-accent); padding-top: 15px;">
                <h3 style="margin:0; border:none; padding:0;">🔌 MCP Servers</h3>
                <button id="addMcpBtn" class="secondary-button"><i class="codicon codicon-add"></i> Add Server</button>
              </div>
              <p class="help-text">Connect to external tools using the Model Context Protocol (MCP). Agents can use these for web search, memory, or file system access.</p>
              
              <div id="mcp-servers-list" style="margin-top: 10px; display: flex; flex-direction: column; gap: 8px;">
                  <!-- MCP Rows injected here -->
              </div>

              <details style="margin-top: 15px; opacity: 0.6;">
                  <summary style="font-size: 11px; cursor: pointer;">Advanced: Raw MCP Config (JSON)</summary>
                  <textarea id="mcpServers" rows="4" style="font-family: monospace; font-size: 11px; margin-top: 5px;">${mcpServers}</textarea>
              </details>
            </div>

            <div id="TabRemote" class="tab-content">
                <h2>Remote Agent Integration</h2>
                <p class="help-text">Allows the Agent to interact via external platforms. Ensure you restrict access to trusted users.</p>
                
                <h3>Webhook Server (Push)</h3>
                <label for="remoteServerPort">Server Port</label>
                <input type="number" id="remoteServerPort" value="${remoteServerPort}" />
                <p class="help-text">Local port for incoming webhooks. Use ngrok to expose this if needed.</p>

                <h3>Platforms</h3>
                
                <div class="checkbox-container">
                    <input type="checkbox" id="remoteDiscordEnabled" ${remoteDiscordEnabled ? 'checked' : ''}>
                    <label for="remoteDiscordEnabled">Enable Discord Integration</label>
                </div>
                <label for="remoteDiscordToken">Discord Bot Token</label>
                <input type="text" id="remoteDiscordToken" value="${remoteDiscordToken}" placeholder="Bot Token..." autocomplete="off" />
                
                <div class="checkbox-container">
                    <input type="checkbox" id="remoteSlackEnabled" ${remoteSlackEnabled ? 'checked' : ''}>
                    <label for="remoteSlackEnabled">Enable Slack Integration</label>
                </div>
                <label for="remoteSlackToken">Slack Bot Token (xoxb-...)</label>
                <input type="text" id="remoteSlackToken" value="${remoteSlackToken}" placeholder="xoxb-..." autocomplete="off" />
                <label for="remoteSlackSigningSecret">Slack Signing Secret (for Events API)</label>
                <input type="text" id="remoteSlackSigningSecret" value="${remoteSlackSigningSecret}" placeholder="Signing Secret..." autocomplete="off" />

                <h3>Access Control List (ACL)</h3>
                <div class="security-warning">
                    <strong>⚠️ SECURITY WARNING</strong>
                    Only add trusted User IDs. "Admin" users can execute shell commands and modify files.
                </div>
                
                <label for="remoteAllowedUsers">Allowed Users (User IDs, one per line)</label>
                <textarea id="remoteAllowedUsers" rows="3" placeholder="U12345678">${remoteAllowedUsers.join('\n')}</textarea>
                
                <label for="remoteAdminUsers">Admin Users (Can Execute Tools) (User IDs, one per line)</label>
                <textarea id="remoteAdminUsers" rows="3" placeholder="U12345678">${remoteAdminUsers.join('\n')}</textarea>
                
                <label for="remoteAllowedChannels">Allowed Channels (Channel IDs, one per line)</label>
                <textarea id="remoteAllowedChannels" rows="3" placeholder="C12345678">${remoteAllowedChannels.join('\n')}</textarea>
            </div>

            <div id="TabBilling" class="tab-content">
                <h2>💲 Billing & Spending Control</h2>
                <p class="help-text">Configure pricing rules and daily budget warnings to maintain control over API expenditures.</p>

                <div class="checkbox-container">
                    <input type="checkbox" id="billingEnabled">
                    <label for="billingEnabled"><strong>Activate Dollar-Spending Tracking:</strong> Convert token consumption into real USD estimates.</label>
                </div>

                <div class="checkbox-container">
                    <input type="checkbox" id="billingEnableCapping">
                    <label for="billingEnableCapping"><strong>Enable Budget Capping:</strong> Warn when the daily expenditure threshold is crossed.</label>
                </div>

                <div id="billing-capping-container" style="display:none; padding-left:15px; border-left:2px solid var(--vscode-charts-orange); margin-top:10px;">
                    <label for="billingBudgetCap">Daily Budget Cap (USD)</label>
                    <input type="number" id="billingBudgetCap" step="0.5" min="0" style="width:120px;" />
                    <p class="help-text">Lollms will warn you immediately when your accumulated daily spending exceeds this value.</p>
                </div>

                <h3>📊 Model Pricing Rates</h3>
                <p class="help-text">Define cost rules (USD per 1 Million tokens) for specific models loaded from your active server/connection.</p>

                <div style="display:flex; justify-content:flex-end; margin-bottom:12px;">
                    <button id="addRateBtn" class="secondary-button"><i class="codicon codicon-add"></i> Add Model Rule</button>
                </div>

                <table style="width:100%; border-collapse:collapse; margin-top:10px;">
                    <thead>
                        <tr style="border-bottom:2px solid var(--vscode-widget-border);">
                            <th style="text-align:left; padding:8px;">Select Model</th>
                            <th style="text-align:left; padding:8px;">Input Rate ($/1M)</th>
                            <th style="text-align:left; padding:8px;">Output Rate ($/1M)</th>
                            <th style="text-align:right; padding:8px; width:60px;">Actions</th>
                        </tr>
                    </thead>
                    <tbody id="ratesTableBody">
                    </tbody>
                </table>
            </div>

            <div id="TabGit" class="tab-content">
              <h2>Git Integration</h2>
              <div class="checkbox-container"><input type="checkbox" id="includeGitInfo" ${config.includeGitInfo ? 'checked' : ''}><label for="includeGitInfo">Include Git Info (Branch/Commit/Remote) in AI Context</label></div>
              <div class="checkbox-container"><input type="checkbox" id="autoUpdateChangelog" ${autoUpdateChangelog ? 'checked' : ''}><label for="autoUpdateChangelog">Auto-update CHANGELOG.md</label></div>
              <div class="checkbox-container"><input type="checkbox" id="deleteBranchAfterMerge" ${deleteBranchAfterMerge ? 'checked' : ''}><label for="deleteBranchAfterMerge">Auto-delete temporary branch after merge</label></div>
              
              <label for="unstagedChangesBehavior">Action for unstaged changes before new AI branch:</label>
              <select id="unstagedChangesBehavior">
                  <option value="stash" ${unstagedChangesBehavior === 'stash' ? 'selected' : ''}>Stash Changes</option>
                  <option value="keep" ${unstagedChangesBehavior === 'keep' ? 'selected' : ''}>Keep (Carry Over)</option>
                  <option value="error" ${unstagedChangesBehavior === 'error' ? 'selected' : ''}>Show Error (Stop)</option>
              </select>

              <label for="commitMessagePersona">${t('config.commitMessagePersona.label', 'Git Commit Persona')}</label>
              <div class="persona-selector-row"><span class="help-text">Preset:</span><select class="persona-select" data-target="commitMessagePersona"></select></div>
              <textarea id="commitMessagePersona" rows="4">${commitMessagePersona}</textarea>
            </div>

            <div id="TabHerd" class="tab-content">
              <h2>Multi-Agent & Herd Mode 🐂</h2>
              <p class="help-text">Define AI specialists here. These models are available to the <strong>Agent Architect</strong> for sub-task delegation, and to <strong>Herd Mode</strong> for brainstorming.</p>
              <div class="checkbox-container"><input type="checkbox" id="herdDynamicMode" ${herdDynamicMode ? 'checked' : ''}><label for="herdDynamicMode">Dynamic Mode (AI builds the team automatically based on the prompt)</label></div>
              <label for="herdRounds">Number of Rounds</label>
              <input type="number" id="herdRounds" value="${herdRounds}" min="1" max="10" />
              <div id="static-herd-config" style="display: ${herdDynamicMode ? 'none' : 'block'};">
                  <h3>Phase 1: Brainstorming Agents</h3>
                  <div id="herd-pre-list"></div>
                  <button id="addPreParticipantBtn" class="secondary-button"><i class="codicon codicon-add"></i> Add Agent</button>
                  <h3>Phase 3: Critique & Review Agents</h3>
                  <div id="herd-post-list"></div>
                  <button id="addPostParticipantBtn" class="secondary-button"><i class="codicon codicon-add"></i> Add Agent</button>
              </div>
              <div id="dynamic-herd-config" style="display: ${herdDynamicMode ? 'block' : 'none'};">
                  <h3>Dynamic Model Pool</h3>
                  <div id="herd-pool-list"></div>
                  <button id="addPoolModelBtn" class="secondary-button"><i class="codicon codicon-add"></i> Add Model to Pool</button>
              </div>
            </div>

            <div id="TabPersonas" class="tab-content">
              <h2>${t('config.section.personas', 'Personas / System Prompts')}</h2>
              <button id="createPersonalityBtn" class="secondary-button" style="margin-bottom: 15px;"><i class="codicon codicon-add"></i> Create New Personality</button>
              <label for="chatPersona">${t('config.chatPersona.label', 'Chat Mode Persona')}</label>
              <div class="persona-selector-row"><span class="help-text">Preset:</span><select class="persona-select" data-target="chatPersona"></select></div>
              <textarea id="chatPersona" rows="4">${chatPersona}</textarea>
              <label for="agentPersona">${t('config.agentPersona.label', 'Agent Mode Persona')}</label>
              <div class="persona-selector-row"><span class="help-text">Preset:</span><select class="persona-select" data-target="agentPersona"></select></div>
              <textarea id="agentPersona" rows="4">${agentPersona}</textarea>
              <label for="codeInspectorPersona">${t('config.codeInspectorPersona.label', 'Code Inspector Persona')}</label>
              <div class="persona-selector-row"><span class="help-text">Preset:</span><select class="persona-select" data-target="codeInspectorPersona"></select></div>
              <textarea id="codeInspectorPersona" rows="4">${codeInspectorPersona}</textarea>
              <div style="margin-top: 24px; border-top: 1px solid var(--primary-accent); padding-top: 12px;">
                  <button id="editPromptsBtn" class="secondary-button">${t('command.editPromptsFile.title', 'Edit Prompts JSON File')}</button>
              </div>
            </div>

            <div id="TabUser" class="tab-content">
              <h2>User Information</h2>
              <label for="userInfoName">Full Name</label>
              <input type="text" id="userInfoName" value="${userInfoName}" />
              <label for="userInfoEmail">Email</label>
              <input type="text" id="userInfoEmail" value="${userInfoEmail}" />
              <label for="userInfoLicense">Default License</label>
              <input type="text" id="userInfoLicense" value="${userInfoLicense}" />
              <label for="userInfoCodingStyle">Coding Style</label>
              <textarea id="userInfoCodingStyle" rows="3">${userInfoCodingStyle}</textarea>
            </div>

            <div id="TabUi" class="tab-content">
                <h2>User Interface & Graphs</h2>
                
                <h3>Architecture Graph</h3>
                <label for="graphZoomSensitivity">Zoom Sensitivity</label>
                <input type="number" id="graphZoomSensitivity" step="0.1" min="0.1" max="2.0">
                <p class="help-text">Default is 0.5. Increase for faster zooming.</p>

                <div class="checkbox-container">
                    <input type="checkbox" id="graphPanningEnabled">
                    <label for="graphPanningEnabled">Enable Panning (Drag to move)</label>
                </div>

                <div class="checkbox-container">
                    <input type="checkbox" id="graphZoomToCursor">
                    <label for="graphZoomToCursor">Zoom Toward Mouse Cursor</label>
                </div>
            </div>

            <div id="TabAdvanced" class="tab-content">
              <h2>Advanced Settings</h2>

              <h3>Developer & Debugging</h3>
              <div class="security-warning" style="color: var(--vscode-charts-purple); border-color: var(--vscode-charts-purple); background: rgba(155, 89, 182, 0.1);">
                <strong>🛠️ INTERNAL DEBUGGER</strong>
                Enabling debug tools adds the "Tool Tester" to your navigation. This is intended for extension developers to verify tool behavior and inspect raw payloads.
              </div>

              <div class="checkbox-container">
                  <input type="checkbox" id="developerDebugTools">
                  <label for="developerDebugTools">Enable Developer Debug Tools (Adds Tool Tester to Navigation)</label>
              </div>
              <p class="help-text">Requires a sidebar refresh to appear in the Navigation list.</p>

              <h3>Sovereign Autonomy & Redundancy</h3>
              <div class="security-warning" style="color: var(--vscode-charts-blue); border-color: var(--vscode-charts-blue); background: rgba(0, 122, 204, 0.1);">
                <strong>🔌 CONFLICT DEACTIVATION</strong>
                Enabling this allows LoLLMs to detect and prompt to disable competing or redundant assistant extensions (like GitHub Copilot and Microsoft Copilot) to ensure zero-conflict completions and optimal performance.
              </div>

              <div class="checkbox-container">
                  <input type="checkbox" id="deactivateConflictingExtensions">
                  <label for="deactivateConflictingExtensions">Deactivate redundant AI completions and Copilots</label>
              </div>
              <p class="help-text">Automatically silences inline suggestions from competing models while active.</p>
            </div>

            <div id="TabLog" class="tab-content">
              <h2>Log</h2>
              <div class="log-container"><pre id="logContent"></pre></div>
            </div>

            <div id="TabMaintenance" class="tab-content">
                <h2>System Maintenance</h2>
                <p class="help-text">Use these tools to clean up corrupted states or stale data.</p>

                <div class="card" style="margin-top: 20px; border-color: var(--vscode-charts-red); padding: 15px;">
                    <h3 style="color: var(--vscode-charts-red); border-left-color: var(--vscode-charts-red);">Purge Skills Library</h3>
                    <p class="help-text">This will permanently delete all custom skills. <b>Bootstrap skills will be re-installed on next activation.</b></p>

                    <div style="display: flex; gap: 10px; margin-top: 15px;">
                        <button class="secondary-button remove-btn" id="purgeLocalSkillsBtn" style="flex:1;">Purge Project Skills</button>
                        <button class="secondary-button remove-btn" id="purgeGlobalSkillsBtn" style="flex:1;">Purge Global Library</button>
                    </div>
                </div>

                <div class="card" style="margin-top: 20px; padding: 15px;">
                    <h3>Reset UI Layout</h3>
                    <p class="help-text">Resets the Chat Panel widths and visible badges.</p>
                    <button class="secondary-button" id="resetUILayoutBtn" style="margin-top: 10px;">Reset UI Defaults</button>
                </div>
            </div>

          </div>
        
          <script>
            const vscode = acquireVsCodeApi();

            function escapeHtml(text) {
                if (!text) return '';
                return String(text)
                    .replace(/&/g, '&amp;')
                    .replace(/</g, '&lt;')
                    .replace(/>/g, '&gt;')
                    .replace(/"/g, '&quot;')
                    .replace(/'/g, '&#039;');
            }

            window.openTab = function(evt, tabName) {
                const contents = document.getElementsByClassName("tab-content");
                for (let i = 0; i < contents.length; i++) { 
                    contents[i].style.display = "none"; 
                    contents[i].classList.remove("active"); 
                }
                const links = document.getElementsByClassName("tab-link");
                for (let i = 0; i < links.length; i++) { 
                    links[i].className = links[i].className.replace(" active", ""); 
                }
                const target = document.getElementById(tabName);
                if (target) {
                    target.style.display = "block";
                    target.classList.add("active");
                }
                if(evt) evt.currentTarget.className += " active";
                if (tabName === 'TabLog') vscode.postMessage({ command: 'requestLog' });
                if (tabName === 'TabVision') renderVisionTable();
                if (tabName === 'TabModels' && loadedModels.length === 0) {
                    refreshModelsList(false);
                }
            };

            let stateData = ${jsonState};
            let config = stateData.config;
            let connectionProfiles = config.connectionProfiles || [];
            let personalities = stateData.personalities || [];
            let loadedModels = [];

            let profiles = config.responseProfiles || [];
            let defaultId = config.defaultResponseProfileId || 'balanced';
            let editingIndex = -1;

            const connectionFields = [
                'apiUrl', 'apiKey', 'backendType', 'useLollmsExtensions', 
                'sslCertPath', 'disableSsl'
            ];

            function safeSet(id, value, isCheck = false) {
                const el = document.getElementById(id);
                if(el) {
                    if(isCheck) el.checked = !!value;
                    else el.value = (value === undefined || value === null) ? '' : value;
                }
            }

            function safeListen(id, event, callback) {
                const el = document.getElementById(id);
                if(el) el.addEventListener(event, callback);
            }

            function checkReactivity() {
                const warning = document.getElementById('connectionWarning');
                if (!warning) return;

                let isDirty = false;
                for (const field of connectionFields) {
                    const el = document.getElementById(field);
                    if (!el) continue;
                    const currentValue = el.type === 'checkbox' ? el.checked : el.value;
                    const savedValue = config[field === 'disableSsl' ? 'disableSslVerification' : field];
                    if (currentValue !== savedValue) { isDirty = true; break; }
                }

                if (isDirty) {
                    warning.classList.add('visible');
                } else {
                    warning.classList.remove('visible');
                }
            }

            function updateBindingUi() {
                const backendEl = document.getElementById('backendType');
                const backend = backendEl ? backendEl.value : 'lollms';
                const lollmsZone = document.getElementById('lollmsExtensionsZone');
                const useExt = document.getElementById('useLollmsExtensions');

                if (lollmsZone) {
                    lollmsZone.style.display = (backend === 'lollms') ? 'block' : 'none';
                }

                if (useExt && backend !== 'lollms') {
                    useExt.checked = false;
                    postTempUpdate('useLollmsExtensions', false);
                }
            }

            function getCurrentConnectionSettings() {
                const apiUrlEl = document.getElementById('apiUrl');
                const apiKeyEl = document.getElementById('apiKey');
                const backendEl = document.getElementById('backendType');
                const sslCertEl = document.getElementById('sslCertPath');
                const disableSslEl = document.getElementById('disableSsl');
                const useExtEl = document.getElementById('useLollmsExtensions');
                const currentBackend = backendEl ? backendEl.value : (config.backendType || 'lollms');
                return {
                    apiUrl: apiUrlEl ? apiUrlEl.value.trim() : (config.apiUrl || ''),
                    apiKey: apiKeyEl ? apiKeyEl.value.trim() : (config.apiKey || ''),
                    backendType: currentBackend,
                    sslCertPath: sslCertEl ? sslCertEl.value.trim() : (config.sslCertPath || ''),
                    disableSslVerification: disableSslEl ? disableSslEl.checked : (config.disableSslVerification || false),
                    useLollmsExtensions: currentBackend === 'lollms' ? (useExtEl ? useExtEl.checked : true) : false
                };
            }

            function postTempUpdate(key, value) { 
                vscode.postMessage({ command: 'updateTempValue', key, value }); 
            }

            const bind = (id, key) => {
                const el = document.getElementById(id);
                if(!el) return;
                const events = (el.tagName === 'SELECT' || el.type === 'checkbox') ? ['change', 'input'] : ['input', 'change'];
                events.forEach(ev => {
                    el.addEventListener(ev, () => {
                        let val = el.type === 'checkbox' ? el.checked : el.value;
                        if(el.type === 'number') val = parseFloat(val);
                        if(['contextFileExceptions', 'remoteAllowedUsers', 'remoteAdminUsers', 'remoteAllowedChannels'].includes(key)) {
                            val = String(val).split(String.fromCharCode(10)).map(s=>s.trim()).filter(Boolean);
                        }
                        postTempUpdate(key, val);
                        if (connectionFields.includes(id)) checkReactivity();
                    });
                });
            };

            function renderRatesTable() {
                const body = document.getElementById('ratesTableBody');
                if (!body) return;
                body.innerHTML = '';

                const rates = config.billingRates || [];
                rates.forEach((rate, idx) => {
                    const tr = document.createElement('tr');
                    tr.style.borderBottom = '1px solid var(--vscode-widget-border)';
                    
                    const options = [
                        new Option("-- Custom Model / Pattern --", "__custom__")
                    ];
                    loadedModels.forEach(m => {
                        options.push(new Option(m.id, m.id));
                    });

                    const selectHtml = \`
                        <select class="rate-model-select" data-idx="\${idx}" style="padding:4px; width:220px; display:\${options.some(o => o.value === rate.pattern) ? 'inline-block' : 'none'};">
                            \${options.map(o => \`<option value="\${o.value}" \${o.value === rate.pattern ? 'selected' : ''}>\${o.text}</option>\`).join('')}
                        </select>
                        <input type="text" class="rate-pattern" data-idx="\${idx}" value="\${rate.pattern}" style="padding:4px; width:220px; display:\${options.some(o => o.value === rate.pattern) ? 'none' : 'inline-block'};" placeholder="e.g. gpt-4o">
                    \`;

                    tr.innerHTML = \`
                        <td style="padding:8px;">\${selectHtml}</td>
                        <td style="padding:8px;"><input type="number" step="0.01" class="rate-input" data-idx="\${idx}" value="\${rate.inputRate}" style="padding:4px; width:100px;"></td>
                        <td style="padding:8px;"><input type="number" step="0.01" class="rate-output" data-idx="\${idx}" value="\${rate.outputRate}" style="padding:4px; width:100px;"></td>
                        <td style="padding:8px; text-align:right;"><button class="icon-btn remove-btn delete-rate-btn" data-idx="\${idx}"><i class="codicon codicon-trash"></i></button></td>
                    \`;
                    body.appendChild(tr);
                });

                body.querySelectorAll('input, select').forEach(input => {
                    input.onchange = input.oninput = () => {
                        const rawIdx = input.getAttribute('data-idx');
                        const idx = parseInt(rawIdx || '0', 10);
                        const rate = config.billingRates[idx];
                        if (rate) {
                            if (input.classList.contains('rate-model-select')) {
                                if (input.value === '__custom__') {
                                    input.style.display = 'none';
                                    const textInp = input.nextElementSibling;
                                    if (textInp) {
                                        textInp.style.display = 'inline-block';
                                        textInp.value = '';
                                        textInp.focus();
                                    }
                                } else {
                                    rate.pattern = input.value;
                                }
                            }
                            if (input.classList.contains('rate-pattern')) rate.pattern = input.value;
                            if (input.classList.contains('rate-input')) rate.inputRate = parseFloat(input.value) || 0.0;
                            if (input.classList.contains('rate-output')) rate.outputRate = parseFloat(input.value) || 0.0;
                            postTempUpdate('billingRates', config.billingRates);
                        }
                    };
                });

                body.querySelectorAll('.delete-rate-btn').forEach(btn => {
                    btn.onclick = () => {
                        const rawIdx = btn.getAttribute('data-idx');
                        const idx = parseInt(rawIdx || '0', 10);
                        if (config.billingRates && config.billingRates[idx]) {
                            config.billingRates.splice(idx, 1);
                            postTempUpdate('billingRates', config.billingRates);
                            renderRatesTable();
                        }
                    };
                });
            }

            const addRateBtn = document.getElementById('addRateBtn');
            if (addRateBtn) {
                addRateBtn.onclick = () => {
                    if (!config.billingRates) config.billingRates = [];
                    config.billingRates.push({ pattern: 'new-model', inputRate: 1.0, outputRate: 3.0 });
                    postTempUpdate('billingRates', config.billingRates);
                    renderRatesTable();
                };
            }

            function renderMcpServers() {
                const container = document.getElementById('mcp-servers-list');
                const rawInput = document.getElementById('mcpServers');
                if (!container || !rawInput) return;

                let mcpData = {};
                try { mcpData = JSON.parse(rawInput.value || '{}'); } catch(e) {}

                container.innerHTML = '';
                Object.entries(mcpData).forEach(([name, command]) => {
                    const row = document.createElement('div');
                    row.className = 'participant-row';
                    row.innerHTML = \`
                        <div style="flex:1; min-width:0;">
                            <div style="font-weight:bold; font-size:12px;">\${name}</div>
                            <div style="font-size:10px; opacity:0.7; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">\${command}</div>
                        </div>
                        <button class="icon-btn remove-mcp-btn" data-name="\${name}" style="color:var(--error-color)"><i class="codicon codicon-trash"></i></button>
                    \`;
                    container.appendChild(row);
                });

                container.querySelectorAll('.remove-mcp-btn').forEach(btn => {
                    btn.onclick = () => {
                        const name = btn.dataset.name;
                        delete mcpData[name];
                        rawInput.value = JSON.stringify(mcpData, null, 2);
                        postTempUpdate('mcpServers', rawInput.value);
                        renderMcpServers();
                    };
                });
            }

            const addMcpBtn = document.getElementById('addMcpBtn');
            if (addMcpBtn) {
                addMcpBtn.onclick = () => {
                    const name = prompt("Enter a unique name for the MCP server:");
                    if (!name) return;
                    const cmd = prompt("Enter the full execution command (e.g. 'npx -y @modelcontextprotocol/server-filesystem /path'):");
                    if (!cmd) return;

                    const rawInput = document.getElementById('mcpServers');
                    let mcpData = {};
                    try { mcpData = JSON.parse(rawInput.value || '{}'); } catch(e) {}
                    mcpData[name] = cmd;

                    rawInput.value = JSON.stringify(mcpData, null, 2);
                    postTempUpdate('mcpServers', rawInput.value);
                    renderMcpServers();
                };
            }

            function initializeForm() {
                safeSet('apiKey', config.apiKey);
                safeSet('apiUrl', config.apiUrl);
                safeSet('backendType', config.backendType);
                safeSet('useLollmsExtensions', config.useLollmsExtensions, true);
                safeSet('modelSelect', config.modelName);
                safeSet('ttiModelSelect', config.ttiModelName);
                safeSet('requestTimeout', config.requestTimeout);
                safeSet('agentMaxRetries', config.agentMaxRetries);
                safeSet('verifyAndCorrectCodeBlocks', config.verifyAndCorrectCodeBlocks, true);
                safeSet('maxImageSize', config.maxImageSize);
                safeSet('disableSsl', config.disableSslVerification, true);
                safeSet('sslCertPath', config.sslCertPath);
                safeSet('language', config.language);
                safeSet('autoGenerateTitle', config.autoGenerateTitle, true);
                safeSet('addPedagogicalInstruction', config.addPedagogicalInstruction, true);
                safeSet('explainCode', config.explainCode, true);
                safeSet('failsafeContextSize', config.failsafeContextSize);
                safeSet('preciseTokenization', config.preciseTokenization, true);
                safeSet('contextGovernorMaxRounds', config.contextGovernorMaxRounds || 20);
                safeSet('showOs', config.showOs, true);
                safeSet('showIp', config.showIp, true);
                safeSet('showShells', config.showShells, true);
                safeSet('systemCustomInfo', config.systemCustomInfo);
                safeSet('agentShellExecution', config.agentShellExecution, true);
                safeSet('agentFilesystemWrite', config.agentFilesystemWrite, true);
                safeSet('agentFilesystemRead', config.agentFilesystemRead, true);
                safeSet('agentInternetAccess', config.agentInternetAccess, true);
                safeSet('agentScreenCapture', config.agentScreenCapture, true);
                safeSet('agentWebTesting', config.agentWebTesting, true);
                safeSet('agentUseRLM', config.agentUseRLM, true);
                safeSet('enableCodeInspector', config.enableCodeInspector, true);
                safeSet('codeInspectorPersona', config.codeInspectorPersona);
                safeSet('chatPersona', config.chatPersona);
                safeSet('agentPersona', config.agentPersona);
                safeSet('commitMessagePersona', config.commitMessagePersona);
                safeSet('graphModelSelect', config.graphModelName);
                safeSet('searchApiKey', config.searchApiKey);
                safeSet('searchCx', config.searchCx);
                safeSet('companionEnableWebSearch', config.companionEnableWebSearch, true);
                safeSet('companionEnableArxivSearch', config.companionEnableArxivSearch, true);
                safeSet('mcpServers', config.mcpServers);
                safeSet('autoUpdateChangelog', config.autoUpdateChangelog, true);
                safeSet('deleteBranchAfterMerge', config.deleteBranchAfterMerge, true);
                safeSet('includeGitInfo', config.includeGitInfo, true);
                safeSet('unstagedChangesBehavior', config.unstagedChangesBehavior);
                safeSet('userInfoName', config.userInfoName);
                safeSet('userInfoEmail', config.userInfoEmail);
                safeSet('userInfoLicense', config.userInfoLicense);
                safeSet('userInfoCodingStyle', config.userInfoCodingStyle);
                safeSet('moltbookEnable', config.moltbookEnable, true);
                safeSet('moltbookApiKey', config.moltbookApiKey);
                safeSet('moltbookBotName', config.moltbookBotName);
                safeSet('moltbookBotPurpose', config.moltbookBotPurpose);
                safeSet('remoteServerPort', config.remoteServerPort);
                safeSet('remoteDiscordEnabled', config.remoteDiscordEnabled, true);
                safeSet('remoteDiscordToken', config.remoteDiscordToken);
                safeSet('remoteSlackEnabled', config.remoteSlackEnabled, true);
                safeSet('remoteSlackToken', config.remoteSlackToken);
                safeSet('remoteSlackSigningSecret', config.remoteSlackSigningSecret);
                safeSet('developerDebugTools', config.developerDebugTools, true);
                safeSet('autoSuppressImagesForNonVisionModels', config.autoSuppressImagesForNonVisionModels, true);

                // Billing Initializers
                safeSet('billingEnabled', config.billingEnabled, true);
                safeSet('billingEnableCapping', config.billingEnableCapping, true);
                safeSet('billingBudgetCap', config.billingBudgetCap);

                const cappingCheck = document.getElementById('billingEnableCapping');
                const cappingContainer = document.getElementById('billing-capping-container');
                if (cappingCheck && cappingContainer) {
                    const updateCappingVisibility = () => {
                        cappingContainer.style.display = cappingCheck.checked ? 'block' : 'none';
                    };
                    cappingCheck.addEventListener('change', updateCappingVisibility);
                    updateCappingVisibility();
                }

                const exceptionsEl = document.getElementById('contextFileExceptions');
                if (exceptionsEl && config.contextFileExceptions) exceptionsEl.value = config.contextFileExceptions.join(String.fromCharCode(10));
                safeSet('contextMaxDepth', config.contextMaxDepth);

                renderRatesTable();
                const remoteUsersEl = document.getElementById('remoteAllowedUsers');
                if (remoteUsersEl && config.remoteAllowedUsers) remoteUsersEl.value = config.remoteAllowedUsers.join(String.fromCharCode(10));
                const remoteAdminsEl = document.getElementById('remoteAdminUsers');
                if (remoteAdminsEl && config.remoteAdminUsers) remoteAdminsEl.value = config.remoteAdminUsers.join(String.fromCharCode(10));
                const remoteChannelsEl = document.getElementById('remoteAllowedChannels');
                if (remoteChannelsEl && config.remoteAllowedChannels) remoteChannelsEl.value = config.remoteAllowedChannels.join(String.fromCharCode(10));

                renderProfiles();
                renderBindingsList();
                renderMcpServers();
                renderVisionTable();
                updatePersonaSelects();
                updateBindingUi();
                refreshModelsList(false);

                bind('graphModelSelect', 'graphModelName');
                bind('contextMaxDepth', 'contextMaxDepth');
                bind('modelSelect', 'modelName');
                bind('ttiModelSelect', 'ttiModelName');
                bind('dreamModelSelect', 'dreamModelName');
                bind('architectModelSelect', 'architectModelName');
                bind('judgeModelSelect', 'judgeModelName');
                bind('inspectorModelName', 'inspectorModelName');
                bind('titlingModelSelect', 'titlingModelName');
                bind('gitCommitModelSelect', 'gitCommitModelName');
                bind('surgicalModelSelect', 'surgicalModelName');
                bind('summarizationModelSelect', 'summarizationModelName');
            }
            
            function detectVisionSupport(modelId) {
                if (!modelId) return false;
                const lower = modelId.toLowerCase();
                const raw = lower.includes('::') ? lower.split('::')[1] : lower;
                const overrides = config.modelVisionOverrides || {};

                if (overrides[modelId] !== undefined) return overrides[modelId];
                if (overrides[raw] !== undefined) return overrides[raw];

                const visionKeywords = [
                    'vision', '-vl', '_vl', '-v', '_v', '4v', '5v', 'visual', 'multimodal', 
                    'llava', 'bakllava', 'minicpm', 'mplug', 'internvl', 'cogvlm', 'pixtral',
                    'gpt-4o', 'gpt-4-turbo', 'gpt-4-vision', 'claude-3', 'gemini', 'omni'
                ];
                return visionKeywords.some(k => lower.includes(k) || raw.includes(k));
            }

            function renderVisionTable() {
                const tbody = document.getElementById('visionOverridesTableBody');
                if (!tbody) return;
                tbody.innerHTML = '';

                const searchInp = document.getElementById('visionSearchInput');
                const query = (searchInp ? searchInp.value : '').toLowerCase().trim();
                const overrides = config.modelVisionOverrides || {};

                const allModelIds = new Set();
                const modelItems = [];

                loadedModels.forEach(m => {
                    allModelIds.add(m.id);
                    modelItems.push(m);
                });

                Object.keys(overrides).forEach(customId => {
                    if (!allModelIds.has(customId)) {
                        allModelIds.add(customId);
                        modelItems.push({ id: customId, server: 'Custom Rule' });
                    }
                });

                if (modelItems.length === 0) {
                    tbody.innerHTML = '<tr><td colspan="5" style="padding: 20px; text-align: center; opacity: 0.6;">No models available yet. Query server models in Tab 2 or add a custom model rule above.</td></tr>';
                    return;
                }

                const filtered = modelItems.filter(m => {
                    if (!query) return true;
                    return m.id.toLowerCase().includes(query) || (m.server && m.server.toLowerCase().includes(query));
                });

                filtered.forEach(m => {
                    const tr = document.createElement('tr');
                    tr.style.borderBottom = '1px solid var(--vscode-widget-border)';

                    const rawName = m.id.includes('::') ? m.id.split('::')[1] : m.id;
                    const currentOverride = overrides[m.id] !== undefined ? overrides[m.id] : (overrides[rawName] !== undefined ? overrides[rawName] : undefined);

                    const autoSupportsVision = detectVisionSupport(m.id);
                    const autoStatusBadge = autoSupportsVision
                        ? '<span style="color:var(--vscode-charts-green); font-weight:bold; display:inline-flex; align-items:center; gap:4px;"><i class="codicon codicon-eye"></i> Vision (Auto)</span>'
                        : '<span style="opacity:0.6; display:inline-flex; align-items:center; gap:4px;"><i class="codicon codicon-circle-slash"></i> Text Only</span>';

                    const selectVal = currentOverride === true ? 'true' : (currentOverride === false ? 'false' : 'auto');

                    tr.innerHTML = \`
                        <td style="padding: 8px 12px; font-weight: 600;">
                            <span style="font-family: var(--vscode-editor-font-family);">\${escapeHtml(m.id)}</span>
                        </td>
                        <td style="padding: 8px 12px; opacity: 0.75;">\${escapeHtml(m.server || 'Primary')}</td>
                        <td style="padding: 8px 12px;">\${autoStatusBadge}</td>
                        <td style="padding: 8px 12px;">
                            <select class="vision-override-select" data-model="\${escapeHtml(m.id)}" style="padding: 3px 6px; font-size: 11px;">
                                <option value="auto" \${selectVal === 'auto' ? 'selected' : ''}>⚙️ Auto-Detect</option>
                                <option value="true" \${selectVal === 'true' ? 'selected' : ''}>👁️ Vision Supported</option>
                                <option value="false" \${selectVal === 'false' ? 'selected' : ''}>🚫 Text Only (No Vision)</option>
                            </select>
                        </td>
                        <td style="padding: 8px 12px; text-align: center;">
                            \${currentOverride !== undefined ? \`<button type="button" class="icon-btn btn-reset-vision-override" data-model="\${escapeHtml(m.id)}" title="Reset to Auto"><i class="codicon codicon-discard"></i></button>\` : '<span style="opacity:0.2;">-</span>'}
                        </td>
                    \`;

                    tbody.appendChild(tr);
                });

                tbody.querySelectorAll('.vision-override-select').forEach(sel => {
                    sel.onchange = () => {
                        const modelId = sel.dataset.model;
                        const val = sel.value;
                        if (!config.modelVisionOverrides) config.modelVisionOverrides = {};

                        if (val === 'auto') {
                            delete config.modelVisionOverrides[modelId];
                            const raw = modelId.includes('::') ? modelId.split('::')[1] : null;
                            if (raw) delete config.modelVisionOverrides[raw];
                        } else {
                            config.modelVisionOverrides[modelId] = (val === 'true');
                        }

                        postTempUpdate('modelVisionOverrides', config.modelVisionOverrides);
                        const saveBtn = document.getElementById('saveToolbar');
                        if (saveBtn) saveBtn.classList.add('dirty-highlight');
                        renderVisionTable();
                    };
                });

                tbody.querySelectorAll('.btn-reset-vision-override').forEach(btn => {
                    btn.onclick = () => {
                        const modelId = btn.dataset.model;
                        if (config.modelVisionOverrides) {
                            delete config.modelVisionOverrides[modelId];
                            const raw = modelId.includes('::') ? modelId.split('::')[1] : null;
                            if (raw) delete config.modelVisionOverrides[raw];
                            postTempUpdate('modelVisionOverrides', config.modelVisionOverrides);
                            const saveBtn = document.getElementById('saveToolbar');
                            if (saveBtn) saveBtn.classList.add('dirty-highlight');
                            renderVisionTable();
                        }
                    };
                });
            }

            const bindTempUpdates = () => {
                const numericKeys = ['requestTimeout', 'agentMaxRetries', 'maxImageSize', 'failsafeContextSize', 'contextMaxDepth', 'contextGovernorMaxRounds', 'remoteServerPort', 'billingBudgetCap'];
                const checkboxKeys = ['useLollmsExtensions', 'disableSsl', 'verifyAndCorrectCodeBlocks', 'autoUpdateChangelog', 'autoGenerateTitle', 'addPedagogicalInstruction', 'explainCode', 'showOs', 'showIp', 'showShells', 'agentShellExecution', 'agentFilesystemWrite', 'agentFilesystemRead', 'agentInternetAccess', 'agentScreenCapture', 'agentWebTesting', 'agentUseRLM', 'enableCodeInspector', 'moltbookEnable', 'remoteDiscordEnabled', 'remoteSlackEnabled', 'developerDebugTools', 'deactivateConflictingExtensions', 'billingEnabled', 'billingEnableCapping', 'preciseTokenization', 'autoSuppressImagesForNonVisionModels'];
                const textKeys = ['apiKey', 'apiUrl', 'backendType', 'sslCertPath', 'language', 'codeInspectorPersona', 'chatPersona', 'agentPersona', 'commitMessagePersona', 'contextFileExceptions', 'searchProvider', 'searchApiKey', 'searchCx', 'clipboardInsertRole', 'companionEnableWebSearch', 'companionEnableArxivSearch', 'userInfoName', 'userInfoEmail', 'userInfoLicense', 'userInfoCodingStyle', 'mcpServers', 'deleteBranchAfterMerge', 'unstagedChangesBehavior', 'includeGitInfo', 'systemCustomInfo', 'moltbookApiKey', 'moltbookBotName', 'moltbookBotPurpose', 'remoteDiscordToken', 'remoteSlackToken', 'remoteSlackSigningSecret', 'remoteAllowedUsers', 'remoteAdminUsers', 'remoteAllowedChannels'];

                const highlightSaveBtn = () => {
                    const saveBtn = document.getElementById('saveToolbar');
                    if (saveBtn) {
                        saveBtn.classList.add('dirty-highlight');
                    }
                };

                numericKeys.forEach(id => {
                    const el = document.getElementById(id);
                    if (el) {
                        el.addEventListener('input', () => {
                            postTempUpdate(id === 'contextMaxDepth' ? 'contextMaxDepth' : id, parseFloat(el.value) || 0);
                            highlightSaveBtn();
                        });
                    }
                });

                checkboxKeys.forEach(id => {
                    const el = document.getElementById(id);
                    if (el) {
                        el.addEventListener('change', () => {
                            postTempUpdate(id, el.checked);
                            highlightSaveBtn();
                        });
                    }
                });

                textKeys.forEach(id => {
                    const el = document.getElementById(id);
                    if (el) {
                        const events = el.tagName === 'SELECT' ? ['change', 'input'] : ['input', 'change'];
                        events.forEach(ev => {
                            el.addEventListener(ev, () => {
                                let val = el.value;
                                if (['contextFileExceptions', 'remoteAllowedUsers', 'remoteAdminUsers', 'remoteAllowedChannels'].includes(id)) {
                                    val = String(val).split(String.fromCharCode(10)).map(s => s.trim()).filter(Boolean);
                                }
                                postTempUpdate(id, val);
                                highlightSaveBtn();
                            });
                        });
                    }
                });

                document.querySelectorAll('select, .model-dropdown').forEach(el => {
                    el.addEventListener('change', highlightSaveBtn);
                });
            };

            setTimeout(bindTempUpdates, 50);

            function migrateProfilesToBindings(rawProfiles) {
                if (!Array.isArray(rawProfiles)) rawProfiles = [];

                // Preserve all existing profiles from previous versions and augment them with binding attributes
                const migrated = rawProfiles.map((p, idx) => {
                    const name = (p.name || p.title || ('Server ' + (idx + 1))).trim();
                    const id = p.id || ('binding_' + idx + '_' + name.replace(/[^a-zA-Z0-9_]/g, '_').toLowerCase());
                    return {
                        id: id,
                        name: name,
                        apiUrl: (p.apiUrl || p.host || p.url || '').trim(),
                        apiKey: (p.apiKey || p.key || '').trim(),
                        backendType: p.backendType || p.backend || 'lollms',
                        disableSslVerification: p.disableSslVerification !== undefined ? !!p.disableSslVerification : false,
                        sslCertPath: (p.sslCertPath || p.cert_path || '').trim(),
                        useLollmsExtensions: p.useLollmsExtensions !== undefined ? !!p.useLollmsExtensions : (p.backendType === 'lollms'),
                        enabled: p.enabled !== false, // Preserve false if disabled, default to true for legacy profiles
                        isDefault: p.isDefault === true
                    };
                }).filter(b => b.apiUrl.length > 0);

                // If no profiles existed at all, create default from primary config
                if (migrated.length === 0 && config.apiUrl) {
                    const fallbackName = config.backendType === 'lollms' ? 'LoLLMs (Default)' : (((config.backendType || 'Server').toUpperCase()) + ' (Default)');
                    migrated.push({
                        id: 'binding_default_' + Date.now().toString(36),
                        name: fallbackName,
                        apiUrl: config.apiUrl.trim(),
                        apiKey: (config.apiKey || '').trim(),
                        backendType: config.backendType || 'lollms',
                        disableSslVerification: !!config.disableSslVerification,
                        sslCertPath: (config.sslCertPath || '').trim(),
                        useLollmsExtensions: config.useLollmsExtensions !== false,
                        enabled: true,
                        isDefault: true
                    });
                }

                // Ensure at least one enabled binding is marked as default
                if (migrated.length > 0 && !migrated.some(p => p.isDefault && p.enabled !== false)) {
                    const firstActive = migrated.find(p => p.enabled !== false) || migrated[0];
                    firstActive.isDefault = true;
                }

                return migrated;
            }

            function renderBindingsList() {
                const container = document.getElementById('bindingsListContainer');
                if (!container) return;
                container.innerHTML = '';

                // Run migration to guarantee all profiles are transformed into bindings
                config.connectionProfiles = migrateProfilesToBindings(config.connectionProfiles);
                postTempUpdate('connectionProfiles', config.connectionProfiles);

                const profiles = config.connectionProfiles;

                profiles.forEach((p, idx) => {
                    const row = document.createElement('div');
                    row.className = 'participant-row';
                    const isDef = p.isDefault === true;
                    const isEnabled = p.enabled !== false;
                    const borderStyle = isDef ? 'border-left: 4px solid var(--vscode-charts-green);' : (isEnabled ? 'border-left: 4px solid var(--vscode-charts-blue);' : 'opacity: 0.6;');

                    row.style.cssText = 'display:flex; justify-content:space-between; align-items:center; padding:10px 14px; border-radius:6px; background:var(--vscode-editor-background); margin:0; border:1px solid var(--vscode-widget-border); ' + borderStyle;

                    const defaultBadgeHtml = isDef
                        ? '<span class="ref-badge" style="background:var(--vscode-charts-green); color:white; font-weight:900; font-size:9px;">★ DEFAULT</span>'
                        : '<button type="button" class="secondary-button btn-set-default" data-idx="' + idx + '" style="font-size:10px; padding:2px 8px; height:22px;" title="Set as default binding source">Set Default</button>';

                    const backendBadge = (p.backendType || 'lollms').toUpperCase();

                    row.innerHTML = '' +
                        '<div style="display:flex; align-items:center; gap:12px; flex:1; min-width:0;">' +
                            '<input type="checkbox" class="binding-enable-toggle" data-idx="' + idx + '" ' + (isEnabled ? 'checked' : '') + ' title="Toggle active in model pool" style="cursor:pointer; width:16px; height:16px;">' +
                            '<div style="min-width:0; flex:1;">' +
                                '<div style="font-weight:bold; font-size:13px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; display:flex; align-items:center; gap:8px;">' +
                                    '<span>' + escapeHtml(p.name || 'Unnamed Binding') + '</span>' +
                                    '<span class="ref-badge" style="background:var(--vscode-badge-background); font-size:9px;">' + backendBadge + '</span>' +
                                    defaultBadgeHtml +
                                '</div>' +
                                '<div style="font-size:11px; opacity:0.7; font-family:var(--vscode-editor-font-family); margin-top:2px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">' +
                                    escapeHtml(p.apiUrl) +
                                    (p.apiKey ? ' &middot; <span style="color:var(--vscode-charts-blue);">Key Configured</span>' : ' &middot; <span style="opacity:0.5;">No Key</span>') +
                                '</div>' +
                            '</div>' +
                        '</div>' +
                        '<div style="display:flex; gap:6px; align-items:center; flex-shrink:0;">' +
                            '<button type="button" class="icon-btn btn-test-binding" data-idx="' + idx + '" title="Test Connection"><i class="codicon codicon-broadcast"></i></button>' +
                            '<button type="button" class="icon-btn btn-load-binding" data-idx="' + idx + '" title="Edit Binding"><i class="codicon codicon-edit"></i></button>' +
                            (profiles.length > 1 ? '<button type="button" class="icon-btn remove-btn btn-delete-binding" data-idx="' + idx + '" title="Delete Binding"><i class="codicon codicon-trash"></i></button>' : '') +
                        '</div>';

                    container.appendChild(row);
                });

                container.querySelectorAll('.binding-enable-toggle').forEach(el => {
                    el.onchange = () => {
                        const idx = parseInt(el.dataset.idx, 10);
                        if (config.connectionProfiles[idx]) {
                            config.connectionProfiles[idx].enabled = el.checked;
                            postTempUpdate('connectionProfiles', config.connectionProfiles);
                            renderBindingsList();
                            refreshModelsList(true);
                        }
                    };
                });

                container.querySelectorAll('.btn-set-default').forEach(btn => {
                    btn.onclick = () => {
                        const idx = parseInt(btn.dataset.idx, 10);
                        config.connectionProfiles.forEach((p, i) => {
                            p.isDefault = (i === idx);
                        });
                        const def = config.connectionProfiles[idx];
                        if (def) {
                            config.apiUrl = def.apiUrl;
                            config.apiKey = def.apiKey || '';
                            config.backendType = def.backendType || 'lollms';
                            config.disableSslVerification = !!def.disableSslVerification;
                            config.sslCertPath = def.sslCertPath || '';
                            config.useLollmsExtensions = def.useLollmsExtensions !== false;
                            postTempUpdate('apiUrl', def.apiUrl);
                            postTempUpdate('apiKey', def.apiKey || '');
                            postTempUpdate('backendType', def.backendType);
                        }
                        postTempUpdate('connectionProfiles', config.connectionProfiles);
                        renderBindingsList();
                        refreshModelsList(true);
                    };
                });

                container.querySelectorAll('.btn-test-binding').forEach(btn => {
                    btn.onclick = () => {
                        const idx = parseInt(btn.dataset.idx, 10);
                        const p = config.connectionProfiles[idx];
                        if (p) {
                            btn.innerHTML = '<i class="codicon codicon-sync spin"></i>';
                            btn.disabled = true;
                            vscode.postMessage({
                                command: 'testConnection',
                                connection: {
                                    apiUrl: p.apiUrl,
                                    apiKey: p.apiKey,
                                    backendType: p.backendType,
                                    disableSslVerification: p.disableSslVerification,
                                    sslCertPath: p.sslCertPath,
                                    useLollmsExtensions: p.useLollmsExtensions
                                }
                            });
                            setTimeout(() => {
                                btn.innerHTML = '<i class="codicon codicon-broadcast"></i>';
                                btn.disabled = false;
                            }, 3000);
                        }
                    };
                });

                container.querySelectorAll('.btn-load-binding').forEach(btn => {
                    btn.onclick = () => {
                        const idx = parseInt(btn.dataset.idx, 10);
                        openDrawer(idx);
                    };
                });

                container.querySelectorAll('.btn-delete-binding').forEach(btn => {
                    btn.onclick = () => {
                        const idx = parseInt(btn.dataset.idx, 10);
                        const target = config.connectionProfiles[idx];
                        if (!target) return;
                        if (confirm('Delete server binding "' + (target.name || 'Server') + '"?')) {
                            const wasDef = target.isDefault;
                            config.connectionProfiles.splice(idx, 1);
                            if (wasDef && config.connectionProfiles.length > 0) {
                                config.connectionProfiles[0].isDefault = true;
                            }
                            postTempUpdate('connectionProfiles', config.connectionProfiles);
                            renderBindingsList();
                            refreshModelsList(true);
                        }
                    };
                });
            }

            function populateModelDropdown(selectElement, selectedValue, error) {
                if(!selectElement) return;

                const targetId = selectElement.id;
                let previousValue = selectedValue || selectElement.value;
                if (previousValue === '__manual__') previousValue = '';

                selectElement.innerHTML = '';

                const isPrimaryChat = targetId === 'modelSelect';
                const isTti = targetId === 'ttiModelSelect';
                const isSecondary = !isPrimaryChat && !isTti;

                // 1. Add Default Initial Option (Always has value="")
                if (isPrimaryChat) {
                    const defaultChatOpt = new Option("-- Select Primary Chat Model --", "");
                    selectElement.appendChild(defaultChatOpt);
                } else if (isTti) {
                    const ttiOpt = new Option("✨ Automatic (Let Server Decide)", "");
                    selectElement.appendChild(ttiOpt);
                } else if (isSecondary) {
                    const secOpt = new Option("⚡ Same as Chat Model (Default)", "");
                    selectElement.appendChild(secOpt);
                }

                // 2. Add Manual Input Option (At index 1, never default)
                const manualOpt = new Option("✍️ Enter model name manually...", "__manual__");
                manualOpt.style.fontWeight = "bold";
                manualOpt.style.color = "var(--vscode-textLink-foreground)";
                selectElement.appendChild(manualOpt);

                if (error) {
                    selectElement.appendChild(new Option("⚠️ Error: " + error, ""));
                    return;
                }

                if (loadedModels.length > 0) {
                    // 3. Group models by active server binding
                    const serverGroups = new Map();
                    loadedModels.forEach(m => {
                        const sName = m.server || 'Server';
                        if (!serverGroups.has(sName)) {
                            serverGroups.set(sName, []);
                        }
                        serverGroups.get(sName).push(m);
                    });

                    serverGroups.forEach((modelsInServer, serverName) => {
                        const optGroup = document.createElement('optgroup');
                        optGroup.label = '🖥️ ' + serverName + ' (' + modelsInServer.length + ' models)';

                        modelsInServer.forEach(m => {
                            const rawName = m.name || (m.id.includes('::') ? m.id.split('::')[1] : m.id);
                            const opt = new Option(rawName, m.id);
                            optGroup.appendChild(opt);
                        });

                        selectElement.appendChild(optGroup);
                    });

                    // 4. Intelligently match and restore selected value
                    const matchFn = (optVal, target) => {
                        if (!target || !optVal) return false;
                        if (optVal === target) return true;
                        if (optVal.includes('::') && optVal.split('::')[1] === target) return true;
                        if (target.includes('::') && target.split('::')[1] === optVal) return true;
                        return false;
                    };

                    const matchedOption = loadedModels.find(m => matchFn(m.id, previousValue));

                    if (matchedOption) {
                        selectElement.value = matchedOption.id;
                    } else if (isPrimaryChat) {
                        // For primary chat model, default to the first available model
                        selectElement.value = loadedModels[0].id;
                        postTempUpdate('modelName', loadedModels[0].id);
                    } else {
                        // For secondary models and TTI, default to "" (Same as Chat Model / Auto)
                        selectElement.value = "";
                    }
                } else {
                    if (previousValue && previousValue !== '__manual__') {
                        selectElement.appendChild(new Option(previousValue + " (offline)", previousValue));
                        selectElement.value = previousValue;
                    } else {
                        selectElement.value = "";
                    }
                }
            }

            function refreshModelsList(force) {
                console.log("%c[Lollms Config] Refresh Triggered!", "color: orange; font-weight: bold;", "Force:", force);
                try {
                    const icons = document.querySelectorAll('.codicon-refresh');
                    icons.forEach(i => {
                        i.classList.add('spin');
                        const btn = i.parentElement;
                        if (btn) btn.classList.add('disabled');
                    });
                    const conn = getCurrentConnectionSettings();
                    vscode.postMessage({ 
                        command: 'fetchModels', 
                        value: force, 
                        connection: conn,
                        connectionProfiles: config.connectionProfiles 
                    });
                } catch (err) {
                    console.error("[Lollms Config] Critical error in refreshModelsList:", err);
                }
            }

            function updatePersonaSelects() {
                document.querySelectorAll('.persona-select').forEach(sel => {
                    const targetId = sel.dataset.target;
                    const targetEl = document.getElementById(targetId);
                    sel.innerHTML = '<option value="">-- Select a Preset --</option>';
                    personalities.forEach(p => {
                        const opt = new Option(p.name, p.id);
                        opt.dataset.prompt = p.systemPrompt;
                        sel.appendChild(opt);
                    });
                    sel.onchange = () => {
                         const opt = sel.options[sel.selectedIndex];
                         if(opt && targetEl) {
                             targetEl.value = opt.dataset.prompt || '';
                             postTempUpdate(targetId, targetEl.value);
                         }
                    };
                });
            }

            function renderProfiles() {
                const container = document.getElementById('profiles-container');
                const selector = document.getElementById('defaultProfileSelect');
                if (!container || !selector) return;
                container.innerHTML = '';
                selector.innerHTML = '';
                profiles.forEach((p, idx) => {
                    const opt = new Option(p.name + (p.id === defaultId ? " (Default)" : ""), p.id);
                    opt.selected = (p.id === defaultId);
                    selector.appendChild(opt);
                    const item = document.createElement('div');
                    item.className = 'participant-row';
                    item.innerHTML = \`
                        <div style="flex:1"><strong>\${p.name}</strong> <small>(\${p.id})</small><br><span style="opacity:0.8; font-size:0.9em">\${p.description}</span></div>
                        <button class="icon-btn" onclick="editProfile(\${idx})"><i class="codicon codicon-edit"></i></button>
                        <button class="icon-btn remove-btn" onclick="deleteProfile(\${idx})"><i class="codicon codicon-trash"></i></button>\`;
                    container.appendChild(item);
                });
            }

            function editProfile(index) {
                editingIndex = index;
                const p = profiles[index];
                document.getElementById('p_id').value = p.id;
                document.getElementById('p_id').disabled = true;
                document.getElementById('p_name').value = p.name;
                document.getElementById('p_desc').value = p.description;
                document.getElementById('p_prefix').value = p.prefix || '';
                document.getElementById('p_prompt').value = p.systemPrompt;
                document.getElementById('profile-editor').style.display = 'block';
                document.getElementById('profiles-container').style.display = 'none';
            }

            function deleteProfile(index) {
                if(confirm("Delete this profile?")) {
                    if (profiles[index].id === defaultId) return alert("Change default before deleting.");
                    profiles.splice(index, 1);
                    renderProfiles();
                    vscode.postMessage({ command: 'updateProfiles', profiles, defaultId });
                }
            }

            const attach = (id, fn) => {
                const el = document.getElementById(id);
                if (el) {
                    el.addEventListener('click', (e) => {
                        fn(e);
                    });
                }
            };

            function getFormValues() {
                const values = {};
                values['connectionProfiles'] = config.connectionProfiles || [];
                values['modelVisionOverrides'] = config.modelVisionOverrides || {};

                // Collect all 9 model assignment values
                const dropdownFields = [
                    ['modelSelect', 'modelName'],
                    ['architectModelSelect', 'architectModelName'],
                    ['judgeModelSelect', 'judgeModelName'],
                    ['ttiModelSelect', 'ttiModelName'],
                    ['dreamModelSelect', 'dreamModelName'],
                    ['titlingModelSelect', 'titlingModelName'],
                    ['gitCommitModelSelect', 'gitCommitModelName'],
                    ['surgicalModelSelect', 'surgicalModelName'],
                    ['summarizationModelSelect', 'summarizationModelName'],
                    ['graphModelSelect', 'graphModelName'],
                    ['inspectorModelName', 'inspectorModelName']
                ];
                dropdownFields.forEach(([id, key]) => {
                    const el = document.getElementById(id);
                    if (el) {
                        let val = el.value;
                        if (val === '__manual__') val = '';
                        values[key] = val;
                    }
                });

                const textFields = ['apiKey', 'apiUrl', 'backendType', 'sslCertPath', 'language', 'codeInspectorPersona', 'chatPersona', 'agentPersona', 'commitMessagePersona', 'searchProvider', 'searchApiKey', 'searchCx', 'clipboardInsertRole', 'userInfoName', 'userInfoEmail', 'userInfoLicense', 'userInfoCodingStyle', 'mcpServers', 'unstagedChangesBehavior', 'systemCustomInfo', 'moltbookApiKey', 'moltbookBotName', 'moltbookBotPurpose', 'remoteDiscordToken', 'remoteSlackToken', 'remoteSlackSigningSecret'];
                textFields.forEach(id => {
                    const el = document.getElementById(id);
                    if (el) values[id] = el.value;
                });
                const numFields = ['requestTimeout', 'agentMaxRetries', 'maxImageSize', 'failsafeContextSize', 'contextMaxDepth', 'remoteServerPort', 'billingBudgetCap'];
                numFields.forEach(id => {
                    const el = document.getElementById(id);
                    if (el) values[id] = parseFloat(el.value) || 0;
                });
                const checkFields = [
                    ['useLollmsExtensions', 'useLollmsExtensions'],
                    ['disableSsl', 'disableSslVerification'],
                    ['verifyAndCorrectCodeBlocks', 'verifyAndCorrectCodeBlocks'],
                    ['autoUpdateChangelog', 'autoUpdateChangelog'],
                    ['autoGenerateTitle', 'autoGenerateTitle'],
                    ['addPedagogicalInstruction', 'addPedagogicalInstruction'],
                    ['showOs', 'showOs'],
                    ['showIp', 'showIp'],
                    ['showShells', 'showShells'],
                    ['agentShellExecution', 'agentShellExecution'],
                    ['agentFilesystemWrite', 'agentFilesystemWrite'],
                    ['agentFilesystemRead', 'agentFilesystemRead'],
                    ['agentInternetAccess', 'agentInternetAccess'],
                    ['agentScreenCapture', 'agentScreenCapture'],
                    ['agentWebTesting', 'agentWebTesting'],
                    ['agentUseRLM', 'agentUseRLM'],
                    ['enableCodeInspector', 'enableCodeInspector'],
                    ['moltbookEnable', 'moltbookEnable'],
                    ['remoteDiscordEnabled', 'remoteDiscordEnabled'],
                    ['remoteSlackEnabled', 'remoteSlackEnabled'],
                    ['developerDebugTools', 'developerDebugTools'],
                    ['autoSuppressImagesForNonVisionModels', 'autoSuppressImagesForNonVisionModels'],
                    ['billingEnabled', 'billingEnabled'],
                    ['billingEnableCapping', 'billingEnableCapping'],
                    ['preciseTokenization', 'preciseTokenization']
                ];
                checkFields.forEach(([id, key]) => {
                    const el = document.getElementById(id);
                    if (el) values[key] = el.checked;
                });
                const linesFields = [
                    ['contextFileExceptions', 'contextFileExceptions'],
                    ['remoteAllowedUsers', 'remoteAllowedUsers'],
                    ['remoteAdminUsers', 'remoteAdminUsers'],
                    ['remoteAllowedChannels', 'remoteAllowedChannels']
                ];
                linesFields.forEach(([id, key]) => {
                    const el = document.getElementById(id);
                    if (el) values[key] = String(el.value).split(String.fromCharCode(10)).map(s => s.trim()).filter(Boolean);
                });

                // Dream cycle settings
                const ad = document.getElementById('autoDream');
                if (ad) values['autoDream'] = ad.checked;
                const dm = document.getElementById('dreamMode');
                if (dm) values['dreamMode'] = dm.value;
                const ds = document.getElementById('dreamSchedule');
                if (ds) values['dreamSchedule'] = ds.value;
                const idm = document.getElementById('idleDreamMinutes');
                if (idm) values['idleDreamMinutes'] = parseFloat(idm.value) || 0;

                // Discussion defaults (mirror of per-discussion settings)
                const pick = (id) => { const el = document.getElementById(id); return el ? el.value : undefined; };
                const pickCb = (id) => { const el = document.getElementById(id); return el ? el.checked : undefined; };
                const dd = {};
                const strMap = { discProfileType: 'profileType', discWorkerType: 'workerType', discLanguage: 'language' };
                Object.entries(strMap).forEach(([dom, key]) => { const v = pick(dom); if (v !== undefined) dd[key] = v; });
                const cbMap = { discAutoApply: 'autoApplyPatches', discAutoExecuteScouting: 'autoExecuteScouting', discAutoExecuteCode: 'autoExecuteCode', discRequireExplicitEndTag: 'requireExplicitEndTag', discThinkingMode: 'thinkingMode', discFormatFullFile: 'formatFullFile', discFormatInsert: 'formatInsert', discFormatReplace: 'formatReplace', discFormatDelete: 'formatDelete' };
                Object.entries(cbMap).forEach(([dom, key]) => { const v = pickCb(dom); if (v !== undefined) dd[key] = v; });
                const amr = document.getElementById('discAutoMaxRounds'); if (amr) dd['autoMaxRounds'] = parseFloat(amr.value) || 0;
        const wpi = document.getElementById('discWaypointInterval'); if (wpi) dd['waypointInterval'] = parseFloat(wpi.value) || 4;
                const tb = document.getElementById('discThinkingBudget'); if (tb) dd['thinkingBudget'] = parseFloat(tb.value) || 0;
                values['discussionDefaults'] = dd;

                return values;
            }

            attach('saveToolbar', () => vscode.postMessage({ command: 'saveConfig', currentValues: getFormValues() }));
            attach('resetToolbar', () => vscode.postMessage({ command: 'resetConfig' }));

            attach('lollmsExtensionsHelp', () => {
                const message = "### 🔌 Lollms Extensions\\n\\n" +
                    "These are specialized server-side features that enable:\\n" +
                    "1. **Accurate Tokenization**: Matches the server's exact BPE logic.\\n" +
                    "2. **Dynamic Context Size**: Automatically detects the model's limit.\\n" +
                    "3. **Multimodal Processing**: Native support for PDF and image analysis.\\n\\n" +
                    "**Don't have Lollms installed?**\\n" +
                    "Install the full server from GitHub for the best local experience.";

                vscode.postMessage({ 
                    command: 'executeLollmsCommand', 
                    details: { 
                        command: 'lollms-vs-coder.showHelpPopup', 
                        params: { 
                            title: "Lollms Extensions", 
                            content: message,
                            link: "https://github.com/ParisNeo/lollms" 
                        } 
                    } 
                });
            });

            attach('purgeLocalSkillsBtn', () => {
                vscode.postMessage({ command: 'purgeSkills', value: 'local' });
            });

            attach('purgeGlobalSkillsBtn', () => {
                vscode.postMessage({ command: 'purgeSkills', value: 'global' });
            });

            attach('resetUILayoutBtn', () => {
                localStorage.removeItem('lollms_chat_layout');
                vscode.postMessage({ 
                    command: 'updateDiscussionCapabilitiesPartial', 
                    partial: { 
                        guiState: { agentBadge: true, autoContextBadge: true, herdBadge: true, debugBadge: true } 
                    } 
                });
                location.reload();
            });
            attach('closeToolbar', () => vscode.postMessage({ command: 'closePanel' }));
            attach('testConnection', () => {
                const conn = getCurrentConnectionSettings();
                vscode.postMessage({ command: 'testConnection', connection: conn });
            });
            window.triggerTestAndOptimize = function() {
                const modelSel = document.getElementById('modelSelect');
                const val = modelSel ? modelSel.value : '';
                vscode.postMessage({ command: 'openTestAndOptimize', value: val });
            };
            attach('btnTestAndOptimize', () => {
                window.triggerTestAndOptimize();
            });
            attach('refreshModels', () => {
                refreshModelsList(true);
            });
            attach('refreshInspectorModels', () => {
                refreshModelsList(true);
            });
            attach('refreshVisionModelsBtn', () => {
                refreshModelsList(true);
            });

            const addCustomVisionBtn = document.getElementById('addCustomVisionOverrideBtn');
            const customVisionModal = document.getElementById('customVisionModal');
            const customVisionModelInput = document.getElementById('customVisionModelInput');
            const customVisionSettingSelect = document.getElementById('customVisionSettingSelect');
            const cancelCustomVisionBtn = document.getElementById('cancelCustomVisionBtn');
            const saveCustomVisionBtn = document.getElementById('saveCustomVisionBtn');

            if (addCustomVisionBtn && customVisionModal) {
                addCustomVisionBtn.onclick = () => {
                    customVisionModal.style.display = 'block';
                    if (customVisionModelInput) {
                        customVisionModelInput.value = '';
                        customVisionModelInput.focus();
                    }
                };
            }

            if (cancelCustomVisionBtn && customVisionModal) {
                cancelCustomVisionBtn.onclick = () => {
                    customVisionModal.style.display = 'none';
                };
            }

            if (saveCustomVisionBtn && customVisionModal && customVisionModelInput && customVisionSettingSelect) {
                saveCustomVisionBtn.onclick = () => {
                    const pattern = customVisionModelInput.value.trim();
                    if (!pattern) return;
                    if (!config.modelVisionOverrides) config.modelVisionOverrides = {};
                    config.modelVisionOverrides[pattern] = (customVisionSettingSelect.value === 'true');
                    postTempUpdate('modelVisionOverrides', config.modelVisionOverrides);
                    const saveBtn = document.getElementById('saveToolbar');
                    if (saveBtn) saveBtn.classList.add('dirty-highlight');
                    customVisionModal.style.display = 'none';
                    renderVisionTable();
                };
            }

            const visionSearchInp = document.getElementById('visionSearchInput');
            if (visionSearchInp) {
                visionSearchInp.oninput = () => renderVisionTable();
            }

            let editingBindingIndex = -1;

            const openDrawer = (idx = -1) => {
                editingBindingIndex = idx;
                const drawer = document.getElementById('bindingEditorDrawer');
                const title = document.getElementById('bindingEditorTitle');
                if (!drawer) return;

                const nameInp = document.getElementById('drawerBindingName');
                const backendSel = document.getElementById('drawerBindingBackend');
                const urlInp = document.getElementById('drawerBindingUrl');
                const keyInp = document.getElementById('drawerBindingKey');
                const isDefaultCheck = document.getElementById('drawerIsDefault');
                const isEnabledCheck = document.getElementById('drawerIsEnabled');
                const sslCheck = document.getElementById('drawerDisableSsl');
                const sslPathInp = document.getElementById('drawerSslCertPath');
                const lollmsCheck = document.getElementById('drawerUseLollmsExt');
                const lollmsContainer = document.getElementById('drawerLollmsExtContainer');

                if (idx >= 0 && config.connectionProfiles && config.connectionProfiles[idx]) {
                    const p = config.connectionProfiles[idx];
                    if (title) title.innerHTML = '<i class="codicon codicon-edit"></i> Edit Binding: ' + escapeHtml(p.name);
                    if (nameInp) nameInp.value = p.name || '';
                    if (backendSel) backendSel.value = p.backendType || 'lollms';
                    if (urlInp) urlInp.value = p.apiUrl || '';
                    if (keyInp) keyInp.value = p.apiKey || '';
                    if (isDefaultCheck) isDefaultCheck.checked = p.isDefault === true;
                    if (isEnabledCheck) isEnabledCheck.checked = p.enabled !== false;
                    if (sslCheck) sslCheck.checked = !!p.disableSslVerification;
                    if (sslPathInp) sslPathInp.value = p.sslCertPath || '';
                    if (lollmsCheck) lollmsCheck.checked = p.useLollmsExtensions !== false;
                    if (lollmsContainer) lollmsContainer.style.display = (p.backendType === 'lollms') ? 'flex' : 'none';
                } else {
                    if (title) title.innerHTML = '<i class="codicon codicon-add"></i> New Server Binding Source';
                    if (nameInp) nameInp.value = '';
                    if (backendSel) backendSel.value = 'ollama';
                    if (urlInp) urlInp.value = 'http://localhost:11434';
                    if (keyInp) keyInp.value = '';
                    if (isDefaultCheck) isDefaultCheck.checked = (!config.connectionProfiles || config.connectionProfiles.length === 0);
                    if (isEnabledCheck) isEnabledCheck.checked = true;
                    if (sslCheck) sslCheck.checked = false;
                    if (sslPathInp) sslPathInp.value = '';
                    if (lollmsCheck) lollmsCheck.checked = false;
                    if (lollmsContainer) lollmsContainer.style.display = 'none';
                }

                drawer.style.display = 'block';
                drawer.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            };

            const closeDrawer = () => {
                const drawer = document.getElementById('bindingEditorDrawer');
                if (drawer) drawer.style.display = 'none';
                editingBindingIndex = -1;
            };

            document.getElementById('openBindingEditorBtn')?.addEventListener('click', () => openDrawer(-1));
            document.getElementById('cancelBindingDrawerBtn')?.addEventListener('click', closeDrawer);
            document.getElementById('cancelDrawerBtn')?.addEventListener('click', closeDrawer);

            document.getElementById('drawerToggleKeyBtn')?.addEventListener('click', () => {
                const keyInp = document.getElementById('drawerBindingKey');
                const icon = document.querySelector('#drawerToggleKeyBtn i');
                if (keyInp.type === 'password') {
                    keyInp.type = 'text';
                    icon.classList.replace('codicon-eye', 'codicon-eye-closed');
                } else {
                    keyInp.type = 'password';
                    icon.classList.replace('codicon-eye-closed', 'codicon-eye');
                }
            });

            document.getElementById('drawerBrowseCertBtn')?.addEventListener('click', () => {
                vscode.postMessage({ command: 'browseCertPath' });
            });

            document.getElementById('drawerBindingBackend')?.addEventListener('change', (e) => {
                const b = e.target.value;
                const urlInp = document.getElementById('drawerBindingUrl');
                const extBox = document.getElementById('drawerLollmsExtContainer');
                if (extBox) extBox.style.display = (b === 'lollms') ? 'flex' : 'none';

                if (urlInp && (!urlInp.value || urlInp.value.includes('localhost') || urlInp.value.includes('127.0.0.1') || urlInp.value.includes('api.'))) {
                    if (b === 'ollama') urlInp.value = 'http://localhost:11434';
                    else if (b === 'lollms') urlInp.value = 'http://localhost:9642';
                    else if (b === 'groq') urlInp.value = 'https://api.groq.com/openai';
                    else if (b === 'openrouter') urlInp.value = 'https://openrouter.ai/api';
                    else if (b === 'openai') urlInp.value = 'https://api.openai.com';
                    else if (b === 'anthropic') urlInp.value = 'https://api.anthropic.com';
                    else if (b === 'google') urlInp.value = 'https://generativelanguage.googleapis.com';
                    else if (b === 'perplexity') urlInp.value = 'https://api.perplexity.ai';
                    else if (b === 'together') urlInp.value = 'https://api.together.xyz';
                    else if (b === 'openwebui') urlInp.value = 'http://localhost:3000/api';
                }
            });

            document.getElementById('drawerTestConnBtn')?.addEventListener('click', () => {
                const urlInp = document.getElementById('drawerBindingUrl');
                const keyInp = document.getElementById('drawerBindingKey');
                const backendSel = document.getElementById('drawerBindingBackend');
                const sslCheck = document.getElementById('drawerDisableSsl');
                const sslPathInp = document.getElementById('drawerSslCertPath');
                const lollmsCheck = document.getElementById('drawerUseLollmsExt');

                vscode.postMessage({
                    command: 'testConnection',
                    connection: {
                        apiUrl: urlInp ? urlInp.value.trim() : '',
                        apiKey: keyInp ? keyInp.value.trim() : '',
                        backendType: backendSel ? backendSel.value : 'lollms',
                        disableSslVerification: sslCheck ? sslCheck.checked : false,
                        sslCertPath: sslPathInp ? sslPathInp.value.trim() : '',
                        useLollmsExtensions: lollmsCheck ? lollmsCheck.checked : false
                    }
                });
            });

            document.getElementById('saveDrawerBindingBtn')?.addEventListener('click', () => {
                const nameInp = document.getElementById('drawerBindingName');
                const backendSel = document.getElementById('drawerBindingBackend');
                const urlInp = document.getElementById('drawerBindingUrl');
                const keyInp = document.getElementById('drawerBindingKey');
                const isDefaultCheck = document.getElementById('drawerIsDefault');
                const isEnabledCheck = document.getElementById('drawerIsEnabled');
                const sslCheck = document.getElementById('drawerDisableSsl');
                const sslPathInp = document.getElementById('drawerSslCertPath');
                const lollmsCheck = document.getElementById('drawerUseLollmsExt');

                const name = nameInp ? nameInp.value.trim() : '';
                const url = urlInp ? urlInp.value.trim() : '';
                if (!name || !url) {
                    alert("Please provide both a Name and an API Host URL.");
                    return;
                }

                if (!config.connectionProfiles) config.connectionProfiles = [];

                const isMakeDefault = isDefaultCheck ? isDefaultCheck.checked : false;

                if (isMakeDefault) {
                    config.connectionProfiles.forEach(p => p.isDefault = false);
                }

                const payload = {
                    id: editingBindingIndex >= 0 ? config.connectionProfiles[editingBindingIndex].id : ('binding_' + Date.now().toString(36)),
                    name,
                    apiUrl: url,
                    apiKey: keyInp ? keyInp.value.trim() : '',
                    backendType: backendSel ? backendSel.value : 'lollms',
                    disableSslVerification: sslCheck ? sslCheck.checked : false,
                    sslCertPath: sslPathInp ? sslPathInp.value.trim() : '',
                    useLollmsExtensions: lollmsCheck ? lollmsCheck.checked : false,
                    enabled: isEnabledCheck ? isEnabledCheck.checked : true,
                    isDefault: isMakeDefault || (config.connectionProfiles.length === 0)
                };

                if (editingBindingIndex >= 0) {
                    config.connectionProfiles[editingBindingIndex] = payload;
                } else {
                    config.connectionProfiles.push(payload);
                }

                if (payload.isDefault) {
                    config.apiUrl = payload.apiUrl;
                    config.apiKey = payload.apiKey || '';
                    config.backendType = payload.backendType || 'lollms';
                    config.disableSslVerification = !!payload.disableSslVerification;
                    config.sslCertPath = payload.sslCertPath || '';
                    config.useLollmsExtensions = payload.useLollmsExtensions !== false;
                    postTempUpdate('apiUrl', payload.apiUrl);
                    postTempUpdate('apiKey', payload.apiKey || '');
                    postTempUpdate('backendType', payload.backendType);
                }

                postTempUpdate('connectionProfiles', config.connectionProfiles);
                renderBindingsList();
                closeDrawer();
                refreshModelsList(true);
            });

            const copyModelBtn = document.getElementById('copyModelName');
            if (copyModelBtn) {
                copyModelBtn.onclick = () => {
                    const modelSelect = document.getElementById('modelSelect');
                    const val = modelSelect ? modelSelect.value : '';
                    const rawVal = val.includes('::') ? val.split('::')[1] : val;
                    if (rawVal && rawVal !== '__manual__') {
                        vscode.postMessage({ command: 'copyToClipboard', value: rawVal });
                    }
                };
            }

            const importConfigBtn = document.getElementById('importConfig');
            if (importConfigBtn) {
                importConfigBtn.onclick = () => vscode.postMessage({ command: 'importConnectionConfig' });
            }

            const exportConfigBtn = document.getElementById('exportConfig');
            if (exportConfigBtn) {
                exportConfigBtn.onclick = () => vscode.postMessage({ command: 'exportConnectionConfig' });
            }

            const browseBtn = document.getElementById('browseCertPath');
            if (browseBtn) {
                browseBtn.onclick = () => {
                    vscode.postMessage({ command: 'browseCertPath' });
                };
            }

            function handleModelDropdownChange(e) {
                const select = e.target;
                if (select.value === "__manual__") {
                    const manualValue = prompt("Enter exact model name/id:");
                    if (manualValue) {
                        const newOpt = new Option(manualValue, manualValue);
                        select.add(newOpt, 1);
                        select.value = manualValue;
                        select.dispatchEvent(new Event('input'));
                    } else {
                        select.value = "";
                    }
                }
            }

            document.querySelectorAll('.model-dropdown').forEach(el => {
                el.addEventListener('change', handleModelDropdownChange);
            });

            const backendTypeSelect = document.getElementById('backendType');
            if (backendTypeSelect) {
                backendTypeSelect.addEventListener('change', (e) => {
                    const newBackend = e.target.value;
                    postTempUpdate('backendType', newBackend);

                    const apiUrlInput = document.getElementById('apiUrl');
                    if (apiUrlInput) {
                        const curUrl = apiUrlInput.value.trim().toLowerCase();
                        if (newBackend === 'ollama' && (curUrl === 'http://localhost:9642' || curUrl === '')) {
                            apiUrlInput.value = 'http://localhost:11434';
                            postTempUpdate('apiUrl', 'http://localhost:11434');
                        } else if (newBackend === 'lollms' && (curUrl === 'http://localhost:11434' || curUrl === '')) {
                            apiUrlInput.value = 'http://localhost:9642';
                            postTempUpdate('apiUrl', 'http://localhost:9642');
                        } else if (newBackend === 'openrouter' && (curUrl.includes('localhost') || curUrl === '')) {
                            apiUrlInput.value = 'https://openrouter.ai/api';
                            postTempUpdate('apiUrl', 'https://openrouter.ai/api');
                        } else if (newBackend === 'groq' && (curUrl.includes('localhost') || curUrl === '')) {
                            apiUrlInput.value = 'https://api.groq.com/openai';
                            postTempUpdate('apiUrl', 'https://api.groq.com/openai');
                        }
                    }

                    updateBindingUi();
                    checkReactivity();
                });
            }

            ['apiKey','apiUrl','backendType','useLollmsExtensions','requestTimeout','agentMaxRetries','maxImageSize','language','failsafeContextSize','userInfoName','userInfoEmail','userInfoLicense','userInfoCodingStyle','searchApiKey','searchCx','halApiKey','scopusApiKey','clipboardInsertRole','mcpServers','unstagedChangesBehavior','systemCustomInfo','moltbookApiKey','moltbookBotName','moltbookBotPurpose','remoteServerPort','remoteDiscordToken','remoteSlackToken','remoteSlackSigningSecret','sslCertPath'].forEach(k => bind(k, k));
            ['disableSsl','enableCodeInspector','verifyAndCorrectCodeBlocks','autoUpdateChangelog','autoGenerateTitle','addPedagogicalInstruction','companionEnableWebSearch','companionEnableArxivSearch','enableCodeActions','enableInlineSuggestions','deleteBranchAfterMerge','includeGitInfo','showOs','showIp','showShells','agentShellExecution','agentFilesystemWrite','agentFilesystemRead','agentInternetAccess','agentScreenCapture','agentWebTesting','agentUseRLM','explainCode','moltbookEnable','remoteDiscordEnabled','remoteSlackEnabled', 'developerDebugTools', 'deactivateConflictingExtensions', 'billingEnabled', 'billingEnableCapping', 'preciseTokenization'].forEach(id => {
                const map = { 'disableSsl': 'disableSslVerification', 'deleteBranchAfterMerge': 'git.deleteBranchAfterMerge', 'includeGitInfo': 'git.includeGitInfo', 'showOs': 'systemEnv.showOs', 'showIp': 'systemEnv.showIp', 'showShells': 'systemEnv.showShells', 'systemCustomInfo': 'systemEnv.customInfo', 'agentUseRLM': 'agent.useRLM', 'deactivateConflictingExtensions': 'deactivateConflictingExtensions', 'billingEnabled': 'billing.enabled', 'billingEnableCapping': 'billing.enableCapping', 'preciseTokenization': 'preciseTokenization' };
                bind(id, map[id] || id);
            });

            window.addEventListener('message', e => {
                const m = e.data;
                if (m.command === 'modelsList') {
                    console.log("[Lollms Config] Received model list from extension:", m.models ? m.models.length : 0);
                    
                    document.querySelectorAll('.codicon-refresh').forEach(i => {
                        i.classList.remove('spin');
                        const btn = i.parentElement;
                        if (btn) btn.classList.remove('disabled');
                    });
                    
                    loadedModels = m.models || [];
                    renderVisionTable();

                    const currentChatModel = document.getElementById('modelSelect').value || config.modelName;
                    const currentArchModel = document.getElementById('architectModelSelect').value || config.architectModelName;
                    const currentInspModel = document.getElementById('inspectorModelName').value || config.inspectorModelName;

                    const targets = [
                        'modelSelect', 'ttiModelSelect', 'dreamModelSelect', 'architectModelSelect', 'judgeModelSelect', 'inspectorModelName', 
                        'titlingModelSelect', 'gitCommitModelSelect', 'surgicalModelSelect', 'summarizationModelSelect', 'graphModelSelect'
                    ];
                    targets.forEach(id => {
                        const el = document.getElementById(id);
                        if (el) {
                            let valToRestore = currentChatModel;
                            if (id === 'ttiModelSelect') valToRestore = config.ttiModelName;
                            if (id === 'dreamModelSelect') valToRestore = config.dreamModelName;
                            if (id === 'architectModelSelect') valToRestore = currentArchModel;
                            if (id === 'judgeModelSelect') valToRestore = config.judgeModelName;
                            if (id === 'inspectorModelName') valToRestore = currentInspModel;
                            if (id === 'titlingModelSelect') valToRestore = config.titlingModelName;
                            if (id === 'gitCommitModelSelect') valToRestore = config.gitCommitModelName;
                            if (id === 'surgicalModelSelect') valToRestore = config.surgicalModelName;
                            if (id === 'summarizationModelSelect') valToRestore = config.summarizationModelName;
                            if (id === 'graphModelSelect') valToRestore = config.graphModelName;

                            populateModelDropdown(el, valToRestore, m.error);
                        }
                    });
                    checkReactivity();
                } else if (m.command === 'configSaved') {
                    config = m.newConfig;
                    checkReactivity();
                    const saveBtn = document.getElementById('saveToolbar');
                    if (saveBtn) {
                        saveBtn.classList.remove('dirty-highlight');
                    }
                    const toast = document.getElementById('saveToast');
                    toast.style.display = 'flex';
                    setTimeout(() => toast.style.display = 'none', 3000);
                } else if (m.command === 'profileNameProvided') {
                    connectionProfiles.push({
                        name: m.name,
                        apiUrl: document.getElementById('apiUrl').value,
                        apiKey: document.getElementById('apiKey').value,
                        backendType: document.getElementById('backendType').value,
                        modelName: document.getElementById('modelSelect').value,
                        disableSslVerification: document.getElementById('disableSsl').checked,
                        sslCertPath: document.getElementById('sslCertPath').value
                    });
                    postTempUpdate('connectionProfiles', connectionProfiles);
                    renderConnectionProfiles();
                } else if (m.command === 'logData') {
                    document.getElementById('logContent').textContent = m.content;
                } else if (m.command === 'updateCertPath') {
                    const el = document.getElementById('sslCertPath');
                    if (el) {
                        el.value = m.path;
                        postTempUpdate('sslCertPath', m.path);
                        checkReactivity();
                    }
                }
            });

            initializeForm();
            bind('billingBudgetCap', 'billingBudgetCap');
            vscode.postMessage({ command: 'webviewReady' });
          </script>
        </body>
        </html>`;
  }
}
