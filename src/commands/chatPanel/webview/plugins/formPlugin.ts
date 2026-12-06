import { TagPlugin, PluginContext } from '../pluginSystem';

function escapeHtml(val: string): string {
    return String(val || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function escapeAttr(val: string): string {
    return escapeHtml(val)
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

function parseTagAttrs(attrStr: string): Record<string, string> {
    const attrs: Record<string, string> = {};
    if (!attrStr) return attrs;
    const re = /([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(attrStr)) !== null) {
        attrs[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? '';
    }
    return attrs;
}

interface ChoiceOption {
    name: string;
    value: string;
    label: string;
    description?: string;
    checked?: boolean;
}

interface RenderedRadioGroup {
    kind: 'radio';
    name: string;
    questionLabel: string;
    required: boolean;
    options: ChoiceOption[];
}

interface RenderedCheckboxGroup {
    kind: 'checkbox_group';
    name: string;
    questionLabel: string;
    required: boolean;
    options: ChoiceOption[];
}

interface RenderedHtmlItem {
    kind: 'html';
    html: string;
}

type FormRenderItem = RenderedRadioGroup | RenderedCheckboxGroup | RenderedHtmlItem;

function extractChildLabelAndBody(body: string): { childLabel: string; remainingBody: string } {
    let childLabel = '';
    const remainingBody = (body || '').replace(/<label\b[^>]*>([\s\S]*?)<\/label>/i, (_m, inner) => {
        if (!childLabel) childLabel = inner.replace(/<[^>]+>/g, '').trim();
        return '';
    });
    return { childLabel, remainingBody };
}

function parseChildChoices(containerBody: string, groupName: string): ChoiceOption[] {
    const options: ChoiceOption[] = [];
    const optRe = /<(?:choice|option|alternative|item|radio_option)\b([^>]*?)(?:\/>|>([\s\S]*?)(?:<\/(?:choice|option|alternative|item|radio_option)>|(?=<(?:choice|option|alternative|item|radio_option|\/radio|\/select|\/checkbox_group|\/question)\b)|$))/gi;
    let om: RegExpExecArray | null;

    while ((om = optRe.exec(containerBody)) !== null) {
        const attrs = parseTagAttrs(om[1] || '');
        const bodyText = (om[2] || '').trim();
        const optName = attrs.name || attrs.group || groupName;
        const value = attrs.value || attrs.id || attrs.key || (attrs.title ? attrs.title.toLowerCase().replace(/\s+/g, '_') : bodyText.slice(0, 40));
        let label = attrs.label || attrs.title || attrs.text || '';
        let optDesc = attrs.description || attrs.desc || '';

        if (!label) {
            if (bodyText) {
                const lines = bodyText.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
                label = lines[0];
                if (lines.length > 1) {
                    optDesc = optDesc ? `${optDesc} - ${lines.slice(1).join(' ')}` : lines.slice(1).join(' ');
                }
            } else {
                label = value;
            }
        } else if (bodyText && bodyText !== label) {
            optDesc = optDesc ? `${optDesc} - ${bodyText}` : bodyText;
        }

        const isChecked = attrs.checked === 'true' || attrs.selected === 'true' ||
            /\b(?:checked|selected)\b(?!=)/i.test(om[1] || '');

        options.push({
            name: optName,
            value: value || `option_${options.length + 1}`,
            label: label || value || `Option ${options.length + 1}`,
            description: optDesc,
            checked: isChecked
        });
    }
    return options;
}

function renderQuestionHeader(label: string, required: boolean = false): string {
    if (!label) return '';
    return `<div class="form-question-label" style="font-size: 12px; font-weight: 700; color: var(--vscode-foreground); margin-bottom: 6px; line-height: 1.4;">${escapeHtml(label)}${required ? ' <span style="color: var(--vscode-charts-red);">*</span>' : ''}</div>`;
}

function renderRadioGroupBlock(group: RenderedRadioGroup): string {
    const options = group.options;
    if (options.length === 0) return '';

    if (!options.some(o => o.checked)) {
        options[0].checked = true;
    }

    const optionsHtml = options.map((opt) => {
        const isChecked = !!opt.checked;
        const checkedClass = isChecked ? 'selected' : '';
        const borderStyle = isChecked
            ? 'border: 1.5px solid var(--vscode-charts-blue); background: rgba(0, 122, 204, 0.12);'
            : 'border: 1px solid var(--vscode-widget-border); background: rgba(0, 0, 0, 0.15);';

        return `
        <label class="radio-option ${checkedClass}" data-group="${escapeAttr(opt.name)}" style="display: flex; align-items: flex-start; gap: 10px; padding: 8px 12px; margin-bottom: 6px; border-radius: 6px; ${borderStyle} cursor: pointer; transition: all 0.15s ease; user-select: none;">
            <input type="radio" name="${escapeAttr(opt.name)}" value="${escapeAttr(opt.value)}" ${isChecked ? 'checked' : ''} style="margin-top: 2px; cursor: pointer; accent-color: var(--vscode-charts-blue); flex-shrink: 0;">
            <div style="flex: 1; min-width: 0;">
                <div class="radio-label-title" style="font-weight: 600; font-size: 11.5px; color: var(--vscode-foreground);">${escapeHtml(opt.label)}</div>
                ${opt.description ? `<div class="radio-label-desc" style="font-size: 10px; opacity: 0.75; margin-top: 2px; line-height: 1.35;">${escapeHtml(opt.description)}</div>` : ''}
            </div>
        </label>`;
    }).join('');

    return `
    <div class="form-question-block" data-question-name="${escapeAttr(group.name)}" data-question-label="${escapeAttr(group.questionLabel || group.name)}" style="margin-bottom: 12px;">
        ${renderQuestionHeader(group.questionLabel, group.required)}
        <div class="radio-group" style="display: flex; flex-direction: column; gap: 2px;">${optionsHtml}</div>
    </div>`;
}

function renderCheckboxGroupBlock(group: RenderedCheckboxGroup): string {
    const options = group.options;
    if (options.length === 0) return '';

    const optionsHtml = options.map((opt) => `
        <label class="checkbox-option" data-group="${escapeAttr(group.name)}" style="display: flex; align-items: flex-start; gap: 10px; padding: 7px 12px; margin-bottom: 6px; border-radius: 6px; border: 1px solid var(--vscode-widget-border); background: rgba(0, 0, 0, 0.15); cursor: pointer; user-select: none;">
            <input type="checkbox" name="${escapeAttr(group.name)}" value="${escapeAttr(opt.value)}" ${opt.checked ? 'checked' : ''} style="margin-top: 2px; cursor: pointer; accent-color: var(--vscode-charts-blue); flex-shrink: 0;">
            <div style="flex: 1; min-width: 0;">
                <div class="checkbox-label-title" style="font-weight: 600; font-size: 11.5px; color: var(--vscode-foreground);">${escapeHtml(opt.label)}</div>
                ${opt.description ? `<div class="checkbox-label-desc" style="font-size: 10px; opacity: 0.75; margin-top: 2px; line-height: 1.35;">${escapeHtml(opt.description)}</div>` : ''}
            </div>
        </label>`).join('');

    return `
    <div class="form-question-block" data-question-name="${escapeAttr(group.name)}" data-question-label="${escapeAttr(group.questionLabel || group.name)}" style="margin-bottom: 12px;">
        ${renderQuestionHeader(group.questionLabel, group.required)}
        <div class="checkbox-group" style="display: flex; flex-direction: column; gap: 2px;">${optionsHtml}</div>
    </div>`;
}

function renderTextFieldBlock(
    kind: 'input' | 'textarea',
    name: string,
    label: string,
    type: string,
    value: string,
    placeholder: string,
    rows: string,
    required: boolean
): string {
    const controlHtml = kind === 'textarea'
        ? `<textarea name="${escapeAttr(name)}" rows="${escapeAttr(rows || '3')}" placeholder="${escapeAttr(placeholder)}" style="width: 100%; box-sizing: border-box; padding: 6px 8px; border: 1px solid var(--vscode-input-border); background: var(--vscode-input-background); color: var(--vscode-input-foreground); border-radius: 4px; font-size: 11.5px; resize: vertical;">${escapeHtml(value)}</textarea>`
        : `<input type="${escapeAttr(type)}" name="${escapeAttr(name)}" value="${escapeAttr(value)}" placeholder="${escapeAttr(placeholder)}" style="width: 100%; box-sizing: border-box; padding: 6px 8px; border: 1px solid var(--vscode-input-border); background: var(--vscode-input-background); color: var(--vscode-input-foreground); border-radius: 4px; font-size: 11.5px;" />`;

    return `
    <div class="form-field form-question-block" data-question-name="${escapeAttr(name)}" data-question-label="${escapeAttr(label || name)}" style="margin-bottom: 12px;">
        ${renderQuestionHeader(label, required)}
        ${controlHtml}
    </div>`;
}

export function parseAndRenderFormContent(fullXml: string, innerXml: string, messageId?: string): string {
    const rootAttrs = parseTagAttrs((fullXml.match(/^<(?:lollms_form|form)\b([^>]*)>/i) || [])[1] || '');
    const title = rootAttrs.title || "Input / Decision Required";
    const formId = rootAttrs.id || `form_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

    const items: FormRenderItem[] = [];
    let autoFieldCounter = 0;
    let pendingLabel = '';
    let hasSeenDescription = false;

    const flushPendingLabelAsDescription = () => {
        if (!pendingLabel) return;
        items.push({
            kind: 'html',
            html: `<div class="form-description" style="font-size: 11.5px; opacity: 0.9; margin-bottom: 10px; line-height: 1.45;">${escapeHtml(pendingLabel)}</div>`
        });
        pendingLabel = '';
    };

    const appendRadioOptionToStream = (groupName: string, opt: ChoiceOption, explicitLabel: string, required: boolean) => {
        const last = items[items.length - 1];
        if (last && last.kind === 'radio' && last.name === groupName) {
            if (!last.questionLabel && (explicitLabel || pendingLabel)) {
                last.questionLabel = explicitLabel || pendingLabel;
                pendingLabel = '';
            }
            last.options.push(opt);
            return;
        }
        const questionLabel = explicitLabel || pendingLabel;
        pendingLabel = '';
        items.push({
            kind: 'radio',
            name: groupName,
            questionLabel,
            required,
            options: [opt]
        });
    };

    // Single-pass top-level element scanner preserves exact document order and associates labels with questions
    const topTagRegex = /<(description|p|label|radio|question|select|checkbox_group|checkbox|field|input|textarea|choice|option|alternative|item|submit)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/gi;
    let tMatch: RegExpExecArray | null;

    while ((tMatch = topTagRegex.exec(innerXml)) !== null) {
        const tag = tMatch[1].toLowerCase();
        const attrs = parseTagAttrs(tMatch[2] || '');
        const rawBody = (tMatch[3] || '').trim();
        const isRequired = attrs.required === 'true';

        if (tag === 'submit') {
            continue;
        }

        if (tag === 'description') {
            flushPendingLabelAsDescription();
            if (rawBody) {
                hasSeenDescription = true;
                items.push({
                    kind: 'html',
                    html: `<div class="form-description" style="font-size: 11.5px; opacity: 0.9; margin-bottom: 12px; line-height: 1.45;">${escapeHtml(rawBody)}</div>`
                });
            }
            continue;
        }

        if (tag === 'p' || tag === 'label') {
            const text = rawBody.replace(/<[^>]+>/g, '').trim();
            if (text) {
                flushPendingLabelAsDescription();
                pendingLabel = text;
            }
            continue;
        }

        if (tag === 'radio' || tag === 'select' || tag === 'checkbox_group' || tag === 'question') {
            const { childLabel, remainingBody } = extractChildLabelAndBody(rawBody);
            const childOptions = parseChildChoices(remainingBody, attrs.name || attrs.id || '');

            const looksLikeChoiceContainer = tag === 'radio' || tag === 'select' || tag === 'checkbox_group' || childOptions.length > 0;
            if (looksLikeChoiceContainer) {
                const isMulti = tag === 'checkbox_group' || attrs.multiple === 'true' || (attrs.type || '').toLowerCase() === 'checkbox';
                const groupName = attrs.name || attrs.id || `question_${++autoFieldCounter}`;
                const questionLabel = attrs.label || attrs.question || attrs.title || childLabel || pendingLabel || '';
                pendingLabel = '';

                const normalizedOpts = childOptions.map(o => ({ ...o, name: groupName }));
                if (normalizedOpts.length > 0) {
                    items.push({
                        kind: isMulti ? 'checkbox_group' : 'radio',
                        name: groupName,
                        questionLabel,
                        required: isRequired,
                        options: normalizedOpts
                    });
                } else if (questionLabel) {
                    items.push({
                        kind: 'html',
                        html: renderTextFieldBlock('text', groupName, questionLabel, 'text', attrs.value || '', attrs.placeholder || '', '2', isRequired)
                    });
                }
                continue;
            }

            // <question> without child options: check if orphan options immediately follow it, otherwise render as text input
            const rest = innerXml.slice(tMatch.index + tMatch[0].length);
            const nextTagM = rest.match(/^\s*<([a-zA-Z_]+)/);
            const nextTagName = nextTagM ? nextTagM[1].toLowerCase() : '';
            const textContent = remainingBody.replace(/<[^>]+>/g, '').trim();
            const qLabel = attrs.label || attrs.question || attrs.title || childLabel || textContent || '';
            const qType = (attrs.type || 'text').toLowerCase();

            if (['choice', 'option', 'alternative', 'item'].includes(nextTagName) || (nextTagName === 'input' && /type=["']?radio/i.test(rest.slice(0, 120)))) {
                flushPendingLabelAsDescription();
                pendingLabel = qLabel;
            } else if (qLabel) {
                const qName = attrs.name || attrs.id || `question_${++autoFieldCounter}`;
                pendingLabel = '';
                items.push({
                    kind: 'html',
                    html: renderTextFieldBlock(qType === 'textarea' ? 'textarea' : 'input', qName, qLabel, qType === 'textarea' ? 'text' : qType, attrs.value || '', attrs.placeholder || '', attrs.rows || '2', isRequired)
                });
            }
            continue;
        }

        if (tag === 'checkbox') {
            const { childLabel, remainingBody } = extractChildLabelAndBody(rawBody);
            const childOptions = parseChildChoices(remainingBody, attrs.name || attrs.id || '');
            const groupName = attrs.name || attrs.id || `checkbox_${++autoFieldCounter}`;
            const label = attrs.label || attrs.question || attrs.title || childLabel || pendingLabel || remainingBody || groupName;
            pendingLabel = '';

            if (childOptions.length > 0) {
                items.push({
                    kind: 'checkbox_group',
                    name: groupName,
                    questionLabel: label,
                    required: isRequired,
                    options: childOptions.map(o => ({ ...o, name: groupName }))
                });
            } else {
                const isChecked = attrs.checked === 'true' || attrs.selected === 'true';
                items.push({
                    kind: 'html',
                    html: `
                    <div class="form-question-block" data-question-name="${escapeAttr(groupName)}" data-question-label="${escapeAttr(label)}" style="margin-bottom: 10px;">
                        <label class="checkbox-option" style="display: flex; align-items: center; gap: 8px; padding: 7px 12px; border-radius: 6px; border: 1px solid var(--vscode-widget-border); background: rgba(0, 0, 0, 0.15); font-size: 11.5px; cursor: pointer;">
                            <input type="checkbox" name="${escapeAttr(groupName)}" value="${escapeAttr(attrs.value || 'yes')}" ${isChecked ? 'checked' : ''} style="cursor: pointer; accent-color: var(--vscode-charts-blue);">
                            <span style="font-weight: 600;">${escapeHtml(label)}</span>
                        </label>
                    </div>`
                });
            }
            continue;
        }

        if (tag === 'field' || tag === 'input') {
            const { childLabel, remainingBody } = extractChildLabelAndBody(rawBody);
            const childOptions = parseChildChoices(remainingBody, attrs.name || attrs.id || '');
            const type = (attrs.type || 'text').toLowerCase();
            const name = attrs.name || attrs.id || (type === 'radio' ? 'decision' : `field_${++autoFieldCounter}`);
            const label = attrs.label || attrs.question || attrs.title || childLabel || pendingLabel || '';
            const isChecked = attrs.checked === 'true' || attrs.selected === 'true';

            if (childOptions.length > 0 || type === 'select') {
                pendingLabel = '';
                const isMulti = attrs.multiple === 'true';
                items.push({
                    kind: isMulti ? 'checkbox_group' : 'radio',
                    name,
                    questionLabel: label,
                    required: isRequired,
                    options: childOptions.map(o => ({ ...o, name }))
                });
                continue;
            }

            if (type === 'radio') {
                const optVal = attrs.value || attrs.id || label || `option_${++autoFieldCounter}`;
                const optLbl = attrs.label || attrs.title || remainingBody || optVal;
                appendRadioOptionToStream(name, {
                    name,
                    value: optVal,
                    label: optLbl,
                    description: attrs.description || attrs.desc,
                    checked: isChecked
                }, '', isRequired);
                continue;
            }

            if (type === 'checkbox') {
                const cbLabel = label || remainingBody || name;
                pendingLabel = '';
                items.push({
                    kind: 'html',
                    html: `
                    <div class="form-question-block" data-question-name="${escapeAttr(name)}" data-question-label="${escapeAttr(cbLabel)}" style="margin-bottom: 10px;">
                        <label class="checkbox-option" style="display: flex; align-items: center; gap: 8px; padding: 7px 12px; border-radius: 6px; border: 1px solid var(--vscode-widget-border); background: rgba(0, 0, 0, 0.15); font-size: 11.5px; cursor: pointer;">
                            <input type="checkbox" name="${escapeAttr(name)}" value="${escapeAttr(attrs.value || 'yes')}" ${isChecked ? 'checked' : ''} style="cursor: pointer; accent-color: var(--vscode-charts-blue);">
                            <span style="font-weight: 600;">${escapeHtml(cbLabel)}</span>
                        </label>
                    </div>`
                });
                continue;
            }

            const finalLabel = label || attrs.name || `Field ${autoFieldCounter}`;
            pendingLabel = '';
            items.push({
                kind: 'html',
                html: renderTextFieldBlock(
                    type === 'textarea' ? 'textarea' : 'input',
                    name,
                    finalLabel,
                    type === 'textarea' ? 'text' : type,
                    attrs.value || remainingBody || '',
                    attrs.placeholder || '',
                    attrs.rows || '3',
                    isRequired
                )
            });
            continue;
        }

        if (tag === 'textarea') {
            const name = attrs.name || attrs.id || `details_${++autoFieldCounter}`;
            const label = attrs.label || attrs.question || attrs.title || pendingLabel || attrs.name || 'Details';
            pendingLabel = '';
            items.push({
                kind: 'html',
                html: renderTextFieldBlock('textarea', name, label, 'text', attrs.value || rawBody || '', attrs.placeholder || '', attrs.rows || '3', isRequired)
            });
            continue;
        }

        if (tag === 'choice' || tag === 'option' || tag === 'alternative' || tag === 'item') {
            const groupName = attrs.name || attrs.group || 'decision';
            const value = attrs.value || attrs.id || attrs.key || (attrs.title ? attrs.title.toLowerCase().replace(/\s+/g, '_') : rawBody.slice(0, 40));
            let optLabel = attrs.label || attrs.title || attrs.text || '';
            let optDesc = attrs.description || attrs.desc || '';

            if (!optLabel) {
                if (rawBody) {
                    const lines = rawBody.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
                    optLabel = lines[0];
                    if (lines.length > 1) {
                        optDesc = optDesc ? `${optDesc} - ${lines.slice(1).join(' ')}` : lines.slice(1).join(' ');
                    }
                } else {
                    optLabel = value;
                }
            } else if (rawBody && rawBody !== optLabel) {
                optDesc = optDesc ? `${optDesc} - ${rawBody}` : rawBody;
            }

            const isChecked = attrs.checked === 'true' || attrs.selected === 'true';
            appendRadioOptionToStream(groupName, {
                name: groupName,
                value: value || `option_${++autoFieldCounter}`,
                label: optLabel || value,
                description: optDesc,
                checked: isChecked
            }, '', isRequired);
            continue;
        }
    }

    flushPendingLabelAsDescription();

    // Fallback heuristic for plain-text / markdown multi-question lists when no XML question/input tags exist
    const hasInteractiveItems = items.some(it => it.kind === 'radio' || it.kind === 'checkbox_group' || (it.kind === 'html' && /<(?:input|textarea|select)\b/i.test(it.html)));
    if (!hasInteractiveItems) {
        const rawText = innerXml.replace(/<\/?(?:description|p)\b[^>]*>/gi, '\n').replace(/<[^>]+>/g, '\n');
        const lines = rawText.split(/\r?\n/);
        let curQuestion = '';
        let curOptions: ChoiceOption[] = [];
        let fallbackQIdx = 0;

        const commitFallbackGroup = () => {
            if (curOptions.length >= 2) {
                const qName = `question_${++fallbackQIdx}`;
                items.push({
                    kind: 'radio',
                    name: qName,
                    questionLabel: curQuestion,
                    required: false,
                    options: curOptions.map((o, idx) => ({ ...o, name: qName, checked: idx === 0 }))
                });
            }
            curQuestion = '';
            curOptions = [];
        };

        for (const line of lines) {
            const listM = line.match(/^\s*(?:[-*•]|\d+[.)])\s+(?:\*\*)?(.+)$/);
            if (listM) {
                const rawItem = listM[1].replace(/\*\*/g, '').trim();
                const looksLikeQuestionHeader = /[?]$/.test(rawItem) && curOptions.length === 0;
                if (looksLikeQuestionHeader) {
                    curQuestion = rawItem;
                    continue;
                }
                let lbl = rawItem;
                let desc = '';
                if (rawItem.includes(':')) {
                    const parts = rawItem.split(':');
                    lbl = parts[0].trim();
                    desc = parts.slice(1).join(':').trim();
                } else if (rawItem.includes(' - ')) {
                    const parts = rawItem.split(' - ');
                    lbl = parts[0].trim();
                    desc = parts.slice(1).join(' - ').trim();
                }
                if (lbl.length > 0) {
                    curOptions.push({ name: 'decision', value: `option_${curOptions.length + 1}`, label: lbl, description: desc });
                }
            } else {
                const trimmed = line.trim();
                if (trimmed) {
                    if (curOptions.length >= 2) {
                        commitFallbackGroup();
                    }
                    if (!curQuestion || /[?:]$/.test(trimmed)) {
                        curQuestion = trimmed.replace(/\*\*/g, '');
                    }
                }
            }
        }
        commitFallbackGroup();
    }

    // Open-ended fallback if still no interactive controls exist
    const finalHasInteractive = items.some(it => it.kind === 'radio' || it.kind === 'checkbox_group' || (it.kind === 'html' && /<(?:input|textarea|select)\b/i.test(it.html)));
    if (!finalHasInteractive) {
        const plainBody = (!hasSeenDescription && items.length === 0)
            ? innerXml.replace(/<[^>]+>/g, '').trim()
            : '';
        if (plainBody) {
            items.push({
                kind: 'html',
                html: renderTextFieldBlock('textarea', 'response', plainBody, 'text', '', 'Enter your answer here...', '2', false)
            });
        } else {
            items.push({
                kind: 'html',
                html: renderTextFieldBlock('textarea', 'response', 'Your Response', 'text', '', 'Enter your answer here...', '2', false)
            });
        }
    }

    const bodyHtml = items.map(item => {
        if (item.kind === 'radio') return renderRadioGroupBlock(item);
        if (item.kind === 'checkbox_group') return renderCheckboxGroupBlock(item);
        return item.html;
    }).join('');

    const submitMatch = fullXml.match(/<submit\s+label=["'](.*?)["']\s*\/?>/i);
    const submitLabel = submitMatch ? submitMatch[1] : "Validate Choice";
    const safeMsgId = messageId || "generic_msg";

    return `
    <div class="lollms-form-block" id="form-${escapeAttr(formId)}" data-form-id="${escapeAttr(formId)}" style="border: 1.5px solid var(--vscode-charts-purple, #9b59b6); border-radius: 8px; margin: 12px 0; overflow: hidden; background: var(--vscode-editor-inactiveSelectionBackground); box-shadow: 0 4px 12px rgba(0,0,0,0.15);">
        <div class="lollms-form-header" style="padding: 8px 14px; background: var(--vscode-sideBarSectionHeader-background); font-weight: 700; font-size: 12px; display: flex; align-items: center; gap: 8px; border-bottom: 1px solid var(--vscode-widget-border); color: var(--vscode-charts-purple, #9b59b6);">
            <span class="codicon codicon-question"></span> <span>${escapeHtml(title)}</span>
        </div>
        <div class="lollms-form-body" style="padding: 12px 14px;">
            ${bodyHtml}
        </div>
        <div class="lollms-form-footer" style="padding: 8px 14px; background: var(--vscode-sideBarSectionHeader-background); border-top: 1px solid var(--vscode-widget-border); display: flex; justify-content: flex-end;">
            <button class="code-action-btn apply-btn lollms-form-submit-btn" 
                    id="btn-submit-${escapeAttr(formId)}"
                    data-form-id="${escapeAttr(formId)}" 
                    data-message-id="${escapeAttr(safeMsgId)}"
                    style="height: 26px; padding: 0 14px; font-weight: bold; background: var(--vscode-charts-purple, #9b59b6) !important; color: white !important;">
                <span class="codicon codicon-check"></span> <span>${escapeHtml(submitLabel)}</span>
            </button>
        </div>
    </div>`;
}

function renderStreamingFormPlaceholder(openTag: string): string {
    const attrs = parseTagAttrs((openTag.match(/^<(?:lollms_form|form)\b([^>]*)>/i) || [])[1] || '');
    const title = attrs.title || "Preparing Interactive Form...";
    return `
    <div class="lollms-form-block" style="border: 1.5px solid var(--vscode-charts-purple, #9b59b6); border-radius: 8px; margin: 12px 0; overflow: hidden; background: var(--vscode-editor-inactiveSelectionBackground); box-shadow: 0 4px 12px rgba(0,0,0,0.15);">
        <div class="lollms-form-header" style="padding: 8px 14px; background: var(--vscode-sideBarSectionHeader-background); font-weight: 700; font-size: 12px; display: flex; align-items: center; gap: 8px; color: var(--vscode-charts-purple, #9b59b6);">
            <span class="codicon codicon-question"></span> <span>${escapeHtml(title)}</span>
            <span style="margin-left:auto; font-size:10px; display:inline-flex; align-items:center; gap:5px; opacity:0.85;"><span class="spinner" style="width:10px; height:10px; border-width:1.5px;"></span> Preparing form...</span>
        </div>
    </div>`;
}

export const formPlugin: TagPlugin = {
    id: 'lollms_form',
    extractBlocks: (text: string, context: PluginContext) => {
        const blocks: { match: any; start: number; end: number; html: string }[] = [];
        if (!text || typeof text !== 'string') return blocks;

        // Protect fenced code blocks (except explicit xml/form wrapper fences around <lollms_form>) and inline backticks
        const protectedRanges: { start: number; end: number }[] = [];
        const fenceRegex = /```([a-zA-Z0-9_\-]*)[ \t]*\r?\n([\s\S]*?)(?:```|$)|`[^`\r\n]+`/g;
        let fMatch: RegExpExecArray | null;
        while ((fMatch = fenceRegex.exec(text)) !== null) {
            if (fMatch[0].startsWith('```')) {
                const langHint = (fMatch[1] || '').toLowerCase();
                const innerTrim = (fMatch[2] || '').trim();
                const isFormWrapperFence = (!langHint || ['xml', 'form', 'lollms_form'].includes(langHint)) &&
                    /^<lollms_form\b/i.test(innerTrim);
                if (isFormWrapperFence) continue;
            }
            protectedRanges.push({ start: fMatch.index, end: fMatch.index + fMatch[0].length });
        }

        const isProtected = (idx: number) => protectedRanges.some(r => idx >= r.start && idx < r.end);

        // 1. Match <lollms_form> (closed, or streaming unclosed)
        const lollmsOpenRegex = /<lollms_form\b([^>]*)>/gi;
        let m: RegExpExecArray | null;
        while ((m = lollmsOpenRegex.exec(text)) !== null) {
            if (isProtected(m.index)) continue;
            const start = m.index;
            const contentStart = start + m[0].length;
            const closeIdx = text.toLowerCase().indexOf('</lollms_form>', contentStart);
            const isClosed = closeIdx !== -1;

            if (!isClosed && context.isFinal) {
                const inner = text.substring(contentStart);
                const fullXml = `${m[0]}${inner}</lollms_form>

`;
                const html = parseAndRenderFormContent(fullXml, inner, context.messageId);
                blocks.push({ match: m, start, end: text.length, html });
                break;
            }

            if (!isClosed) {
                blocks.push({
                    match: m,
                    start,
                    end: text.length,
                    html: renderStreamingFormPlaceholder(m[0])
                });
                break;
            }

            const end = closeIdx + '</lollms_form>'.length;
            const fullXml = text.substring(start, end);
            const inner = text.substring(contentStart, closeIdx);
            const html = parseAndRenderFormContent(fullXml, inner, context.messageId);
            blocks.push({ match: m, start, end, html });
            lollmsOpenRegex.lastIndex = end;
        }

        // 2. Match top-level line-start <form>...</form> outside protected ranges and already-matched <lollms_form> blocks
        const htmlFormRegex = /(?:^[ \t]*|(?<=>)[ \t]*)<form\b([^>]*)>([\s\S]*?)<\/form>/gim;
        let hm: RegExpExecArray | null;
        while ((hm = htmlFormRegex.exec(text)) !== null) {
            const start = hm.index;
            const end = start + hm[0].length;
            if (isProtected(start)) continue;
            if (blocks.some(b => start < b.end && end > b.start)) continue;
            const html = parseAndRenderFormContent(hm[0], hm[2] || '', context.messageId);
            blocks.push({ match: hm, start, end, html });
        }

        return blocks;
    },
    tagPattern: /<(?:lollms_form|form)\b[^>]*>([\s\S]*?)<\/(?:lollms_form|form)>/gi,
    render: (match, context) => {
        const fullXml = match[0];
        const inner = match[1];
        return parseAndRenderFormContent(fullXml, inner, context.messageId);
    },
    initialize: () => {
        // Event delegation is handled exclusively in events.ts to prevent duplicate submissions
    }
};