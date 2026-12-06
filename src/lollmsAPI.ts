import fetch, { RequestInit } from 'node-fetch';
import * as https from 'https';
import * as fs from 'fs';
import { URL } from 'url';
import * as vscode from 'vscode';
import { Logger } from './logger';
import { 
    stripThinkingTags, 
    isModelVisionCapable, 
    ensureStrictAlternatingRoles, 
    getContextLimitForModel,
    estimateImageTokens
} from './utils';

export interface ServerBinding {
  id?: string;
  name: string;
  apiUrl: string;
  apiKey?: string;
  backendType: 'lollms' | 'openai' | 'ollama' | 'anthropic' | 'google' | 'groq' | 'grok' | 'novitai' | 'openwebui' | 'openrouter' | 'perplexity' | 'together';
  disableSslVerification?: boolean;
  sslCertPath?: string;
  useLollmsExtensions?: boolean;
  enabled?: boolean;
  isDefault?: boolean;
}

export interface LollmsConfig {
  apiUrl: string;
  apiKey: string;
  modelName: string;
  ttiModelName?: string;
  disableSslVerification: boolean;
  sslCertPath?: string;
  backendType: 'lollms' | 'openai' | 'ollama' | 'anthropic' | 'google' | 'groq' | 'grok' | 'novitai' | 'openwebui' | 'openrouter' | 'perplexity' | 'together';
  useLollmsExtensions: boolean;
  serverBindings?: ServerBinding[];
}

export interface NativeToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, any>;
  };
}

export interface NativeToolCall {
  id: string;
  name: string;
  arguments: Record<string, any>;
}

export interface ChatMessage {
  id?: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string | any[];
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
  name?: string;
  startTime?: number;
  timestamp?: number;
  model?: string;
  personalityName?: string; // Add this field
  skipInPrompt?: boolean;
  thinkDurations?: number[];
}

export interface TokenizeResponse {
    tokens: number[];
    count: number;
    isEstimation?: boolean;
}

export interface ContextSizeResponse {
    context_size: number;
    isEstimation?: boolean;
    isUserDefined?: boolean; // New flag
}

export interface ImageGenerationRequest {
    prompt: string;
    model?: string;
    n?: number;
    quality?: 'standard' | 'hd';
    response_format?: 'url' | 'b64_json';
    size?: string;
    style?: 'vivid' | 'natural';
}

export interface ImageObject {
    b64_json?: string;
    url?: string;
    revised_prompt?: string;
}

export interface ImageGenerationResponse {
    created: number;
    data: ImageObject[];
}

const FormData = require('form-data');

export class LollmsAPI {
  private config: LollmsConfig;
  private httpsAgent: https.Agent;
  private baseUrl: string;
  private _cachedModels: Array<{ id: string; name?: string; server?: string }> | null = null;
  private _cachedContextSizes: Map<string, number> = new Map();
  private _modelToBindingMap: Map<string, { binding: ServerBinding; targetModel: string; rawModel?: string }> = new Map();
  private _rawModelToBindingMap: Map<string, { binding: ServerBinding; targetModel: string; rawModel?: string }> = new Map();
  private _bindingAgents: Map<string, https.Agent> = new Map();
  private globalState?: vscode.Memento;

  /**
   * Transforms and normalizes connection profiles from previous versions into typed ServerBindings.
   */
  public static migrateProfilesToBindings(rawProfiles: any[], currentConfig?: Partial<LollmsConfig>): ServerBinding[] {
    if (!Array.isArray(rawProfiles)) rawProfiles = [];

    const migrated: ServerBinding[] = rawProfiles.map((p, idx) => {
        const name = (p.name || p.title || `Server ${idx + 1}`).trim();
        const id = p.id || `binding_${idx}_${name.replace(/[^a-zA-Z0-9_]/g, '_').toLowerCase()}`;
        return {
            id,
            name,
            apiUrl: (p.apiUrl || p.host || p.url || '').trim(),
            apiKey: (p.apiKey || p.key || '').trim(),
            backendType: p.backendType || p.backend || 'lollms',
            disableSslVerification: p.disableSslVerification !== undefined ? !!p.disableSslVerification : false,
            sslCertPath: (p.sslCertPath || p.cert_path || '').trim(),
            useLollmsExtensions: p.useLollmsExtensions !== undefined ? !!p.useLollmsExtensions : (p.backendType === 'lollms'),
            enabled: p.enabled !== false, // Preserve false if explicitly deactivated, default to true for legacy profiles
            isDefault: p.isDefault === true
        };
    }).filter(b => b.apiUrl.length > 0);

    // If list is completely empty, create an initial default binding from the base config
    if (migrated.length === 0 && currentConfig?.apiUrl && currentConfig.apiUrl.trim()) {
        const defaultName = currentConfig.backendType === 'lollms' ? 'LoLLMs (Default)' : `${(currentConfig.backendType || 'Server').toUpperCase()} (Default)`;
        migrated.push({
            id: 'binding_default_' + Date.now().toString(36),
            name: defaultName,
            apiUrl: currentConfig.apiUrl.trim(),
            apiKey: (currentConfig.apiKey || '').trim(),
            backendType: currentConfig.backendType || 'lollms',
            disableSslVerification: !!currentConfig.disableSslVerification,
            sslCertPath: (currentConfig.sslCertPath || '').trim(),
            useLollmsExtensions: currentConfig.useLollmsExtensions !== false,
            enabled: true,
            isDefault: true
        });
    }

    // Ensure at least one enabled binding is marked as default
    if (migrated.length > 0 && !migrated.some(b => b.isDefault && b.enabled !== false)) {
        const firstActive = migrated.find(b => b.enabled !== false) || migrated[0];
        firstActive.isDefault = true;
    }

    return migrated;
  }

  constructor(config: LollmsConfig, globalState?: vscode.Memento) {
    if (config.serverBindings && config.serverBindings.length > 0) {
        config.serverBindings = LollmsAPI.migrateProfilesToBindings(config.serverBindings, config);
    }
    this.config = config;
    this.globalState = globalState;

    // Tier 1: Global Force Disable
    if (this.config.disableSslVerification) {
        process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
        Logger.warn("[SSL] Global SSL verification disabled via NODE_TLS_REJECT_UNAUTHORIZED=0");
    } else {
        // Reset to default if user re-enables it
        process.env.NODE_TLS_REJECT_UNAUTHORIZED = '1';
    }

    this.httpsAgent = this.createHttpsAgent();

    if (!this.config.apiKey) {
        this.config.apiKey = process.env.LOLLMS_KEY || '';
    }

    this.baseUrl = this.normalizeBaseUrl(this.config.apiUrl);
    Logger.info(`LollmsAPI Initialized. BaseURL: ${this.baseUrl}, Backend: ${this.config.backendType}`);
  }
    private normalizeBaseUrl(urlStr: string): string {
        try {
            if (!urlStr) return '';
            urlStr = urlStr.trim();

            // Heuristic: If it lacks scheme, add https for cloud (Moonshot/Kimi), http for localhost
            if (!urlStr.startsWith('http')) {
                if (urlStr.includes('localhost') || urlStr.includes('127.0.0.1')) {
                    urlStr = 'http://' + urlStr;
                } else {
                    urlStr = 'https://' + urlStr;
                }
            }

            const url = new URL(urlStr);
            let cleanUrl = `${url.protocol}//${url.host}${url.pathname}`;

            // Remove trailing slash only. Version logic moved to getModels to prevent logic clashing.
            cleanUrl = cleanUrl.replace(/\/+$/, '');

            return cleanUrl;
        } catch (e) {
            Logger.error(`Invalid API URL format: ${urlStr}`, e);
            return urlStr;
        }
    }

  private createHttpsAgent(): https.Agent {
      const certPath = this.config.sslCertPath ? this.config.sslCertPath.replace(/^['"]|['"]$/g, '') : '';

      const options: https.AgentOptions = {
          keepAlive: true,
          rejectUnauthorized: !this.config.disableSslVerification
      };

      // Tier 2: Enhanced Bypass for Self-Signed/Local Certs
      if (this.config.disableSslVerification) {
          options.checkServerIdentity = () => undefined;
          // Some environments require specific ciphers for self-signed legacy servers
          options.ciphers = 'ALL';
          // Ensure we allow unsafe legacy renegotiation which is common in local proxy setups
          (options as any).secureOptions = require('constants').SSL_OP_ALLOW_UNSAFE_LEGACY_RENEGOTIATION;
      }

      if (certPath && fs.existsSync(certPath)) {
          try {
              const stat = fs.statSync(certPath);
              if (stat.isFile()) {
                  const certBuffer = fs.readFileSync(certPath);
                  // If user provides a cert, we treat it as an authoritative CA
                  options.ca = certBuffer;
                  // If they provided a cert, they likely want to verify against IT specifically
                  // unless they also checked "Disable Verification"
                  Logger.info(`[SSL] Custom CA injected into Agent: ${certPath}`);
              }
          } catch (e) {
              Logger.error(`[SSL] Failed to load cert file: ${certPath}`, e);
          }
      }

      return new https.Agent(options);
  }

  public updateConfig(newConfig: LollmsConfig) {
    Logger.info("Updating LollmsAPI Config with cumulative bindings support");
    if (newConfig.serverBindings && newConfig.serverBindings.length > 0) {
        newConfig.serverBindings = LollmsAPI.migrateProfilesToBindings(newConfig.serverBindings, newConfig);
    }

    const oldUrl = this.config.apiUrl;
    const oldBackend = this.config.backendType;
    const oldKey = this.config.apiKey;
    const oldBindings = JSON.stringify(this.config.serverBindings || []);
    const newBindings = JSON.stringify(newConfig.serverBindings || []);

    this.config = newConfig;

    if (!this.config.apiKey) {
        this.config.apiKey = process.env.LOLLMS_KEY || '';
    }

    this.httpsAgent = this.createHttpsAgent();
    this.baseUrl = this.normalizeBaseUrl(this.config.apiUrl);
    this._bindingAgents.clear();

    const isDifferent = oldUrl !== newConfig.apiUrl || oldBackend !== newConfig.backendType || oldKey !== newConfig.apiKey || oldBindings !== newBindings;
    if (isDifferent) {
        this._cachedModels = null;
        this._cachedContextSizes.clear();
        this._modelToBindingMap.clear();
        this._rawModelToBindingMap.clear();
        if (this.globalState) {
            this.globalState.update('lollms_models_cache', undefined);
        }
    }
  }

  public getAllActiveBindings(): ServerBinding[] {
    const list: ServerBinding[] = [];
    const profiles = this.config.serverBindings;

    // If serverBindings are configured, strictly honor enabled flags.
    // Deactivated bindings (enabled: false) are filtered out completely.
    if (profiles && profiles.length > 0) {
        for (const p of profiles) {
            if (p.enabled === false) {
                continue; // Skip deactivated bindings completely
            }
            if (!p.apiUrl || !p.apiUrl.trim()) {
                continue;
            }

            list.push({
                ...p,
                id: p.id || `binding_${(p.name || 'server').replace(/[^a-zA-Z0-9_]/g, '_').toLowerCase()}`,
                name: (p.name || 'Server').trim(),
                isDefault: p.isDefault === true
            });
        }

        // If at least one active binding exists and none is default, designate the first active one
        if (list.length > 0 && !list.some(b => b.isDefault)) {
            list[0].isDefault = true;
        }

        // Return strictly the active bindings (or empty array if all were deactivated)
        return list;
    }

    // Only if serverBindings array was never defined / empty, use the legacy standalone settings
    if (this.config.apiUrl && this.config.apiUrl.trim()) {
        const defaultName = this.config.backendType === 'lollms' ? 'Lollms (Default)' : `${this.config.backendType.toUpperCase()} (Default)`;
        list.push({
            id: 'primary',
            name: defaultName,
            apiUrl: this.config.apiUrl.trim(),
            apiKey: (this.config.apiKey || '').trim(),
            backendType: this.config.backendType,
            disableSslVerification: !!this.config.disableSslVerification,
            sslCertPath: this.config.sslCertPath,
            useLollmsExtensions: this.config.useLollmsExtensions,
            enabled: true,
            isDefault: true
        });
    }

    return list;
  }

  public getAgentForBinding(binding: ServerBinding): https.Agent | undefined {
    const isHttps = binding.apiUrl.startsWith('https');
    if (!isHttps) return undefined;

    const key = `${binding.apiUrl}_${binding.disableSslVerification}_${binding.sslCertPath || ''}`;
    if (this._bindingAgents.has(key)) {
        return this._bindingAgents.get(key);
    }

    const options: https.AgentOptions = {
        keepAlive: true,
        rejectUnauthorized: !binding.disableSslVerification
    };

    if (binding.disableSslVerification) {
        options.checkServerIdentity = () => undefined;
        options.ciphers = 'ALL';
        (options as any).secureOptions = require('constants').SSL_OP_ALLOW_UNSAFE_LEGACY_RENEGOTIATION;
    }

    const certPath = binding.sslCertPath ? binding.sslCertPath.replace(/^['"]|['"]$/g, '') : '';
    if (certPath && fs.existsSync(certPath)) {
        try {
            options.ca = fs.readFileSync(certPath);
        } catch {}
    }

    const agent = new https.Agent(options);
    this._bindingAgents.set(key, agent);
    return agent;
  }

  public resolveBindingForModel(modelName?: string): { binding: ServerBinding; targetModel: string } {
    const raw = (modelName || this.config.modelName || "").trim();
    const bindings = this.getAllActiveBindings();
    const fallbackBinding = bindings.length > 0 ? bindings[0] : {
        id: 'default',
        name: 'Default',
        apiUrl: this.config.apiUrl,
        apiKey: this.config.apiKey,
        backendType: this.config.backendType,
        disableSslVerification: this.config.disableSslVerification,
        sslCertPath: this.config.sslCertPath,
        useLollmsExtensions: this.config.useLollmsExtensions
    };
    const defaultModel = (raw || this.config.modelName || "default").trim();

    if (!raw) {
        return { binding: fallbackBinding, targetModel: defaultModel };
    }

    // 1. Explicit namespacing format: "ServerName::modelName"
    if (raw.includes('::')) {
        const delimiterIdx = raw.indexOf('::');
        const bindingNameOrId = raw.substring(0, delimiterIdx).trim();
        const targetModel = raw.substring(delimiterIdx + 2).trim();

        const found = bindings.find(b => 
            b.name.toLowerCase() === bindingNameOrId.toLowerCase() || 
            (b.id && b.id.toLowerCase() === bindingNameOrId.toLowerCase())
        );

        if (found) {
            return { binding: found, targetModel: targetModel || defaultModel };
        }
        return { binding: fallbackBinding, targetModel: targetModel || defaultModel };
    }

    // 2. Lookup in cached model-to-binding registry
    if (this._modelToBindingMap.has(raw)) {
        const entry = this._modelToBindingMap.get(raw)!;
        const target = entry.targetModel || entry.rawModel || raw || defaultModel;
        return { binding: entry.binding, targetModel: target };
    }
    if (this._rawModelToBindingMap.has(raw)) {
        const entry = this._rawModelToBindingMap.get(raw)!;
        const target = entry.targetModel || entry.rawModel || raw || defaultModel;
        return { binding: entry.binding, targetModel: target };
    }

    return { binding: fallbackBinding, targetModel: raw || defaultModel };
  }

  public getModelName(): string {
      return this.config.modelName;
  }

  /**
   * Fast connection probe to detect offline server before initiating long generation passes.
   * Tolerates slow local model warm-ups and automatically falls back to 127.0.0.1 if localhost stalls.
   */
  public async pingServer(timeoutMs: number = 5000, model?: string): Promise<{ online: boolean; error?: string }> {
      const resolved = this.resolveBindingForModel(model);
      const targetBinding = resolved.binding;
      const baseUrl = this.normalizeBaseUrl(targetBinding.apiUrl);

      const tryProbe = async (urlStr: string, ms: number) => {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), ms);
          try {
              const testUrl = targetBinding.backendType === 'ollama' 
                  ? `${urlStr}/api/tags`
                  : `${urlStr}/v1/models`;

              const agent = this.getAgentForBinding(targetBinding);
              const headers: Record<string, string> = {};
              if (targetBinding.apiKey) {
                  headers['Authorization'] = `Bearer ${targetBinding.apiKey}`;
              }

              const response = await fetch(testUrl, {
                  method: 'GET',
                  headers,
                  signal: controller.signal,
                  agent
              });

              // Any response from the HTTP listener (even 401/404) proves the server is online
              return { online: true, status: response.status };
          } catch (err: any) {
              return { online: false, error: err };
          } finally {
              clearTimeout(timer);
          }
      };

      // 1. Try with the primary configured URL
      let probe = await tryProbe(baseUrl, timeoutMs);
      if (probe.online) return { online: true };

      // 2. IPv4 fallback: If baseUrl uses 'localhost', try '127.0.0.1' (bypasses Node 18+ Windows IPv6 ::1 stalls)
      if (baseUrl.includes('localhost')) {
          const ipv4Url = baseUrl.replace('localhost', '127.0.0.1');
          const ipv4Probe = await tryProbe(ipv4Url, timeoutMs);
          if (ipv4Probe.online) {
              return { online: true };
          }
      }

      const err = probe.error;
      const isTimeout = err?.name === 'AbortError' || err?.message?.includes('timeout');

      // If it merely timed out, the server may be under local load or loading model weights.
      // Do NOT block the user turn on a timeout; let sendChat proceed with the real connection stream.
      if (isTimeout) {
          Logger.warn(`[pingServer] Probe reached ${timeoutMs}ms limit without refusal. Allowing request to proceed directly to sendChat.`);
          return { online: true };
      }

      const msg = err?.code === 'ECONNREFUSED' 
          ? 'Connection refused (ECONNREFUSED)' 
          : (err?.message || 'Server is not responding');

      return { online: false, error: msg };
  }

  public async testConnection(): Promise<{ success: boolean; message: string; details?: string }> {
      try {
          Logger.info("Testing connection...");
          const models = await this.getModels(true);
          Logger.info(`Connection test success. Models found: ${models.length}`);
          if (models.length > 0) {
            const sample = models.slice(0, 5).map(m => m.id.includes('::') ? m.id.split('::')[1] : m.id).join(', ');
            return { 
                success: true, 
                message: `✅ Success! Connected and found ${models.length} model(s).`,
                details: `URL: ${this.baseUrl}\nBackend: ${this.config.backendType}\nModels: ${sample}${models.length > 5 ? '...' : ''}`
            };
          } else {
            return {
                success: true,
                message: `⚠️ Connected to server, but 0 models were returned.`,
                details: `Server reachable at ${this.baseUrl} (${this.config.backendType}), but no models were detected from endpoints (/v1/models, /models, /list_models).`
            };
          }
      } catch (error: any) {
          Logger.error("Connection test failed", error);
          return { 
              success: false, 
              message: `❌ Failed: ${error.message}`,
              details: error.stack
          };
      }
  }

  private findModelArray(obj: any): any[] | null {
    if (!obj) return null;
    if (Array.isArray(obj)) return obj;

    if (obj.data && Array.isArray(obj.data)) return obj.data;
    if (obj.models && Array.isArray(obj.models)) return obj.models;
    if (obj.list && Array.isArray(obj.list)) return obj.list;
    if (obj.result && Array.isArray(obj.result)) return obj.result;

    // Handle dictionary formats where models are keys e.g. { "models": { "modelA": {...} } }
    if (obj.models && typeof obj.models === 'object' && !Array.isArray(obj.models)) {
        return Object.entries(obj.models).map(([k, v]) => (typeof v === 'object' && v ? { id: k, ...(v as any) } : { id: k }));
    }
    if (obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data)) {
        return Object.entries(obj.data).map(([k, v]) => (typeof v === 'object' && v ? { id: k, ...(v as any) } : { id: k }));
    }

    for (const key of Object.keys(obj)) {
        if (Array.isArray(obj[key]) && obj[key].length > 0) {
            const item = obj[key][0];
            if (typeof item === 'string' || (typeof item === 'object' && item && (item.id || item.name || item.model || item.title))) {
                return obj[key];
            }
        }
    }
    return null;
  }

  private async fetchModelsForBinding(binding: ServerBinding): Promise<Array<{ id: string }>> {
    const backend = binding.backendType;

    if (backend === 'anthropic') {
        return [
            { id: 'claude-3-7-sonnet-latest' },
            { id: 'claude-3-5-sonnet-latest' },
            { id: 'claude-3-opus-latest' },
            { id: 'claude-3-haiku-20240307' }
        ];
    }

    let url = this.normalizeBaseUrl(binding.apiUrl);
    let headers: any = {};
    if (binding.apiKey) {
        headers['Authorization'] = `Bearer ${binding.apiKey}`;
    }

    if (backend === 'ollama') {
        url = url.endsWith('/api/tags') ? url : (url.endsWith('/api') ? `${url}/tags` : `${url}/api/tags`);
    } else if (backend === 'openwebui') {
        url = url.endsWith('/models') ? url : `${url}/models`;
    } else if (backend === 'google') {
        url = `https://generativelanguage.googleapis.com/v1beta/models?key=${binding.apiKey || ''}`;
        headers = {};
    } else {
        const pathLower = url.toLowerCase();
        if (pathLower.endsWith('/v1') || pathLower.endsWith('/v1/')) {
            url = url.replace(/\/+$/, '') + '/models';
        } else {
            url = url.replace(/\/+$/, '') + '/v1/models';
        }
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);

    try {
        const agent = this.getAgentForBinding(binding);
        let response: any;

        try {
            response = await fetch(url, {
                method: 'GET',
                headers,
                signal: controller.signal,
                agent
            });
        } catch (fetchErr: any) {
            // IPv4 fallback for localhost on Windows (Node 18+ ::1 issue)
            if (url.includes('localhost')) {
                const ipv4Url = url.replace('localhost', '127.0.0.1');
                Logger.info(`[fetchModelsForBinding] Retrying with IPv4: ${ipv4Url}`);
                response = await fetch(ipv4Url, {
                    method: 'GET',
                    headers,
                    signal: controller.signal,
                    agent
                });
            } else {
                throw fetchErr;
            }
        }

        let rawList: any[] = [];
        if (response && response.ok) {
            const data = await response.json();
            if (backend === 'ollama') {
                rawList = data.models || [];
            } else if (backend === 'google') {
                rawList = data.models || [];
            } else {
                rawList = this.findModelArray(data) || [];
            }
        }

        let formatted = rawList.map((m: any) => {
            if (typeof m === 'string') return { id: m, name: m };
            const id = m.id || m.name || m.model || m.title || String(m);
            return { id, name: id };
        }).filter(m => m.id && m.id !== '[object Object]');

        // If primary endpoint returned 0 models on LoLLMs / OpenAI, probe standard fallback routes
        if (formatted.length === 0 && (backend === 'lollms' || backend === 'openai')) {
            const baseUrl = this.normalizeBaseUrl(binding.apiUrl);
            const fallbackUrls = [
                baseUrl.replace(/\/+$/, '') + '/models',
                baseUrl.replace(/\/+$/, '') + '/list_models',
                baseUrl.replace(/\/+$/, '') + '/api/tags',
                baseUrl.replace(/\/+$/, '') + '/api/models',
                baseUrl.replace(/\/+$/, '') + '/endpoints'
            ].filter(u => u !== url);

            for (const fbUrl of fallbackUrls) {
                try {
                    let fbRes: any;
                    try {
                        fbRes = await fetch(fbUrl, { method: 'GET', headers, signal: controller.signal, agent });
                    } catch (e: any) {
                        if (fbUrl.includes('localhost')) {
                            fbRes = await fetch(fbUrl.replace('localhost', '127.0.0.1'), { method: 'GET', headers, signal: controller.signal, agent });
                        }
                    }
                    if (fbRes && fbRes.ok) {
                        const fbData = await fbRes.json();
                        const fbList = this.findModelArray(fbData);
                        if (fbList && fbList.length > 0) {
                            formatted = fbList.map((m: any) => {
                                if (typeof m === 'string') return { id: m, name: m };
                                const id = m.id || m.name || m.model || m.title || String(m);
                                return { id, name: id };
                            }).filter(m => m.id && m.id !== '[object Object]');
                            Logger.info(`[fetchModelsForBinding] Resolved ${formatted.length} models using fallback endpoint: ${fbUrl}`);
                            break;
                        }
                    }
                } catch {}
            }
        }

        return formatted;

    } finally {
        clearTimeout(timeout);
    }
  }

  private registerModelsInBindingMaps(
      models: Array<{ id: string; name?: string; server?: string }>,
      activeBindings: ServerBinding[]
  ): void {
      if (!models || models.length === 0 || activeBindings.length === 0) return;
      for (const m of models) {
          const rawId = m.id.includes('::') ? m.id.substring(m.id.indexOf('::') + 2).trim() : m.id;
          const binding = (m.server ? activeBindings.find(b => b.name === m.server) : undefined) || activeBindings[0];
          const routeInfo = { binding, targetModel: rawId, rawModel: rawId };
          this._modelToBindingMap.set(m.id, routeInfo);
          if (!this._rawModelToBindingMap.has(rawId)) {
              this._rawModelToBindingMap.set(rawId, routeInfo);
          }
      }
  }

  public async getModels(forceRefresh: boolean = false): Promise<Array<{ id: string; name?: string; server?: string }>> {
    Logger.info(`[getModels] Cumulative query called across all active server bindings. Force: ${forceRefresh}`);

    const activeBindings = this.getAllActiveBindings();
    const activeServerNames = new Set(activeBindings.map(b => b.name));
    const previousModels = (this._cachedModels && this._cachedModels.length > 0)
        ? this._cachedModels
        : (this.globalState?.get<Array<{ id: string; name?: string; server?: string }>>('lollms_models_cache') || []);

    if (forceRefresh) {
        this._cachedModels = null;
        this._modelToBindingMap.clear();
        this._rawModelToBindingMap.clear();
    } else {
        // Validate in-memory cache against currently active servers
        if (this._cachedModels && this._cachedModels.length > 0) {
            const isValid = this._cachedModels.every(m => !m.server || activeServerNames.has(m.server));
            if (isValid && activeBindings.length > 0) {
                this.registerModelsInBindingMaps(this._cachedModels, activeBindings);
                return this._cachedModels;
            }
            this._cachedModels = null;
        }

        if (this.globalState) {
            const storedModels = this.globalState.get<Array<{ id: string; name?: string; server?: string }>>('lollms_models_cache');
            if (storedModels && storedModels.length > 0) {
                const isValid = storedModels.every(m => !m.server || activeServerNames.has(m.server));
                if (isValid && activeBindings.length > 0) {
                    this._cachedModels = storedModels;
                    this.registerModelsInBindingMaps(storedModels, activeBindings);
                    return storedModels;
                }
                this.globalState.update('lollms_models_cache', undefined);
            }
        }
    }

    if (activeBindings.length === 0) {
        this._cachedModels = [];
        this._modelToBindingMap.clear();
        this._rawModelToBindingMap.clear();
        if (this.globalState) {
            this.globalState.update('lollms_models_cache', []);
        }
        return [];
    }

    let hadFetchError = false;
    const results = await Promise.allSettled(
        activeBindings.map(async (binding) => {
            try {
                const models = await this.fetchModelsForBinding(binding);
                return { binding, models, failed: false };
            } catch (err: any) {
                hadFetchError = true;
                Logger.warn(`[getModels] Failed to query binding '${binding.name}' (${binding.apiUrl}): ${err.message}`);
                return { binding, models: [], failed: true };
            }
        })
    );

    const aggregated: Array<{ id: string; name: string; server: string }> = [];
    const isMultiServer = activeBindings.length > 1;

    for (const res of results) {
        if (res.status === 'fulfilled') {
            const { binding, models } = res.value;
            for (const m of models) {
                const compositeId = isMultiServer ? `${binding.name}::${m.id}` : m.id;
                const displayName = isMultiServer ? `[${binding.name}] ${m.id}` : m.id;

                aggregated.push({
                    id: compositeId,
                    name: displayName,
                    server: binding.name
                });

                const routeInfo = { binding, targetModel: m.id, rawModel: m.id };
                this._modelToBindingMap.set(compositeId, routeInfo);

                // Register unnamespaced fallback if not already claimed by an earlier binding
                if (!this._rawModelToBindingMap.has(m.id)) {
                    this._rawModelToBindingMap.set(m.id, routeInfo);
                }
            }
        }
    }

    if (aggregated.length === 0 && hadFetchError && previousModels.length > 0) {
        const preserved = previousModels.filter(m => !m.server || activeServerNames.has(m.server));
        if (preserved.length > 0) {
            Logger.warn(`[getModels] Preserving ${preserved.length} cached model(s) after transient fetch failure.`);
            this._cachedModels = preserved;
            this.registerModelsInBindingMaps(preserved, activeBindings);
            return preserved;
        }
    }

    this._cachedModels = aggregated;
    if (this.globalState) {
        this.globalState.update('lollms_models_cache', aggregated);
    }
    return aggregated;
  }

  public async tokenize(text: string, model?: string): Promise<TokenizeResponse> {
    const resolved = this.resolveBindingForModel(model);
    const targetBinding = resolved.binding;
    const modelName = resolved.targetModel;
    const backend = targetBinding.backendType;
    const safeText = text || "";

    if (!modelName || backend !== 'lollms' || targetBinding.useLollmsExtensions === false) {
        const hasCode = safeText.includes('{') || safeText.includes('def ') || safeText.includes('function ') || safeText.includes('import ');
        const multiplier = hasCode ? 0.35 : 0.28;
        return { count: Math.ceil(safeText.length * multiplier), tokens: [], isEstimation: true };
    }

    const tokenizeUrl = `${this.normalizeBaseUrl(targetBinding.apiUrl)}/lollms/v1/tokenize`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3000);

    try {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (targetBinding.apiKey) {
            headers['Authorization'] = `Bearer ${targetBinding.apiKey}`;
        }

        const agent = this.getAgentForBinding(targetBinding);
        const response = await fetch(tokenizeUrl, {
            method: 'POST',
            headers,
            body: JSON.stringify({ model: modelName, text: safeText }),
            signal: controller.signal,
            agent
        });

        if (response.ok) {
            const data = await response.json() as TokenizeResponse;
            return { ...data, isEstimation: false };
        }
    } catch {
        // Fallback to high-speed local tokenizer
    } finally {
        clearTimeout(timeout);
    }

    return this.tokenizeLocal(safeText);
  }

    /**
    * High-speed code-aware heuristic tokenizer.
    * Runs locally with zero latency when the server is unreachable.
    */
    private tokenizeLocal(text: string): TokenizeResponse {
    if (!text) return { count: 0, tokens: [], isEstimation: true };

    // 1. Split by whitespace and common code symbols
    // This captures tokens more accurately than raw character division
    const words = text.split(/(\s+|[{}()\[\].,;+\-*/%&|^!<>?:=@#$])/);

    let tokenCount = 0;
    for (const word of words) {
        if (!word) continue;

        // Whitespace: usually 1 token per block of 4 spaces or single newline
        if (/^\s+$/.test(word)) {
            tokenCount += Math.max(1, Math.ceil(word.length / 4));
            continue;
        }

        // Long words (likely base64 or long variable names): approx 4 chars per token
        if (word.length > 4) {
            tokenCount += Math.ceil(word.length / 4);
        } else {
            // Symbols and short words: usually 1 token
            tokenCount += 1;
        }
    }

    // Safety margin for BPE overhead
    const count = Math.ceil(tokenCount * 1.1);

    return { 
        count, 
        tokens: [], 
        isEstimation: true 
    };
    }

  public async getContextSize(model?: string): Promise<ContextSizeResponse> {
    const resolved = this.resolveBindingForModel(model);
    const targetBinding = resolved.binding;
    const modelName = resolved.targetModel || (model || "").trim();

    if (this._cachedContextSizes.has(modelName)) {
        const cachedSize = this._cachedContextSizes.get(modelName)!;
        return { context_size: cachedSize, isEstimation: false };
    }

    const useExtensions = targetBinding.useLollmsExtensions !== false && targetBinding.backendType === 'lollms';
    const config = vscode.workspace.getConfiguration('lollmsVsCoder');
    const manualOverride = config.get<number>('failsafeContextSize') || 0;

    if (!useExtensions || !modelName) {
        let heuristic = 128000;
        try {
            heuristic = getContextLimitForModel(modelName);
        } catch {}

        return { 
            context_size: manualOverride || heuristic || 128000, 
            isEstimation: manualOverride === 0, 
            isUserDefined: manualOverride > 0 
        };
    }

    const contextSizeUrl = `${this.normalizeBaseUrl(targetBinding.apiUrl)}/lollms/v1/context_size`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6000);

    try {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (targetBinding.apiKey) headers['Authorization'] = `Bearer ${targetBinding.apiKey}`;

        const agent = this.getAgentForBinding(targetBinding);
        const response = await fetch(contextSizeUrl, {
            method: 'POST',
            headers,
            body: JSON.stringify({ model: modelName }),
            signal: controller.signal,
            agent
        });

        if (response.ok) {
            const data = await response.json() as ContextSizeResponse;
            if (data && typeof data.context_size === 'number' && data.context_size > 0) {
                this._cachedContextSizes.set(modelName, data.context_size);
                return { ...data, isEstimation: false };
            }
        }
    } catch {
        // Recover with local heuristic
    } finally {
        clearTimeout(timeout);
    }

    let heuristicSize = 128000;
    try {
        heuristicSize = getContextLimitForModel(modelName);
    } catch {}

    const finalSize = Math.max(manualOverride || 0, heuristicSize || 0, 128000);
    return { 
        context_size: finalSize, 
        isEstimation: true, 
        isUserDefined: manualOverride > 0
    };
  }

  /**
   * Enhanced extraction that returns both text and a list of extracted images (base64).
   */
  async extractPDFVisual(base64Data: string, fileName: string, extractImages: boolean = true, allPagesAsImages: boolean = false): Promise<{ text: string, images?: { name: string, data: string }[] }> {
    if (!this.config.useLollmsExtensions) {
        throw new Error("Lollms extensions disabled");
    }

    const extractUrl = `${this.baseUrl}/v1/extract_pdf_full`; // Correct Lollms v1 extension endpoint
    const isHttps = extractUrl.startsWith('https');
    
    const options: RequestInit = {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${this.config.apiKey}`
        },
        body: JSON.stringify({
            file: base64Data,
            filename: fileName,
            extract_images: extractImages,
            all_pages_as_images: allPagesAsImages
        }),
    };

    const response = await fetch(extractUrl, {
        ...options,
        agent: isHttps && extractUrl.startsWith(this.baseUrl) ? this.httpsAgent : undefined
    });

    if (!response.ok) {
        // Fallback to standard text extraction if visual one fails
        if (allPagesAsImages) {
            throw new Error(`Server returned ${response.status}. Ensure Lollms backend is updated and supports 'extract_pdf_full'.`);
        }
        const text = await this.extractText(base64Data, fileName);
        return { text };
    }

    return await response.json();
  }

  async extractText(base64Data: string, fileName: string): Promise<string> {
    if (!this.config.useLollmsExtensions) return "[Lollms extensions disabled]";

    const extractUrl = `${this.baseUrl}/v1/extract_text`;
    const isHttps = extractUrl.startsWith('https');
    const options: RequestInit = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${this.config.apiKey}` },
        body: JSON.stringify({ file: base64Data, filename: fileName }),
    };

    const response = await fetch(extractUrl, { 
        ...options, 
        agent: isHttps && extractUrl.startsWith(this.baseUrl) ? this.httpsAgent : undefined 
    });
    if (!response.ok) throw new Error(`Failed to extract text: ${response.status}`);
    const data = await response.json();
    return data.text || '';
  }


  /**
   * Generates a new image based on a prompt.
   * Matches the ImageGenerationRequest (JSON) backend model.
   */
  public async generateImage(prompt: string, options?: { size?: string, quality?: 'standard' | 'hd' }, token?: vscode.CancellationToken): Promise<string> {
    if (!this.baseUrl) throw new Error("Lollms API URL is not configured correctly.");

    const imageUrl = `${this.baseUrl}/v1/images/generations`;
    const isHttps = imageUrl.startsWith('https');

    const requestBody: ImageGenerationRequest = {
        prompt: prompt,
        n: 1,
        response_format: 'b64_json',
        size: options?.size || "1024x1024",
        quality: options?.quality || "standard"
    };

    // Only send model if explicitly set, otherwise let the backend (Lollms) autoselect
    if (this.config.ttiModelName) {
        requestBody.model = this.config.ttiModelName;
    }

    const controller = new AbortController();
    if (token) token.onCancellationRequested(() => controller.abort());

    try {
        const response = await fetch(imageUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${this.config.apiKey}`
            },
            body: JSON.stringify(requestBody),
            signal: controller.signal,
            agent: isHttps && imageUrl.startsWith(this.baseUrl) ? this.httpsAgent : undefined
        });

        if (!response.ok) {
            const errorBody = await response.text();
            throw new Error(`Image Generation Error: ${response.status} - ${errorBody}`);
        }

        const data: ImageGenerationResponse = await response.json();

        if (data.data && data.data[0]) {
            const img = data.data[0];
            return img.b64_json || img.url || "";
        }
        throw new Error('API response did not contain valid image data.');

    } catch (error: any) {
        if (error.name === 'AbortError') throw new Error("Image generation cancelled.");
        throw error;
    }
  }

  /**
   * Edits or Blends images.
   * Matches create_image_edit (Multipart/Form-Data) backend endpoint.
   */
  public async editImage(
    prompt: string, 
    imagesBase64: string[], 
    maskBase64?: string, 
    model?: string, 
    token?: vscode.CancellationToken,
    width: number = 1024,
    height: number = 1024
  ): Promise<string> {
    if (!this.baseUrl) throw new Error("Lollms API URL is not configured correctly.");

    const url = `${this.baseUrl}/v1/images/edits`;
    const isHttps = url.startsWith('https');

    const dataUriToBuffer = (uri: string) => {
        const base64Data = uri.includes(',') ? uri.split(',')[1] : uri;
        return Buffer.from(base64Data, 'base64');
    };

    const formData = new FormData();
    
    // 1. Mandatory Form Fields (sent as part of multipart body)
    formData.append('prompt', prompt);
    formData.append('response_format', 'b64_json');
    formData.append('n', '1');
    
    const finalModel = model || this.config.ttiModelName;
    if (finalModel) {
        formData.append('model', finalModel);
    }

    // 1.5 Add dimensions if provided
    if (width) formData.append('width', width.toString());
    if (height) formData.append('height', height.toString());

    // 2. Append multiple 'image' files to support blending/multi-source
    imagesBase64.forEach((uri, idx) => {
        const buffer = dataUriToBuffer(uri);
        formData.append('image', buffer, {
            filename: `input_image_${idx}.png`,
            contentType: 'image/png'
        });
    });

    if (maskBase64) {
        const maskBuffer = dataUriToBuffer(maskBase64);
        formData.append('mask', maskBuffer, {
            filename: 'mask.png',
            contentType: 'image/png'
        });
    }

    const controller = new AbortController();
    if (token) token.onCancellationRequested(() => controller.abort());

    try {
        // Resolve form data into a buffer to correctly set Content-Length
        const body = formData.getBuffer();
        
        const headers = {
            ...formData.getHeaders(),
            'Authorization': `Bearer ${this.config.apiKey}`,
            'Content-Length': body.length.toString()
        };

        const response = await fetch(url, {
            method: 'POST',
            headers: headers,
            body: body,
            signal: controller.signal,
            agent: isHttps && url.startsWith(this.baseUrl) ? this.httpsAgent : undefined
        });

        if (!response.ok) {
            const errBody = await response.text();
            throw new Error(`Image Edit Error ${response.status}: ${errBody}`);
        }

        const data = await response.json() as ImageGenerationResponse;

        if (data.data && data.data[0]) {
            const result = data.data[0];
            return result.b64_json || result.url || "";
        }
            
        throw new Error('API did not return recognizable image data.');
    } catch (error: any) {
        if (error.name === 'AbortError') throw new Error("Image edit timed out or was cancelled.");
        throw error;
    }
  }
  
  async sendChat(
    messages: ChatMessage[],
    onChunk?: ((chunk: string) => void) | null,
    signal?: AbortSignal,
    modelOverride?: string,
    options?: {
      thinking?: boolean;
      capabilities?: any;
      temperature?: number;
      maxTokens?: number;
      max_tokens?: number;
      reasoningEffort?: 'none' | 'low' | 'medium' | 'high' | 'max';
      tools?: NativeToolDefinition[];
      onToolCalls?: (toolCalls: NativeToolCall[]) => void;
    }
  ): Promise<string> {
    const resolved = this.resolveBindingForModel(modelOverride);
    const targetBinding = resolved.binding;
    const model = resolved.targetModel || modelOverride || this.config.modelName || "default";
    const backend = targetBinding.backendType;
    const stream = !!onChunk;

    let url = this.normalizeBaseUrl(targetBinding.apiUrl);
    let headers: any = { 
        'Content-Type': 'application/json'
    };
    if (targetBinding.apiKey) {
        headers['Authorization'] = `Bearer ${targetBinding.apiKey}`;
    }
    let body: any = {};

    const vsConfig = vscode.workspace.getConfiguration('lollmsVsCoder');
    const autoSuppress = vsConfig.get<boolean>('autoSuppressImagesForNonVisionModels', true);
    const visionSupported = options?.capabilities?.enableImages !== false && 
        (!autoSuppress || isModelVisionCapable(model, vsConfig));

    const normalizedMessages = ensureStrictAlternatingRoles((messages || []).filter(m => m && !m.skipInPrompt));

    const sanitizedMessages: { role: string; content: string | any[] }[] = normalizedMessages.map((m: any) => {
        let content = m.content;

        // Strip thinking blocks and ephemeral UI artifacts from assistant messages
        if (m.role === 'assistant') {
            const cleanAssistantText = (txt: string) => {
                return stripThinkingTags(txt)
                    .replace(/<details\s+class=["']processing-block["']>[\s\S]*?<\/details>/gi, '')
                    .replace(/<div\s+class=["']waiting-animation["']>[\s\S]*?<\/div>/gi, '')
                    .replace(/<details\s+class=["']lollms-form-block["']>[\s\S]*?<\/details>/gi, '')
                    .replace(/<lollms_tool\b[^>]*>[\s\S]*?<\/lollms_tool>/gi, '')
                    .replace(/<agent_git_diff\b[^>]*\/?>/gi, '')
                    .replace(/<harness_stats\b[^>]*\/?>/gi, '')
                    .trim();
            };

            if (typeof content === 'string') {
                content = cleanAssistantText(content);
            } else if (Array.isArray(content)) {
                content = content.map((part: any) => {
                    if (part && part.type === 'text' && typeof part.text === 'string') {
                        return { ...part, text: cleanAssistantText(part.text) };
                    }
                    return part;
                });
            }
        }

        // --- MULTIMODAL FORMATTING GUARD ---
        if (Array.isArray(content)) {
            if (!visionSupported) {
                // Strip image_url from outbound payload for text-only models
                const textParts = content.filter(part => part.type === 'text').map(part => part.text);
                const hasMutedImages = content.some(part => part.type === 'image_url');
                let combined = textParts.join('\n');
                if (hasMutedImages) {
                    combined += (combined ? '\n' : '') + `[Attached image omitted: ${model} is a text-only model]`;
                }
                content = combined || '[Image suppressed]';
            } else {
                content = content
                    .filter(part => part && !part.isMuted)
                    .map(part => {
                        if (part.type === 'image_url' && part.image_url?.url) {
                            let imgUrl = part.image_url.url;
                            if (!imgUrl.startsWith('data:') && !imgUrl.startsWith('http')) {
                                imgUrl = `data:image/png;base64,${imgUrl}`;
                            }
                            return { type: 'image_url', image_url: { url: imgUrl } };
                        }
                        if (part.type === 'text') {
                            return { type: 'text', text: part.text || '' };
                        }
                        return part;
                    });
            }
        }

        const msgOut: any = {
            role: m.role === 'system' && (backend === 'anthropic' || backend === 'google') ? 'user' : m.role,
            content: content
        };
        if (m.tool_calls) msgOut.tool_calls = m.tool_calls;
        if (m.tool_call_id) msgOut.tool_call_id = m.tool_call_id;
        if (m.name) msgOut.name = m.name;
        return msgOut;
    });

    // 🛡️ DEFENSIVE PAYLOAD NORMALIZATION: Ensure at least one 'user' message exists across all backends
    if (!sanitizedMessages.some((m: any) => m.role === 'user')) {
        sanitizedMessages.push({
            role: 'user',
            content: 'Please proceed and generate the response based on the system instructions provided.'
        });
    }

    // =========================================================================
    // 🛡️ FINAL API OUTBOUND LOG (DEBUG)
    // =========================================================================
    
    sanitizedMessages.forEach((msg: any, idx: number) => {
        const role = msg.role.toUpperCase();
        // Fixed: If content is already an object/array (multipart), don't stringify it here, 
        // just get a preview for the logs.
        const imgCount = Array.isArray(msg.content) ? msg.content.filter((p: any) => p?.type === 'image_url' || p?.type === 'image').length : 0;
        const contentPreview = typeof msg.content === 'string' ? msg.content : `[Multipart/Vision Content: ${imgCount} image(s)]`;
        const len = typeof msg.content === 'string' ? msg.content.length : 0;
        
        if (len > 800 && typeof msg.content === 'string') {
            console.log(`  [${idx}] ${role} (${len} chars): ${msg.content.substring(0, 400)} ... [TRUNCATED] ... ${msg.content.substring(len - 400)}`);
        } else {
            console.log(`  [${idx}] ${role} (${len} chars): ${contentPreview}`);
        }
    });
    console.log(`%c[LoLLMs API] <<< End of Request Payload`, 'color: #00ff00; font-weight: bold;');
    // =========================================================================

    const controller = new AbortController();

    // Resolve timeout values from capabilities or global config with extended default limit (180s)
    // 0 = Infinity (no timer started)
    const globalTimeout = vsConfig.get<number>('requestTimeout') || 180000;
    const ttftTimeoutValue = options?.capabilities?.ttftTimeout ?? globalTimeout;
    const interTokenTimeoutValue = options?.capabilities?.interTokenTimeout ?? 0;

    let timedOut = false;
    let firstTokenReceived = false;
    let activeTimer: NodeJS.Timeout | undefined;

    const resetTimer = (ms: number) => {
        if (activeTimer) clearTimeout(activeTimer);
        if (ms <= 0) return; // Infinity
        activeTimer = setTimeout(() => {
            timedOut = true;
            controller.abort();
        }, ms);
    };

    // Start waiting for the very first token
    resetTimer(ttftTimeoutValue);

    if (signal) {
        if (signal.aborted) {
            controller.abort();
        }
        signal.addEventListener('abort', () => {
            if (activeTimer) clearTimeout(activeTimer);
            controller.abort();
        });
    }

    // PRIORITY: 
    // 1. Explicit option passed by ChatPanel (The Badge)
    // 2. Global Setting fallback
    const isThinkingActive = options?.thinking !== undefined ? options.thinking : (vsConfig.get<boolean>('thinkingMode') || false);

    const reasoningEffort = options?.reasoningEffort || options?.capabilities?.reasoningEffort || vsConfig.get<string>('reasoningEffort') || 'low';
    const thinkingBudget = options?.capabilities?.thinkingBudget || vsConfig.get<number>('thinkingBudget') || 16000;
    const reqMaxTokens = options?.maxTokens ?? options?.max_tokens;

    const parseDataUri = (dataUrl: string): { mimeType: string; data: string } | null => {
        const match = String(dataUrl || '').match(/^data:([^;]+);base64,([\s\S]+)$/i);
        if (match) {
            return { mimeType: match[1].trim(), data: match[2].trim() };
        }
        return null;
    };

    if (backend === 'ollama') {
        url = url.endsWith('/api/chat') ? url : `${url}/api/chat`;
        const ollamaMessages = sanitizedMessages.map((m: any) => {
            if (!Array.isArray(m.content)) {
                return m;
            }
            const textParts = m.content
                .filter((p: any) => p && p.type === 'text' && typeof p.text === 'string')
                .map((p: any) => p.text);
            const images = m.content
                .filter((p: any) => p && p.type === 'image_url' && p.image_url?.url)
                .map((p: any) => {
                    const parsed = parseDataUri(p.image_url.url);
                    return parsed ? parsed.data : p.image_url.url;
                })
                .filter(Boolean);
            const msgObj: any = {
                role: m.role,
                content: textParts.join('\n')
            };
            if (images.length > 0) {
                msgObj.images = images;
            }
            return msgObj;
        });
        body = { 
            model, 
            messages: ollamaMessages, 
            stream
        };
        if (options?.tools && options.tools.length > 0) {
            body.tools = options.tools;
        }
        const ollamaOpts: any = {};
        if (options?.temperature !== undefined) {
            ollamaOpts.temperature = options.temperature;
        }
        if (reqMaxTokens !== undefined && reqMaxTokens > 0) {
            ollamaOpts.num_predict = reqMaxTokens;
        }
        if (Object.keys(ollamaOpts).length > 0) {
            body.options = ollamaOpts;
        }
        // Only inject the 'think' key if explicitly requested to avoid 500 on standard models
        if (reasoningEffort === 'none') {
            body.think = false;
        } else if (isThinkingActive) {
            body.think = reasoningEffort === 'max' ? 'max' : (reasoningEffort === 'high' ? 'high' : (reasoningEffort === 'medium' ? 'medium' : (reasoningEffort === 'low' ? 'low' : true)));
        }
    } else if (backend === 'anthropic') {
        url = 'https://api.anthropic.com/v1/messages';
        headers = {
            'Content-Type': 'application/json',
            'x-api-key': this.config.apiKey,
            'anthropic-version': '2023-06-01'
        };
        const systemMsg = messages.find(m => m.role === 'system');
        const anthropicMessages = sanitizedMessages
            .filter((m: any) => m.role !== 'system')
            .map((m: any) => {
                if (!Array.isArray(m.content)) {
                    return m;
                }
                const parts = m.content.map((p: any) => {
                    if (p && p.type === 'image_url' && p.image_url?.url) {
                        const parsed = parseDataUri(p.image_url.url);
                        if (parsed) {
                            return {
                                type: 'image',
                                source: {
                                    type: 'base64',
                                    media_type: parsed.mimeType,
                                    data: parsed.data
                                }
                            };
                        }
                        return {
                            type: 'image',
                            source: {
                                type: 'url',
                                url: p.image_url.url
                            }
                        };
                    }
                    if (p && p.type === 'text') {
                        return { type: 'text', text: p.text || '' };
                    }
                    return p;
                });
                return { role: m.role, content: parts };
            });
        body = {
            model,
            messages: anthropicMessages,
            system: systemMsg ? systemMsg.content : undefined,
            stream,
            max_tokens: reqMaxTokens && reqMaxTokens > 0 ? reqMaxTokens : 4096
        };
        if (options?.tools && options.tools.length > 0) {
            body.tools = options.tools.map(t => ({
                name: t.function.name,
                description: t.function.description,
                input_schema: t.function.parameters || { type: 'object', properties: {} }
            }));
        }
        if (options?.temperature !== undefined) {
            body.temperature = options.temperature;
        }
        if (isThinkingActive && reasoningEffort !== 'none') {
            const dynamicBudget = reasoningEffort === 'low' ? 4096 : (reasoningEffort === 'medium' ? 16000 : (reasoningEffort === 'high' ? 32000 : 64000));
            body.thinking = { type: "enabled", budget_tokens: dynamicBudget };
            body.output_config = { effort: reasoningEffort };
        }
    } else if (backend === 'openai' || backend === 'lollms') {
        const pathLower = url.toLowerCase();
        if (pathLower.endsWith('/v1') || pathLower.endsWith('/v1/')) {
            url = url.replace(/\/+$/, '') + '/chat/completions';
        } else {
            url = url.replace(/\/+$/, '') + '/v1/chat/completions';
        }
        body = { 
            model, 
            messages: sanitizedMessages, 
            stream
        };
        if (options?.tools && options.tools.length > 0) {
            body.tools = options.tools;
            body.tool_choice = 'auto';
        }
        if (options?.temperature !== undefined) {
            body.temperature = options.temperature;
        }
        if (reqMaxTokens !== undefined && reqMaxTokens > 0) {
            body.max_tokens = reqMaxTokens;
        }
        if (isThinkingActive && reasoningEffort !== 'none') {
            body.reasoning_effort = reasoningEffort;
            if (reqMaxTokens !== undefined && reqMaxTokens > 0) {
                body.max_completion_tokens = reqMaxTokens;
            }
        }
    } else if (backend === 'google') {
        const method = stream ? 'streamGenerateContent' : 'generateContent';
        url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:${method}?key=${this.config.apiKey}`;
        headers = { 'Content-Type': 'application/json' };
        body = {
            contents: sanitizedMessages.map((m: any) => {
                const role = m.role === 'assistant' ? 'model' : 'user';
                if (!Array.isArray(m.content)) {
                    return { role, parts: [{ text: String(m.content || '') }] };
                }
                const parts: any[] = [];
                for (const p of m.content) {
                    if (p && p.type === 'text' && p.text) {
                        parts.push({ text: p.text });
                    } else if (p && p.type === 'image_url' && p.image_url?.url) {
                        const parsed = parseDataUri(p.image_url.url);
                        if (parsed) {
                            parts.push({
                                inlineData: {
                                    mimeType: parsed.mimeType,
                                    data: parsed.data
                                }
                            });
                        }
                    }
                }
                if (parts.length === 0) parts.push({ text: '' });
                return { role, parts };
            })
        };
        const genConfig: any = {};
        if (options?.temperature !== undefined) {
            genConfig.temperature = options.temperature;
        }
        if (reqMaxTokens !== undefined && reqMaxTokens > 0) {
            genConfig.maxOutputTokens = reqMaxTokens;
        }
        if (Object.keys(genConfig).length > 0) {
            body.generationConfig = genConfig;
        }

        // --- GOOGLE SEARCH GROUNDING ---
        if (options?.capabilities?.webSearch) {
            body.tools = [{ googleSearchRetrieval: {} }];
        }
    } else if (backend === 'perplexity') {
        // Perplexity uses OpenAI-compatible endpoint but distinct URL
        url = 'https://api.perplexity.ai/chat/completions';
        headers = { 
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${this.config.apiKey}` 
        };
        body = { model, messages: sanitizedMessages, stream };
        if (options?.temperature !== undefined) body.temperature = options.temperature;
        if (reqMaxTokens !== undefined && reqMaxTokens > 0) body.max_tokens = reqMaxTokens;
    } else if (backend === 'openwebui') {
        // OpenWebUI serves OpenAI API at /api/chat/completions
        // We assume the user provides the base URL ending in /api
        url += '/chat/completions';
        body = { model, messages: sanitizedMessages, stream };
        if (options?.temperature !== undefined) body.temperature = options.temperature;
        if (reqMaxTokens !== undefined && reqMaxTokens > 0) body.max_tokens = reqMaxTokens;
    } else {
        url += '/v1/chat/completions';
        body = { model, messages: sanitizedMessages, stream };
        if (options?.temperature !== undefined) body.temperature = options.temperature;
        if (reqMaxTokens !== undefined && reqMaxTokens > 0) body.max_tokens = reqMaxTokens;
    }



    try {
        const agent = this.getAgentForBinding(targetBinding);
        const fetchOptions: any = {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
            signal: controller.signal
        };
        if (agent) {
            fetchOptions.agent = agent;
        }

        const fetchFn: any = (typeof fetch === 'function') 
            ? fetch 
            : ((fetch as any)?.default || (typeof globalThis.fetch === 'function' ? globalThis.fetch : fetch));

        Logger.info(`[LoLLMs API] Outbound request to ${url} (model: ${model}, stream: ${stream}, backend: ${backend})`);

        let response: any;
        try {
            response = await fetchFn(url, fetchOptions);
        } catch (fetchErr: any) {
            Logger.warn(`[LoLLMs API] Primary fetch failed: ${fetchErr?.message || fetchErr}`);
            // IPv4 fallback for localhost when Node.js on Windows tries IPv6 ::1 first
            if (url.includes('localhost') && (fetchErr.code === 'ECONNREFUSED' || fetchErr.name === 'AbortError' || fetchErr.code === 'ETIMEDOUT')) {
                const ipv4Url = url.replace('localhost', '127.0.0.1');
                Logger.info(`[sendChat] Connection to localhost failed (${fetchErr.message}). Retrying with 127.0.0.1: ${ipv4Url}`);
                response = await fetchFn(ipv4Url, fetchOptions);
            } else if (fetchErr.message?.includes('disposed')) {
                throw new Error("Local VS Code extension host is unstable. Please reload window.");
            } else {
                throw fetchErr;
            }
        }

        if (!response.ok) {
            const err = await response.text();
            throw new Error(`API Error ${response.status}: ${err}`);
        }

        if (stream && onChunk && response.body) {
            let fullResponse = '';
            let buffer = '';
            const decoder = new TextDecoder();
            const streamedToolCalls = new Map<number, { id: string; name: string; argsStr: string }>();
            const collectedToolCalls: NativeToolCall[] = [];

            let isStreamingReasoning = false;

            const onStreamAbort = () => {
                try { (response.body as any)?.destroy?.(); } catch {}
            };
            controller.signal.addEventListener('abort', onStreamAbort);
            signal?.addEventListener('abort', onStreamAbort);

            try {
                for await (const chunk of response.body) {
                    if (controller.signal.aborted || signal?.aborted) {
                        onStreamAbort();
                        const abortErr = new Error("AbortError");
                        abortErr.name = "AbortError";
                        throw abortErr;
                    }

                if (!firstTokenReceived) {
                    firstTokenReceived = true;
                }
                resetTimer(interTokenTimeoutValue);

                buffer += decoder.decode(chunk as any, { stream: true });
                const lines = buffer.split('\n');
                buffer = lines.pop() || '';

                for (const line of lines) {
                    if (controller.signal.aborted || signal?.aborted) {
                        onStreamAbort();
                        break;
                    }
                    const trimmed = line.trim();
                    if (!trimmed) continue;

                    let content = '';
                    let isReasoningChunk = false;

                    try {
                        if (backend === 'ollama') {
                            const data = JSON.parse(trimmed);
                            if (Array.isArray(data.message?.tool_calls)) {
                                for (const tc of data.message.tool_calls) {
                                    if (tc?.function?.name) {
                                        collectedToolCalls.push({
                                            id: tc.id || `call_${Date.now()}_${collectedToolCalls.length}`,
                                            name: tc.function.name,
                                            arguments: typeof tc.function.arguments === 'string'
                                                ? JSON.parse(tc.function.arguments || '{}')
                                                : (tc.function.arguments || {})
                                        });
                                    }
                                }
                            }
                            if (data.message?.thinking) {
                                content = data.message.thinking;
                                isReasoningChunk = true;
                            } else {
                                content = data.message?.content || data.response || '';
                            }
                        } else if (backend === 'anthropic') {
                            if (trimmed.startsWith('data: ')) {
                                const data = JSON.parse(trimmed.substring(6));
                                if (data.type === 'content_block_delta') {
                                    if (data.delta?.thinking) {
                                        content = data.delta.thinking;
                                        isReasoningChunk = true;
                                    } else {
                                        content = data.delta?.text || '';
                                    }
                                }
                            }
                        } else if (backend === 'google') {
                            const data = JSON.parse(trimmed.startsWith('[') ? trimmed.substring(1) : trimmed);
                            content = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
                        } else {
                            if (trimmed.startsWith('data: ')) {
                                const raw = trimmed.substring(6).trim();
                                if (raw === '[DONE]') continue;
                                const data = JSON.parse(raw);
                                const delta = data.choices?.[0]?.delta;
                                if (delta) {
                                    if (Array.isArray(delta.tool_calls)) {
                                        for (const tc of delta.tool_calls) {
                                            const idx = typeof tc.index === 'number' ? tc.index : 0;
                                            const existing = streamedToolCalls.get(idx) || { id: tc.id || `call_${Date.now()}_${idx}`, name: '', argsStr: '' };
                                            if (tc.id) existing.id = tc.id;
                                            if (tc.function?.name) existing.name += tc.function.name;
                                            if (tc.function?.arguments) existing.argsStr += tc.function.arguments;
                                            streamedToolCalls.set(idx, existing);
                                        }
                                    }
                                    if (delta.reasoning_content !== undefined && delta.reasoning_content !== null) {
                                        content = delta.reasoning_content;
                                        isReasoningChunk = true;
                                    } else if (delta.reasoning !== undefined && delta.reasoning !== null) {
                                        content = delta.reasoning;
                                        isReasoningChunk = true;
                                    } else if (delta.thought !== undefined && delta.thought !== null) {
                                        content = delta.thought;
                                        isReasoningChunk = true;
                                    } else if (delta.content !== undefined && delta.content !== null) {
                                        content = delta.content;
                                    }
                                } else if (data.choices?.[0]?.text) {
                                    content = data.choices[0].text;
                                }
                            }
                        }
                    } catch (e) {}

                    if (content) {
                        let formattedContent = content;

                        // Wrap streaming reasoning tokens in <think> tags so the UI renders them live
                        if (isReasoningChunk && !isStreamingReasoning) {
                            formattedContent = /^<(?:think|thinking|thought|analysis|reasoning)\b[^>]*>/i.test(content.trimStart())
                                ? content
                                : `<think>\n${content}`;
                            isStreamingReasoning = true;
                        } else if (!isReasoningChunk && isStreamingReasoning && content.trim().length > 0) {
                            formattedContent = /^<\/(?:think|thinking|thought|analysis|reasoning)\s*>/i.test(content.trimStart())
                                ? content
                                : `\n</think>\n\n${content}`;
                            isStreamingReasoning = false;
                        }

                        fullResponse += formattedContent;
                        if (typeof onChunk === 'function') {
                            onChunk(formattedContent);
                        }
                        if (controller.signal.aborted || signal?.aborted) {
                            onStreamAbort();
                            break;
                        }
                    }
                }
                if (controller.signal.aborted || signal?.aborted) {
                    onStreamAbort();
                    const abortErr = new Error("AbortError");
                    abortErr.name = "AbortError";
                    throw abortErr;
                }
            }

            if (isStreamingReasoning) {
                const closeTag = '\n</think>\n\n';
                fullResponse += closeTag;
                if (typeof onChunk === 'function') {
                    onChunk(closeTag);
                }
            }

            if (streamedToolCalls.size > 0) {
                for (const [, tc] of Array.from(streamedToolCalls.entries()).sort((a, b) => a[0] - b[0])) {
                    if (!tc.name) continue;
                    let parsedArgs: Record<string, any> = {};
                    try { parsedArgs = JSON.parse(tc.argsStr || '{}'); } catch {}
                    collectedToolCalls.push({ id: tc.id, name: tc.name, arguments: parsedArgs });
                }
            }
            if (collectedToolCalls.length > 0 && typeof options?.onToolCalls === 'function') {
                options.onToolCalls(collectedToolCalls);
            }
            } finally {
                controller.signal.removeEventListener('abort', onStreamAbort);
                signal?.removeEventListener('abort', onStreamAbort);
            }

            // Record transaction to billing database asynchronously
            try {
                const { TokenBillingManager } = require('./utils/tokenBillingManager');
                const rawPrompt = messages.map((m: ChatMessage) => typeof m.content === 'string' ? m.content : '').join('\n');
                const estimatedInput = Math.ceil(rawPrompt.length / 3.5);
                const estimatedOutput = Math.ceil(fullResponse.length / 3.5);
                TokenBillingManager.logTransaction(model, estimatedInput, estimatedOutput, 'chat_stream');
            } catch (billingErr) {
                console.warn("Failed to record billing entry:", billingErr);
            }

            return fullResponse;
        } else {
            const data = await response.json();
            let resultText = "";
            const unaryToolCalls: NativeToolCall[] = [];
            if (backend === 'ollama') {
                resultText = data.message?.content || data.message?.thinking || data.response || '';
                if (Array.isArray(data.message?.tool_calls)) {
                    for (const tc of data.message.tool_calls) {
                        if (tc?.function?.name) {
                            unaryToolCalls.push({
                                id: tc.id || `call_${Date.now()}_${unaryToolCalls.length}`,
                                name: tc.function.name,
                                arguments: typeof tc.function.arguments === 'string'
                                    ? JSON.parse(tc.function.arguments || '{}')
                                    : (tc.function.arguments || {})
                            });
                        }
                    }
                }
            } else if (backend === 'anthropic') {
                resultText = data.content?.[0]?.text || data.content?.[0]?.thinking || '';
                if (Array.isArray(data.content)) {
                    for (const block of data.content) {
                        if (block?.type === 'tool_use' && block.name) {
                            unaryToolCalls.push({
                                id: block.id || `call_${Date.now()}_${unaryToolCalls.length}`,
                                name: block.name,
                                arguments: block.input || {}
                            });
                        }
                    }
                }
            } else if (backend === 'google') {
                resultText = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
            } else {
                const choice = data.choices?.[0];
                resultText = choice?.message?.content || 
                             choice?.message?.reasoning_content || 
                             choice?.message?.reasoning || 
                             choice?.message?.thought || 
                             choice?.text || 
                             '';
                if (Array.isArray(choice?.message?.tool_calls)) {
                    for (const tc of choice.message.tool_calls) {
                        if (tc?.function?.name) {
                            let parsedArgs: Record<string, any> = {};
                            try { parsedArgs = JSON.parse(tc.function.arguments || '{}'); } catch {}
                            unaryToolCalls.push({
                                id: tc.id || `call_${Date.now()}_${unaryToolCalls.length}`,
                                name: tc.function.name,
                                arguments: parsedArgs
                            });
                        }
                    }
                }
            }
            if (unaryToolCalls.length > 0 && typeof options?.onToolCalls === 'function') {
                options.onToolCalls(unaryToolCalls);
            }

            // Record transaction to billing database
            try {
                const { TokenBillingManager } = require('./utils/tokenBillingManager');
                const rawPrompt = messages.map((m: ChatMessage) => typeof m.content === 'string' ? m.content : '').join('\n');
                const estimatedInput = Math.ceil(rawPrompt.length / 3.5);
                const estimatedOutput = Math.ceil(resultText.length / 3.5);
                TokenBillingManager.logTransaction(model, estimatedInput, estimatedOutput, 'chat_unary');
            } catch (billingErr) {}

            return resultText;
        }
    } catch (error: any) {
        if (error.name === 'AbortError' || error.message === 'AbortError') {
            if (timedOut) {
              const msg = firstTokenReceived 
                ? `Generation stalled (Inter-token timeout: ${interTokenTimeoutValue}ms)` 
                : `Request timed out waiting for first token (TTFT: ${ttftTimeoutValue}ms)`;
              throw new Error(msg);
            }
            throw error;
        }
        Logger.error(`[LoLLMs API] SendChat Failed: ${error?.message || error}`, error);
        console.error(`[LoLLMs API] SendChat Failed:`, error?.name, error?.message, error?.stack);
        throw error;
    } finally {
      if (activeTimer) clearTimeout(activeTimer);
    }
  }
}
