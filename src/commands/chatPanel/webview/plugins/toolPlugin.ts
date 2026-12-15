
import { TagPlugin, PluginContext } from '../pluginSystem';
import DOMPurify from 'dompurify';

export const toolPlugin: TagPlugin = {
    id: 'lollms_tool',
    // Matches:
    //  1) <lollms_tool ...>JSON</lollms_tool>   (canonical block, line-start anchored)
    //  2) <lollms_tool ... />                    (canonical attribute, line-start anchored)
    //  3) <tool ...>JSON</tool>                  (bare shorthand, ANY position — models emit inline)
    //  4) <tool ... />                           (bare self-closing, ANY position)
    tagPattern: /^[ \t]*<lollms_tool\b([^>]*?)>([\s\S]*?)<\/lollms_tool>|^[ \t]*<lollms_tool\s+([^>]*?)\s*(?:\/>)|<tool\b([^>]*?)>([\s\S]*?)<\/tool>|<tool\b([^>]*?)\/>/gim,

    render: (match, context) => {
        let toolName = "unknown_tool";
        let params: any = {};

        // 1. Parse Attribute-based tool call (<lollms_tool name="..." params="..." /> or <tool name="..." />)
        const attrStr = (match[1] || match[3] || match[4] || match[6] || "").trim();
        if (attrStr) {
            const attrs: Record<string, string> = {};
            const attrRegex = /(\w+)\s*=\s*(["'])([\s\S]*?)\2/gi;
            let m;
            while ((m = attrRegex.exec(attrStr)) !== null) {
                attrs[m[1].toLowerCase()] = m[3];
            }
            if (attrs.name) {
                toolName = attrs.name;
            }
            if (attrs.params || attrs.arguments) {
                try {
                    const cleanParams = (attrs.params || attrs.arguments)
                        .replace(/&quot;/g, '"')
                        .replace(/&apos;/g, "'")
                        .replace(/&#39;/g, "'")
                        .replace(/&amp;/g, '&');
                    params = JSON.parse(cleanParams);
                } catch (e) {
                    params = { raw_params: attrs.params || attrs.arguments };
                }
            }
        }

        // 2. Parse the Inner JSON body. Must run EVEN when the tool name came from
        // attributes, because native function-call blocks carry the name in the
        // tag attributes but the arguments in the JSON body — skipping this left
        // params = {} and produced empty REQUEST ACTION cards.
        {
            const rawJson = (match[2] || match[5] || "").trim();
            if (rawJson) {
                let parsedCall: any = {};
                try {
                    parsedCall = JSON.parse(rawJson);
                } catch (e) {
                    try {
                        const repaired = rawJson
                            .replace(/\\`/g, '`')
                            .replace(/[\r\n\t]/g, ' ')
                            .replace(/,\s*([\]}])/g, '$1');
                        parsedCall = JSON.parse(repaired);
                    } catch (err) {
                        const nameMatch = rawJson.match(/"name"\s*:\s*"([^"]+)"/);
                        const argsMatch = rawJson.match(/"(?:arguments|params)"\s*:\s*(\{[\s\S]*\})/);
                        if (nameMatch) {
                            parsedCall.name = nameMatch[1];
                            if (argsMatch) {
                                try { parsedCall.arguments = JSON.parse(argsMatch[1]); } catch {}
                            }
                        }
                    }
                }
                // Only adopt the body's name when attributes did not already
                // supply a known one — otherwise we'd clobber a valid name.
                if (parsedCall.name && (!toolName || toolName === "unknown_tool")) {
                    toolName = parsedCall.name;
                }
                // Body may be {arguments:{...}} (native) OR a flat {key:val}
                // object (some models emit params inline). Handle both.
                const bodyParams = parsedCall.arguments || parsedCall.params
                    || parsedCall.input || parsedCall.args;
                if (bodyParams && typeof bodyParams === "object") {
                    params = bodyParams;
                } else if (!toolName || toolName === "unknown_tool") {
                    // Flat object: treat every non-name/arguments key as a param.
                    const flat: Record<string, any> = {};
                    for (const k of Object.keys(parsedCall)) {
                        if (k !== "name" && k !== "arguments" && k !== "params" && k !== "input" && k !== "args") {
                            flat[k] = parsedCall[k];
                        }
                    }
                    if (Object.keys(flat).length > 0) params = flat;
                }
            }
        }

        const blockId = `tool-req-${context.messageId}-${Math.random().toString(36).substring(7)}`;
        // Safe attribute escaping for data-params: JSON.stringify then escape
        // & < > " ' so the value can never break the attribute or inject HTML.
        const escapeAttr = (obj: any): string =>
            JSON.stringify(obj)
                .replace(/&/g, "&amp;")
                .replace(/</g, "&lt;")
                .replace(/>/g, "&gt;")
                .replace(/"/g, "&quot;")
                .replace(/'/g, "&#39;");

        let icon = "wrench";
        let color = "var(--vscode-charts-orange)";
        let groupLabel = "REQUEST ACTION";

        if (toolName.includes('command') || toolName.includes('script')) {
            icon = "terminal"; color = "var(--vscode-charts-red)"; groupLabel = "EXECUTE SHELL";
        } else if (toolName.includes('search') || toolName.includes('scrape')) {
            icon = "globe"; color = "var(--vscode-charts-blue)"; groupLabel = "WEB RESEARCH";
        } else if (toolName.includes('file')) {
            icon = "file-code"; color = "var(--vscode-charts-green)"; groupLabel = "FILE SYSTEM";
        } else if (toolName === 'note' || toolName.includes('note')) {
            icon = "note"; color = "var(--vscode-charts-blue)"; groupLabel = "PROJECT NOTE";
        } else if (toolName.includes('subagent') || toolName.includes('spawn')) {
            icon = "person-add"; color = "var(--vscode-charts-purple)"; groupLabel = "SPAWN SUB-AGENT";
        } else if (toolName.includes('tree') || toolName.includes('show_file') || toolName.includes('read')) {
            icon = "eye"; color = "var(--vscode-charts-blue)"; groupLabel = "SCOUT";
        }

        const paramsHtml = Object.entries(params || {}).map(([k, v]) => {
            let inputElement = "";

            if (k === 'options' && Array.isArray(v)) {
                const optionsHtml = v.map((opt: string, idx: number) => `
                    <label class="radio-option" style="margin-bottom: 6px; display: flex; align-items: center; gap: 8px; cursor: pointer; padding: 6px 10px; background: rgba(0,0,0,0.15); border: 1px solid var(--vscode-widget-border); border-radius: 4px;">
                        <input type="radio" name="tool-option-group" value="${opt}" ${idx === 0 ? 'checked' : ''} class="tool-param-radio" style="margin: 0; cursor: pointer;">
                        <span style="font-size: 11px;">${opt}</span>
                    </label>
                `).join('');
                inputElement = `<div class="radio-group" style="display: flex; flex-direction: column; gap: 6px;">${optionsHtml}</div>`;
            } else {
                const isLongText = typeof v === 'string' && (v.length > 60 || ['target', 'query', 'command', 'instructions', 'code', 'script', 'prompt', 'system_prompt', 'content', 'description', 'body', 'message', 'text'].includes(k));
                const displayVal = typeof v === 'string' ? v : JSON.stringify(v);
                const escVal = displayVal
                    .replace(/&/g, "&amp;")
                    .replace(/</g, "&lt;")
                    .replace(/>/g, "&gt;")
                    .replace(/"/g, "&quot;");
                inputElement = isLongText
                    ? `<textarea class="tool-param-input" data-key="${k}" rows="5"
                           style="width: 100%; background:rgba(0,0,0,0.1); border: 1px solid var(--vscode-widget-border); padding:6px 10px; border-radius:4px; font-family:var(--vscode-editor-font-family); font-size:12px; color: var(--vscode-foreground); outline: none; resize: vertical;">${escVal}</textarea>`
                    : `<input type="text" class="tool-param-input" data-key="${k}" value="${escVal}"
                           style="width: 100%; background:rgba(0,0,0,0.1); border: 1px solid var(--vscode-widget-border); padding:6px 10px; border-radius:4px; font-family:var(--vscode-editor-font-family); font-size:12px; color: var(--vscode-foreground); outline: none;">`;
            }

            return `
            <div style="margin-bottom:8px;">
                <span style="font-size:9px; font-weight:900; opacity:0.6; text-transform:uppercase; display: block; margin-bottom: 4px;">${k}</span>
                ${inputElement}
            </div>
            `;
        }).join('');

        // Always-visible one-line summary so a card is never a hollow shell when
        // the editable param body is collapsed or params failed to parse.
        const summaryKeys = ['note', 'content', 'message', 'task', 'subtask', 'prompt', 'instructions', 'text', 'query', 'command', 'target', 'description', 'body'];
        let summaryText = '';
        for (const sk of summaryKeys) {
            const sv = (params || {})[sk];
            if (typeof sv === 'string' && sv.trim()) { summaryText = sv.trim().split('\n')[0]; break; }
        }
        if (!summaryText) {
            const firstStr = Object.values(params || {}).find(v => typeof v === 'string' && v.trim());
            if (typeof firstStr === 'string') summaryText = firstStr.trim().split('\n')[0];
        }
        const summaryHtml = summaryText
            ? `<div class="tool-summary-line" style="font-size:11.5px; opacity:0.85; margin-top:2px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:100%;">${summaryText.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;")}</div>`
            : '';

        const noParamsHint = paramsHtml
            ? paramsHtml
            : `<div style="font-size:11px; opacity:0.6; font-style:italic; padding:4px 0;">No parameters could be parsed from this tool call. You can run it as-is.</div>`;

        return `
        <div class="generation-block lollms-tool-block lollms-tool-card" id="${blockId}" data-tool-name="${toolName}" data-params="${escapeAttr(params)}" style="border: 1px solid ${color}; border-left: 5px solid ${color};">
            <div class="generation-header" style="background: ${color}1a;">
                <span class="summary-lang-label" style="color: ${color}; font-weight: 800; display:flex; flex-direction:column; min-width:0; overflow:hidden;">
                    <span><i class="codicon codicon-${icon}"></i> ${groupLabel}: ${toolName.toUpperCase()}</span>
                    ${summaryHtml}
                </span>
                <div class="code-actions" style="display:flex; gap:6px;">
                    <button class="code-action-btn secondary-btn run-local-tool-btn"
                            id="btn-local-${blockId}"
                            data-tool="${toolName}"
                            data-params="${escapeAttr(params)}"
                            data-block-id="${blockId}"
                            title="Execute locally and display results inside the chat history without requesting an AI response">
                        <i class="codicon codicon-terminal"></i> Run
                    </button>
                    <button class="code-action-btn apply-btn run-reprompt-tool-btn"
                            id="btn-reprompt-${blockId}"
                            style="background-color: ${color} !important; color: white !important;"
                            data-tool="${toolName}"
                            data-params="${escapeAttr(params)}"
                            data-block-id="${blockId}"
                            title="Execute and automatically ask Lollms to analyze the output">
                        <i class="codicon codicon-play"></i> Run &amp; Reprompt
                    </button>
                </div>
            </div>
            <div class="generation-body" style="padding:12px; background: var(--vscode-editor-background);">
                <div class="tool-params-preview" style="display:flex; flex-direction:column; gap:8px;">
                    ${noParamsHint}
                </div>
            </div>
        </div>`;
    },

    initialize: (container, context) => {
        const blocks = container.querySelectorAll('.generation-block.lollms-tool-block, .generation-block');
        if (blocks.length === 0) return;

        blocks.forEach((block: any) => {
            const runTool = (button: HTMLButtonElement, autoReprompt: boolean) => {
            const toolName = button.dataset.tool;

            let finalParams: any = {};
            try {
                finalParams = JSON.parse(button.dataset.params || '{}');
            } catch(e) {}

            const inputs = block.querySelectorAll('.tool-param-input');
            inputs.forEach((input: any) => {
                const key = input.dataset.key;
                if (key) {
                    finalParams[key] = input.value;
                }
            });

            const checkedRadio = block.querySelector('.tool-param-radio:checked') as HTMLInputElement;
            if (checkedRadio) {
                finalParams['options'] = checkedRadio.value;
            }

            block.querySelectorAll('.run-local-tool-btn, .run-tool-btn, .run-reprompt-tool-btn, .run-local-this-btn').forEach((btn: any) => {
                btn.disabled = true;
                btn.style.opacity = '0.5';
            });

            if (toolName === 'request_user_input') {
                button.innerHTML = '<div class="spinner"></div> Submitting...';
                const choiceVal = checkedRadio ? checkedRadio.value : "";

                context.vscode.postMessage({
                    command: 'sendMessage',
                    message: {
                        role: 'user',
                        content: `FORM_SUBMISSION:${JSON.stringify({ decision: choiceVal })}`,
                        isSilentSignal: true
                    }
                });

                setTimeout(() => {
                    const wrapper = block.closest('.message-wrapper');
                    if (wrapper) wrapper.remove();
                }, 200);
            } else {
                button.innerHTML = '<div class="spinner"></div> Running...';
                context.vscode.postMessage({
                    command: 'runTool',
                    tool: toolName,
                    params: finalParams,
                    buttonId: button.dataset.blockId,
                    reprompt: autoReprompt
                });
            }
        };

        block.querySelectorAll('.run-local-tool-btn, .run-tool-btn, .run-reprompt-tool-btn').forEach((btn: any) => {
            const isReprompt = btn.classList.contains('run-reprompt-tool-btn') || btn.classList.contains('run-tool-btn');
            btn.onclick = (e: MouseEvent) => {
                e.preventDefault();
                e.stopPropagation();
                runTool(btn, isReprompt);
            };
        });
        });
    }
};
