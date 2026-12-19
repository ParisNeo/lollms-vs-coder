import { vscode, state } from '../dom.js';
import { renderMessageContent, stripThinkingTags } from '../messageRenderer.js';

/**
 * Renders an internal harness observation turn (tool results fed back to the model)
 * as a compact, chrome-free card: no "You" label, no avatar, no action icons, and
 * the harness banner ("### BATCH EXECUTION RESULTS ...") is stripped so the user only
 * sees the actual tool output.
 */
function renderObservationCard(wrapper: HTMLElement, bodyDiv: HTMLElement, rawContentStr: string) {
    let text = rawContentStr || '';
    // Strip the harness banner lines emitted by the sparse loop.
    text = text.replace(/^\s*### BATCH EXECUTION RESULTS[^\n]*\n+/i, '');
    text = text.replace(/\n+Review all results above[\s\S]*$/i, '');
    text = text.trim();

    // Remove any previous observation content, then render one card.
    const existing = bodyDiv.querySelector('.observation-card');
    if (existing) existing.remove();

    const card = document.createElement('div');
    card.className = 'observation-card message-content';
    card.style.cssText = 'font-size: 12px; border: 1px solid var(--vscode-widget-border); border-radius: 6px; padding: 8px 10px; background: var(--vscode-editor-background);';

    if (!text) {
        card.innerHTML = `<span style="opacity:0.6; font-style:italic;">(empty tool result)</span>`;
        bodyDiv.appendChild(card);
        return;
    }

    // Split into per-action blocks ("#### Action N [tag: name] - icon").
    const parts = text.split(/\n*#### Action\s+\d+\s*\[([^\]]+)\][^\n]*\n/gi);
    const hasActions = parts.length > 1;

    if (!hasActions) {
        card.appendChild(buildObservationBody(text));
        bodyDiv.appendChild(card);
        return;
    }

    for (let i = 1; i < parts.length; i += 2) {
        const label = (parts[i] || 'Tool').trim();
        const body = (parts[i + 1] || '').replace(/\n\n---\n\n/g, '\n').trim();
        const details = document.createElement('details');
        details.className = 'observation-action';
        details.open = true;
        details.style.cssText = 'margin: 4px 0;';
        const summary = document.createElement('summary');
        summary.style.cssText = 'cursor: pointer; font-weight: 600; font-size: 11px; opacity: 0.8;';
        summary.textContent = label;
        details.appendChild(summary);
        const pre = buildObservationBody(body);
        details.appendChild(pre);
        card.appendChild(details);
    }
    bodyDiv.appendChild(card);
}

/** Builds a sanitized markdown body for one observation block. */
function buildObservationBody(text: string): HTMLElement {
    const div = document.createElement('div');
    div.className = 'markdown-body observation-body';
    div.style.cssText = 'font-size: 12px; line-height: 1.55; overflow-x: auto;';
    // Escape raw HTML so harness tags (icons/codicons/text) never leak as visual junk.
    const escaped = (text || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    div.innerHTML = `<pre style="margin:0; white-space:pre-wrap; word-break:break-word; font-family:var(--vscode-editor-font-family); font-size:11.5px;">${escaped}</pre>`;
    return div;
}

export function renderAssistantMessage(messageId: string, rawContent: any, isFinal: boolean) {
    const safeMessageId = String(messageId || '');
    if (!safeMessageId) return;

    const wrapper = document.querySelector(`.message-wrapper[data-message-id='${safeMessageId}']`) as HTMLElement;
    if (!wrapper) return;

    const bodyDiv = wrapper.querySelector('.message-body') as HTMLElement;
    if (!bodyDiv) return;

    const msgDiv = wrapper.querySelector('.message') as HTMLElement;
    const isObservationId = /^sparse_obs_/.test(safeMessageId) || msgDiv?.dataset.internalObservation === 'true';
    const isUser = !isObservationId && (safeMessageId.startsWith('user_') || 
                   msgDiv?.classList.contains('user-message') || 
                   wrapper.getAttribute('data-role') === 'user');
    if (isObservationId) {
        msgDiv?.classList.remove('user-message');
        wrapper.setAttribute('data-role', 'observation');
    }
    const rawContentStr = typeof rawContent === 'string' ? rawContent : (Array.isArray(rawContent) ? rawContent.filter(p => p && p.type === 'text').map(p => p.text).join('\n') : '');
    const isPastedOrCoder = safeMessageId.startsWith('assistant_') || 
                            wrapper.dataset.pastedAsAi === 'true' ||
                            (wrapper as any)._isPastedAsAi === true ||
                            wrapper.dataset.personalityName?.includes('Coder') ||
                            wrapper.dataset.personalityName?.includes('Default');

    const isContextShield = safeMessageId.startsWith('verification_notice_') || rawContentStr.startsWith('Librarian Verification Notice:') || wrapper.dataset.personalityName?.includes('Context Shield');

    // Pasted AI content and coder outputs are NEVER treated as Librarian
    const isLibrarian = false && !isUser && !isContextShield && !isPastedOrCoder && ( // Librarian removed: message class is inert
        safeMessageId.startsWith('governor_') || 
        safeMessageId.startsWith('librarian_') || 
        safeMessageId.startsWith('lib_') || 
        (wrapper.dataset.personalityName?.includes('Librarian') && !wrapper.dataset.personalityName?.includes('Coder'))
    );
    // Internal harness observation turns (sparse_obs_*) are NOT a chat participant:
    // no "You"/persona label, no avatar, no action junk — just a compact result card.
    const isInternalObservation = !!msgDiv && (msgDiv.dataset.internalObservation === 'true' || /^sparse_obs_/.test(safeMessageId));
    const isMultiTurnSummary = safeMessageId.startsWith('multi_turn_summary_');
    const isSystem = !isLibrarian && !isContextShield && !isMultiTurnSummary && (safeMessageId.startsWith('error_') || safeMessageId.startsWith('system_') || wrapper.querySelector('.message')?.classList.contains('system-message'));

    const isAgent = !isUser && !isSystem && !isLibrarian && !isContextShield && !isMultiTurnSummary && (
        state.capabilities?.agentMode === true ||
        document.body.classList.contains('agent-mode-active') ||
        document.body.getAttribute('data-agent-active') === 'true' ||
        wrapper.dataset.role === 'agent' ||
        wrapper.dataset.isAgent === 'true' ||
        safeMessageId.startsWith('agent_') ||
        safeMessageId.startsWith('assistant_agent_')
    );

    // Update avatar icon and color theme for Librarian, Context Shield, or Agent
    if (isMultiTurnSummary) {
        const avatarDiv = wrapper.querySelector('.message-avatar') as HTMLElement;
        if (avatarDiv) {
            avatarDiv.innerHTML = '<span class="codicon codicon-layers" style="color:var(--vscode-charts-blue)"></span>';
            avatarDiv.style.backgroundColor = 'rgba(0, 122, 204, 0.14)';
            avatarDiv.style.border = '1px solid var(--vscode-charts-blue)';
        }
        if (msgDiv) {
            msgDiv.classList.remove('system-message');
            msgDiv.style.borderLeftColor = 'var(--vscode-charts-blue)';
        }
    } else if (isContextShield) {
        const avatarDiv = wrapper.querySelector('.message-avatar') as HTMLElement;
        if (avatarDiv) {
            avatarDiv.innerHTML = '<span class="codicon codicon-shield" style="color:var(--vscode-charts-blue)"></span>';
            avatarDiv.style.backgroundColor = 'rgba(0, 122, 204, 0.1)';
            avatarDiv.style.border = '1px solid var(--vscode-charts-blue)';
        }
        if (msgDiv) {
            msgDiv.style.borderLeftColor = 'var(--vscode-charts-blue)';
        }
    } else if (isLibrarian) {
        wrapper.dataset.isLibrarian = 'true';
        const avatarDiv = wrapper.querySelector('.message-avatar') as HTMLElement;
        if (avatarDiv) {
            avatarDiv.innerHTML = '<span class="codicon codicon-library" style="color:var(--vscode-charts-orange)"></span>';
            avatarDiv.style.backgroundColor = 'rgba(214, 122, 13, 0.18)';
            avatarDiv.style.border = '1px solid var(--vscode-charts-orange)';
        }
        if (msgDiv) {
            msgDiv.classList.add('librarian-message');
            msgDiv.style.borderLeftColor = 'var(--vscode-charts-orange)';
        }
    } else if (isAgent) {
        wrapper.dataset.isAgent = 'true';
        const avatarDiv = wrapper.querySelector('.message-avatar') as HTMLElement;
        if (avatarDiv) {
            avatarDiv.innerHTML = '<span class="codicon codicon-robot" style="color:var(--vscode-charts-red)"></span>';
            avatarDiv.style.backgroundColor = 'rgba(231, 76, 60, 0.15)';
            avatarDiv.style.border = '1px solid var(--vscode-charts-red)';
        }
        if (msgDiv) {
            msgDiv.classList.add('agent-message');
            msgDiv.style.borderLeftColor = 'var(--vscode-charts-red)';
        }
    } else if (!isUser && !isSystem) {
        const avatarDiv = wrapper.querySelector('.message-avatar') as HTMLElement;
        if (avatarDiv) {
            const pId = wrapper.dataset.personalityId;
            const currentP = (window as any).state?.personalities?.find((p: any) => p && (p.id === pId || p.name === wrapper.dataset.personalityName));
            if (currentP && currentP.icon) {
                avatarDiv.innerHTML = `<img src="${currentP.icon}" style="width: 100%; height: 100%; border-radius: 4px; object-fit: contain;" alt="${currentP.name}" />`;
                avatarDiv.style.backgroundColor = 'transparent';
                avatarDiv.style.border = 'none';
            }
        }
    }

    // Check if we need to initialize the layout
    let layout = bodyDiv.querySelector('.assistant-layout');
    if (!layout) {
        bodyDiv.innerHTML = ''; // Clear prior shells

        // Build dynamic action buttons depending on the message role
        const collapseActionBtn = `<button class="msg-action-btn collapse-msg-action-btn" title="Collapse / Expand Message"><i class="codicon codicon-fold"></i></button>`;
        const editButton = `<button class="msg-action-btn edit-msg-btn" title="Edit Message"><i class="codicon codicon-edit"></i></button>`;
        const copyButton = `<button class="msg-action-btn copy-msg-btn" title="Copy Message"><i class="codicon codicon-copy"></i></button>`;
        const deleteButton = `<button class="msg-action-btn delete-msg-btn" title="Delete Message"><i class="codicon codicon-trash"></i></button>`;

        const middleButton = isUser 
            ? `<button class="msg-action-btn regenerate-msg-btn" title="Regenerate Response"><i class="codicon codicon-sync"></i></button>`
            : ((isSystem || isLibrarian || isAgent || isMultiTurnSummary) ? '' : `<button class="msg-action-btn run-monitor-btn" title="Run App & Monitor Logs"><i class="codicon codicon-play"></i></button>`);

        // Floating Message Actions HUD
        const actions = document.createElement('div');
        actions.className = 'message-actions';
        actions.innerHTML = (isSystem || isLibrarian || isMultiTurnSummary) ? `${collapseActionBtn}${copyButton}${deleteButton}` : `${collapseActionBtn}${editButton}${copyButton}${middleButton}${deleteButton}`;
        bodyDiv.appendChild(actions);

        // Header Metadata with Collapse Toggle
        const header = document.createElement('div');
        header.className = 'message-header';

        const collapseBtn = document.createElement('button');
        collapseBtn.className = 'msg-collapse-btn';
        collapseBtn.title = 'Collapse / Expand this message';
        collapseBtn.innerHTML = '<i class="codicon codicon-chevron-down"></i>';

        const roleSpan = document.createElement('span');
        roleSpan.className = 'role-name';
        if (isInternalObservation) {
            roleSpan.innerHTML = '<i class="codicon codicon-tools"></i> Tool Results';
            roleSpan.style.opacity = '0.65';
            roleSpan.style.fontWeight = 'normal';
        } else if (isMultiTurnSummary) {
            roleSpan.innerHTML = '<i class="codicon codicon-layers"></i> Multi-Turn Run Summary (User Only)';
            roleSpan.style.color = 'var(--vscode-charts-blue)';
            roleSpan.style.fontWeight = 'bold';
        } else if (isContextShield) {
            roleSpan.innerHTML = '<i class="codicon codicon-shield"></i> Context Shield (Target File Audit)';
            roleSpan.style.color = 'var(--vscode-charts-blue)';
            roleSpan.style.fontWeight = 'bold';
        } else if (isLibrarian) {
            roleSpan.innerHTML = '<i class="codicon codicon-library"></i> Lead Librarian';
            roleSpan.style.color = 'var(--vscode-charts-orange)';
            roleSpan.style.fontWeight = 'bold';
        } else if (isUser) {
            roleSpan.textContent = 'You';
        } else if (isSystem) {
            roleSpan.textContent = 'System Alert';
            roleSpan.style.color = 'var(--vscode-charts-red)';
            roleSpan.style.fontWeight = 'bold';
        } else if (isAgent) {
            const personaLabel = wrapper.dataset.personalityName || 'Lollms Agent';
            roleSpan.textContent = `${personaLabel} (Agent)`;
            roleSpan.style.color = 'var(--vscode-charts-red)';
            roleSpan.style.fontWeight = 'bold';
        } else {
            const personaLabel = wrapper.dataset.personalityName || 'Lollms Coder';
            roleSpan.textContent = `${personaLabel} (Assistant)`;
        }

        const previewPill = document.createElement('span');
        previewPill.className = 'collapsed-msg-preview';
        previewPill.style.display = 'none';

        header.appendChild(collapseBtn);
        header.appendChild(roleSpan);
        header.appendChild(previewPill);
        bodyDiv.appendChild(header);

        // Target Content Container
        layout = document.createElement('div');
        layout.className = 'assistant-layout message-content';
        layout.id = `content-${messageId}`;
        bodyDiv.appendChild(layout);

        const updateCollapseState = (forceCollapse?: boolean, scrollIntoView: boolean = false) => {
            const isCollapsed = forceCollapse !== undefined 
                ? (forceCollapse ? (wrapper.classList.add('collapsed-message'), true) : (wrapper.classList.remove('collapsed-message'), false))
                : wrapper.classList.toggle('collapsed-message');

            collapseBtn.innerHTML = `<i class="codicon ${isCollapsed ? 'codicon-chevron-right' : 'codicon-chevron-down'}"></i>`;

            if (isCollapsed) {
                previewPill.innerHTML = '';
                const fileBlocks = wrapper.querySelectorAll('.file-mutation-card, details.code-collapsible');
                const fileCount = fileBlocks.length;

                let pillHtml = '';
                if (fileCount > 0) {
                    const applyBtn = wrapper.querySelector('.apply-all-btn');
                    const isAllApplied = applyBtn?.classList.contains('undo-all-btn');
                    pillHtml += `<span class="collapsed-badge files" style="background:rgba(0,122,204,0.18); color:var(--vscode-charts-blue); border:1px solid rgba(0,122,204,0.35); padding:1px 6px; border-radius:10px; font-size:10px;"><i class="codicon codicon-file-code"></i> ${fileCount} file${fileCount > 1 ? 's' : ''} ${isAllApplied ? '(Applied)' : '(Pending)'}</span>`;
                }
                const planBlock = wrapper.querySelector('.librarian-plan-card, details.librarian-plan-card');
                if (planBlock) {
                    pillHtml += `<span class="collapsed-badge plan" style="background:rgba(214,122,13,0.18); color:var(--vscode-charts-orange); border:1px solid rgba(214,122,13,0.35); padding:1px 6px; border-radius:10px; font-size:10px;"><i class="codicon codicon-checklist"></i> Librarian Plan &amp; Findings</span>`;
                } else if (isMultiTurnSummary) {
                    pillHtml += `<span class="collapsed-badge" style="background:rgba(0,122,204,0.18); color:var(--vscode-charts-blue); border:1px solid rgba(0,122,204,0.35); padding:1px 6px; border-radius:10px; font-size:10px;"><i class="codicon codicon-layers"></i> Multi-Turn Run Summary</span>`;
                } else if (isLibrarian) {
                    pillHtml += `<span class="collapsed-badge lib" style="background:rgba(214,122,13,0.18); color:var(--vscode-charts-orange); border:1px solid rgba(214,122,13,0.35); padding:1px 6px; border-radius:10px; font-size:10px;"><i class="codicon codicon-library"></i> Librarian Directive (Findings &amp; Instructions)</span>`;
                }

                let textSnippet = "";
                try {
                    const parsed = wrapper.querySelector('.message') ? JSON.parse((wrapper.querySelector('.message') as HTMLElement).dataset.originalContent || '""') : "";
                    const rawStr = typeof parsed === 'string' ? parsed : (Array.isArray(parsed) ? parsed.map((p: any) => p.text || '').join(' ') : '');
                    textSnippet = rawStr.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().slice(0, 50);
                } catch {}

                if (isSystem && rawContentStr) {
                    const sysSnippet = rawContentStr.replace(/<[^>]+>/g, '').replace(/[*_`#]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 90);
                    if (sysSnippet) {
                        textSnippet = sysSnippet;
                    }
                }

                if (textSnippet && !isLibrarian && fileCount === 0) {
                    const maxW = isSystem ? '420px' : '220px';
                    pillHtml += `<span style="opacity:0.7; font-style:italic; font-size:10.5px; max-width:${maxW}; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">"${textSnippet}..."</span>`;
                }

                previewPill.innerHTML = pillHtml;
                previewPill.style.display = 'inline-flex';
                previewPill.style.alignItems = 'center';
                previewPill.style.gap = '6px';
                previewPill.style.marginLeft = '8px';

                // --- QUICK-ACTION BUTTONS ON COLLAPSED BAR ---
                // 1. Apply All / Apply All Steps / Undo All
                const applyAllBtn = wrapper.querySelector('.apply-all-btn') as HTMLButtonElement;
                if (applyAllBtn) {
                    const isUndo = applyAllBtn.classList.contains('undo-all-btn');
                    const quickApply = document.createElement('button');
                    quickApply.className = `code-action-btn ${isUndo ? 'secondary-btn' : 'apply-btn'} collapsed-quick-apply`;
                    quickApply.style.cssText = 'height: 20px; font-size: 9.5px; padding: 0 8px; font-weight: bold; margin-left: 4px;';
                    if (isUndo) {
                        quickApply.innerHTML = '<i class="codicon codicon-discard"></i> Undo All';
                    } else {
                        quickApply.innerHTML = '<i class="codicon codicon-check-all"></i> Apply All';
                    }
                    quickApply.onclick = (e) => {
                        e.stopPropagation();
                        applyAllBtn.click();
                    };
                    previewPill.appendChild(quickApply);
                }

                // 2. Copy Files Content
                const copyAllBtn = wrapper.querySelector('.copy-all-turn-context-btn, .copy-files-to-clipboard-btn') as HTMLButtonElement;
                if (copyAllBtn) {
                    const quickCopy = document.createElement('button');
                    quickCopy.className = 'code-action-btn secondary-btn collapsed-quick-copy';
                    quickCopy.style.cssText = 'height: 20px; font-size: 9.5px; padding: 0 8px; font-weight: bold; margin-left: 2px;';
                    quickCopy.innerHTML = '<i class="codicon codicon-copy"></i> Copy Files';
                    quickCopy.title = "Copy all files content to clipboard as <file> blocks";
                    quickCopy.onclick = (e) => {
                        e.stopPropagation();
                        copyAllBtn.click();
                    };
                    previewPill.appendChild(quickCopy);
                }

                // 3. Execute All Actions (Peeks/Context/Unmutes/Tools)
                const executeAllBtn = wrapper.querySelector('.execute-all-actions-btn') as HTMLButtonElement;
                if (executeAllBtn && !executeAllBtn.disabled) {
                    const quickExec = document.createElement('button');
                    quickExec.className = 'code-action-btn apply-btn collapsed-quick-exec';
                    quickExec.style.cssText = 'height: 20px; font-size: 9.5px; padding: 0 8px; font-weight: bold; margin-left: 2px; background: var(--vscode-charts-purple, #9b59b6) !important; color: white !important;';
                    quickExec.innerHTML = '<i class="codicon codicon-play"></i> Run Actions';
                    quickExec.title = "Execute all pending actions in this message";
                    quickExec.onclick = (e) => {
                        e.stopPropagation();
                        executeAllBtn.click();
                    };
                    previewPill.appendChild(quickExec);
                }

                // 4. Add Files to Context
                const addFilesBtn = wrapper.querySelector('.context-expansion-block .add-btn:not(.applied), .add-files-to-context-btn:not(.applied)') as HTMLButtonElement;
                if (addFilesBtn && !addFilesBtn.disabled && !wrapper.querySelector('.collapsed-quick-exec')) {
                    const quickAdd = document.createElement('button');
                    quickAdd.className = 'code-action-btn apply-btn collapsed-quick-add';
                    quickAdd.style.cssText = 'height: 20px; font-size: 9.5px; padding: 0 8px; font-weight: bold; margin-left: 2px;';
                    quickAdd.innerHTML = '<i class="codicon codicon-add"></i> Add to Context';
                    quickAdd.title = "Add requested files to context";
                    quickAdd.onclick = (e) => {
                        e.stopPropagation();
                        addFilesBtn.click();
                    };
                    previewPill.appendChild(quickAdd);
                }
                // 4.5. Blame Librarian Button (from collapsed bar)
                const blameLibrarianBtn = wrapper.querySelector('.blame-librarian-btn:not([disabled])') as HTMLButtonElement;
                if (blameLibrarianBtn) {
                    const quickBlame = document.createElement('button');
                    quickBlame.className = 'code-action-btn apply-btn collapsed-quick-blame';
                    quickBlame.style.cssText = 'height: 20px; font-size: 9.5px; padding: 0 8px; font-weight: bold; margin-left: 2px; background: var(--vscode-charts-red) !important; color: white !important;';
                    quickBlame.innerHTML = '<i class="codicon codicon-warning"></i> Blame Librarian';
                    quickBlame.title = "Blame Librarian for omitted context files and recall";
                    quickBlame.onclick = (e) => {
                        e.stopPropagation();
                        blameLibrarianBtn.click();
                    };
                    previewPill.appendChild(quickBlame);
                }
                // 5. Unmute Files
                const unmuteBtn = wrapper.querySelector('.unmute-files-block .unmute-btn:not(.applied), [data-action-type="unmute"] .unmute-btn:not(.applied)') as HTMLButtonElement;
                if (unmuteBtn && !unmuteBtn.disabled && !wrapper.querySelector('.collapsed-quick-exec')) {
                    const quickUnmute = document.createElement('button');
                    quickUnmute.className = 'code-action-btn apply-btn collapsed-quick-unmute';
                    quickUnmute.style.cssText = 'height: 20px; font-size: 9.5px; padding: 0 8px; font-weight: bold; margin-left: 2px; background: var(--vscode-charts-green) !important; color: white !important;';
                    quickUnmute.innerHTML = '<i class="codicon codicon-eye"></i> Unmute Files';
                    quickUnmute.title = "Unmute requested files";
                    quickUnmute.onclick = (e) => {
                        e.stopPropagation();
                        unmuteBtn.click();
                    };
                    previewPill.appendChild(quickUnmute);
                }

                if (scrollIntoView) {
                    wrapper.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                }
            } else {
                previewPill.style.display = 'none';
            }
        };

        // Attach toggleCollapse to wrapper for bottom button access
        (wrapper as any).toggleCollapse = (forceCollapse?: boolean, scrollIntoView: boolean = true) => {
            wrapper.dataset.userToggledCollapse = 'true';
            updateCollapseState(forceCollapse, scrollIntoView);
        };
        (wrapper as any)._updateCollapseState = updateCollapseState;

        collapseBtn.onclick = (e) => {
            e.stopPropagation();
            wrapper.dataset.userToggledCollapse = 'true';
            updateCollapseState();
        };

        actions.querySelector('.collapse-msg-action-btn')?.addEventListener('click', (e) => {
            e.stopPropagation();
            wrapper.dataset.userToggledCollapse = 'true';
            updateCollapseState();
        });

        header.ondblclick = (e) => {
            if ((e.target as HTMLElement).closest('button')) return;
            wrapper.dataset.userToggledCollapse = 'true';
            updateCollapseState();
        };

        // Only collapse inner librarian details zones, keeping the full message wrapper uncollapsed
        if (isLibrarian) {
            const innerLibrarianZones = wrapper.querySelectorAll('details.librarian-plan-card, details.librarian-compressed-directive');
            innerLibrarianZones.forEach((zone: any) => { zone.open = false; });
        }

        // Bind events
        actions.querySelector('.edit-msg-btn')?.addEventListener('click', () => {
            const msgDiv = wrapper.querySelector('.message') as HTMLElement;
            if (msgDiv && (window as any).startEdit) (window as any).startEdit(msgDiv, messageId, isUser ? 'user' : 'assistant');
        });
        actions.querySelector('.copy-msg-btn')?.addEventListener('click', () => {
            let textToCopy = "";
            const msgDiv = wrapper.querySelector('.message') as HTMLElement;
            if (msgDiv && msgDiv.dataset.originalContent) {
                try {
                    const parsed = JSON.parse(msgDiv.dataset.originalContent);
                    if (typeof parsed === 'string') textToCopy = parsed;
                    else if (Array.isArray(parsed)) textToCopy = parsed.filter((p: any) => p.type === 'text').map((p: any) => p.text).join('\n');
                    else textToCopy = String(parsed);
                } catch {
                    textToCopy = msgDiv.dataset.originalContent;
                }
            }
            if (!textToCopy) {
                const contentEl = wrapper.querySelector('.message-content');
                textToCopy = contentEl ? (contentEl.textContent || '') : '';
            }

            vscode.postMessage({ command: 'copyToClipboard', text: textToCopy });

            const copyIcon = actions.querySelector('.copy-msg-btn i, .copy-msg-btn .codicon');
            if (copyIcon) {
                const origClass = copyIcon.className;
                copyIcon.className = 'codicon codicon-check';
                setTimeout(() => { copyIcon.className = origClass; }, 2000);
            }
        });
        actions.querySelector('.regenerate-msg-btn')?.addEventListener('click', () => {
            vscode.postMessage({ command: 'regenerateFromMessage', messageId });
        });
        actions.querySelector('.run-monitor-btn')?.addEventListener('click', () => {
            vscode.postMessage({ command: 'runAndMonitorApp', messageId });
        });
        actions.querySelector('.delete-msg-btn')?.addEventListener('click', () => {
            vscode.postMessage({ command: 'requestDeleteMessage', messageId });
        });
    } else {
        // If layout was already initialized, sync roleSpan dynamically
        const existingRoleSpan = bodyDiv.querySelector('.role-name') as HTMLElement;
        if (existingRoleSpan && !isInternalObservation && !isUser && !isSystem && !isLibrarian && !isContextShield) {
            if (isAgent) {
                const personaLabel = wrapper.dataset.personalityName || 'Lollms Agent';
                existingRoleSpan.textContent = `${personaLabel} (Agent)`;
                existingRoleSpan.style.color = 'var(--vscode-charts-red)';
                existingRoleSpan.style.fontWeight = 'bold';
            } else {
                const personaLabel = wrapper.dataset.personalityName || 'Lollms Coder';
                existingRoleSpan.textContent = `${personaLabel} (Assistant)`;
                existingRoleSpan.style.color = '';
                existingRoleSpan.style.fontWeight = '';
            }
        }
    }

    if (isInternalObservation) {
        renderObservationCard(wrapper, bodyDiv, rawContentStr);
        return;
    }
    renderMessageContent(messageId, rawContent, isFinal);

    // Collapse System Alerts by default unless manually expanded by the user or containing an interactive form
    const hasInteractiveForm = /<(?:lollms_form|form)\b/i.test(rawContentStr);
    if (isSystem && !hasInteractiveForm && wrapper.dataset.userToggledCollapse !== 'true') {
        if (typeof (wrapper as any)._updateCollapseState === 'function') {
            (wrapper as any)._updateCollapseState(true, false);
        } else {
            wrapper.classList.add('collapsed-message');
        }
    }
}
