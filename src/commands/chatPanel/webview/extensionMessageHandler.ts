import { dom, vscode, state } from './dom.js';
import DOMPurify from 'dompurify';
import { addMessage, renderMessageContent, updateContext, displayPlan, scheduleRender, checkAndSyncMessageAppliedState, collapseAllLibrarianMessages } from './messageRenderer.js';
import { collapseBlockWithScrollPreservation, isScrolledToBottom, scrollMessagesToBottom } from './utils.js';
import { 
    setCalculatingTokens,
    showProjectLoader,
    hideProjectLoader,
    updateLoaderStatus,
    openRawCodeModal
} from './ui.js';
const sanitizer = typeof DOMPurify === 'function' ? (DOMPurify as any)(window) : DOMPurify;
import { 
    setGeneratingState, 
    setHudActivityState,
    updateBadges, 
    renderProfilesInModal, 
    renderSkillsTree, 
    renderDiscussionSearchResults, 
    renderFileSearchResults,
    renderWebSearchResults,
    renderContextUsage,
    updateProgressBar,
    updateContextFileUsage,
    renderAdvancedToolsList,
    renderWorkspaceMatrix,
    renderWizardMatrix,
    openNewDiscussionWizard,
    syncExpansionBlocks
} from './ui.js';

// ── Streaming coalescer (main-thread relief at 100+ tok/s) ──────────────────
// The extension host posts one `appendMessageChunk` IPC message PER TOKEN.
// At >100 tok/s that floods the single-threaded webview event loop with
// hundreds of dispatches/sec, each doing O(buffer-length) regex sweeps plus a
// JSON.stringify(entireBuffer) — quadratic work that starves paint and input.
// We now accumulate chunks per message and process them in one batched pass on
// a ~40ms (25 fps) cadence: smooth typewriter feel, ~10x less main-thread work.
const STREAM_COALESCE_INTERVAL_MS = 40;
// The think-timestamp scan is the heaviest part (three full-buffer regex sweeps).
// It only needs to observe state changes, so run it at most every 250ms.
const THINK_SCAN_INTERVAL_MS = 250;
const pendingChunkBuffers = new Map<string, { buffer: string; thinkScannedAt: number | null }>();
/** Message ids whose HUD activity state has already been set for the current stream. */
const streamActivityActivated = new Set<string>();
let streamCoalesceTimer: number | null = null;

/** Derives per-think-block start/end timestamps from the accumulated buffer. */
function updateThinkTimings(wrapper: HTMLElement, buffer: string, nowMs: number) {
    const scannableForThink = buffer
        .replace(/&lt;file\b[^>]*>[\s\S]*?(?:<\/file>|$)/gi, '')
        .replace(/```[\s\S]*?(?:```|$)|`[^`\r\n]+`/g, '');
    const openThinkCount = (scannableForThink.match(/<(?:think|thinking|thought|analysis|reasoning)\b[^>]*>/gi) || []).length;
    const closeThinkCount = (scannableForThink.match(/<\/(?:think|thinking|thought|analysis|reasoning)\s*>/gi) || []).length;

    if (!(wrapper as any)._thinkTimings) {
        (wrapper as any)._thinkTimings = [] as Array<{ start: number; end?: number }>;
    }
    const thinkTimings = (wrapper as any)._thinkTimings as Array<{ start: number; end?: number }>;

    if (closeThinkCount > openThinkCount && thinkTimings.length === 0) {
        const inferredStart = parseInt(wrapper.dataset.firstTokenTime || wrapper.dataset.startTime || String(nowMs), 10);
        thinkTimings.push({ start: isNaN(inferredStart) ? nowMs : inferredStart, end: nowMs });
    } else {
        while (thinkTimings.length < openThinkCount) {
            thinkTimings.push({ start: nowMs });
        }
        for (let ti = 0; ti < Math.min(closeThinkCount, thinkTimings.length); ti++) {
            if (thinkTimings[ti].end === undefined) {
                thinkTimings[ti].end = nowMs;
            }
        }
    }

    if (thinkTimings.length > 0 && !wrapper.dataset.thinkStartTime) {
        wrapper.dataset.thinkStartTime = String(thinkTimings[0].start);
    }
    if (thinkTimings.length > 0 && thinkTimings[thinkTimings.length - 1].end !== undefined) {
        wrapper.dataset.thinkEndTime = String(thinkTimings[thinkTimings.length - 1].end);
    }
}

/** Drains every queued chunk in a single batched pass (one pass per frame). */
function flushPendingChunks() {
    streamCoalesceTimer = null;
    if (pendingChunkBuffers.size === 0) return;

    const now = Date.now();

    pendingChunkBuffers.forEach((entry, messageId) => {
        if (!entry.buffer) return;

        const stream = state.streamingMessages[messageId];
        const wrapper = document.querySelector(`.message-wrapper[data-message-id='${messageId}']`) as HTMLElement | null;
        if (!stream || !wrapper) { pendingChunkBuffers.delete(messageId); return; }

        stream.buffer += entry.buffer;
        entry.buffer = '';

        const messageDiv = wrapper.querySelector('.message') as HTMLElement | null;
        if (messageDiv) messageDiv.dataset.originalContent = JSON.stringify(stream.buffer);

        if (entry.thinkScannedAt === null || now - entry.thinkScannedAt >= THINK_SCAN_INTERVAL_MS) {
            updateThinkTimings(wrapper, stream.buffer, now);
            entry.thinkScannedAt = now;
        }

        scheduleRender(messageId);
    });

    if (dom.messagesDiv && isScrolledToBottom(dom.messagesDiv)) {
        requestAnimationFrame(() => scrollMessagesToBottom(dom.messagesDiv as HTMLElement));
    }
}

function scheduleChunkFlush() {
    if (streamCoalesceTimer === null) {
        streamCoalesceTimer = window.setTimeout(flushPendingChunks, STREAM_COALESCE_INTERVAL_MS);
    }
}

export async function handleExtensionMessage(event: MessageEvent) {
    try {
        const message = event.data;
        switch (message.command) {
            case 'addMessage':
                if (dom.welcomeMessage) {
                    dom.welcomeMessage.style.display = 'none';
                }
                {
                    const wasAtBottom = !dom.messagesDiv || isScrolledToBottom(dom.messagesDiv) || message.message?.role === 'user';
                    addMessage(message.message);
                    if (dom.messagesDiv && wasAtBottom) {
                        scrollMessagesToBottom(dom.messagesDiv);
                        requestAnimationFrame(() => scrollMessagesToBottom(dom.messagesDiv));
                        setTimeout(() => scrollMessagesToBottom(dom.messagesDiv), 50);
                    }
                }
                break;
            case 'startCountdown':
                {
                    const wrapper = document.querySelector(`.message-wrapper[data-message-id='${message.id}']`) as HTMLElement;
                    if (!wrapper) break;

                    const waitingAnim = wrapper.querySelector('.waiting-animation');
                    if (waitingAnim) {
                        const countdownSpan = document.createElement('span');
                        countdownSpan.className = 'countdown-timer-hud';
                        countdownSpan.style.cssText = "font-weight: bold; margin-left: 8px; color: var(--vscode-charts-orange); font-family: monospace;";
                        waitingAnim.appendChild(countdownSpan);

                        let remainingSecs = Math.max(1, Math.round(message.timeoutMs / 1000));
                        countdownSpan.textContent = `(${remainingSecs}s remaining before timeout)`;

                        const intervalId = setInterval(() => {
                            if (wrapper.dataset.firstTokenReceived === 'true' || !document.body.contains(wrapper)) {
                                clearInterval(intervalId);
                                countdownSpan.remove();
                                return;
                            }

                            remainingSecs--;
                            if (remainingSecs <= 0) {
                                clearInterval(intervalId);
                                countdownSpan.textContent = `(Timeout reached)`;
                                countdownSpan.style.color = "var(--vscode-charts-red)";
                                const thinkingText = waitingAnim.querySelector('.thinking-text');
                                if (thinkingText) {
                                    thinkingText.textContent = "The LLM server failed to respond within the timeout limit. Please verify connection or optimize context size.";
                                    thinkingText.style.color = "var(--vscode-charts-red)";
                                }
                                const spinner = waitingAnim.querySelector('.lollms-spinner') as HTMLElement;
                                if (spinner) {
                                    spinner.style.animation = 'none';
                                    spinner.style.borderColor = 'var(--vscode-charts-red)';
                                }
                            } else {
                                countdownSpan.textContent = `(${remainingSecs}s remaining before timeout)`;
                            }
                        }, 1000);

                        // Attach interval to wrapper dataset for reference cleanup
                        (wrapper as any)._countdownIntervalId = intervalId;
                    }
                }
                break;
            case 'appendMessageChunk':
                {
                    const stream = state.streamingMessages[message.id];
                    if (!stream) break;
                    // Activity mode is constant for a whole stream: resolve it once per
                    // message instead of re-querying/writing the HUD on every token.
                    if (!streamActivityActivated.has(message.id)) {
                        streamActivityActivated.add(message.id);
                        setHudActivityState('generating');
                    }
                    const wrapper = document.querySelector(`.message-wrapper[data-message-id='${message.id}']`) as HTMLElement;
                    if (!wrapper) break;
                    if (!wrapper.dataset.firstTokenReceived) {
                        wrapper.dataset.firstTokenReceived = 'true';
                        wrapper.dataset.firstTokenTime = String(Date.now());

                        // Clear background countdown timer interval
                        if ((wrapper as any)._countdownIntervalId) {
                            clearInterval((wrapper as any)._countdownIntervalId);
                        }

                        // Hide the pre-allocated spinner smoothly without wiping the inner content, preventing a layout flash
                        const waitingAnim = wrapper.querySelector('.waiting-animation') as HTMLElement;
                        if (waitingAnim) {
                            waitingAnim.style.display = 'none';
                        }

                        const startTime = parseInt(wrapper.dataset.startTime || '0', 10);
                        const ttft = ((Date.now() - startTime) / 1000).toFixed(1);
                        const modelName = wrapper.dataset.model || 'Default';
                        const personalityName = wrapper.dataset.personalityName;
                        const header = wrapper.querySelector('.message-header');
                        if(header){
                            let annotationSpan = header.querySelector('.generation-stats');
                            if (!annotationSpan) {
                                annotationSpan = document.createElement('span');
                                annotationSpan.className = 'generation-stats';
                                header.appendChild(annotationSpan);
                            }
                            annotationSpan.textContent = `(${modelName} | TTFT: ${ttft}s)`;
                        }
                    }
                    // Token-rate path: NEVER scan or touch the DOM here. Chunks are
                    // queued and drained by flushPendingChunks() at ~25 fps.
                    const pending = pendingChunkBuffers.get(message.id) || { buffer: '', thinkScannedAt: null };
                    pending.buffer += message.chunk;
                    pendingChunkBuffers.set(message.id, pending);
                    scheduleChunkFlush();
                }
                break;
            case 'finalizeMessage':
                {
                    const stream = state.streamingMessages[message.id];
                    if (stream) {
                        if (stream.timer) clearTimeout(stream.timer);
                        delete state.streamingMessages[message.id];
                    }
                    // Drop any queued-but-unflushed tail: finalContent is authoritative.
                    pendingChunkBuffers.delete(message.id);
                    streamActivityActivated.delete(message.id);

                    // Do NOT prematurely force setGeneratingState(false) here.
                    // Subsequent pipeline steps (agent turns, tool executions, audits) may still be running.
                    // The extension host sends setGeneratingState authoritatively when the task actually concludes.

                    // Update header with final TPS
                    const wrapper = document.querySelector(`.message-wrapper[data-message-id='${message.id}']`) as HTMLElement;
                    if (wrapper) {
                        if (message.tps) {
                            const header = wrapper.querySelector('.message-header');
                            const stats = header?.querySelector('.generation-stats');
                            if (stats) {
                                stats.textContent = stats.textContent?.replace(')', ` | TPS: ${message.tps} t/s)`);
                            }
                        }
                        // Lock final think durations across all blocks
                        const finalNow = Date.now();
                        const timings = (wrapper as any)._thinkTimings as Array<{ start: number; end?: number }> | undefined;
                        if (Array.isArray(timings) && timings.length > 0) {
                            timings.forEach(t => {
                                if (t.end === undefined) t.end = finalNow;
                            });
                            wrapper.dataset.thinkDurations = JSON.stringify(
                                timings.map(t => Math.max(0, (t.end ?? finalNow) - t.start))
                            );
                        } else if (Array.isArray(message.thinkDurations)) {
                            wrapper.dataset.thinkDurations = JSON.stringify(message.thinkDurations);
                        }
                        if (wrapper.dataset.thinkStartTime && !wrapper.dataset.thinkEndTime) {
                            wrapper.dataset.thinkEndTime = String(finalNow);
                        }
                    }

                    if (message.appliedState && message.id) {
                        state.appliedState[message.id] = message.appliedState;
                    }
                    renderMessageContent(message.id, message.fullContent, true);

                    // Final single sync pass for all context expansion blocks
                    import('./ui.js').then(ui => ui.syncExpansionBlocks());

                    // Automatically collapse any active Librarian messages at the end of message generation
                    collapseAllLibrarianMessages();
                }
                break;
            case 'updateDrawerSparqlResult':
                {
                    const resultsArea = document.getElementById('hud-kg-sparql-results');
                    if (resultsArea) {
                        resultsArea.style.display = 'block';
                        resultsArea.innerHTML = message.result 
                            ? sanitizer.sanitize((marked as any).parse(message.result))
                            : 'No results found.';
                    }
                }
                break;
            case 'textToSparqlResult':
                {
                    const resultsArea = document.getElementById('hud-kg-sparql-results');
                    const sparqlInput = document.getElementById('hud-kg-sparql-input') as HTMLInputElement;

                    if (message.sparqlQuery && sparqlInput) {
                        sparqlInput.value = message.sparqlQuery.replace(/\n\s*/g, ' ');
                    }

                    if (resultsArea) {
                        resultsArea.style.display = 'block';
                        if (message.error) {
                            resultsArea.innerHTML = `<div style="color:var(--vscode-charts-red); font-size:11px;"><i class="codicon codicon-error"></i> AI Translation Error: ${sanitizer.sanitize(message.error)}</div>`;
                        } else {
                            const queryMarkdown = `\`\`\`sparql\n${message.sparqlQuery}\n\`\`\``;
                            resultsArea.innerHTML = `
                                <div style="display:flex; flex-direction:column; gap:6px;">
                                    <div style="font-size:10.5px; color:var(--vscode-charts-purple); font-weight:bold;">
                                        <i class="codicon codicon-sparkle"></i> AI Generated SPARQL Query:
                                    </div>
                                    <div class="markdown-body" style="font-size:10.5px;">${sanitizer.sanitize((marked as any).parse(queryMarkdown))}</div>
                                    ${message.explanation ? `<div style="font-size:10px; opacity:0.8; font-style:italic;">${sanitizer.sanitize(message.explanation)}</div>` : ''}
                                    <div style="border-top:1px solid var(--vscode-widget-border); padding-top:6px; margin-top:4px;">
                                        ${sanitizer.sanitize((marked as any).parse(message.result || 'No matches found.'))}
                                    </div>
                                </div>
                            `;
                        }
                    }
                }
                break;
            case 'updateKnowledgeGraphData':
                {
                    const elements = message.elements;
                    (window as any)._latestKgElements = elements;
                    if (typeof (window as any).renderKgWithCytoscape === 'function') {
                        (window as any).renderKgWithCytoscape(elements);
                    }
                    setTimeout(() => {
                        const cy = (window as any)._kgCyInstance;
                        if (cy) {
                            try {
                                cy.resize();
                                cy.fit(undefined, 25);
                            } catch {}
                        }
                    }, 150);
                }
                break;
            case 'updateKnowledgeContent':
            case 'updateFindings':
                {
                    const newKnowledge = message.knowledge || message.findings || '';
                    if (state.lastContextData) {
                        state.lastContextData.governorReport = newKnowledge;
                    }

                    const fullTextEl = document.getElementById('hud-knowledge-graph-full-text');
                    if (fullTextEl) {
                        fullTextEl.innerHTML = newKnowledge 
                            ? sanitizer.sanitize((marked as any).parse(newKnowledge))
                            : '<div class="empty-context-msg">Knowledge Graph topology initialized in <code>.lollms/knowledge.ttl</code>. Use <code>&lt;record_insight topic="..." hashtags="..."&gt;</code> to link understanding elements to files, classes, or functions.</div>';
                    }
                }
                break;
            case 'removeMessage':
                {
                    const wrapper = document.querySelector(`.message-wrapper[data-message-id='${message.messageId}']`);
                    if (wrapper) {
                        wrapper.remove();
                    }
                }
                break;
            case 'removeMessages':
                {
                    const ids: string[] = Array.isArray(message.messageIds) ? message.messageIds : [];
                    ids.forEach(id => {
                        const wrapper = document.querySelector(`.message-wrapper[data-message-id='${id}']`);
                        if (wrapper) {
                            wrapper.remove();
                        }
                    });
                    if (dom.welcomeMessage && dom.chatMessagesContainer) {
                        const remaining = dom.chatMessagesContainer.querySelectorAll('.message-wrapper').length;
                        if (remaining === 0) {
                            dom.welcomeMessage.style.display = 'block';
                        }
                    }
                }
                break;
            case 'openMissionBriefingModal':
                if (dom.missionBriefingModal) {
                    (dom.missionBriefingModal as any)._localBriefing = message.localBriefing ?? (message.isGlobal ? '' : message.briefing);
                    (dom.missionBriefingModal as any)._globalBriefing = message.globalBriefing ?? (message.isGlobal ? message.briefing : '');

                    if (dom.briefingContentInput) {
                        dom.briefingContentInput.value = message.briefing || '';
                    }
                    if (dom.briefingDnaPreview) {
                        dom.briefingDnaPreview.innerHTML = message.dna ? sanitizer.sanitize(marked.parse(message.dna) as string) : 'No Project DNA found.';
                    }

                    const radios = document.getElementsByName('briefing-scope') as NodeListOf<HTMLInputElement>;
                    radios.forEach((r) => {
                        r.checked = (r.value === (message.isGlobal ? 'global' : 'local'));
                    });

                    dom.missionBriefingModal.classList.add('visible');
                }
                break;
            case 'doctrinePipelineEvent':
                {
                    const eventsContainer = document.getElementById('briefing-doctrine-events');
                    const eventsList = document.getElementById('briefing-doctrine-events-list');
                    const currentPhase = document.getElementById('briefing-doctrine-current-phase');

                    if (eventsContainer && eventsList) {
                        eventsContainer.style.display = 'block';
                        const evt = message.event;
                        if (!evt) break;

                        if (currentPhase) {
                            currentPhase.textContent = evt.label || 'Running...';
                            currentPhase.style.color = evt.status === 'failed' ? 'var(--vscode-charts-red)' : 'var(--vscode-charts-purple)';
                        }

                        const stageId = evt.stage || 'default';
                        let existingRow = eventsList.querySelector(`.doctrine-event-row[data-stage="${stageId}"]`) as HTMLElement;

                        // When a new stage begins, mark all prior unfinished rows as completed so spinners clear cleanly
                        if (!existingRow) {
                            eventsList.querySelectorAll('.doctrine-event-row:not([data-completed="true"])').forEach((r: any) => {
                                r.setAttribute('data-completed', 'true');
                                const iconCell = r.querySelector('.event-icon-cell');
                                if (iconCell && !r.classList.contains('failed')) {
                                    iconCell.innerHTML = '<i class="codicon codicon-check" style="color:var(--vscode-charts-green);"></i>';
                                }
                                const progContainer = r.querySelector('.doctrine-event-progress') as HTMLElement;
                                if (progContainer) progContainer.style.display = 'none';
                                const pctText = r.querySelector('.event-pct-text') as HTMLElement;
                                if (pctText) pctText.textContent = '100%';
                            });
                        }

                        // Determine distinct category badge for Graph Gen vs SPARQL vs LLM Gen vs Grep
                        let badgeBg = 'rgba(155, 89, 182, 0.2)';
                        let badgeColor = 'var(--vscode-charts-purple)';
                        let badgeText = 'PIPELINE';

                        if (stageId.includes('sparql') || evt.label.includes('SPARQL')) {
                            badgeBg = 'rgba(0, 122, 204, 0.2)';
                            badgeColor = 'var(--vscode-charts-blue)';
                            badgeText = '📊 SPARQL';
                        } else if (evt.isGraph || stageId.startsWith('graph')) {
                            badgeBg = 'rgba(0, 122, 204, 0.2)';
                            badgeColor = 'var(--vscode-charts-blue)';
                            badgeText = '📊 GRAPH GEN';
                        } else if (evt.isLlm || stageId.includes('llm') || stageId.includes('scout') || stageId.includes('synthesis')) {
                            badgeBg = 'rgba(214, 122, 13, 0.2)';
                            badgeColor = 'var(--vscode-charts-orange)';
                            badgeText = '🤖 LLM GEN';
                        } else if (stageId.includes('grep')) {
                            badgeBg = 'rgba(155, 89, 182, 0.2)';
                            badgeColor = '#9b59b6';
                            badgeText = '🔍 GREP SEARCH';
                        } else if (stageId.includes('tree')) {
                            badgeBg = 'rgba(46, 204, 113, 0.2)';
                            badgeColor = 'var(--vscode-charts-green)';
                            badgeText = '🌳 PROJECT TREE';
                        } else if (stageId.includes('manifest') || stageId.includes('dna')) {
                            badgeBg = 'rgba(232, 67, 147, 0.2)';
                            badgeColor = '#e84393';
                            badgeText = '🧬 RECON';
                        }

                        const isCompleted = evt.status === 'completed';
                        const isFailed = evt.status === 'failed';
                        const isRunning = !isCompleted && !isFailed;

                        const statusIconHtml = isCompleted
                            ? '<i class="codicon codicon-check" style="color:var(--vscode-charts-green);"></i>'
                            : (isFailed
                                ? '<i class="codicon codicon-error" style="color:var(--vscode-charts-red);"></i>'
                                : '<span class="spinner" style="width:10px; height:10px; border-width:2px;"></span>');

                        const hasProgress = typeof evt.progress === 'number' && evt.progress >= 0;
                        const progressPct = hasProgress ? Math.min(100, Math.max(0, Math.round(evt.progress))) : (isCompleted ? 100 : 0);

                        const progressBarHtml = (hasProgress || isRunning) ? `
                            <div class="doctrine-event-progress" style="width: 100%; height: 4px; background: rgba(255,255,255,0.06); border-radius: 2px; overflow: hidden; margin-top: 4px; display: ${hasProgress ? 'block' : 'none'};">
                                <div class="doctrine-event-progress-fill" style="width: ${progressPct}%; height: 100%; background: ${badgeColor}; transition: width 0.2s ease; border-radius: 2px;"></div>
                            </div>
                        ` : '';

                        if (existingRow) {
                            // Update existing stage row in-place
                            const iconContainer = existingRow.querySelector('.event-icon-cell');
                            if (iconContainer) iconContainer.innerHTML = statusIconHtml;

                            const labelEl = existingRow.querySelector('.event-label-text');
                            if (labelEl) labelEl.textContent = evt.label;

                            const detailEl = existingRow.querySelector('.event-detail-text');
                            if (detailEl && evt.detail) detailEl.textContent = evt.detail;

                            const pctEl = existingRow.querySelector('.event-pct-text');
                            if (pctEl) {
                                pctEl.textContent = hasProgress ? `${progressPct}%` : '';
                                (pctEl as HTMLElement).style.display = hasProgress ? 'inline-block' : 'none';
                            }

                            const progressFill = existingRow.querySelector('.doctrine-event-progress-fill') as HTMLElement;
                            const progressContainer = existingRow.querySelector('.doctrine-event-progress') as HTMLElement;
                            if (progressFill && progressContainer) {
                                if (hasProgress) {
                                    progressContainer.style.display = 'block';
                                    progressFill.style.width = `${progressPct}%`;
                                } else if (isCompleted) {
                                    progressContainer.style.display = 'none';
                                }
                            }
                        } else {
                            // Create new distinct stage row
                            const row = document.createElement('div');
                            row.className = 'doctrine-event-row';
                            row.dataset.stage = stageId;
                            row.style.cssText = 'display: flex; flex-direction: column; gap: 2px; padding: 5px 0; border-bottom: 1px dashed rgba(255,255,255,0.06);';
                            row.innerHTML = `
                                <div style="display: flex; align-items: flex-start; gap: 8px;">
                                    <span class="event-icon-cell" style="display:inline-flex; align-items:center; margin-top:2px;">${statusIconHtml}</span>
                                    <span style="font-size:9px; font-weight:800; padding:1px 6px; border-radius:4px; background:${badgeBg}; color:${badgeColor}; flex-shrink:0; letter-spacing:0.5px;">${badgeText}</span>
                                    <div style="flex:1; min-width:0; line-height:1.3;">
                                        <div class="event-label-text" style="font-weight:600; color:var(--vscode-foreground); font-size:11px;">${evt.label}</div>
                                        ${evt.detail ? `<div class="event-detail-text" style="font-size:10px; opacity:0.75; font-family:var(--vscode-editor-font-family);">${evt.detail}</div>` : ''}
                                    </div>
                                    <span class="event-pct-text" style="font-size:10px; font-weight:bold; font-family:var(--vscode-editor-font-family); color:${badgeColor}; opacity:0.85; display:${hasProgress ? 'inline-block' : 'none'};">${hasProgress ? progressPct + '%' : ''}</span>
                                </div>
                                ${progressBarHtml}
                            `;
                            eventsList.appendChild(row);
                        }

                        eventsList.scrollTop = eventsList.scrollHeight;
                    }
                }
                break;
            case 'librarianConsultationFinished':
                document.querySelectorAll('.trigger-librarian-btn').forEach((btn: any) => {
                    btn.disabled = true;
                    btn.classList.remove('apply-btn');
                    btn.classList.add('applied');
                    btn.innerHTML = '<i class="codicon codicon-check"></i> Librarian Consulted';
                });
                break;
            case 'doctrineAutoBuilt':
                {
                    const autoDocBtn = document.getElementById('briefing-auto-doctrine-btn') as HTMLButtonElement;
                    if (autoDocBtn) {
                        autoDocBtn.disabled = false;
                        autoDocBtn.innerHTML = '<i class="codicon codicon-sparkle"></i> Auto-Build Doctrine (Scout Project)';
                    }

                    const currentPhase = document.getElementById('briefing-doctrine-current-phase');
                    if (currentPhase) {
                        currentPhase.textContent = message.error ? '❌ Error' : '✅ Doctrine Ready';
                        currentPhase.style.color = message.error ? 'var(--vscode-charts-red)' : 'var(--vscode-charts-green)';
                    }

                    // Complete all event rows in list
                    const eventsList = document.getElementById('briefing-doctrine-events-list');
                    if (eventsList && !message.error) {
                        eventsList.querySelectorAll('.doctrine-event-row').forEach((r: any) => {
                            r.setAttribute('data-completed', 'true');
                            const iconCell = r.querySelector('.event-icon-cell');
                            if (iconCell && !r.classList.contains('failed')) {
                                iconCell.innerHTML = '<i class="codicon codicon-check" style="color:var(--vscode-charts-green);"></i>';
                            }
                            const progContainer = r.querySelector('.doctrine-event-progress') as HTMLElement;
                            if (progContainer) progContainer.style.display = 'none';
                        });
                    }

                    if (message.doctrine && dom.briefingContentInput) {
                        dom.briefingContentInput.value = message.doctrine;
                    }
                }
                break;
            case 'updateBriefingContent':
                if (dom.briefingContentInput) {
                    dom.briefingContentInput.value = message.text || '';
                }
                break;
            case 'missionBriefingApplied':
                {
                    const card = message.cardId 
                        ? document.getElementById(message.cardId)
                        : document.querySelector('.mission-doctrine-card');
                    if (card) {
                        const applyBtn = card.querySelector('.apply-briefing-btn');
                        if (applyBtn) {
                            applyBtn.className = 'code-action-btn applied';
                            applyBtn.disabled = true;
                            applyBtn.innerHTML = '<i class="codicon codicon-check"></i> Applied';
                        }
                    }
                }
                break;
            case 'imageUriResolved':
                {
                    const container = document.getElementById(message.targetId);
                    if (container) {
                        const img = new Image();
                        img.onload = () => {
                            // Automatically update the parent block's Width/Height inputs
                            const block = container.closest('.generation-block');
                            if (block) {
                                const wInp = block.querySelector('.asset-width-input') as HTMLInputElement;
                                const hInp = block.querySelector('.asset-height-input') as HTMLInputElement;
                                if (wInp) wInp.value = img.naturalWidth.toString();
                                if (hInp) hInp.value = img.naturalHeight.toString();
                            }
                        };
                        img.src = message.uri;
                        container.innerHTML = '';
                        container.appendChild(img);
                        img.style.cssText = "max-width: 100%; border-radius: 4px; box-shadow: 0 4px 10px rgba(0,0,0,0.5); cursor: zoom-in;";
                        img.onclick = () => {
                            import('./ui.js').then(ui => ui.openImageZoom(message.uri));
                        };

                        // If this was an auto-resolution for a generation block, mark the button as done
                        if (message.targetId.startsWith('prev-gen-')) {
                            const btnId = message.targetId.replace('prev-', 'btn-');
                            const btn = document.getElementById(btnId) as HTMLButtonElement;
                            if (btn) {
                                btn.innerHTML = `<span class="codicon codicon-check"></span> Existing Asset`;
                                btn.classList.replace('apply-btn', 'applied');
                                btn.disabled = true;
                            }
                        }
                    }
                }
                break;
            case 'fileDiagnosticsReport':
                {
                    const { filePath, messageId, blockIndex, blockId, errorsCount, warningsCount, errors } = message;
                    import('./ui.js').then(ui => {
                        ui.updateFileDiagnosticsUI(filePath, messageId, blockIndex, blockId, errorsCount, errors, warningsCount);
                    });
                }
                break;
            case 'repairStreamChunk':
                {
                    import('./ui.js').then(ui => {
                        ui.streamRepairChunk(message.round, message.maxRounds, message.chunk, message.fullText, message.messageId);
                    });
                }
                break;
            case 'interProjectPromptChunk':
                import('./ui.js').then(ui => {
                    ui.streamInterProjectPromptChunk(message.fullText || '');
                });
                break;
            case 'interProjectPromptResult':
                import('./ui.js').then(ui => {
                    ui.handleInterProjectPromptResult(message);
                });
                break;
            case 'fileRepairPassResult':
                {
                    import('./ui.js').then(ui => {
                        ui.setRepairRunningState(false);
                        if (message.cancelled || message.errorsRemaining === -1) {
                            ui.appendRepairStreamMessage('system', `✋ **Repair pass stopped by user.** Controls and settings are unlocked.`);
                            return;
                        }
                        ui.fileRepairStudioState.errors = message.errors || [];
                        if (message.patchedContent) {
                            ui.fileRepairStudioState.currentCode = message.patchedContent;
                            ui.renderRepairCodePreview(message.patchedContent);
                        }
                        ui.renderRepairErrorsList();

                        const statusText = message.errorsRemaining === 0 
                            ? `🎉 **Verification Passed**: All errors resolved on disk!`
                            : `Applied surgical patch to disk. **${message.errorsRemaining} error(s) remaining** (${message.resolvedCount || 0} resolved).`;

                        ui.appendRepairStreamMessage('assistant', `${statusText}\n\n${message.llmExplanation || ''}`);
                    });
                }
                break;
            case 'showContinueButton':
                {
                    const wrapper = document.querySelector(`.message-wrapper[data-message-id='${message.messageId}']`) as HTMLElement | null;
                    if (!wrapper) break;
                    wrapper.querySelector('.lollms-continue-turn-btn')?.remove();
                    wrapper.querySelector('.lollms-wrapup-turn-btn')?.remove();
                    const body = (wrapper.querySelector('.message-body') as HTMLElement) || wrapper;
                    const row = document.createElement('div');
                    row.className = 'lollms-continue-turn-row';
                    row.style.cssText = 'display:flex; gap:8px; flex-wrap:wrap; margin-top:10px;';
                    const reasonSuffix = message.reason ? ' (' + message.reason + ')' : '';
                    const makeBtn = (className: string, label: string, title: string, bg: string, onRun: (b: HTMLButtonElement) => void) => {
                        const btn = document.createElement('button');
                        btn.type = 'button';
                        btn.className = 'code-action-btn apply-btn ' + className;
                        btn.style.cssText = `height:28px; font-size:11.5px; font-weight:600; padding:0 16px; display:inline-flex; align-items:center; gap:6px; background:${bg} !important; color:#fff !important;`;
                        btn.innerHTML = label;
                        btn.title = title;
                        btn.onclick = () => {
                            row.querySelectorAll('button').forEach(b => (b as HTMLButtonElement).disabled = true);
                            btn.innerHTML = '<div class="spinner" style="border-color: rgba(255,255,255,0.35); border-top-color: #ffffff;"></div> Continuing...';
                            onRun(btn);
                        };
                        return btn;
                    };
                    row.appendChild(makeBtn(
                        'lollms-continue-turn-btn',
                        '<i class="codicon codicon-debug-continue"></i> Continue Generation',
                        `Turn ended without an explicit end tag${reasonSuffix}. Click to force the LLM to continue.`,
                        'var(--vscode-charts-orange,#e08a2e)',
                        () => vscode.postMessage({ command: 'continueGeneration', messageId: message.messageId })
                    ));
                    row.appendChild(makeBtn(
                        'lollms-wrapup-turn-btn',
                        '<i class="codicon codicon-check"></i> Continue &amp; Wrap Up',
                        `Turn ended without an explicit end tag${reasonSuffix}. Click to have the LLM finish the remaining work and conclude with a final summary.`,
                        'var(--vscode-charts-blue,#2e7de0)',
                        () => vscode.postMessage({ command: 'continueWrapGeneration', messageId: message.messageId })
                    ));
                    body.appendChild(row);
                }
                break;
            case 'clearContinueButtons':
                document.querySelectorAll('.lollms-continue-turn-row, .lollms-continue-turn-btn, .lollms-wrapup-turn-btn').forEach(el => el.remove());
                break;

            case 'collapseLibrarianMessages':
                collapseAllLibrarianMessages();
                break;
            case 'syncStreamBuffer':
                {
                    setHudActivityState('generating');
                    const text = typeof message.buffer === 'string' ? message.buffer : JSON.stringify(message.buffer);
                    if (state.streamingMessages[message.id]) {
                        state.streamingMessages[message.id].buffer = text;
                    } else {
                        state.streamingMessages[message.id] = { buffer: text, timer: null };
                    }
                    renderMessageContent(message.id, text, false);
                }
                break;
            case 'executeActionStart': {
                // Internal work (tool/grep/code exec) is starting — pulse the HUD green.
                if (state.isGenerating) setHudActivityState('internal');
                const wrapper = document.querySelector(`.message-wrapper[data-message-id='${message.messageId}']`);
                const row = wrapper?.querySelector(`#tool-row-${message.messageId}-${message.actionIndex}`) as HTMLElement;
                if (row) {
                    const iconEl = row.querySelector('.status-icon');
                    if (iconEl) iconEl.innerHTML = '<span class="codicon codicon-loading spin" style="color:var(--vscode-charts-orange)"></span>';
                    row.style.background = 'rgba(255, 255, 255, 0.05)';
                    row.style.borderColor = 'var(--vscode-charts-orange)';
                }

                const execBtn = wrapper?.querySelector(`#execute-all-actions-${message.messageId}`) as HTMLButtonElement;
                if (execBtn) {
                    execBtn.disabled = true;
                    execBtn.innerHTML = `<span class="codicon codicon-sync spin"></span> Executing [${message.currentIndex + 1}/${message.totalCount}]: ${message.actionName || 'Tool'}...`;
                }

                if (message.totalCount > 0) {
                    const bar = wrapper?.querySelector(`#tools-progress-bar-${message.messageId}`) as HTMLElement;
                    if (bar) {
                        const pct = Math.round((message.currentIndex / message.totalCount) * 100);
                        bar.style.width = `${pct}%`;
                    }
                }
                break;
            }
            case 'executeActionResult':
            case 'executeActionEnd': {
                setHudActivityState('internal');
                const wrapper = document.querySelector(`.message-wrapper[data-message-id='${message.messageId}']`);
                const row = wrapper?.querySelector(`#tool-row-${message.messageId}-${message.actionIndex}`) as HTMLElement;
                if (row) {
                    const iconEl = row.querySelector('.status-icon');
                    if (message.success) {
                        row.classList.remove('status-pending', 'status-failed');
                        row.classList.add('status-success');
                        if (iconEl) {
                            iconEl.innerHTML = '<span class="codicon codicon-check" style="color:var(--vscode-charts-green)"></span>';
                        }
                        row.style.borderColor = 'rgba(46, 204, 113, 0.4)';
                        row.style.background = 'rgba(46, 204, 113, 0.06)';

                        const singleBtn = row.querySelector('.tool-single-run-btn') as HTMLButtonElement;
                        if (singleBtn) {
                            singleBtn.disabled = true;
                            singleBtn.innerHTML = '<i class="codicon codicon-check"></i> Done';
                        }
                    } else {
                        row.classList.remove('status-pending', 'status-success');
                        row.classList.add('status-failed');
                        if (iconEl) {
                            iconEl.innerHTML = '<span class="codicon codicon-error" style="color:var(--vscode-charts-red)"></span>';
                        }
                        row.style.borderColor = 'var(--vscode-charts-red)';
                        row.style.background = 'rgba(231, 76, 60, 0.08)';

                        const singleBtn = row.querySelector('.tool-single-run-btn') as HTMLButtonElement;
                        if (singleBtn) {
                            singleBtn.disabled = false;
                            singleBtn.innerHTML = '<i class="codicon codicon-refresh"></i> Retry';
                        }
                    }
                }

                // Mark the corresponding scouting/tool card as executed and render preview if available
                const targetCardId = message.blockId || message.actionId;
                if (targetCardId) {
                    const block = document.getElementById(targetCardId);
                    if (block) {
                        if (message.success) {
                            block.classList.add('status-completed');
                        }
                        block.querySelectorAll('.run-local-tool-btn, .run-reprompt-tool-btn, .exec-scouting-local-btn, .exec-scouting-reprompt-btn, .run-local-sparql-btn, .run-reprompt-sparql-btn, .add-btn, .unmute-btn, .load-structure-btn, .execute-sym-btn, .execute-peek-reprompt-btn, .btn-trigger-load-knowledge, .file-op-btn, .apply-btn').forEach((btn: any) => {
                            btn.disabled = true;
                            btn.style.opacity = '1';
                            btn.classList.remove('apply-btn');
                            btn.classList.add('applied');
                            btn.innerHTML = message.success
                                ? '<i class="codicon codicon-check"></i> Applied'
                                : '<i class="codicon codicon-error"></i> Failed';
                        });

                        if (message.output) {
                            const previewEl = block.querySelector('.card-output-preview, .sparql-results-render-area, .peek-render-preview') as HTMLElement | null;
                            if (previewEl) {
                                previewEl.style.display = 'block';
                                previewEl.innerHTML = sanitizer.sanitize((window as any).marked.parse(String(message.output)) as string);
                            }
                        }
                    }
                }

                if (message.totalCount > 0) {
                    const bar = wrapper?.querySelector(`#tools-progress-bar-${message.messageId}`) as HTMLElement;
                    if (bar) {
                        const pct = Math.round(((message.currentIndex + 1) / message.totalCount) * 100);
                        bar.style.width = `${pct}%`;
                        if (pct >= 100) {
                            bar.style.background = 'var(--vscode-charts-green)';
                        }
                    }
                }

                if (message.currentIndex + 1 >= message.totalCount) {
                    const execBtn = wrapper?.querySelector(`#execute-all-actions-${message.messageId}`) as HTMLButtonElement;
                    if (execBtn) {
                        execBtn.disabled = true;
                        execBtn.classList.remove('apply-btn');
                        execBtn.classList.add('applied');
                        execBtn.style.setProperty('background', 'var(--vscode-charts-green)', 'important');
                        execBtn.innerHTML = `<span class="codicon codicon-check"></span> All Applied in Order (${message.totalCount})`;
                    }
                    const applyOnlyBtn = wrapper?.querySelector(`#apply-only-actions-${message.messageId}`) as HTMLButtonElement;
                    if (applyOnlyBtn) {
                        applyOnlyBtn.disabled = true;
                        applyOnlyBtn.classList.add('applied');
                        applyOnlyBtn.innerHTML = `<i class="codicon codicon-check"></i> Applied (${message.totalCount})`;
                    }
                    const badge = wrapper?.querySelector(`#tools-status-badge-${message.messageId}`) as HTMLElement;
                    if (badge) {
                        badge.style.background = 'var(--vscode-charts-green)';
                        badge.textContent = 'All Executed';
                    }
                }
                break;
            }
            case 'updateMessage':
                {
                    if (typeof message.newContent === 'string' && message.newContent.startsWith('LOG_UPDATE:')) {
                        try {
                            const logData = JSON.parse(message.newContent.substring(11));
                            const logContainer = document.getElementById('web-search-log');
                            if (logContainer) {
                                const entry = document.createElement('div');
                                entry.className = 'search-entry';
                                entry.innerHTML = `<span class="engine">[${logData.engine}]</span> <span class="query">${logData.query}</span>`;
                                logContainer.appendChild(entry);
                            }
                        } catch (e) {}
                        return;
                    }

                    if (state.streamingMessages[message.messageId]) {
                        state.streamingMessages[message.messageId].buffer = typeof message.newContent === 'string'
                            ? message.newContent
                            : (Array.isArray(message.newContent) ? message.newContent.map((p: any) => p.text || '').join('\n') : JSON.stringify(message.newContent));
                    }

                    let wrapper = document.querySelector(`.message-wrapper[data-message-id='${message.messageId}']`) as HTMLElement | null;
                    if (!wrapper && message.newContent) {
                        // Agent round materialization: create the wrapper so the round renders inline
                        const { addMessage } = await import('./messageRenderer.js');
                        addMessage({
                            id: message.messageId,
                            role: 'assistant',
                            content: message.newContent,
                            personalityName: '🤖 Agent Round'
                        }, message.isFinal !== false);
                        wrapper = document.querySelector(`.message-wrapper[data-message-id='${message.messageId}']`);
                    }
                    if (wrapper) {
                        const msgDiv = wrapper.querySelector('.message') as HTMLElement;
                        if (msgDiv) {
                            msgDiv.dataset.originalContent = JSON.stringify(message.newContent);
                        }
                    }
                    const isFinal = message.isFinal !== false;
                    const wasAtBottom = dom.messagesDiv ? (dom.messagesDiv.scrollHeight - dom.messagesDiv.scrollTop - dom.messagesDiv.clientHeight < 80) : false;

                    renderMessageContent(message.messageId, message.newContent, isFinal);

                    if (dom.messagesDiv && wasAtBottom) {
                        requestAnimationFrame(() => scrollMessagesToBottom(dom.messagesDiv));
                    }
                }
                break;
            case 'fixFailedHunksResult':
                {
                    const fixBtn = message.messageId ? document.getElementById(`try-fix-failed-${message.messageId}`) as HTMLButtonElement | null : null;
                    if (fixBtn) {
                        if ((fixBtn as any)._fixTimeoutId) {
                            clearTimeout((fixBtn as any)._fixTimeoutId);
                            (fixBtn as any)._fixTimeoutId = undefined;
                        }
                        delete fixBtn.dataset.requesting;
                    }
                    if (message.messageId) {
                        checkAndSyncMessageAppliedState(message.messageId);
                    }
                }
                break;
            case 'updateRoundProgress': {
                const container = document.getElementById('round-progress-bar-container');
                const fill = document.getElementById('round-progress-bar-fill') as HTMLElement | null;
                const label = document.getElementById('round-progress-label');
                const pctEl = document.getElementById('round-progress-pct');
                if (container && fill) {
                    const cur = Math.max(1, Number(message.currentRound) || 1);
                    const max = Math.max(1, Number(message.maxRounds) || 12);
                    const pct = Math.min(100, Math.round((cur / max) * 100));
                    container.style.display = 'flex';
                    fill.style.width = `${pct}%`;
                    if (label) label.textContent = `Round ${cur} / ${max}`;
                    if (pctEl) pctEl.textContent = `${pct}%`;
                    if (pct >= 85) {
                        fill.style.backgroundColor = 'var(--vscode-charts-red, #e51400)';
                    } else if (pct >= 55) {
                        fill.style.backgroundColor = 'var(--vscode-charts-orange, #e67e22)';
                    } else {
                        fill.style.backgroundColor = 'var(--vscode-charts-green, #2ecc71)';
                    }
                }
                break;
            }
            case 'appendMessageAlert': {
                const { messageId, alert } = message;
                if (!messageId || !alert) break;
                if (!(state as any).messageAlerts) (state as any).messageAlerts = {};
                if (!(state as any).messageAlerts[messageId]) (state as any).messageAlerts[messageId] = [];
                (state as any).messageAlerts[messageId].push(alert);

                const alertsBtn = document.getElementById(`msg-alerts-btn-${messageId}`) as HTMLButtonElement | null;
                const count = (state as any).messageAlerts[messageId].length;
                if (alertsBtn) {
                    alertsBtn.style.display = 'inline-flex';
                    alertsBtn.innerHTML = `<i class="codicon codicon-shield" style="color:var(--vscode-charts-orange);"></i> Alerts (${count})`;
                } else {
                    const pillsSlot = document.getElementById(`msg-action-pills-${messageId}`);
                    const bar = pillsSlot?.querySelector('.message-bottom-bar');
                    if (bar) {
                        const btn = document.createElement('button');
                        btn.type = 'button';
                        btn.id = `msg-alerts-btn-${messageId}`;
                        btn.className = 'code-action-btn secondary-btn msg-open-panel-btn';
                        btn.style.cssText = 'height:22px; font-size:10px; padding:0 8px; opacity:0.85;';
                        btn.innerHTML = `<i class="codicon codicon-shield" style="color:var(--vscode-charts-orange);"></i> Alerts (${count})`;
                        btn.onclick = (e: MouseEvent) => {
                            e.preventDefault();
                            e.stopPropagation();
                            import('./messageRenderer.js').then(m => m.openMessageActionPanel(messageId, 'alerts'));
                        };
                        bar.insertBefore(btn, bar.lastElementChild);
                    }
                }
                break;
            }
            case 'compressionProgress':
                import('./compressionProgress.js')
                    .then(m => m.handleCompressionProgress(message.step))
                    .catch(() => { /* HUD is best-effort and must never break the handler */ });
                break;
            case 'compressionProgressDone':
                import('./compressionProgress.js')
                    .then(m => m.clearCompressionProgress())
                    .catch(() => { /* HUD is best-effort */ });
                break;
            case 'setGeneratingState':
                // If we are stopping, explicitly ensure overlays are hidden and finalize any pending streams
                if (!message.isGenerating) {
                    import('./compressionProgress.js')
                        .then(m => m.clearCompressionProgress())
                        .catch(() => { /* HUD is best-effort */ });
                    const roundBar = document.getElementById('round-progress-bar-container');
                    if (roundBar) roundBar.style.display = 'none';
                    document.querySelectorAll('.try-fix-failed-btn[data-requesting="true"]').forEach((b: any) => {
                        if (b._fixTimeoutId) {
                            clearTimeout(b._fixTimeoutId);
                            b._fixTimeoutId = undefined;
                        }
                        delete b.dataset.requesting;
                        const msgId = b.id?.replace(/^try-fix-failed-/, '');
                        if (msgId) checkAndSyncMessageAppliedState(msgId);
                    });
                    const overlay = document.getElementById('generating-overlay');
                    if (overlay) overlay.style.display = 'none';
                    const input = document.querySelector('.input-area-wrapper') as HTMLElement;
                    if (input) input.style.display = 'block';

                    // Finalize any streaming messages that were interrupted by user stopping generation
                    Object.keys(state.streamingMessages).forEach(msgId => {
                        const stream = state.streamingMessages[msgId];
                        if (stream) {
                            if (stream.timer) clearTimeout(stream.timer);
                            let buffer = stream.buffer || '';
                            delete state.streamingMessages[msgId];

                            const lastSearchIdx = buffer.lastIndexOf('<<<<<<< SEARCH');
                            const lastReplaceIdx = buffer.lastIndexOf('>>>>>>> REPLACE');
                            if (lastSearchIdx !== -1 && lastSearchIdx > lastReplaceIdx) {
                                const lastSepIdx = buffer.lastIndexOf('=======');
                                if (lastSepIdx < lastSearchIdx) {
                                    buffer += '\n=======\n';
                                }
                                buffer += '\n>>>>>>> REPLACE';
                            }

                            const fileOpenCount = (buffer.match(/<file\b[^>]*>/gi) || []).length;
                            const fileCloseCount = (buffer.match(/<\/file>/gi) || []).length;
                            if (fileOpenCount > fileCloseCount) {
                                buffer += '\n';
                            }

                            const fenceMatches = buffer.match(/```/g) || [];
                            if (fenceMatches.length % 2 !== 0) {
                                buffer += '\n```';
                            }

                            renderMessageContent(msgId, buffer, true);
                        }
                    });
                    syncExpansionBlocks();

                    // Remove any leftover "Streaming..." badges and re-enable apply buttons
                    document.querySelectorAll('.file-stream-indicator').forEach(el => el.remove());
                    document.querySelectorAll('.file-mutation-card').forEach((card: any) => {
                        const applyBtn = card.querySelector('.apply-mutation-btn') as HTMLButtonElement;
                        if (applyBtn && applyBtn.disabled && applyBtn.innerHTML.includes('spin')) {
                            applyBtn.disabled = false;
                            applyBtn.style.opacity = '1';
                            const isPatch = card.dataset.action === 'patch' || card.dataset.rawCode?.includes('SEARCH');
                            const isApplied = card.classList.contains('applied');
                            applyBtn.innerHTML = isApplied 
                                ? '<i class="codicon codicon-check"></i>' 
                                : `<i class="codicon ${isPatch ? 'codicon-arrow-swap' : 'codicon-tools'}"></i>`;
                            applyBtn.title = isApplied ? 'Successfully applied' : (isPatch ? 'Review Diff & Apply Patch' : 'Apply File Content');
                        }
                    });
                }
                if (message.isGenerating) {
                    document.querySelectorAll('.lollms-continue-turn-btn').forEach(el => el.remove());
                }
                // Forward flags to the UI renderer
                setGeneratingState(
                    message.isGenerating, 
                    message.statusText, 
                    message.showRaiseHand, 
                    message.buttonLabel
                );
                break;
            case 'updateGenerationMetrics':
                const metricsEl = document.getElementById('generating-metrics');
                const tpsEl = document.getElementById('metrics-tps');
                const countEl = document.getElementById('metrics-count');
                if (message.reset) {
                    if (metricsEl) metricsEl.style.display = 'none';
                    if (tpsEl) tpsEl.textContent = '0.0';
                    if (countEl) countEl.textContent = '0';
                    return;
                }
                if (metricsEl) metricsEl.style.display = 'flex';
                if (tpsEl && message.tps) tpsEl.textContent = message.tps;
                if (countEl && message.count) countEl.textContent = message.count;
                break;
            case 'updateContext':
                if (Array.isArray(message.files)) {
                    if (!state.fileTokensMap) state.fileTokensMap = {};
                    if (!state.fileMtimeMap) state.fileMtimeMap = {};
                    if (!(window as any).lazyFilesRegistry) (window as any).lazyFilesRegistry = new Map();
                    if (message.files.length === 0) {
                        state.fileTokensMap = {};
                        state.fileMtimeMap = {};
                        (window as any).lazyFilesRegistry = new Map();
                    } else {
                        message.files.forEach((f: any) => {
                            if (f && typeof f === 'object' && f.path) {
                                if (f.tokens) state.fileTokensMap[f.path] = f.tokens;
                                else if (f.bytes) state.fileTokensMap[f.path] = Math.ceil(f.bytes / 3.5);
                                if (f.mtime) state.fileMtimeMap[f.path] = f.mtime;
                                (window as any).lazyFilesRegistry.set(f.path, f);
                            }
                        });
                    }
                }
                if (message.mutedFiles) state.mutedFiles = message.mutedFiles;
                if (message.mutedTools) state.mutedTools = message.mutedTools;
                if (message.mutedSkills) state.mutedSkills = message.mutedSkills;
                if (message.mutedDiagrams) state.mutedDiagrams = message.mutedDiagrams;
                if (message.projectTree && state.lastContextData) {
                    (state.lastContextData as any).projectTree = message.projectTree;
                }
                if (message.governorReport !== undefined && state.lastContextData) {
                    state.lastContextData.governorReport = message.governorReport;
                }
                if (Array.isArray(message.workspaceFiles)) {
                    state.workspaceFiles = message.workspaceFiles;
                }

                updateContext(
                    message.context, 
                    message.files, 
                    message.skills, 
                    message.tools, 
                    message.diagrams, 
                    message.briefing, 
                    message.selections, 
                    message.mutedFiles,
                    message.mutedTools,
                    message.mutedSkills,
                    message.mutedDiagrams,
                    message.projectTree,
                    message.governorReport
                );
                if (dom.wizardModal && dom.wizardModal.classList.contains('visible') && Array.isArray(message.files)) {
                    import('./ui.js').then(ui => {
                        const mtimeMap = (state as any).fileMtimeMap || {};
                        const prevByPath = new Map(ui.wizardCandidateFiles.map(cf => [cf.path.toLowerCase(), cf]));
                        const nextFiles: any[] = [];
                        for (const f of message.files) {
                            const rawPath = (typeof f === 'string' ? f : (f?.path || '')).replace(/\\/g, '/').trim();
                            if (!rawPath) continue;
                            if (nextFiles.some(existing => ui.areWizardPathsEqual(existing.path, rawPath))) continue;
                            const prev = prevByPath.get(rawPath.toLowerCase());
                            const fileName = rawPath.split('/').pop() || rawPath;
                            const dirName = rawPath.includes('/') ? rawPath.substring(0, rawPath.lastIndexOf('/')) : '';
                            const tokens = (typeof f === 'object' && f.tokens) ? f.tokens : (prev?.tokens || state.fileTokensMap?.[rawPath] || Math.ceil((f.bytes || 1000) / 3.5));
                            const bytes = (typeof f === 'object' && f.bytes) ? f.bytes : (prev?.bytes || Math.round(tokens * 3.5));
                            const mtime = (typeof f === 'object' && f.mtime) ? f.mtime : (prev?.mtime || mtimeMap[rawPath] || 0);
                            const fileState = prev?.state || (typeof f === 'object' && f.state) || 'included';
                            const symbols = prev?.symbols || (typeof f === 'object' && Array.isArray(f.symbols) ? [...f.symbols] : undefined);
                            nextFiles.push({ path: rawPath, fileName, dirName, tokens, bytes, mtime, state: fileState, symbols });
                        }
                        const changed = nextFiles.length !== ui.wizardCandidateFiles.length ||
                            nextFiles.some((nf, idx) => !ui.areWizardPathsEqual(nf.path, ui.wizardCandidateFiles[idx]?.path || ''));
                        if (changed) {
                            ui.wizardCandidateFiles.length = 0;
                            ui.wizardCandidateFiles.push(...nextFiles);
                            ui.renderWizardFileList();
                        } else {
                            ui.updateWizardContextBar();
                        }
                    });
                }
                // updateContext() already refreshes badges cleanly
                // Only schedule background sync if generation is not actively streaming
                if (!state.isGenerating) {
                    if ((window as any)._syncTimer) clearTimeout((window as any)._syncTimer);
                    (window as any)._syncTimer = setTimeout(() => syncExpansionBlocks(), 800);
                }
                break;
            case 'updateContextDelta':
                {
                    const { action, files, skills, tools, briefing, selections, mutedFiles, mutedTools, mutedSkills, mutedDiagrams, projectTree, filePath, content, governorReport } = message;

                    if (action === 'sync_all') {
                        if (mutedFiles) state.mutedFiles = mutedFiles;
                        if (mutedTools) state.mutedTools = mutedTools;
                        if (mutedSkills) state.mutedSkills = mutedSkills;
                        if (mutedDiagrams) state.mutedDiagrams = mutedDiagrams;
                        if (Array.isArray(message.workspaceFiles)) {
                            state.workspaceFiles = message.workspaceFiles;
                        }

                        state.lastContextData = {
                            context: "",
                            files: files || [],
                            skills: skills,
                            tools: tools,
                            diagrams: [],
                            mutedFiles: mutedFiles || state.mutedFiles || [],
                            mutedTools: mutedTools || state.mutedTools || [],
                            mutedSkills: mutedSkills || state.mutedSkills || [],
                            mutedDiagrams: mutedDiagrams || state.mutedDiagrams || [],
                            projectTree: projectTree || (state.lastContextData as any)?.projectTree || "",
                            briefing: briefing,
                            selections: selections,
                            governorReport: governorReport !== undefined ? governorReport : state.lastContextData?.governorReport
                        };

                        if (!state.fileTokensMap) state.fileTokensMap = {};
                        if (!state.fileMtimeMap) state.fileMtimeMap = {};
                        if (Array.isArray(files)) {
                            files.forEach((f: any) => {
                                if (f && typeof f === 'object' && f.path) {
                                    if (f.tokens) state.fileTokensMap[f.path] = f.tokens;
                                    else if (f.bytes) state.fileTokensMap[f.path] = Math.ceil(f.bytes / 3.5);
                                    if (f.mtime) state.fileMtimeMap[f.path] = f.mtime;
                                }
                            });
                        }

                        // Store descriptors in our local view cache
                        (window as any).lazyFilesRegistry = new Map(files.map((f: any) => [typeof f === 'string' ? f : f.path, f]));

                        // Use the decoupled updater pathway
                        import('./messageRenderer.js').then(mRenderer => {
                            mRenderer.updateContext();
                        });

                        // Also sync Wizard Files & Context tab if open
                        if (dom.wizardModal && dom.wizardModal.classList.contains('visible') && Array.isArray(files)) {
                            import('./ui.js').then(ui => {
                                const mtimeMap = (state as any).fileMtimeMap || {};
                                const prevByPath = new Map(ui.wizardCandidateFiles.map(cf => [cf.path.toLowerCase(), cf]));
                                const nextFiles: any[] = [];
                                for (const f of files) {
                                    const rawPath = (typeof f === 'string' ? f : (f?.path || '')).replace(/\\/g, '/').trim();
                                    if (!rawPath) continue;
                                    if (nextFiles.some(existing => ui.areWizardPathsEqual(existing.path, rawPath))) continue;
                                    const prev = prevByPath.get(rawPath.toLowerCase());
                                    const fileName = rawPath.split('/').pop() || rawPath;
                                    const dirName = rawPath.includes('/') ? rawPath.substring(0, rawPath.lastIndexOf('/')) : '';
                                    const tokens = (typeof f === 'object' && f.tokens) ? f.tokens : (prev?.tokens || state.fileTokensMap?.[rawPath] || Math.ceil((f.bytes || 1000) / 3.5));
                                    const bytes = (typeof f === 'object' && f.bytes) ? f.bytes : (prev?.bytes || Math.round(tokens * 3.5));
                                    const mtime = (typeof f === 'object' && f.mtime) ? f.mtime : (prev?.mtime || mtimeMap[rawPath] || 0);
                                    const fileState = prev?.state || (typeof f === 'object' && f.state) || 'included';
                                    const symbols = prev?.symbols || (typeof f === 'object' && Array.isArray(f.symbols) ? [...f.symbols] : undefined);
                                    nextFiles.push({ path: rawPath, fileName, dirName, tokens, bytes, mtime, state: fileState, symbols });
                                }
                                const changed = nextFiles.length !== ui.wizardCandidateFiles.length ||
                                    nextFiles.some((nf, idx) => !ui.areWizardPathsEqual(nf.path, ui.wizardCandidateFiles[idx]?.path || ''));
                                if (changed) {
                                    ui.wizardCandidateFiles.length = 0;
                                    ui.wizardCandidateFiles.push(...nextFiles);
                                    ui.renderWizardFileList();
                                } else {
                                    ui.updateWizardContextBar();
                                }
                            });
                        }
                    } else if (action === 'lazy_load_file') {
                        const registry = (window as any).lazyFilesRegistry;
                        if (registry && registry.has(filePath)) {
                            const cachedFile = registry.get(filePath);
                            cachedFile.content = content;
                            cachedFile.hasContent = true;
                        }

                        // Robust case-insensitive DOM pane resolution
                        const targetDomId = `lazy-pane-${filePath.replace(/[^a-zA-Z0-9]/g, '_')}`;
                        let pane = document.getElementById(targetDomId);

                        if (!pane) {
                            const normSearch = filePath.replace(/\\/g, '/').toLowerCase();
                            const matchingAccordion = Array.from(document.querySelectorAll('.lazy-file-accordion')).find((acc: any) => {
                                const p = (acc.dataset.path || '').replace(/\\/g, '/').toLowerCase();
                                return p === normSearch || p.endsWith('/' + normSearch) || normSearch.endsWith('/' + p);
                            });
                            if (matchingAccordion) {
                                pane = matchingAccordion.querySelector('.lazy-file-pane');
                            }
                        }

                        if (pane) {
                            const ext = filePath.split('.').pop() || 'plaintext';
                            const escapedCode = String(content || '')
                                .replace(/&/g, "&amp;")
                                .replace(/</g, "&lt;")
                                .replace(/>/g, "&gt;");

                            pane.innerHTML = `
                                <pre style="margin:0; padding:10px; background:var(--vscode-editor-background); border:1px solid var(--vscode-widget-border); border-radius:4px; max-height:420px; overflow:auto; font-family:var(--vscode-editor-font-family); font-size:11.5px; line-height:1.45;"><code class="language-${ext}">${escapedCode}</code></pre>
                            `;

                            const codeEl = pane.querySelector('code');
                            if (codeEl && (window as any).Prism) {
                                (window as any).Prism.highlightElement(codeEl);
                            }
                        }
                    }
                }
                break;
            case 'updateDiscussionSkillsMetadata':
                if (state.lastContextData) {
                    state.lastContextData.skillIds = message.skillIds;
                    // Trigger a re-render of the context header specifically
                    import('./messageRenderer.js').then(m => m.updateContext(
                        state.lastContextData!.context, 
                        state.lastContextData!.files, 
                        state.lastContextData!.skills,
                        state.lastContextData!.diagrams,
                        state.lastContextData!.briefing
                    ));
                }
                break;
            case 'displayPlan':
                displayPlan(message.plan);
                break;

            case 'updateUserPreferenceProfiles':
                if (message.userPreferenceProfiles) {
                    (state as any).userPreferenceProfiles = message.userPreferenceProfiles;
                    // Refresh wizard preferences dropdown if visible
                    const prefSelect = document.getElementById('wizard-preferences-profile') as HTMLSelectElement;
                    if (prefSelect) {
                        prefSelect.innerHTML = message.userPreferenceProfiles.map((p: any) => 
                            `<option value="${p.id}">${p.name}</option>`
                        ).join('') + `<option value="custom">✏️ Custom Preferences</option>`;
                    }
                    // Refresh discussion settings preferences dropdown if visible
                    const capPrefSelect = document.getElementById('cap-preferences-profile') as HTMLSelectElement;
                    if (capPrefSelect) {
                        capPrefSelect.innerHTML = message.userPreferenceProfiles.map((p: any) => 
                            `<option value="${p.id}">${p.name}</option>`
                        ).join('') + `<option value="custom">✏️ Custom Preferences</option>`;
                    }
                }
                break;

            case 'openNewDiscussionWizard':
                if (Array.isArray(message.workspaceFiles)) {
                    state.workspaceFiles = message.workspaceFiles;
                }
                openNewDiscussionWizard(message.selections || [], message.files, message.mutedFiles);
                break;
            case 'openGovernorFilterModal':
                import('./ui.js').then(ui => ui.openGovernorFilterModal());
                break;
            case 'governorRoundProgress':
                {
                    const roundCountEl = document.getElementById('gov-round-count');
                    if (roundCountEl) {
                        roundCountEl.textContent = `Round ${message.round} / ${message.maxRounds}`;
                        roundCountEl.style.color = 'var(--vscode-charts-orange)';
                        roundCountEl.style.fontWeight = 'bold';
                    }
                    const stepInd = document.getElementById('gov-step-indicator');
                    const stepTxt = document.getElementById('gov-step-text');
                    if (stepInd && stepTxt) {
                        stepInd.style.display = 'flex';
                        stepTxt.textContent = message.status || `Round ${message.round}/${message.maxRounds}: Exploring codebase...`;
                    }
                }
                break;
            case 'governorStreamChunk':
                {
                    import('./ui.js').then(ui => {
                        (ui as any).streamGovernorChunk(message.round, message.maxRounds, message.chunk, message.fullText, message.messageId);
                    });
                }
                break;
            case 'governorDiscoveryAction':
                {
                    import('./ui.js').then(ui => {
                        (ui as any).appendGovernorDiscoveryStep(message.action);
                    });
                }
                break;
            case 'governorFilterResult':
                {
                    import('./ui.js').then(ui => {
                        (ui as any).setGovernorRunningState(false);
                    });

                    const stepInd = document.getElementById('gov-step-indicator');
                    if (stepInd) stepInd.style.display = 'none';

                    const roundCountEl = document.getElementById('gov-round-count');

                    if (message.cancelled) {
                        if (roundCountEl) {
                            roundCountEl.textContent = 'Cancelled by user';
                            roundCountEl.style.color = 'var(--vscode-charts-orange)';
                            roundCountEl.style.fontWeight = 'normal';
                        }
                        import('./ui.js').then(ui => {
                            ui.appendGovernorMessage('assistant', `✋ **Governor Exploration Halted**\nGeneration stopped by user.`);
                        });
                        break;
                    }

                    if (roundCountEl) {
                        const rUsed = message.roundsUsed || 1;
                        const rMax = message.maxRounds || 20;
                        roundCountEl.textContent = `Completed (${rUsed} round${rUsed === 1 ? '' : 's'})`;
                        roundCountEl.style.color = 'var(--vscode-charts-green)';
                        roundCountEl.style.fontWeight = 'normal';
                    }

                    if (message.error) {
                        import('./ui.js').then(ui => {
                            ui.appendGovernorMessage('assistant', `❌ **Connection Error**: ${message.error}\n\nPlease verify that your LLM server (Ollama, LoLLMs, etc.) is running and the selected model is loaded.`);
                        });
                        if (roundCountEl) {
                            roundCountEl.textContent = 'Server Offline';
                            roundCountEl.style.color = 'var(--vscode-charts-red)';
                            roundCountEl.style.fontWeight = 'bold';
                        }
                        break;
                    }

                    const studioState = (window as any).governorStudioState;
                    if (studioState) {
                        const newMuted = Array.isArray(message.mutedFiles) ? message.mutedFiles : [];
                        studioState.mutedSet = new Set(newMuted.map((m: string) => m.replace(/\\/g, '/').toLowerCase().trim()));

                        // Register any newly added or kept files into the studio candidate list
                        const allDiscovered = Array.from(new Set([...(message.addedFiles || []), ...(message.keptFiles || [])]));
                        allDiscovered.forEach((p: string) => {
                            const norm = p.replace(/\\/g, '/');
                            const exists = studioState.candidateFiles.some((cf: any) => cf.path.toLowerCase() === norm.toLowerCase());
                            if (!exists) {
                                const fileName = norm.split('/').pop() || norm;
                                const dirName = norm.includes('/') ? norm.substring(0, norm.lastIndexOf('/')) : '';
                                studioState.candidateFiles.push({
                                    path: norm,
                                    fileName,
                                    dirName,
                                    tokens: 500,
                                    bytes: 1800
                                });
                            }
                            if (message.addedFiles?.includes(p)) {
                                studioState.newAddedFiles?.add(norm.toLowerCase().trim());
                            }
                        });

                        import('./ui.js').then(ui => {
                            ui.appendGovernorMessage('assistant', message.rationale || 'Context evaluation complete.', {
                                discoverySteps: message.discoverySteps,
                                advice: message.advice,
                                signatures: message.signatures,
                                rationale: message.rationale
                            });
                            ui.governorStudioState.history.push({
                                role: 'assistant',
                                text: message.rationale || 'Decision rendered.',
                                advice: message.advice,
                                signatures: message.signatures,
                                discoverySteps: message.discoverySteps
                            });
                            ui.renderGovernorFileList();
                        });
                    }

                    if (message.presets) {
                        (state as any).visibilityPresets = message.presets;
                        try {
                            localStorage.setItem('lollms_saved_mute_patterns', JSON.stringify(message.presets));
                        } catch {}
                    }

                    import('./ui.js').then(ui => {
                        if (typeof (ui as any).refreshVisibilityPresetsDropdowns === 'function') {
                            (ui as any).refreshVisibilityPresetsDropdowns(message.presets);
                        }
                    });
                }
                break;

            case 'governorWizardSelectionApplied':
                {
                    state.wizardMutedFiles = Array.isArray(message.mutedFiles) ? [...message.mutedFiles] : [];
                    const addedList = Array.isArray(message.addedFiles) ? message.addedFiles : [];
                    import('./ui.js').then(ui => {
                        if (addedList.length > 0) {
                            addedList.forEach((p: string) => {
                                const norm = p.replace(/\\/g, '/');
                                const exists = ui.wizardCandidateFiles.some(cf => cf.path.toLowerCase() === norm.toLowerCase());
                                if (!exists) {
                                    const fileName = norm.split('/').pop() || norm;
                                    const dirName = norm.includes('/') ? norm.substring(0, norm.lastIndexOf('/')) : '';
                                    ui.wizardCandidateFiles.push({
                                        path: norm,
                                        fileName,
                                        dirName,
                                        tokens: 500,
                                        bytes: 1800,
                                        mtime: Date.now()
                                    });
                                }
                            });
                        }
                        ui.wizardMutedSet.clear();
                        ui.setWizardFilesMuted(message.mutedFiles || [], true);
                        ui.renderWizardFileList();
                    });
                    const statusEl = document.getElementById('wizard-governor-status');
                    const statusText = document.getElementById('wizard-governor-status-text');
                    if (statusEl && statusText) {
                        statusEl.style.display = 'flex';
                        const totalCandidates = (window as any).governorStudioState?.candidateFiles?.length || 0;
                        const mutedCount = (message.mutedFiles || []).length;
                        statusText.textContent = `Librarian applied: ${Math.max(0, totalCandidates - mutedCount)} active, ${mutedCount} muted.`;
                    }
                }
                break;
            case 'updateVisibilityPresets':
                {
                    if (message.presets) {
                        (state as any).visibilityPresets = message.presets;
                        try {
                            localStorage.setItem('lollms_saved_mute_patterns', JSON.stringify(message.presets));
                        } catch {}
                        import('./ui.js').then(ui => {
                            if (typeof (ui as any).refreshVisibilityPresetsDropdowns === 'function') {
                                (ui as any).refreshVisibilityPresetsDropdowns(message.presets);
                            }
                        });
                    }
                }
                break;
            case 'visibilityPresetApplied':
                {
                    if (message.caller === 'wizard') {
                        state.wizardMutedFiles = Array.isArray(message.mutedFiles) ? [...message.mutedFiles] : [];
                        import('./ui.js').then(ui => {
                            ui.wizardMutedSet.clear();
                            ui.setWizardFilesMuted(state.wizardMutedFiles || [], true);
                            ui.renderWizardFileList();
                        });
                        const statusEl = document.getElementById('wizard-governor-status');
                        const statusText = document.getElementById('wizard-governor-status-text');
                        if (statusEl && statusText) {
                            statusEl.style.display = 'flex';
                            statusText.textContent = `Preset "${message.name}" applied: ${message.mutedFiles?.length || 0} muted.`;
                        }
                        state.governorCaller = 'chat';
                        break;
                    }

                    if (Array.isArray(message.mutedFiles)) {
                        state.mutedFiles = [...message.mutedFiles];
                        if (state.lastContextData) {
                            state.lastContextData.mutedFiles = [...message.mutedFiles];
                        }
                        updateContext();
                    }
                }
                break;
            case 'showDiscussionLoader':
                {
                    const overlay = document.getElementById('discussion-loading-overlay');
                    const titleEl = document.getElementById('discussion-loading-title');
                    if (titleEl && message.title) titleEl.textContent = message.title;
                    if (overlay) overlay.classList.add('visible');
                }
                break;
            case 'hideDiscussionLoader':
                {
                    const overlay = document.getElementById('discussion-loading-overlay');
                    if (overlay) overlay.classList.remove('visible');
                }
                break;
            case 'renderLlmHistoryView':
                {
                    state.isLlmHistoryView = true;
                    if (dom.chatMessagesContainer) {
                        Array.from(dom.chatMessagesContainer.children).forEach(child => {
                            if (child.id !== 'message-insertion-controls') {
                                child.remove();
                            }
                        });
                    }
                    if (Array.isArray(message.messages)) {
                        message.messages.forEach((msg: any) => {
                            try {
                                addMessage(msg, true, { skipScroll: true });
                            } catch (e) {
                                console.error("Error adding LLM history message:", e);
                            }
                        });
                    }
                    updateBadges();
                }
                break;
            case 'loadDiscussion':
                {
                    state.isLlmHistoryView = false;
                    if (message.workspaceFolders) {
                        (window as any).workspaceFolders = message.workspaceFolders;
                        (state as any).workspaceFolders = message.workspaceFolders;
                    }
                    if (message.currentModel) {
                        state.currentModelName = message.currentModel;
                    }
                    if (message.lastTokenMetrics) {
                        state.lastTokenMetrics = {
                            totalTokens: message.lastTokenMetrics.total,
                            contextSize: message.lastTokenMetrics.contextSize,
                            isApproximate: false,
                            segments: message.lastTokenMetrics.segments
                        };
                    }
                    if (message.currentTemperature !== undefined && message.currentTemperature !== null) {
                        if (dom.tempSlider) {
                            dom.tempSlider.value = message.currentTemperature.toString();
                            if (dom.tempValDisplay) dom.tempValDisplay.textContent = dom.tempSlider.value;
                        }
                    }
                    if (message.currentMaxTokens !== undefined && message.currentMaxTokens !== null) {
                        if (dom.maxTokensSlider) {
                            dom.maxTokensSlider.value = message.currentMaxTokens.toString();
                            if (dom.maxTokensValDisplay) dom.maxTokensValDisplay.textContent = dom.maxTokensSlider.value;
                        }
                    }
                    if (message.currentReasoningEffort) {
                        if (dom.reasoningEffortSelector) dom.reasoningEffortSelector.value = message.currentReasoningEffort;
                        if (dom.capReasoningEffort) dom.capReasoningEffort.value = message.currentReasoningEffort;
                    }
                    if (dom.attachmentsContainer) dom.attachmentsContainer.innerHTML = '';
                    if (dom.chatMessagesContainer) {
                        Array.from(dom.chatMessagesContainer.children).forEach(child => {
                            if (child.id !== 'message-insertion-controls') {
                                child.remove();
                            }
                        });
                    }
                    if(message.isInspectorEnabled !== undefined) {
                        state.isInspectorEnabled = message.isInspectorEnabled;
                    }
                    state.appliedState = message.appliedState || {};
                    if (Array.isArray(message.mutedFiles)) {
                        state.mutedFiles = [...message.mutedFiles];
                    }
                    if (message.agentProfiles) {
                        state.agentProfiles = message.agentProfiles;
                    }
                    if (message.userPreferenceProfiles) {
                        (state as any).userPreferenceProfiles = message.userPreferenceProfiles;
                    }
                    if (message.profiles) {
                        state.profiles = message.profiles;
                    }
                    if (message.visibilityPresets) {
                        (state as any).visibilityPresets = message.visibilityPresets;
                        try {
                            localStorage.setItem('lollms_saved_mute_patterns', JSON.stringify(message.visibilityPresets));
                        } catch {}
                    }

                    // Restore Agent Mode UI state (Red vs Blue)
                    if (message.agentMode !== undefined && state.capabilities) {
                        state.capabilities.agentMode = message.agentMode;
                        updateBadges(); // This refreshes the HUD and applies theme classes
                        import('./ui.js').then((ui: any) => {
                            try { ui.syncAgentModeUI?.(message.agentMode); } catch { /* best-effort */ }
                        });
                    }

                    let hasChatContent = false;
                    if (Array.isArray(message.messages)) {
                        message.messages.forEach((msg: any) => {
                            try {
                                addMessage(msg, true, { skipScroll: true });
                                if ((msg.role === 'user' || msg.role === 'assistant') && (!msg.id || !msg.id.startsWith('attachment_'))) {
                                    hasChatContent = true;
                                }
                            } catch (e) {
                                console.error("Error adding message:", e);
                            }
                        });
                    }
                    if (dom.welcomeMessage) {
                        dom.welcomeMessage.style.display = hasChatContent ? 'none' : 'block';
                    }

                    if (message.initialPrompt !== undefined && message.initialPrompt !== null) {
                        if (dom.messageInput) {
                            dom.messageInput.value = message.initialPrompt;
                            dom.messageInput.style.height = 'auto';
                            dom.messageInput.style.height = dom.messageInput.scrollHeight + 'px';
                            dom.messageInput.dispatchEvent(new Event('input', { bubbles: true }));
                            dom.messageInput.dispatchEvent(new Event('change', { bubbles: true }));
                            dom.messageInput.focus();
                        }
                    }
                    if (message.initialImages && Array.isArray(message.initialImages) && message.initialImages.length > 0) {
                        state.pendingImages = [...message.initialImages];
                        import('./ui.js').then(ui => ui.renderPendingImages());
                    }

                    if (dom.attachmentsContainer) {
                        const wrapper = dom.attachmentsContainer.closest('.special-zone-message');
                        if (wrapper) {
                            (wrapper as HTMLElement).style.display = dom.attachmentsContainer.children.length > 0 ? 'flex' : 'none';
                        }
                    }

                    // CRITICAL: Refresh badges after the fused container is rendered in the message stream
                    setTimeout(() => updateBadges(), 50);

                    setGeneratingState(false);

                   // PERSISTENCE FIX: After loading history, try to sync UI blocks. 
                    setTimeout(async () => {
                        const { syncExpansionBlocks } = await import('./ui.js');
                        syncExpansionBlocks();
                    }, 100);

                    // Webview-safe finish indicators: Always release the progress overlay once the discussion loads
                    setCalculatingTokens(false);
                    hideProjectLoader();

                    // Ensure body is visible and preload shield is dismissed
                    document.body.classList.add('webview-ready');
                    const preloader = document.getElementById('initial-webview-loader');
                    if (preloader) {
                        preloader.style.opacity = '0';
                        setTimeout(() => preloader.remove(), 250);
                    }

                    if (dom.messagesDiv) {
                        scrollMessagesToBottom(dom.messagesDiv);
                        requestAnimationFrame(() => scrollMessagesToBottom(dom.messagesDiv));
                        setTimeout(() => scrollMessagesToBottom(dom.messagesDiv), 50);
                        setTimeout(() => scrollMessagesToBottom(dom.messagesDiv), 200);
                    }
                    setTimeout(() => {
                        collapseAllLibrarianMessages();
                        const discOverlay = document.getElementById('discussion-loading-overlay');
                        if (discOverlay) discOverlay.classList.remove('visible');
                    }, 80);
                    }
                    break;

            case 'updateDiscussionCapabilities':
                const caps = message.capabilities;
                if (message.agentProfiles) {
                    state.agentProfiles = message.agentProfiles;
                }
                if (message.userPreferenceProfiles) {
                    (state as any).userPreferenceProfiles = message.userPreferenceProfiles;
                }
                if (message.profiles) {
                    state.profiles = message.profiles;
                }
                if (message.workspaceFolders) {
                    (window as any).workspaceFolders = message.workspaceFolders;
                    (state as any).workspaceFolders = message.workspaceFolders;
                }
                // Dynamic refresh of Wizard folders list if open
                if (dom.wizardModal?.classList?.contains('visible')) {
                    if (typeof renderWizardMatrix === 'function') {
                        renderWizardMatrix();
                    }
                }
                if (caps) {
                    const oldSettings = JSON.stringify(state.capabilities?.folderSettings || {});
                    state.capabilities = caps;

                    // Reactive matrix update if open
                    if (dom.matrixModal.classList.contains('visible')) {
                        const newSettings = JSON.stringify(caps.folderSettings || {});
                        if (oldSettings !== newSettings) {
                            renderWorkspaceMatrix();
                        }
                    }
                    


                    const userNameInput = document.getElementById('cap-userName') as HTMLInputElement;
                    if (userNameInput) {
                        userNameInput.value = caps.userName || '';
                    }
                    const userPrefInput = document.getElementById('cap-userPreferences') as HTMLTextAreaElement;
                    const prefProfileSelect = document.getElementById('cap-preferences-profile') as HTMLSelectElement;
                    const prefProfiles = (state as any).userPreferenceProfiles || [];
                    const activePrefProfileId = caps.userPreferenceProfileId || 'clean_craftsman';

                    if (prefProfileSelect && prefProfiles.length > 0) {
                        prefProfileSelect.innerHTML = prefProfiles.map((p: any) => 
                            `<option value="${p.id}" ${p.id === activePrefProfileId ? 'selected' : ''}>${p.name}</option>`
                        ).join('') + `<option value="custom" ${activePrefProfileId === 'custom' ? 'selected' : ''}>✏️ Custom Preferences</option>`;
                    }

                    if (userPrefInput) {
                        const matched = prefProfiles.find((p: any) => p.id === activePrefProfileId);
                        userPrefInput.value = caps.userPreferences || matched?.preferences || '';
                    }

                    if (dom.capForceFullCode) dom.capForceFullCode.checked = !!caps.forceFullCode;
                    const symbolModeCheck = document.getElementById('cap-enableSymbolMode') as HTMLInputElement;
                    if (symbolModeCheck) {
                        symbolModeCheck.checked = caps.enableSymbolMode !== false;
                    }
                    if (dom.capAllowFullFallback) dom.capAllowFullFallback.checked = caps.generationFormats?.fullFile !== false;
                    if (dom.capExplainCode) dom.capExplainCode.checked = caps.explainCode !== false;
                    if (dom.capAddPedagogicalInstruction) dom.capAddPedagogicalInstruction.checked = !!caps.addPedagogicalInstruction;
                    if (dom.capForceFullCodePath) dom.capForceFullCodePath.checked = !!caps.forceFullCodePath;

                    if (caps.generationFormats?.partialFormat) {
                        const radio = document.querySelector(`input[name="cap-partialFormat"][value="${caps.generationFormats.partialFormat}"]`) as HTMLInputElement;
                        if (radio) radio.checked = true;
                    }

                    if (dom.allowedFormats) {
                        if (dom.fmtFullFile) dom.fmtFullFile.checked = caps.allowedFormats.fullFile !== false;
                        if (dom.fmtInsert) dom.fmtInsert.checked = caps.allowedFormats.insert !== false;
                        if (dom.fmtReplace) dom.fmtReplace.checked = caps.allowedFormats.replace !== false;
                        if (dom.fmtDelete) dom.fmtDelete.checked = caps.allowedFormats.delete !== false;
                    }

                    if(dom.capFileRename) dom.capFileRename.checked = caps.fileRename;
                    if(dom.capFileDelete) dom.capFileDelete.checked = caps.fileDelete;
                    if(dom.capFileSelect) dom.capFileSelect.checked = caps.fileSelect;
                    if(dom.capFileReset) dom.capFileReset.checked = caps.fileReset;

                    if(dom.capImageGen) dom.capImageGen.checked = caps.imageGen;
                    if(dom.capEnableImages) dom.capEnableImages.checked = caps.enableImages !== false;
                    if(dom.capUseImageModeForDocs) dom.capUseImageModeForDocs.checked = !!caps.useImageModeForDocs;
                    if(dom.capWebSearch) dom.capWebSearch.checked = caps.webSearch;
                    if(dom.capDistillWebResults) dom.capDistillWebResults.checked = caps.distillWebResults;
                    if(dom.capAntiPromptInjection) dom.capAntiPromptInjection.checked = caps.antiPromptInjection !== false && caps.contextPoisoningGateEnabled !== false;
                    const gateModeSelect = document.getElementById('cap-contextPoisoningGateMode') as HTMLSelectElement;
                    if (gateModeSelect && caps.contextPoisoningGateMode) {
                        gateModeSelect.value = caps.contextPoisoningGateMode;
                    }
                    const gateLlmAuditCheck = document.getElementById('cap-contextPoisoningLlmAudit') as HTMLInputElement;
                    if (gateLlmAuditCheck) {
                        gateLlmAuditCheck.checked = !!caps.contextPoisoningLlmAudit;
                    }
                    if(dom.capSearchInCacheFirst) dom.capSearchInCacheFirst.checked = caps.searchInCacheFirst;
                    
                    if (caps.searchSources) {
                        const sources = ['google', 'ddg', 'searxng', 'arxiv', 'hal', 'crossref', 'europepmc', 'wikipedia', 'stackoverflow', 'mdn', 'youtube', 'github'];
                        sources.forEach(s => {
                            const el = document.getElementById(`src-${s}`) as HTMLInputElement;
                            if (el && caps.searchSources[s] !== undefined) el.checked = !!caps.searchSources[s];
                        });
                    }
                    
                    if(dom.capGitWorkflow) dom.capGitWorkflow.checked = caps.gitWorkflow;
                    if(dom.capIncludeGitInfo) dom.capIncludeGitInfo.checked = !!caps.includeGitInfo;

                    if(dom.modeFunMode) dom.modeFunMode.checked = caps.funMode;
                    
                    if (dom.capHerdMode) dom.capHerdMode.checked = caps.herdMode || false;
                    if (dom.capHerdRounds) dom.capHerdRounds.value = caps.herdRounds || 2;

                    const guiState = caps.guiState || { agentBadge: true, autoContextBadge: true, herdBadge: true };

                    if (dom.agentModeCheckbox) dom.agentModeCheckbox.checked = caps.agentMode;
                    if (dom.dynamicModeCheckbox) dom.dynamicModeCheckbox.checked = !!caps.dynamicMode;

                    const isAgent = caps.agentMode === true;
                    const isDynamic = caps.dynamicMode === true && !isAgent;
                    const isAssistant = !isAgent && !isDynamic;

                    const assistRadio = document.getElementById('modeAssistantRadio') as HTMLInputElement;
                    const dynRadio = document.getElementById('modeDynamicRadio') as HTMLInputElement;
                    const agRadio = document.getElementById('modeAgentRadio') as HTMLInputElement;

                    if (assistRadio) assistRadio.checked = isAssistant;
                    if (dynRadio) dynRadio.checked = isDynamic;
                    if (agRadio) agRadio.checked = isAgent;

                    // Sync separate protocol checkboxes
                    const debugCheck = document.getElementById('protoDebugCheckbox') as HTMLInputElement;
                    const verifierCheck = document.getElementById('protoVerifierCheckbox') as HTMLInputElement;
                    const testCheck = document.getElementById('protoTestCheckbox') as HTMLInputElement;
                    const docsCheck = document.getElementById('protoDocsCheckbox') as HTMLInputElement;
                    const gitCheck = document.getElementById('protoGitCheckbox') as HTMLInputElement;
                    const herdCheck = document.getElementById('protoHerdCheckbox') as HTMLInputElement;

                    if (debugCheck) debugCheck.checked = !!caps.debugMode;
                    if (verifierCheck) verifierCheck.checked = !!caps.verifierMode;
                    if (testCheck) testCheck.checked = !!caps.testMode;
                    if (docsCheck) docsCheck.checked = !!caps.documentationMode;
                    if (gitCheck) gitCheck.checked = caps.gitAutoWorkflow !== false;
                    if (herdCheck) herdCheck.checked = !!caps.herdMode;

                    const preciseTokenizationCheck = document.getElementById('cap-preciseTokenization') as HTMLInputElement;
                    if (preciseTokenizationCheck) {
                        preciseTokenizationCheck.checked = caps.preciseTokenization === true;
                    }

                    if (dom.tempSlider) {
                        const tempValue = (caps.temperature !== undefined && caps.temperature !== null) 
                            ? caps.temperature 
                            : 0.7;
                        dom.tempSlider.value = tempValue.toString();
                        if (dom.tempValDisplay) dom.tempValDisplay.textContent = dom.tempSlider.value;
                    }

                    if (dom.inputTempContainer && dom.toggleTempSliderBtn) {
                        const isTempEnabled = !!caps.enableTemperature;
                        dom.inputTempContainer.style.display = isTempEnabled ? 'flex' : 'none';
                        dom.toggleTempSliderBtn.classList.toggle('active', isTempEnabled);

                        // Also update modal toggle check if it is active
                        const modalTempCheck = document.getElementById('cap-enableTemperature') as HTMLInputElement;
                        if (modalTempCheck) {
                            modalTempCheck.checked = isTempEnabled;
                        }
                    }

                    if (dom.maxTokensSlider) {
                        const maxTokensValue = (caps.maxTokens !== undefined && caps.maxTokens !== null) 
                            ? caps.maxTokens 
                            : 4096;
                        dom.maxTokensSlider.value = maxTokensValue.toString();
                        if (dom.maxTokensValDisplay) dom.maxTokensValDisplay.textContent = dom.maxTokensSlider.value;
                    }

                    if (dom.inputMaxTokensContainer && dom.toggleMaxTokensSliderBtn) {
                        const isMaxTokensEnabled = !!caps.enableMaxTokens;
                        dom.inputMaxTokensContainer.style.display = isMaxTokensEnabled ? 'flex' : 'none';
                        dom.toggleMaxTokensSliderBtn.classList.toggle('active', isMaxTokensEnabled);

                        const modalMaxTokensCheck = document.getElementById('cap-enableMaxTokens') as HTMLInputElement;
                        if (modalMaxTokensCheck) {
                            modalMaxTokensCheck.checked = isMaxTokensEnabled;
                        }
                    }
                    if (dom.testModeCheckbox) dom.testModeCheckbox.checked = !!caps.testMode;
                    if (dom.docsModeCheckbox) dom.docsModeCheckbox.checked = !!caps.documentationMode;
                    if (dom.capClipboardRole) dom.capClipboardRole.value = caps.clipboardInsertRole || 'user';
                    const logPathsInput = document.getElementById('cap-monitoredLogPaths') as HTMLTextAreaElement;
                    if (logPathsInput) {
                        logPathsInput.value = (caps.monitoredLogPaths || []).join('\n');
                    }
                    
                    // Synchronize the generating overlay state if it exists
                    if (dom.generatingOverlay) {
                        dom.generatingOverlay.style.display = state.isGenerating ? 'flex' : 'none';
                        const raiseHandBtn = document.getElementById('raiseHandButton');
                        if (raiseHandBtn) {
                            // During a capability update, we hide the button unless the generating state is already active
                            raiseHandBtn.style.display = (state.isGenerating && caps.agentMode) ? 'flex' : 'none';
                        }
                    }

                    const langSelect = document.getElementById('modal-language') as HTMLSelectElement;
                    if (langSelect) langSelect.value = caps.language || 'auto';

                    const ttftInput = document.getElementById('modal-ttft-timeout') as HTMLInputElement;
                    if (ttftInput) ttftInput.value = (caps.ttftTimeout ?? 0).toString();

                    const interInput = document.getElementById('modal-inter-token-timeout') as HTMLInputElement;
                    if (interInput) interInput.value = (caps.interTokenTimeout ?? 0).toString();

                    const tempInput = document.getElementById('modal-temperature') as HTMLInputElement;
                    const tempVal = document.getElementById('modal-temperature-val');
                    if (tempInput) {
                        tempInput.value = (caps.temperature ?? 0.7).toString();
                        if (tempVal) tempVal.textContent = tempInput.value;
                    }

                    const modalTempCheck = document.getElementById('cap-enableTemperature') as HTMLInputElement;
                    const modalTempContainer = document.getElementById('modal-temperature-container');
                    if (modalTempCheck && modalTempContainer) {
                        modalTempCheck.checked = !!caps.enableTemperature;
                        modalTempContainer.style.display = caps.enableTemperature ? 'block' : 'none';
                    }

                    const maxTokensInput = document.getElementById('modal-max-tokens') as HTMLInputElement;
                    const maxTokensVal = document.getElementById('modal-max-tokens-val');
                    if (maxTokensInput) {
                        maxTokensInput.value = (caps.maxTokens ?? 4096).toString();
                        if (maxTokensVal) maxTokensVal.textContent = maxTokensInput.value;
                    }

                    const reasoningEffortInput = document.getElementById('cap-reasoningEffort') as HTMLSelectElement;
                    if (reasoningEffortInput && caps.reasoningEffort) {
                        reasoningEffortInput.value = caps.reasoningEffort;
                    }
                    if (dom.reasoningEffortSelector && caps.reasoningEffort) {
                        dom.reasoningEffortSelector.value = caps.reasoningEffort;
                    }

                    const modalMaxTokensCheck = document.getElementById('cap-enableMaxTokens') as HTMLInputElement;
                    const modalMaxTokensContainer = document.getElementById('modal-max-tokens-container');
                    if (modalMaxTokensCheck && modalMaxTokensContainer) {
                        modalMaxTokensCheck.checked = !!caps.enableMaxTokens;
                        modalMaxTokensContainer.style.display = caps.enableMaxTokens ? 'block' : 'none';
                    }

                    // Trigger a re-population of voices to ensure selection matches
                    if (typeof window.speechSynthesis.onvoiceschanged === 'function') {
                        (window.speechSynthesis.onvoiceschanged as any)();
                    }
                    if (dom.contextAggressionSelect) dom.contextAggressionSelect.value = caps.contextAggression || 'respect';
                    if (dom.herdModeCheckbox) dom.herdModeCheckbox.checked = caps.herdMode;

                    if (dom.herdConfigSection) {
                        dom.herdConfigSection.style.display = caps.herdMode ? 'block' : 'none';
                    }

                    const multiAgentCheck = document.getElementById('cap-multiAgentMode') as HTMLInputElement;
                    const multiAgentSection = document.getElementById('multi-agent-config-section');
                    const multiAgentRounds = document.getElementById('cap-multiAgentMaxRounds') as HTMLInputElement;
                    const multiAgentBuild = document.getElementById('cap-multiAgentBuildOnSite') as HTMLInputElement;
                    if (multiAgentCheck) multiAgentCheck.checked = !!caps.multiAgentMode;
                    if (multiAgentSection) multiAgentSection.style.display = caps.multiAgentMode ? 'block' : 'none';
                    if (multiAgentRounds) multiAgentRounds.value = String(caps.multiAgentMaxRounds || 5);
        const multiAgentParallel = document.getElementById('cap-multiAgentMaxParallel') as HTMLInputElement;
        if (multiAgentParallel) multiAgentParallel.value = String(caps.multiAgentMaxParallel || 3);
                    if (multiAgentBuild) multiAgentBuild.checked = !!caps.multiAgentBuildOnSite;
                    
                    const debugConfig = document.getElementById('debug-config-section');
                    if (debugConfig) {
                        debugConfig.style.display = caps.debugMode ? 'block' : 'none';
                    }

                    if (dom.capDebugMode) dom.capDebugMode.checked = !!caps.debugMode;
                    if (dom.capMaxDebugSteps) dom.capMaxDebugSteps.value = (caps.maxDebugSteps || 10).toString();

                    const sparqlCheck = document.getElementById('cap-sparqlEnabled') as HTMLInputElement;
                    if (sparqlCheck) sparqlCheck.checked = caps.sparqlEnabled !== false;

                    const grepCheck = document.getElementById('cap-grepEnabled') as HTMLInputElement;
                    if (grepCheck) grepCheck.checked = caps.grepEnabled !== false;

                    const projMemCheck = document.getElementById('cap-projectMemoryEnabled') as HTMLInputElement;
                    if (projMemCheck) projMemCheck.checked = caps.projectMemoryEnabled !== false;

                    const sparseModeCheck = document.getElementById('cap-sparseMode') as HTMLInputElement;
                    if (sparseModeCheck) sparseModeCheck.checked = !!caps.sparseMode;

                    const tokenEconCheck = document.getElementById('cap-tokenEconomyMode') as HTMLInputElement;
                    if (tokenEconCheck) tokenEconCheck.checked = !!caps.tokenEconomyMode;

                    const autoFixCheck = document.getElementById('cap-autoFix') as HTMLInputElement;
                    if (autoFixCheck) autoFixCheck.checked = caps.autoFix !== false;

                    const isAutoModeVal = caps.autoExecuteTools === true || (caps as any).autoMode === true;
                    const autoApplyCheck = document.getElementById('cap-autoApply') as HTMLInputElement;
                    if (autoApplyCheck) autoApplyCheck.checked = isAutoModeVal;
                    const autoModeCheck = document.getElementById('cap-autoExecuteTools') as HTMLInputElement;
                    if (autoModeCheck) autoModeCheck.checked = isAutoModeVal;

                    if (dom.activeToolsIndicator) {
                        dom.activeToolsIndicator.innerHTML = '';
                        if (caps.arxivSearch) {
                            dom.activeToolsIndicator.innerHTML += `<div class="active-tool-icon active" title="ArXiv Search Enabled"><i class="codicon codicon-book"></i></div>`;
                        }
                    }

                    if (dom.webSearchIndicator) {
                        dom.webSearchIndicator.style.display = caps.webSearch ? 'flex' : 'none';
                    }

                    // --- DEVELOPER DEBUG MENU ---
                    const config = (window as any).lollmsConfig; // We'll need to pass this in
                    if (config?.developer?.debugTools) {
                        const devGroup = document.createElement('div');
                        devGroup.className = 'badge-group';
                        devGroup.innerHTML = '<span class="dev-tool-badge">DEV</span>';
                        
                        const testBtn = document.createElement('button');
                        testBtn.className = 'mode-badge active clickable';
                        testBtn.style.background = 'var(--vscode-editorWidget-background)';
                        testBtn.innerHTML = '<i class="codicon codicon-beaker"></i> Tool Tester';
                        testBtn.onclick = () => {
                            vscode.postMessage({ command: 'requestAgentSettings' }); // To get tool list
                            // Logic to open a sub-modal for raw testing would go here
                        };

                        const bugBtn = document.createElement('button');
                        bugBtn.className = 'mode-badge active clickable';
                        bugBtn.style.background = 'var(--vscode-editorWidget-background)';
                        bugBtn.innerHTML = '<i class="codicon codicon-bug"></i> Report Bug';
                        bugBtn.onclick = () => {
                            vscode.postMessage({ command: 'requestDiagnosticReport' });
                        };

                        devGroup.appendChild(testBtn);
                        devGroup.appendChild(bugBtn);
                        container.appendChild(devGroup);
                    }

                    const govRange = document.getElementById('modal-governor-threshold') as HTMLInputElement;
                    const govLabel = document.getElementById('modal-governor-threshold-val');
                    if (govRange && govLabel) {
                        const threshold = caps.contextGovernorThreshold !== undefined ? caps.contextGovernorThreshold : 95;
                        govRange.value = threshold.toString();
                        govLabel.textContent = threshold + '%';
                        govRange.oninput = () => { govLabel.textContent = govRange.value + '%'; };
                    }

                    const govTargetRange = document.getElementById('modal-governor-target-threshold') as HTMLInputElement;
                    const govTargetLabel = document.getElementById('modal-governor-target-threshold-val');
                    if (govTargetRange && govTargetLabel) {
                        const targetThreshold = caps.contextGovernorTargetThreshold !== undefined ? caps.contextGovernorTargetThreshold : 70;
                        govTargetRange.value = targetThreshold.toString();
                        govTargetLabel.textContent = targetThreshold + '%';
                        govTargetRange.oninput = () => { govTargetLabel.textContent = govTargetRange.value + '%'; };
                    }

                    const govRoundsInput = document.getElementById('modal-governor-max-rounds') as HTMLInputElement;
                    if (govRoundsInput) {
                        govRoundsInput.value = (caps.contextGovernorMaxRounds || 10).toString();
                    }

                    const debateTurnsInput = document.getElementById('modal-librarian-debate-turns') as HTMLInputElement;
                    if (debateTurnsInput) {
                        debateTurnsInput.value = (caps.librarianDebateTurns || 2).toString();
                    }

                    const govCheck = null as HTMLInputElement | null; // Librarian removed.
                    const govSection = document.getElementById('governor-config-section');
                    if (govCheck && govSection) {
                        govCheck.addEventListener('change', () => {
                            govSection.style.display = govCheck.checked ? 'block' : 'none';
                        });
                    }

                    const permanentPruningCheck = document.getElementById('cap-contextGovernorPermanentPruning') as HTMLInputElement;
                    if (permanentPruningCheck) {
                        permanentPruningCheck.checked = !!caps.contextGovernorPermanentPruning;
                    }

                    const cropHistoryCheck = document.getElementById('cap-contextGovernorCropHistory') as HTMLInputElement;
                    if (cropHistoryCheck) {
                        cropHistoryCheck.checked = caps.contextGovernorCropHistory !== false;
                    }

                    const ignoreContextSizeCheck = document.getElementById('cap-ignoreContextSize') as HTMLInputElement;
                    if (ignoreContextSizeCheck) {
                        ignoreContextSizeCheck.checked = caps.ignoreContextSize === true;
                    }

                    updateBadges();
                    renderProfilesInModal();

                    // Phase-5: keep the agent chip in sync with modal-driven capability changes.
                    import('./ui.js').then((ui: any) => {
                        try { ui.syncAgentModeUI?.(caps.agentMode === true); } catch { /* best-effort */ }
                    });

                    // RE-RENDER Context Bubble border/buttons if context data exists
                    if (state.lastContextData) {
                        import('./messageRenderer.js').then(module => {
                            module.updateContext(
                                state.lastContextData!.context, 
                                state.lastContextData!.files, 
                                state.lastContextData!.skills
                            );
                        });
                    }
                }
                break;
            case 'updateGitRepoStatus':
                const isRepo = message.isRepo;
                if (dom.capGitWorkflow) {
                    dom.capGitWorkflow.disabled = !isRepo;
                    if (!isRepo && dom.capGitWorkflowContainer) {
                        dom.capGitWorkflowContainer.style.opacity = "0.5";
                        dom.capGitWorkflowContainer.title = "No Git repository detected";
                    } else if (dom.capGitWorkflowContainer) {
                        dom.capGitWorkflowContainer.style.opacity = "1";
                        dom.capGitWorkflowContainer.title = "Git Workflow (Auto-Branching)";
                    }
                }
                break;
            case 'updateThinkingMode':
                if (dom.thinkingIndicator) {
                    dom.thinkingIndicator.style.display = 'none';
                }
                break;
            case 'updateModelNameOnly':
                state.currentModelName = message.modelName;
                if (state.lastContextData) {
                    import('./messageRenderer.js').then(m => m.updateContext(state.lastContextData!.context, state.lastContextData!.files, state.lastContextData!.skills, state.lastContextData!.diagrams, state.lastContextData!.briefing));
                }
                break;

            case 'updateModels':
                if(dom.refreshModelsBtn) {
                    const icon = dom.refreshModelsBtn.querySelector('.codicon');
                    if(icon) icon.classList.remove('spin');
                }
                {
                    const wizardRefreshBtn = document.getElementById('wizard-refresh-models-btn') as HTMLButtonElement | null;
                    if (wizardRefreshBtn) {
                        const icon = wizardRefreshBtn.querySelector('.codicon');
                        if (icon) icon.classList.remove('spin');
                        wizardRefreshBtn.disabled = false;
                    }
                }
                if (message.currentModel) {
                    state.currentModelName = message.currentModel;
                }
                if (message.defaultModel) {
                    // Persist the config-level default model so the wizard can prioritize it.
                    (state as any).defaultModelName = message.defaultModel;
                }
                const incomingModels = Array.isArray(message.models) ? message.models : [];
                const existingModels = Array.isArray((state as any).models) ? (state as any).models : [];
                const models = (incomingModels.length === 0 && message.preserveOnEmpty && existingModels.length > 0)
                    ? existingModels
                    : incomingModels;
                (state as any).models = models;

                if (dom.modelSelector) {
                    dom.modelSelector.innerHTML = '<option value="">Default Model</option>';
                    const serverGroups = new Map<string, any[]>();
                    models.forEach((m: any) => {
                        const sName = m.server || 'Primary Server';
                        if (!serverGroups.has(sName)) serverGroups.set(sName, []);
                        serverGroups.get(sName)!.push(m);
                    });

                    serverGroups.forEach((modelsInServer, serverName) => {
                        const optGroup = document.createElement('optgroup');
                        // Native <select> cannot render SVG; use clean plain-text labels (no emojis).
                        optGroup.label = `${serverName} (${modelsInServer.length})`;
                        modelsInServer.forEach((m: any) => {
                            const option = document.createElement('option');
                            option.value = m.id;
                            option.dataset.hasVision = m.hasVision ? 'true' : 'false';
                            const rawName = m.id.includes('::') ? m.id.split('::')[1] : m.id;
                            option.textContent = rawName;
                            optGroup.appendChild(option);
                        });
                        dom.modelSelector.appendChild(optGroup);
                    });
                    // Robust value assignment: prefer an exact match, then a case-insensitive
                    // raw-name match, then finally the config default (never silently fall back to
                    // the first option when the active model is temporarily unavailable).
                    const normalizeModelKey = (v: string): string => {
                        const raw = String(v || '');
                        const idx = raw.indexOf('::');
                        return (idx >= 0 ? raw.substring(idx + 2) : raw).toLowerCase().trim();
                    };
                    const targetVal = message.currentModel || '';
                    const allOptions = Array.from(dom.modelSelector.options);
                    let chosenValue = '';
                    if (targetVal) {
                        const exact = allOptions.find(o => o.value === targetVal);
                        if (exact) {
                            chosenValue = exact.value;
                        } else {
                            const wantedRaw = normalizeModelKey(targetVal);
                            const rawMatch = allOptions.find(o => normalizeModelKey(o.value) === wantedRaw);
                            if (rawMatch) chosenValue = rawMatch.value;
                        }
                    }
                    if (!chosenValue && (state as any).defaultModelName) {
                        const wantedDefault = normalizeModelKey((state as any).defaultModelName);
                        const defMatch = allOptions.find(o => normalizeModelKey(o.value) === wantedDefault);
                        if (defMatch) chosenValue = defMatch.value;
                    }
                    if (!chosenValue && allOptions.length > 0) {
                        chosenValue = allOptions[0].value;
                    }
                    dom.modelSelector.value = chosenValue;

                    import('./ui.js').then(ui => {
                        if (typeof (ui as any).populateRepairModelSelect === 'function') {
                            (ui as any).populateRepairModelSelect(models, message.currentModel);
                        }
                        if (typeof (ui as any).populateWizardModelSelect === 'function') {
                            (ui as any).populateWizardModelSelect(models, message.currentModel);
                        }
                        if (typeof (ui as any).populateInterProjectModelSelect === 'function') {
                            (ui as any).populateInterProjectModelSelect(models, message.currentModel);
                        }
                    });
                    
                    updateBadges();
                    // Force refresh context header to sync model name
                    if (state.lastContextData) {
                        import('./messageRenderer.js').then(m => m.updateContext(state.lastContextData!.context, state.lastContextData!.files, state.lastContextData!.skills, state.lastContextData!.diagrams, state.lastContextData!.briefing));
                    }
                }
                break;
            case 'updatePersonalities':
                state.personalities = message.personalities || [];
                state.currentPersonalityId = message.currentPersonalityId || 'default_coder';
                if (dom.personalitySelector) {
                    dom.personalitySelector.value = message.currentPersonalityId;
                }
                // Refresh wizard persona dropdown if modal is open
                if (dom.wizardModal.classList.contains('visible')) {
                    import('./ui.js').then(ui => {
                        if (typeof (ui as any).populateWizardPersonalitySelect === 'function') {
                            (ui as any).populateWizardPersonalitySelect();
                        }
                    });
                }
                updateBadges();
                break;
            case 'tokenCalculationProgressText':
            case 'tokenCalculationStarted':
                if (dom.refreshContextBtn) dom.refreshContextBtn.style.display = 'none';
                if (dom.cancelTokensBtn) dom.cancelTokensBtn.style.display = 'inline-block';
                if (dom.contextLoadingSpinner) {
                    dom.contextLoadingSpinner.style.display = 'flex';
                    const text = dom.contextLoadingSpinner.querySelector('span');
                    if (text) text.textContent = message.text || 'Measuring context...';

                    const barContainer = document.getElementById('file-tree-progress-container');
                    if (barContainer) barContainer.style.display = 'none';
                }

                if (dom.tokenCountLabel) {
                    dom.tokenCountLabel.style.opacity = '0.85';
                    if (state.lastTokenMetrics && state.lastTokenMetrics.totalTokens > 0) {
                        const prevTotal = state.lastTokenMetrics.totalTokens.toLocaleString();
                        const prevSize = state.lastTokenMetrics.contextSize.toLocaleString();
                        dom.tokenCountLabel.textContent = `Tokens: ${prevTotal} / ${prevSize} (${message.text || 'Updating...'})`;
                    } else {
                        dom.tokenCountLabel.textContent = message.text || 'Tokens: Measuring context...';
                    }
                }

                if (dom.tokenProgressBar && !dom.tokenProgressBar.classList.contains('calculating')) {
                    dom.tokenProgressBar.classList.add('calculating');
                }
                break;
            case 'tokenCalculationProgress':
                {
                    // Background scouting/token calculation is internal — pulse green while running.
                    if (state.isGenerating) setHudActivityState('internal');
                    const barContainer = document.getElementById('file-tree-progress-container');
                    const bar = document.getElementById('file-tree-progress-bar');
                    if (barContainer && bar) {
                        barContainer.style.display = 'block';
                        bar.style.width = `${message.progress}%`;
                    }

                    // --- ACTIVE PROCESS STATUS OVERLAY (LOWER PANEL) ---
                    const scoutBarContainer = document.getElementById('fused-scout-loader-bar');
                    const scoutBarFill = document.getElementById('scout-progress-fill');
                    const scoutDetails = document.getElementById('scout-progress-details');
                    const scoutPercent = document.getElementById('scout-progress-percent');

                    if (scoutBarContainer && scoutBarFill && scoutDetails && scoutPercent) {
                        scoutBarContainer.style.display = 'flex';
                        scoutBarFill.style.width = `${message.progress}%`;
                        scoutPercent.textContent = `${Math.round(message.progress)}%`;

                        if (message.current && message.total) {
                            scoutDetails.textContent = `Scouting: ${message.current} / ${message.total} files [${message.fileName}]`;
                        } else if (message.status) {
                            scoutDetails.textContent = message.status;
                        }
                    }

                    // Dynamically update the active text labels during calculation with precise metrics
                    const label = document.getElementById('token-count-label');
                    const loaderText = document.getElementById('loading-files-text');

                    if (message.current && message.total) {
                        const progressStatus = `Processing: ${message.current} / ${message.total} files (${message.progress}%) [${message.fileName}]`;
                        if (label) {
                            label.textContent = progressStatus;
                            label.style.opacity = '1';
                        }
                        if (loaderText) {
                            loaderText.textContent = progressStatus;
                        }
                    } else if (message.status) {
                        const progressStatus = `${message.status} (${message.progress}%)`;
                        if (label) {
                            label.textContent = progressStatus;
                            label.style.opacity = '1';
                        }
                        if (loaderText) {
                            loaderText.textContent = progressStatus;
                        }
                    }
                }
                break;
            case 'tokenCalculationFinished':
                setCalculatingTokens(false);
                hideProjectLoader(); // Remove the big overlay when context is ready
                if (dom.tokenProgressBar && dom.tokenProgressBar.classList.contains('calculating')) {
                    dom.tokenProgressBar.classList.remove('calculating');
                }
                break;
            case 'showProjectLoader':
                showProjectLoader(message.projectName);
                break;
            case 'updateLoaderStatus':
                updateLoaderStatus(message.status, message.stats);
                break;
            case 'updateTokenProgress':
                state.lastTokenMetrics = {
                    totalTokens: message.totalTokens,
                    contextSize: message.contextSize,
                    isApproximate: message.isApproximate,
                    segments: message.segments
                };

                if (dom.tokenCountLabel) {
                    const { totalTokens, contextSize, error, isApproximate, folderStats, files } = message;

                    // LATE HYDRATION: Update global file list and sync existing UI blocks only if idle
                    if (files && state.lastContextData) {
                        state.lastContextData.files = files;
                        if (!state.fileTokensMap) state.fileTokensMap = {};
                        if (!state.fileMtimeMap) state.fileMtimeMap = {};
                        files.forEach((f: any) => {
                            if (f && typeof f === 'object' && f.path) {
                                if (f.tokens) state.fileTokensMap[f.path] = f.tokens;
                                else if (f.bytes) state.fileTokensMap[f.path] = Math.ceil(f.bytes / 3.5);
                                if (f.mtime) state.fileMtimeMap[f.path] = f.mtime;
                            }
                        });
                        if (!state.isGenerating) {
                            import('./ui.js').then(ui => ui.syncExpansionBlocks());
                        }
                    }

                    if (folderStats) {
                        state.matrixStats = folderStats;
                        // Reactive matrix update if open
                        if (dom.matrixModal.classList.contains('visible')) {
                            renderWorkspaceMatrix();
                        }
                    }

                    if (error) {
                        console.log("[Lollms Debug:Token] Setting token label to error state.");
                        dom.tokenCountLabel.textContent = `Tokens: ${error}`;
                        if (dom.tokenProgressBar) {
                            dom.tokenProgressBar.style.width = '100%';
                            dom.tokenProgressBar.className = 'token-progress-bar range-danger';
                        }
                    } else {
                        // Coerce null/undefined/NaN values to 0 to prevent interface rendering hangs
                        const normalizedTotal = (typeof totalTokens === 'number' && !isNaN(totalTokens)) ? totalTokens : 0;
                        const size = (contextSize > 0) ? contextSize : 128000;
                        const finalLabel = `${isApproximate ? 'Est. ' : ''}Tokens: ${normalizedTotal.toLocaleString()} / ${size.toLocaleString()}`;
                        console.log("[Lollms Debug:Token] Setting label text successfully to:", finalLabel);
                        dom.tokenCountLabel.textContent = finalLabel;

                        // Clean calculating class on new data load
                        if (dom.tokenProgressBar && dom.tokenProgressBar.classList.contains('calculating')) {
                            dom.tokenProgressBar.classList.remove('calculating');
                        }

                        // Pass segments to the progress bar
                        console.log("[Lollms Debug:Token] Injecting segments to updateProgressBar:", message.segments);
                        updateProgressBar(dom.tokenProgressContainer, normalizedTotal, size, message.segments);

                        // Visual indicator on label for overflow
                        if (normalizedTotal > size) {
                            dom.tokenCountLabel.style.color = 'var(--vscode-charts-red)';
                            dom.tokenCountLabel.style.fontWeight = 'bold';
                        } else {
                            dom.tokenCountLabel.style.color = '';
                            dom.tokenCountLabel.style.fontWeight = 'normal';
                        }
                    }
                } else {
                    console.error("[Lollms Debug:Token] CRITICAL: Label container #token-count-label was null in the DOM!");
                }
                break;
            case 'agentQuestion':
                // Phase-5: canonical dispatcher delegation to the Phase-3 inline-card renderer.
                // The messageRenderer module-level mini-listener also handles this message;
                // renderAgentQuestionCard is idempotent (data-agent-question-for guard), so
                // double-wiring is safe. Optional-chained dynamic call = no-op if absent.
                import('./messageRenderer.js').then((m: any) => {
                    try {
                        m.renderAgentQuestionCard?.(message.messageId, message.question, message.options, message.isAgentZone);
                    } catch { /* mini-listener remains the fallback owner */ }
                });
                break;
            case 'setAgentMode':
            case 'updateAgentMode': {
                const isActive: boolean = message.isActive ?? message.agentMode ?? false;
                if (state.capabilities) {
                    state.capabilities.agentMode = isActive;
                }
                updateBadges();
                if (dom.agentModeCheckbox) dom.agentModeCheckbox.checked = isActive;
                import('./ui.js').then((ui: any) => {
                    try { ui.syncAgentModeUI?.(isActive); } catch {}
                });
                if (!isActive) setGeneratingState(false);
                break;
            }
            case 'updateAgentSecurityState': {
                if (state.capabilities) {
                    if (message.level) state.capabilities.agentSecurityLevel = message.level;
                    if (message.mutationCount !== undefined) state.capabilities.agentMutationCount = message.mutationCount;
                }
                (state as any).agentMutationCount = message.mutationCount ?? (state as any).agentMutationCount ?? 0;
                updateBadges();
                break;
            }
            case 'error':
                setGeneratingState(false);
                document.querySelectorAll('.try-fix-failed-btn[data-requesting="true"]').forEach((b: any) => {
                    if (b._fixTimeoutId) {
                        clearTimeout(b._fixTimeoutId);
                        b._fixTimeoutId = undefined;
                    }
                    delete b.dataset.requesting;
                    const msgId = b.id?.replace(/^try-fix-failed-/, '');
                    if (msgId) checkAndSyncMessageAppliedState(msgId);
                });
                // Clear all active spinners in buttons
                document.querySelectorAll('.apply-btn .spinner').forEach(s => {
                    const btn = s.closest('button');
                    if (btn) {
                        btn.disabled = false;
                        btn.innerHTML = btn.dataset.originalHtml || '<i class="codicon codicon-tools"></i>';
                    }
                });
                // Also reset the git button if it was loading
                if (dom.stagingNextBtn) {
                    dom.stagingNextBtn.disabled = false;
                    dom.stagingNextBtn.innerHTML = dom.stagingNextBtn.dataset.originalText || 'Next (Generate Message)';
                }
                addMessage({ id: 'error_' + Date.now(), role: 'system', content: '❌ Error: ' + message.content }, true);
                break;
            case 'setInputText':
                if (dom.messageInput) {
                    dom.messageInput.value = message.text || '';
                    dom.messageInput.style.height = 'auto';
                    dom.messageInput.style.height = dom.messageInput.scrollHeight + 'px';
                    dom.messageInput.dispatchEvent(new Event('input', { bubbles: true }));
                    dom.messageInput.dispatchEvent(new Event('change', { bubbles: true }));
                    dom.messageInput.focus();
                }
                if (Array.isArray(message.images) && message.images.length > 0) {
                    state.pendingImages = [...message.images];
                    import('./ui.js').then(ui => ui.renderPendingImages());
                }
                break;
            case 'forceScrollToBottom':
                if (dom.messagesDiv) {
                    scrollMessagesToBottom(dom.messagesDiv);
                    requestAnimationFrame(() => scrollMessagesToBottom(dom.messagesDiv));
                    setTimeout(() => scrollMessagesToBottom(dom.messagesDiv), 50);
                    setTimeout(() => scrollMessagesToBottom(dom.messagesDiv), 200);
                }
                break;
            case 'focusChatAndScrollToLast':
                {
                    const focusAndScroll = () => {
                        scrollMessagesToBottom(dom.messagesDiv);
                        window.focus();
                        dom.messageInput?.focus();
                    };
                    focusAndScroll();
                    requestAnimationFrame(focusAndScroll);
                    setTimeout(focusAndScroll, 60);
                }
                break;
            case 'imageGenerationResult':
                const genBtn = document.getElementById(message.buttonId) as HTMLButtonElement;
                // Find block by looking up from button if it exists, or searching by derived ID
                const block = genBtn ? genBtn.closest('.generation-block') as HTMLElement : null;
                const gallery = block?.querySelector('.image-results-gallery') as HTMLElement;

                if (genBtn) {
                    genBtn.disabled = false;
                    genBtn.innerHTML = '<span class="codicon codicon-sparkle"></span> Generate Version';
                    genBtn.classList.remove('processing');
                }

                const blockId = genBtn?.dataset.blockId;

                if (genBtn && gallery) {
                    // Reset button state for re-generation
                    genBtn.disabled = false;
                    genBtn.innerHTML = genBtn.dataset.paths !== undefined ? `<span class="codicon codicon-sparkle"></span> Generate New Version` : `<span class="codicon codicon-sparkle"></span> Generate`;


                    if (message.success) {
                        const block = genBtn ? genBtn.closest('.generation-block') as HTMLElement : document.getElementById(blockId);
                        const folder = (block?.querySelector('.asset-folder-input') as HTMLInputElement)?.value || "";
                        const name = (block?.querySelector('.asset-name-input') as HTMLInputElement)?.value || "";
                        const suggestedPath = (folder === '.' || !folder) ? name : `${folder}/${name}`;

                        const card = document.createElement('div');
                        card.className = 'staged-image-card version-card';
                        card.style.cssText = "width: 100%; height: 200px; position: relative; border: 2px solid var(--vscode-widget-border); border-radius: 8px; overflow: hidden; background: #000; transition: transform 0.2s;";

                        card.innerHTML = `
                            <div style="position: absolute; top: 5px; left: 5px; z-index: 10; background: rgba(0,0,0,0.6); color: white; padding: 2px 6px; border-radius: 4px; font-size: 9px; font-weight: bold;">
                                v${gallery.children.length + 1}
                            </div>
                            <img src="${message.webviewUri}" style="width: 100%; height: 100%; object-fit: contain; cursor: pointer;" title="Click to view full screen">
                            <div style="position: absolute; bottom: 0; left: 0; right: 0; background: linear-gradient(transparent, rgba(0,0,0,0.9)); padding: 8px 5px 5px 5px; display: flex; gap: 4px; transform: translateY(100%); transition: transform 0.2s;" class="card-controls">
                                <button class="code-action-btn apply-btn save-draft-btn" style="flex: 1; font-size: 10px; height: 22px;">
                                    <i class="codicon codicon-save"></i> Save
                                </button>
                                <button class="code-action-btn secondary-btn view-full-btn" style="width: 22px; height: 22px; padding: 0;">
                                    <i class="codicon codicon-screen-full"></i>
                                </button>
                                <button class="code-action-btn delete-btn discard-draft-btn" style="width: 22px; height: 22px; padding: 0; color: #ff4444;">
                                    <i class="codicon codicon-trash"></i>
                                </button>
                            </div>
                        `;

                        // Hover logic to show/hide controls
                        card.onmouseenter = () => card.querySelector('.card-controls')!.style.transform = 'translateY(0)';
                        card.onmouseleave = () => card.querySelector('.card-controls')!.style.transform = 'translateY(100%)';

                        // Full Screen View (Sovereign Zoom)
                        const viewFn = (e) => {
                            e.stopPropagation();
                            import('./ui.js').then(ui => {
                                ui.openSovereignZoom(message.webviewUri);
                            });
                        };
                        card.querySelector('img')!.onclick = viewFn;
                        const fullBtn = card.querySelector('.view-full-btn') as HTMLElement;
                        if (fullBtn) fullBtn.onclick = viewFn;

                        // Discard
                        (card.querySelector('.discard-draft-btn') as HTMLElement).onclick = () => card.remove();

                        // Save with LATEST UI PATHS
                        (card.querySelector('.save-draft-btn') as HTMLElement).onclick = () => {
                            const currentPath = (block?.querySelector('.asset-name-input') as HTMLInputElement)?.value;
                            const currentFolder = (block?.querySelector('.asset-folder-input') as HTMLInputElement)?.value;
                            const finalPath = (currentFolder === '.' || !currentFolder) ? currentPath : `${currentFolder}/${currentPath}`;
                            
                            vscode.postMessage({
                                command: 'saveDraftAsset',
                                params: { dataUri: message.webviewUri, suggestedPath: finalPath }
                            });
                        };

                        gallery.prepend(card);

                        // --- FIX: PERSISTENCE TRIGGER ---
                        // Notify the extension that a new draft version exists for this message
                        // so it can append an <image_result> tag to the persistent JSON.
                        vscode.postMessage({
                            command: 'updateMessage',
                            messageId: genBtn.dataset.messageId,
                            newContent: "APPEND_TAG:<image_result path=\"" + suggestedPath + "\" />"
                        });

                        card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                        } else {
                        // Error/Retry State
                        genBtn.innerHTML = `<span class="codicon codicon-refresh"></span> Retry Edit`;
                        genBtn.classList.add('delete-btn'); // Turn red
                        genBtn.classList.remove('apply-btn');
                        genBtn.disabled = false;
                        genBtn.title = `Error: ${message.error || 'Unknown server error'}`;
                        }
                        }
                        break;
            case 'showAgentSettings':
                {
                    const policies = state.capabilities?.toolPolicies || {};

                    // 1. Populate standard settings inputs
                    const maxStepsInp = document.getElementById('setting-maxSteps') as HTMLInputElement;
                    const maxRetriesInp = document.getElementById('setting-maxEditRetries') as HTMLInputElement;
                    if (maxStepsInp) maxStepsInp.value = message.settings.maxSteps;
                    if (maxRetriesInp) maxRetriesInp.value = message.settings.maxEditRetries;
                    const autoSwitchInp = document.getElementById('setting-autoProfileSwitch') as HTMLInputElement;
                    if (autoSwitchInp) autoSwitchInp.checked = !!message.settings.autoProfileSwitch;

                    // 2. Populate Mission Profile Dropdown
                    const profileSelect = document.getElementById('setting-activeProfile') as HTMLSelectElement;
                    if (message.allProfiles) {
                        profileSelect.innerHTML = message.allProfiles.map((p: any) => 
                            `<option value="${p.id}" ${p.id === message.settings.activeProfile ? 'selected' : ''}>${p.name}</option>`
                        ).join('');
                    }

                    const secLevelSelect = document.getElementById('setting-securityLevel') as HTMLSelectElement;
                    if (secLevelSelect) {
                        secLevelSelect.value = state.capabilities?.agentSecurityLevel || 'guarded';
                    }

                    // 3. Render the tools grid
                    renderAdvancedToolsList(message.allTools, policies);

                    // 4. Show the modal
                    if (dom.agentSettingsModal) {
                        dom.agentSettingsModal.classList.add('visible');
                    }
                }
                break;
            case 'showDiscussionSettings':
                {
                    console.log("[DEBUG:Handler] RECEIVED showDiscussionSettings", message);
                    state.capabilities = message.capabilities;
                    state.profiles = message.profiles;

                    if (message.workspaceFolders) {
                        (window as any).workspaceFolders = message.workspaceFolders;
                    }

                    // 1. Update the UI fields inside the modal first
                    console.log("[DEBUG:Handler] Triggering updateDiscussionCapabilities sync...");
                    const updateEvent = new MessageEvent('message', {
                        data: {
                            command: 'updateDiscussionCapabilities',
                            capabilities: message.capabilities,
                            profiles: message.profiles
                        }
                    });
                    window.dispatchEvent(updateEvent);

                    // 2. Force Modal Visibility
                    const modalId = 'discussion-tools-modal';
                    const modal = document.getElementById(modalId);
                    console.log("[DEBUG:Handler] Attempting to show modal with ID:", modalId, !!modal);

                    if (dom.discussionToolsModal) {
                        dom.discussionToolsModal.classList.add('visible');
                        dom.discussionToolsModal.style.setProperty('display', 'flex', 'important');
                        dom.discussionToolsModal.style.setProperty('visibility', 'visible', 'important');
                        dom.discussionToolsModal.style.setProperty('opacity', '1', 'important');
                    } else {
                        console.error("[DEBUG:Handler] FATAL: Discussion settings modal element not found in DOM!");
                        // Fallback: check if the dom.ts getter finds it
                        console.log("[DEBUG:Handler] dom.discussionToolsModal check:", !!dom.discussionToolsModal);
                    }
                }
                break;
            case 'updateStatus':
                if (dom.statusLabel && dom.statusText) {
                    dom.statusText.textContent = message.status;
                    const isReady = message.status.startsWith('Ready');
                    const isError = message.type === 'error' || message.status.includes('Error');

                    if (isError) {
                        dom.statusLabel.classList.add('error');
                    } else {
                        dom.statusLabel.classList.remove('error');
                    }

                    if (dom.statusSpinner) {
                        // Force hide spinner if status is Ready or Error
                        dom.statusSpinner.style.display = (isReady || isError) ? 'none' : 'block';
                    }

                    // Also hide the separate token loading spinner if it exists
                    if (isReady && dom.contextLoadingSpinner) {
                        dom.contextLoadingSpinner.style.display = 'none';
                    }

                    dom.statusLabel.classList.add('visible');
                    if (isReady) {
                        setTimeout(() => {
                            dom.statusLabel.classList.remove('visible');
                        }, 3000);
                    }
                }
                break;
            case 'filesStatusResult': {
                const { blockId, statuses } = message;
                if (!statuses) break;

                const blockEl = document.getElementById(blockId) || document.querySelector(`.context-expansion-block[data-block-id='${blockId}']`);
                const listContainer = document.getElementById(`list-${blockId}`) || blockEl?.querySelector('.expansion-file-list');

                if (listContainer) {
                    const items = listContainer.querySelectorAll('.expansion-file-item');
                    let allInContext = true;
                    let hasMuted = false;

                    items.forEach((item: any) => {
                        const pathSpan = item.querySelector('.file-label') || item.querySelector('span:last-child') || item;
                        const filePath = item.dataset.path?.trim() || pathSpan?.textContent?.trim();
                        if (!filePath) return;

                        const status = statuses[filePath];
                        item.classList.remove('status-in-context', 'status-not-in-context', 'status-not-exist', 'status-muted');

                        const icon = item.querySelector('.codicon');
                        let badge = item.querySelector('.muted-badge');

                        if (status === 'muted') {
                            allInContext = false;
                            hasMuted = true;
                            item.classList.add('status-muted');
                            item.style.color = 'var(--vscode-charts-orange, #ff9800)';
                            item.style.borderColor = 'var(--vscode-charts-orange, #ff9800)';
                            item.style.borderLeft = '4px solid var(--vscode-charts-orange, #ff9800)';
                            item.style.background = 'rgba(255, 152, 0, 0.1)';
                            if (icon) {
                                icon.className = 'codicon codicon-eye-closed';
                                icon.style.color = 'var(--vscode-charts-orange, #ff9800)';
                            }
                            if (!badge) {
                                badge = document.createElement('span');
                                badge.className = 'file-token-badge weight-muted muted-badge';
                                badge.style.cssText = 'margin-left: auto; font-size: 10px; color: var(--vscode-charts-orange); border-color: rgba(214, 122, 13, 0.4); background: rgba(214, 122, 13, 0.1); font-style: italic;';
                                badge.textContent = '[MUTED]';
                                item.appendChild(badge);
                            }
                        } else if (status === 'in_context') {
                            if (badge) badge.remove();
                            item.classList.add('status-in-context');
                            item.style.color = 'var(--vscode-charts-green, #388e3c)';
                            item.style.borderColor = 'var(--vscode-charts-green, #388e3c)';
                            item.style.borderLeft = '4px solid var(--vscode-charts-green, #388e3c)';
                            item.style.background = 'rgba(15, 157, 88, 0.1)';
                            if (icon) {
                                icon.className = 'codicon codicon-check';
                                icon.style.color = 'var(--vscode-charts-green, #388e3c)';
                            }
                        } else if (status === 'not_found') {
                            if (badge) badge.remove();
                            allInContext = false;
                            item.classList.add('status-not-exist');
                            item.style.color = 'var(--vscode-charts-red, #e53935)';
                            item.style.borderColor = 'var(--vscode-charts-red, #e53935)';
                            item.style.borderLeft = '4px solid var(--vscode-charts-red, #e53935)';
                            item.style.background = 'rgba(244, 71, 71, 0.08)';
                            if (icon) {
                                icon.className = 'codicon codicon-error';
                                icon.style.color = 'var(--vscode-charts-red, #e53935)';
                            }
                        } else {
                            if (badge) badge.remove();
                            allInContext = false;
                            item.classList.add('status-not-in-context');
                            item.style.color = 'var(--vscode-editor-foreground, #000000)';
                            item.style.borderColor = 'var(--vscode-widget-border)';
                            item.style.borderLeft = '1px solid var(--vscode-widget-border)';
                            item.style.background = 'var(--vscode-editor-background)';
                            if (icon) {
                                icon.className = 'codicon codicon-file-add';
                                icon.style.color = 'var(--vscode-editor-foreground, #000000)';
                            }
                        }
                    });

                    if (blockEl) {
                        const addBtn = blockEl.querySelector('.add-btn') as HTMLButtonElement;
                        if (addBtn) {
                            if (allInContext && items.length > 0) {
                                addBtn.innerHTML = '<span class="codicon codicon-check"></span> Added to Context';
                                addBtn.className = 'code-action-btn applied add-btn';
                                addBtn.disabled = true;
                            } else {
                                const btnText = hasMuted ? 'Unmute & Add to Context' : 'Add all to Context';
                                const btnIcon = hasMuted ? 'codicon-eye' : 'codicon-add';
                                addBtn.innerHTML = `<span class="codicon ${btnIcon}"></span> ${btnText}`;
                                addBtn.className = 'code-action-btn apply-btn add-btn';
                                addBtn.disabled = false;
                            }
                        }
                    }
                }
                break;
            }
            case 'deleteFilesResult': {
                const { blockId, rowId, deletedPaths = [], failedPaths = [], cancelled } = message;
                const blockEl = blockId ? document.getElementById(blockId) : null;

                const normalizeP = (p: string) => String(p || '').replace(/\\/g, '/').toLowerCase().trim();
                const deletedSet = new Set((deletedPaths as string[]).map(normalizeP));
                const failedSet = new Set((failedPaths as string[]).map(normalizeP));

                if (blockEl) {
                    const rows = Array.from(blockEl.querySelectorAll('.delete-file-row')) as HTMLElement[];
                    rows.forEach(row => {
                        const rPath = normalizeP(row.dataset.path || '');
                        const singleBtn = row.querySelector('.delete-single-file-btn') as HTMLButtonElement | null;
                        const labelEl = row.querySelector('.file-label') as HTMLElement | null;
                        const iconEl = row.querySelector('.codicon') as HTMLElement | null;

                        if (deletedSet.has(rPath)) {
                            row.classList.add('status-deleted');
                            row.style.opacity = '0.65';
                            row.style.borderLeftColor = 'var(--vscode-charts-green)';
                            if (labelEl) labelEl.style.textDecoration = 'line-through';
                            if (iconEl) {
                                iconEl.className = 'codicon codicon-check';
                                iconEl.style.color = 'var(--vscode-charts-green)';
                            }
                            if (singleBtn) {
                                singleBtn.disabled = true;
                                singleBtn.classList.remove('delete-btn');
                                singleBtn.classList.add('applied');
                                singleBtn.innerHTML = '<span class="codicon codicon-check"></span> Deleted';
                            }
                        } else if (cancelled || failedSet.has(rPath)) {
                            if (singleBtn && !row.classList.contains('status-deleted')) {
                                singleBtn.disabled = false;
                                singleBtn.innerHTML = failedSet.has(rPath)
                                    ? '<span class="codicon codicon-error"></span> Retry'
                                    : '<span class="codicon codicon-trash"></span> Delete';
                            }
                        }
                    });

                    const remainingCount = rows.filter(r => !r.classList.contains('status-deleted')).length;
                    const allBtn = blockEl.querySelector('.delete-all-files-btn') as HTMLButtonElement | null;
                    if (allBtn) {
                        if (remainingCount === 0 && deletedSet.size > 0) {
                            allBtn.disabled = true;
                            allBtn.classList.remove('delete-btn');
                            allBtn.classList.add('applied');
                            allBtn.style.setProperty('background-color', 'var(--vscode-charts-green)', 'important');
                            allBtn.innerHTML = `<span class="codicon codicon-check"></span> Deleted (${rows.length})`;
                        } else {
                            allBtn.disabled = false;
                            allBtn.innerHTML = remainingCount === 1
                                ? `<span class="codicon codicon-trash"></span> Delete File`
                                : `<span class="codicon codicon-trash"></span> Delete All (${remainingCount} files)`;
                        }
                    }
                } else if (rowId) {
                    const row = document.getElementById(rowId);
                    const singleBtn = row?.querySelector('.delete-single-file-btn') as HTMLButtonElement | null;
                    if (singleBtn) {
                        singleBtn.disabled = !cancelled && deletedSet.size > 0;
                        singleBtn.innerHTML = (!cancelled && deletedSet.size > 0)
                            ? '<span class="codicon codicon-check"></span> Deleted'
                            : '<span class="codicon codicon-trash"></span> Delete';
                    }
                }
                break;
            }
            case 'runTestsResult': {
                const { blockId, success, output } = message;
                const card = blockId ? document.getElementById(blockId) : null;
                if (card) {
                    card.querySelectorAll('.run-tests-local-btn, .run-tests-reprompt-btn').forEach((b: any) => {
                        b.disabled = false;
                        b.style.opacity = '1';
                    });
                    const localBtn = card.querySelector('.run-tests-local-btn') as HTMLButtonElement | null;
                    const repromptBtn = card.querySelector('.run-tests-reprompt-btn') as HTMLButtonElement | null;
                    if (localBtn) localBtn.innerHTML = `<i class="codicon ${success ? 'codicon-check' : 'codicon-error'}"></i> ${success ? 'Passed' : 'Failed (Rerun)'}`;
                    if (repromptBtn) repromptBtn.innerHTML = `<i class="codicon codicon-play"></i> Run &amp; Reprompt`;
                    card.classList.toggle('status-completed', !!success);
                    const preview = card.querySelector('.run-tests-output-preview') as HTMLElement | null;
                    if (preview) {
                        preview.style.display = 'block';
                        preview.innerHTML = (window as any).DOMPurify
                            ? (window as any).DOMPurify.sanitize((window as any).marked.parse(output || ''))
                            : (output || '');
                    }
                }
                break;
            }
            case 'readExternalFileResult': {
                const { blockId, success, output } = message;
                const card = blockId ? document.getElementById(blockId) : null;
                if (card) {
                    card.querySelectorAll('.read-ext-local-btn, .read-ext-reprompt-btn').forEach((b: any) => {
                        b.disabled = false;
                        b.style.opacity = '1';
                    });
                    const localBtn = card.querySelector('.read-ext-local-btn') as HTMLButtonElement | null;
                    const repromptBtn = card.querySelector('.read-ext-reprompt-btn') as HTMLButtonElement | null;
                    if (localBtn) localBtn.innerHTML = `<i class="codicon ${success ? 'codicon-check' : 'codicon-error'}"></i> ${success ? 'Loaded' : 'Failed'}`;
                    if (repromptBtn) repromptBtn.innerHTML = `<i class="codicon codicon-play"></i> Read &amp; Reprompt`;
                    card.classList.toggle('status-completed', !!success);
                    const preview = card.querySelector('.read-ext-output-preview') as HTMLElement | null;
                    if (preview) {
                        preview.style.display = 'block';
                        preview.innerHTML = (window as any).DOMPurify
                            ? (window as any).DOMPurify.sanitize((window as any).marked.parse(output || ''))
                            : (output || '');
                    }
                }
                break;
            }
            case 'fileSymbolsData':
                import('./ui.js').then(ui => ui.handleFileSymbolsData(message));
                break;
            case 'fileSymbolsUpdated':
                if (message.filePath) {
                    const normTarget = String(message.filePath).replace(/\\/g, '/').toLowerCase().trim();
                    const syms = Array.isArray(message.activeSymbols) ? message.activeSymbols : [];
                    const matchesPath = (p: string) => {
                        const normP = String(p || '').replace(/\\/g, '/').toLowerCase().trim();
                        return normP === normTarget || normP.endsWith('/' + normTarget) || normTarget.endsWith('/' + normP);
                    };
                    if (state.lastContextData && Array.isArray(state.lastContextData.files)) {
                        state.lastContextData.files.forEach((f: any) => {
                            if (f && typeof f === 'object' && matchesPath(f.path)) {
                                f.state = 'definitions-only';
                                f.symbols = [...syms];
                            }
                        });
                    }
                    const reg = (window as any).lazyFilesRegistry as Map<string, any> | undefined;
                    if (reg) {
                        reg.forEach((v, k) => {
                            if (v && typeof v === 'object' && matchesPath(k)) {
                                v.state = 'definitions-only';
                                v.symbols = [...syms];
                            }
                        });
                    }
                    updateContext();
                }
                break;
            case 'structureLoaded': {
                const { blockId, files, success, error } = message;
                const blockEl = blockId ? document.getElementById(blockId) : null;
                const buttons = blockEl 
                    ? blockEl.querySelectorAll('.load-structure-btn, .load-structure-reprompt-btn')
                    : document.querySelectorAll('.load-structure-btn, .load-structure-reprompt-btn');

                buttons.forEach((btn: any) => {
                    btn.disabled = success;
                    if (success) {
                        btn.classList.remove('apply-btn');
                        btn.classList.add('applied');
                        btn.innerHTML = '<span class="codicon codicon-check"></span> Structure Loaded';
                        btn.title = "Structure & signatures loaded in active context";
                    } else {
                        btn.innerHTML = '<span class="codicon codicon-error"></span> Load Failed';
                        btn.title = error || "Failed to load structure";
                        btn.disabled = false;
                    }
                });

                if (blockEl && success) {
                    blockEl.classList.add('status-completed');
                }
                break;
            }
            case 'filesAddedToContext': {
                const { results, blockId } = message;

                // 1. Trigger token refresh immediately
                vscode.postMessage({ command: 'calculateTokens' });

                // 2. RESILIENT BUTTON FINDER (Plugin Aware)
                let buttons: HTMLButtonElement[] = [];
                const specificBlock = document.getElementById(blockId);

                if (specificBlock) {
                    buttons = Array.from(specificBlock.querySelectorAll('.add-btn, .add-reprompt-btn, .replace-btn'));
                } else {
                    // Fallback for streaming race conditions
                    buttons = Array.from(document.querySelectorAll('.add-btn, .add-reprompt-btn, .replace-btn'))
                        .filter(b => b.innerHTML.includes('spinner') || b.textContent?.includes('Adding')) as HTMLButtonElement[];
                }

                const allIncluded = Object.values(results || {}).every(v => v === true);

                // 3. Update all identified buttons
                buttons.forEach(btn => {
                    const isReprompt = btn.classList.contains('add-reprompt-btn');
                    const isReplace = btn.classList.contains('replace-btn');

                    if (allIncluded) {
                        if (isReplace) {
                            btn.disabled = true;
                            btn.style.display = 'none'; // Hide replace if all are included
                        } else {
                            btn.innerHTML = isReprompt 
                                ? `<span class="codicon codicon-check"></span> Added` 
                                : `<span class="codicon codicon-check"></span> Added to Context`;
                            btn.classList.remove('apply-btn');
                            btn.classList.add('applied');
                            btn.disabled = true;
                        }
                    } else {
                        // Some files failed! Restore buttons and stop the spinner so the user can retry
                        btn.disabled = false;
                        if (isReplace) {
                            btn.innerHTML = `<span class="codicon codicon-clear-all"></span> Replace Context`;
                        } else if (isReprompt) {
                            btn.innerHTML = `<span class="codicon codicon-sync"></span> Add & Reprompt`;
                        } else {
                            btn.innerHTML = `<span class="codicon codicon-add"></span> Add to Context`;
                        }
                    }
                    btn.classList.remove('loading');
                });

                // 4. Update the individual file rows
                const listContainer = document.getElementById(`list-${blockId}`) || 
                                      buttons[0]?.closest('.context-expansion-block')?.querySelector('.expansion-file-list');
                if (listContainer) {
                    const items = listContainer.querySelectorAll('.expansion-file-item');
                    items.forEach((item: any) => {
                        const pathSpan = item.querySelector('span:last-child');
                        const path = pathSpan?.textContent?.trim();
                        if (path && results[path] === true) {
                            item.classList.remove('status-not-in-context', 'status-not-exist', 'status-muted');
                            const badge = item.querySelector('.muted-badge');
                            if (badge) badge.remove();
                            item.classList.add('status-in-context');
                            item.style.color = 'var(--vscode-charts-green, #388e3c)';
                            item.style.borderColor = 'var(--vscode-charts-green, #388e3c)';
                            item.style.borderLeft = '4px solid var(--vscode-charts-green, #388e3c)';
                            item.style.background = 'rgba(15, 157, 88, 0.1)';
                            const icon = item.querySelector('.codicon');
                            if (icon) {
                                icon.className = 'codicon codicon-check';
                                icon.style.color = 'var(--vscode-charts-green, #388e3c)';
                            }
                        } else if (path && results[path] === false) {
                            item.classList.remove('status-in-context', 'status-not-in-context', 'status-muted');
                            item.classList.add('status-not-exist');
                            item.style.color = 'var(--vscode-charts-red, #e53935)';
                            item.style.borderColor = 'var(--vscode-charts-red, #e53935)';
                            item.style.borderLeft = '4px solid var(--vscode-charts-red, #e53935)';
                            item.style.background = 'rgba(244, 71, 71, 0.08)';
                            const icon = item.querySelector('.codicon');
                            if (icon) {
                                icon.className = 'codicon codicon-error';
                                icon.style.color = 'var(--vscode-charts-red, #e53935)';
                            }
                        }
                    });
                }
                break;
            }
            case 'updateGitState': {
                state.currentBranch = message.branch;
                if (message.lastHash) {
                    state.lastCommitHash = message.lastHash;
                }
                updateBadges();
                break;
            }
            case 'setCommitMessage': {
                // Reset the staging button state
                if (dom.stagingNextBtn) {
                    dom.stagingNextBtn.disabled = false;
                    dom.stagingNextBtn.innerHTML = dom.stagingNextBtn.dataset.originalText || 'Next (Generate Message)';
                }
                // Close the staging modal now that we are moving to commit
                if (dom.stagingModal) {
                    dom.stagingModal.classList.remove('visible');
                }

                if (dom.commitMessageInput) {
                    dom.commitMessageInput.value = message.message;
                }
                if (dom.commitModal) {
                    dom.commitModal.classList.add('visible');
                }
                break;
            }
            case 'showGitHistory': {
                if (dom.historyList) {
                    dom.historyList.innerHTML = '';
                    const currentHash = message.currentHash || '';
                    
                    message.commits.forEach((c: any) => {
                        const div = document.createElement('div');
                        const isCurrent = currentHash === c.hash;
                        
                        div.className = `custom-menu-item ${isCurrent ? 'current-head' : ''}`;
                        div.innerHTML = `
                            <div style="display:flex; flex-direction:column; width:100%;">
                                <div style="font-weight:bold; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${c.message}</div>
                                <div style="font-size:0.85em; opacity:0.8;">${c.hash.substring(0,7)} - ${c.date}</div>
                            </div>
                        `;
                        
                        div.onclick = () => {
                            if (isCurrent) return;
                            vscode.postMessage({ command: 'performRevert', hash: c.hash });
                            if (dom.historyModal) dom.historyModal.classList.remove('visible');
                        };
                        dom.historyList.appendChild(div);
                    });
                }
                if (dom.historyModal) dom.historyModal.classList.add('visible');
                break;
            }
            case 'showStagingModal': {
                const { staged, unstaged, untracked } = message.status;
                if (dom.stagingList) {
                    dom.stagingList.innerHTML = '';
                    
                    const createSection = (title: string, files: string[], checked: boolean) => {
                        if (files.length === 0) return;
                        const header = document.createElement('h3');
                        header.textContent = title;
                        header.style.marginTop = '10px';
                        header.style.marginBottom = '5px';
                        header.style.fontSize = '12px';
                        header.style.color = 'var(--vscode-descriptionForeground)';
                        dom.stagingList.appendChild(header);
                        
                        files.forEach(f => {
                            const div = document.createElement('div');
                            div.className = 'checkbox-container';
                            div.style.marginTop = '4px';
                            div.innerHTML = `
                                <label class="switch" style="width:24px; height:14px; margin-right:8px;">
                                    <input type="checkbox" value="${f}" ${checked ? 'checked' : ''}>
                                    <span class="slider" style="border-radius:14px;"></span>
                                </label>
                                <span style="font-size:12px;">${f}</span>
                            `;
                            dom.stagingList.appendChild(div);
                        });
                    };

                    const defaults = (staged.length > 0);
                    createSection('Staged Changes', staged, true);
                    createSection('Modified Changes', unstaged, !defaults);
                    createSection('Untracked Files', untracked, !defaults);
                }
                if (dom.stagingModal) dom.stagingModal.classList.remove('visible');
                break;
            }
            case 'updateDiscussionPersonality':
                state.currentPersonalityId = message.personalityId;
                if (dom.personalitySelector) {
                    dom.personalitySelector.value = message.personalityId;
                }
                updateBadges();
                break;
            case 'fileSearchResults':
                // --- PROGRESSIVE HUNK MATCHING INTERCEPTOR ---
                // If the state machine is active, delegate results to it directly
                const globalUI = (window as any);
                if (globalUI.progressiveSearchState && dom.rawCodeModal.classList.contains('visible')) {
                    if (typeof globalUI.handleProgressiveSearchResults === 'function') {
                        globalUI.handleProgressiveSearchResults(message.results);
                        return;
                    }
                }

                // Check if the Raw Code Modal is open, if so, route results there
                if (dom.rawCodeModal.classList.contains('visible') && dom.rawSearchResultsMini) {
                    dom.rawSearchResultsMini.style.display = 'flex';
                    if (message.results.length === 0) {
                        dom.rawSearchResultsMini.innerHTML = '<div style="padding:20px; opacity:0.6; text-align:center;"><i class="codicon codicon-search-stop" style="font-size:20px;"></i><br>No cross-file matches found for this selection.</div>';
                    } else {
                        dom.rawSearchResultsMini.innerHTML = `
                            <div style="font-size: 10px; font-weight: bold; opacity: 0.6; padding: 8px; border-bottom: 1px solid var(--vscode-widget-border); margin-bottom: 5px;">
                                <i class="codicon codicon-info"></i> CLICK TO COPY & OPEN
                            </div>
                            ` + message.results.map((res: any) => {
                            const safeSnippet = sanitizer.sanitize(res.snippet);

                            return `
                            <div class="mini-search-item raw-stitch-result-item" 
                                 style="flex-direction:column; align-items:flex-start; gap:4px; padding: 8px; border-bottom: 1px solid var(--vscode-widget-border); cursor:pointer;" 
                                 data-path="${res.path}" 
                                 data-query="${message.query.replace(/"/g, '&quot;')}"
                                 data-line="${res.line}">
                                <div style="display:flex; justify-content:space-between; width:100%; font-size: 11px; pointer-events:none;">
                                    <span style="font-weight:bold; color: var(--vscode-textLink-foreground);">${res.path.split('/').pop()}</span>
                                    <span style="opacity:0.5; font-size:9px;">L${res.line}</span>
                                </div>
                                <div style="pointer-events:none; font-size:10px; opacity:0.8; font-family:var(--vscode-editor-font-family); white-space:pre; overflow:hidden; text-overflow:ellipsis; width:100%; background:rgba(0,0,0,0.2); padding:2px 4px; border-radius:2px;">${safeSnippet}</div>
                            </div>
                        `}).join('');
                    }
                    return;
                }

                if (dom.fileSearchResults) {
                    const masterContainer = document.getElementById('file-search-master-container');
                    if (masterContainer) {
                        masterContainer.style.display = message.results.length > 0 ? 'flex' : 'none';
                        const masterCheck = masterContainer.querySelector('input');
                        if (masterCheck) masterCheck.checked = false;
                    }
                    // REPLACED: Use updated list renderer with snippets
                    renderFileSearchResults(dom.fileSearchResults, message.results, message.query);
                }
                break;
            case 'showDiscussionSearchModal':
                if (dom.discussionSearchModal) {
                    dom.discussionSearchModal.classList.add('visible');
                    dom.discussionSearchInput.focus();
                }
                break;
            case 'discussionSearchResults':
                renderDiscussionSearchResults(message.results, dom.discussionSearchInput.value);
                break;
            case 'contextUsageData':
                renderContextUsage(message.usage);
                break;
            case 'updateContextFileUsage':
                if (message.path) {
                    if (!state.fileTokensMap) state.fileTokensMap = {};
                    state.fileTokensMap[message.path] = message.tokens;
                }
                updateContextFileUsage(message.path, message.tokens);
                break;
            case 'webSearchResults':
                renderWebSearchResults(message.action, message.results);
                break;
            case 'showToolPicker':
                if (typeof (window as any).renderToolPicker === 'function') {
                    (window as any).renderToolPicker(
                        message.allTools, 
                        message.discussionTools, 
                        message.projectTools,
                        message.isAssistantMode
                    );
                }
                break;
            case 'wizardSkillsData':
                import('./ui.js').then(ui => {
                    ui.renderWizardSkillsTab(
                        message.skillsTree,
                        message.discussionSkills || [],
                        message.projectSkills || []
                    );
                });
                break;
            case 'showSkillsModal':
                if (dom.skillsModal) {
                    dom.skillsModal.classList.add('visible');
                    if (message.loading) {
                        dom.skillsTreeContainer.classList.add('loading');
                        dom.skillsTreeContainer.innerHTML = `
                            <div class="big-spinner"></div>
                            <div class="loading-caption">Indexing Skills Library...</div>
                        `;
                        dom.skillsImportBtn.disabled = true;
                    } else {
                        dom.skillsTreeContainer.classList.remove('loading');
                        dom.skillsTreeContainer.innerHTML = '';
                        renderSkillsTree(dom.skillsTreeContainer, message.skillsTree, message.discussionSkills, message.projectSkills);
                        dom.skillsImportBtn.disabled = false;
                    }
                }
                break;
            case 'closeSkillsModal':
                if (dom.skillsModal) dom.skillsModal.classList.remove('visible');
                break;     
            case 'applyAllStart': {
                // Batch patch application is internal disk work — pulse the HUD green.
                if (state.isGenerating) setHudActivityState('internal');
                const wrapper = document.querySelector(`.message-wrapper[data-message-id='${message.messageId}']`);
                const hunkAttr = message.hunkIndex !== undefined ? `[data-hunk-index='${message.hunkIndex}']` : ':not([data-hunk-index])';
                const row = wrapper?.querySelector(`.apply-row[data-block-index='${message.blockIndex}']${hunkAttr}`) as HTMLElement;
                if (row) {
                    const iconEl = row.querySelector('.status-icon');
                    if (iconEl) iconEl.innerHTML = '<span class="codicon codicon-loading spin"></span>';
                    row.style.background = 'rgba(255, 255, 255, 0.05)';
                    row.style.opacity = '0.7';

                    const pathEl = row.querySelector('.row-path');
                    if (pathEl && !pathEl.innerHTML.includes('status-label-inline')) {
                        const labelText = pathEl.textContent || '';
                        pathEl.innerHTML = `${labelText} <span class="status-label-inline" style="color:var(--vscode-charts-orange); font-size:10px; margin-left:8px; opacity:0.85; font-weight:bold;">(Writing to disk...)</span>`;
                    }
                }

                // Update Main Action Button Status Label
                // Keep the button active/clickable so the user can click to Stop the process!
                const mainBtn = document.getElementById(`apply-all-${message.messageId}`) as HTMLButtonElement;
                if (mainBtn) {
                    mainBtn.disabled = false;
                    mainBtn.classList.add('sequential-applying', 'stop-btn-red');
                    mainBtn.style.setProperty('background-color', 'var(--vscode-charts-red, #e51400)', 'important');
                    mainBtn.style.setProperty('color', '#ffffff', 'important');
                    mainBtn.innerHTML = `<div class="spinner" style="border-color: rgba(255,255,255,0.35); border-top-color: #ffffff;"></div> Stop Applying [${message.currentIndex + 1}/${message.totalCount}]`;
                }

                // Update Progress Bar
                if (message.totalCount > 0) {
                    const bar = document.getElementById(`progress-bar-${message.messageId}`);
                    if (bar) {
                        const pct = Math.round((message.currentIndex / message.totalCount) * 100);
                        bar.style.width = `${pct}%`;
                    }
                }
                break;
            }

            case 'resetApplyingButtons':
                {
                    document.querySelectorAll('[data-applying="true"]').forEach((btnEl: any) => {
                        delete btnEl.dataset.applying;
                        btnEl.disabled = false;
                        btnEl.classList.remove('stop-btn-red', 'sequential-applying');
                        btnEl.style.removeProperty('background-color');
                        btnEl.style.removeProperty('color');
                        btnEl.style.removeProperty('border-color');
                        if (btnEl.dataset.prevHtml) btnEl.innerHTML = btnEl.dataset.prevHtml;
                        if (btnEl.dataset.prevTitle) btnEl.title = btnEl.dataset.prevTitle;
                    });
                }
                break;
            case 'fileSavedOnDisk':
                {
                    const { filePath, messageId, blockIndex, hunkIndex, blockId } = message;
                    if (!filePath) break;

                    // 1. Update persistent in-memory applied state
                    if (messageId && blockIndex !== undefined) {
                        if (!state.appliedState[messageId]) state.appliedState[messageId] = {};
                        if (!state.appliedState[messageId][blockIndex]) state.appliedState[messageId][blockIndex] = [];

                        const hunkVal = hunkIndex !== undefined ? hunkIndex : -1;
                        if (!state.appliedState[messageId][blockIndex].includes(hunkVal)) {
                            state.appliedState[messageId][blockIndex].push(hunkVal);
                        }
                    }

                    // 2. Target the specific block matching blockId / blockIndex / normalized path
                    const normTarget = String(filePath).replace(/\\/g, '/').toLowerCase().trim();
                    let targetBlock: Element | null = (blockId ? document.getElementById(blockId) : null)
                        || (messageId && blockIndex !== undefined ? document.getElementById(`block-${messageId}-${blockIndex}`) : null)
                        || (messageId && blockIndex !== undefined ? document.querySelector(`.message-wrapper[data-message-id='${messageId}'] .file-mutation-card[data-block-index='${blockIndex}']`) : null);

                    if (!targetBlock) {
                        const allCards = Array.from(document.querySelectorAll('.file-mutation-card[data-path], details.code-collapsible[data-path]')) as HTMLElement[];
                        targetBlock = allCards.find(c => {
                            const cp = (c.dataset.path || '').replace(/\\/g, '/').toLowerCase().trim();
                            return cp === normTarget || cp.endsWith('/' + normTarget) || normTarget.endsWith('/' + cp);
                        }) || null;
                    }

                    if (targetBlock) {
                        const applyBtn = targetBlock.querySelector('.apply-btn, .apply-mutation-btn') as HTMLButtonElement;
                        if (applyBtn) {
                            delete applyBtn.dataset.applying;
                            applyBtn.disabled = false;
                            applyBtn.classList.remove('delete-btn', 'apply-failed-btn', 'stop-btn-red');
                            applyBtn.style.removeProperty('background-color');
                            applyBtn.style.removeProperty('color');
                            applyBtn.style.removeProperty('border-color');
                            applyBtn.classList.add('applied');
                            applyBtn.innerHTML = '<i class="codicon codicon-check"></i>';
                            applyBtn.title = "Successfully applied. Click to re-apply.";
                        }
                        targetBlock.classList.remove('malformed', 'apply-failed');
                        (targetBlock as HTMLElement).style.border = '';
                        (targetBlock as HTMLElement).style.backgroundColor = '';

                        if ((targetBlock as HTMLDetailsElement).open) {
                            collapseBlockWithScrollPreservation(targetBlock as HTMLDetailsElement, dom.messagesDiv);
                        }
                    }

                    if (messageId) {
                        import('./messageRenderer.js').then(m => {
                            m.syncResultsListRows(messageId);
                            m.checkAndSyncMessageAppliedState(messageId);
                        });
                    }
                }
                break;
            case 'applyAllResult':
                {
                    const wrapper = message.messageId ? document.querySelector(`.message-wrapper[data-message-id='${message.messageId}']`) as HTMLElement : null;
                    const isUndo = message.undo === true;

                    if (message.messageId && message.blockIndex !== undefined) {
                        if (!state.failedPatches) state.failedPatches = {};
                        if (!state.failedPatches[message.messageId]) state.failedPatches[message.messageId] = {};
                        const hKey = (message.hunkIndex !== undefined && message.hunkIndex !== -1) ? String(message.hunkIndex) : 'full';
                        const pKey = `${message.blockIndex}-${hKey}`;

                        if (message.success) {
                            delete state.failedPatches[message.messageId][pKey];
                            if (hKey === 'full') {
                                Object.keys(state.failedPatches[message.messageId]).forEach(k => {
                                    if (k.startsWith(`${message.blockIndex}-`)) {
                                        delete state.failedPatches[message.messageId][k];
                                    }
                                });
                            }
                        } else if (!isUndo) {
                            state.failedPatches[message.messageId][pKey] = {
                                error: message.error || 'Patch application failed.',
                                filePath: message.filePath || ''
                            };
                        }
                    }
                    const mainApplyBtn = (message.messageId && message.blockIndex !== undefined) 
                        ? document.getElementById(`apply-btn-${message.messageId}-${message.blockIndex}`) as HTMLButtonElement 
                        : null;

                    // Locate all relevant rows in the apply-all list for this block/hunk
                    const targetRows: HTMLElement[] = [];
                    if (wrapper && message.blockIndex !== undefined) {
                        if (message.hunkIndex === -1 || message.hunkIndex === undefined) {
                            targetRows.push(...Array.from(wrapper.querySelectorAll(`.apply-row[data-block-index='${message.blockIndex}']`)) as HTMLElement[]);
                        } else {
                            const specificRow = wrapper.querySelector(`.apply-row[data-block-index='${message.blockIndex}'][data-hunk-index='${message.hunkIndex}']`) as HTMLElement;
                            if (specificRow) {
                                targetRows.push(specificRow);
                            } else {
                                const fallbackRow = wrapper.querySelector(`.apply-row[data-block-index='${message.blockIndex}']`) as HTMLElement;
                                if (fallbackRow) targetRows.push(fallbackRow);
                            }
                        }
                    }

                    targetRows.forEach(row => {
                        const iconEl = row.querySelector('.status-icon');
                        if (message.success) {
                            row.classList.remove('status-failed', 'status-applying');
                            row.classList.add('status-success');
                            if (iconEl) {
                                iconEl.innerHTML = '<span class="codicon codicon-check" style="color:var(--vscode-charts-green)"></span>';
                            }
                            row.style.background = '';
                            row.style.opacity = '1';

                            const labelInline = row.querySelector('.status-label-inline');
                            if (labelInline) labelInline.remove();

                            const rowActions = row.querySelector('.row-actions') as HTMLElement;
                            if (rowActions) rowActions.remove();
                        } else {
                            row.classList.remove('status-applying', 'status-success');
                            row.classList.add('status-failed');
                            if (iconEl) {
                                iconEl.innerHTML = '<span class="codicon codicon-error" style="color:var(--vscode-charts-red)"></span>';
                            }
                            row.style.background = '';
                            row.style.opacity = '1';

                            const labelInline = row.querySelector('.status-label-inline');
                            if (labelInline) labelInline.remove();

                            const rowActions = row.querySelector('.row-actions') as HTMLElement;
                            const isSystemId = message.messageId?.startsWith('self_correction') || message.messageId?.startsWith('guardian') || message.messageId?.startsWith('system') || message.messageId?.startsWith('inspection');
                            if (!isSystemId) {
                                let activeActions = rowActions;
                                if (!activeActions) {
                                    activeActions = document.createElement('div');
                                    activeActions.className = 'row-actions';
                                    row.appendChild(activeActions);
                                }
                                activeActions.style.display = 'flex';
                                activeActions.style.gap = '6px';
                                activeActions.style.marginLeft = 'auto';

                                const blockEl = document.getElementById(message.blockId || `block-${message.messageId}-${message.blockIndex}`) as HTMLDetailsElement;
                                const rawCode = blockEl ? blockEl.dataset.rawCode || "" : "";

                                activeActions.innerHTML = `
                                    <button class="code-action-btn secondary-btn row-scroll-to-btn" style="height:20px; font-size:9px; padding:0 6px;" title="Scroll to this hunk in its code block">
                                        <i class="codicon codicon-arrow-right"></i> Jump to Hunk
                                    </button>
                                    <button class="code-action-btn apply-btn row-fix-ai-btn" style="height:20px; font-size:9px; padding:0 6px;" title="Ask AI to repair this specific hunk">
                                        <i class="codicon codicon-sparkle"></i> Fix with AI
                                    </button>
                                    <button class="code-action-btn secondary-btn row-manual-stitch-btn" style="height:20px; font-size:9px; padding:0 6px;" title="Open manual stitching modal">
                                        <i class="codicon codicon-tools"></i> Raw Block
                                    </button>
                                `;

                                const scrollBtn = activeActions.querySelector('.row-scroll-to-btn') as HTMLButtonElement;
                                if (scrollBtn) {
                                    scrollBtn.onclick = (e) => {
                                        e.stopPropagation();
                                        if (blockEl) {
                                            blockEl.open = true;
                                            if (message.hunkIndex !== undefined && message.hunkIndex !== -1) {
                                                const tab = blockEl.querySelector(`.hunk-tab-${message.hunkIndex}`) as HTMLElement;
                                                if (tab) tab.click();
                                            }
                                            blockEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
                                            blockEl.classList.add('flash-highlight');
                                            setTimeout(() => blockEl.classList.remove('flash-highlight'), 1200);
                                        }
                                    };
                                }

                                const fixAiBtn = activeActions.querySelector('.row-fix-ai-btn') as HTMLButtonElement;
                                if (fixAiBtn) {
                                    fixAiBtn.onclick = (e) => {
                                        e.stopPropagation();
                                        fixAiBtn.disabled = true;
                                        fixAiBtn.innerHTML = '<div class="spinner"></div> Repairing...';
                                        vscode.postMessage({
                                            command: 'replaceCode',
                                            filePath: message.filePath,
                                            content: "REPAIR_REQUESTED",
                                            messageId: message.messageId,
                                            options: { 
                                                silent: true,
                                                blockIndex: message.blockIndex,
                                                hunkIndex: message.hunkIndex
                                            }
                                        });
                                    };
                                }

                                const manualStitchBtn = activeActions.querySelector('.row-manual-stitch-btn') as HTMLButtonElement;
                                if (manualStitchBtn) {
                                    manualStitchBtn.onclick = (e) => {
                                        e.stopPropagation();
                                        openRawCodeModal(
                                            message.messageId, 
                                            message.blockIndex, 
                                            message.filePath, 
                                            rawCode,
                                            message.hunkIndex !== undefined ? message.hunkIndex : 0,
                                            blockEl?.id
                                        );
                                    };
                                }
                            }
                        }
                    });

                    // Synchronize Raw Code Modal if open
                    const rawModal = dom.rawCodeModal;
                    if (rawModal && rawModal.classList.contains('visible')) {
                        const display = dom.rawCodeDisplay;
                        if (display && display.dataset.messageId === message.messageId && display.dataset.blockIndex === String(message.blockIndex)) {
                            const curHunkIdx = parseInt(display.dataset.hunkIndex || "0", 10);
                            const matchesThisHunk = message.hunkIndex === undefined || message.hunkIndex === -1 || message.hunkIndex === curHunkIdx;

                            if (matchesThisHunk) {
                                const rawApplyBtn = document.getElementById('raw-apply-hunk-btn') as HTMLButtonElement;
                                if (rawApplyBtn) {
                                    rawApplyBtn.disabled = false;
                                    if (message.success) {
                                        rawApplyBtn.classList.add('applied');
                                        rawApplyBtn.innerHTML = `<span class="codicon codicon-check"></span> Hunk ${curHunkIdx + 1} Applied`;
                                    } else {
                                        rawApplyBtn.classList.remove('applied');
                                        rawApplyBtn.innerHTML = `<span class="codicon codicon-error"></span> Apply Failed (Retry)`;
                                    }
                                }
                                if (message.success) {
                                    dom.markAppliedBtn.classList.add('applied');
                                    dom.markAppliedBtn.innerHTML = `<span class="codicon codicon-check"></span> Hunk ${curHunkIdx + 1} Applied (Click to Unmark)`;
                                }
                            }

                            const tabBar = document.getElementById('modal-hunk-tabs');
                            const targetTabIdx = message.hunkIndex !== undefined && message.hunkIndex !== -1 ? message.hunkIndex : curHunkIdx;
                            if (tabBar && tabBar.children[targetTabIdx]) {
                                const tab = tabBar.children[targetTabIdx] as HTMLElement;
                                if (message.success) {
                                    tab.classList.add('status-completed');
                                    tab.classList.remove('status-failed');
                                    tab.innerHTML = `<i class="codicon codicon-check"></i> HUNK ${targetTabIdx + 1}`;
                                } else {
                                    tab.classList.add('status-failed');
                                    tab.innerHTML = `<i class="codicon codicon-error"></i> HUNK ${targetTabIdx + 1}`;
                                }
                            }
                        }
                    }

                    // 1. Resilient Card Lookup across XML file mutation cards and standard code blocks
                    let blockEl: HTMLDetailsElement | null = null;
                    if (message.blockId) {
                        blockEl = document.getElementById(message.blockId) as HTMLDetailsElement;
                    }
                    if (!blockEl && wrapper && message.blockIndex !== undefined) {
                        blockEl = wrapper.querySelector(`.file-mutation-card[data-block-index='${message.blockIndex}'], details[id='block-${message.messageId}-${message.blockIndex}'], details[data-block-index='${message.blockIndex}']`) as HTMLDetailsElement;
                    }
                    if (!blockEl && message.filePath) {
                        const normMsgPath = String(message.filePath).replace(/\\/g, '/').toLowerCase().trim();
                        const scopeRoot = wrapper || document;
                        const candidates = Array.from(scopeRoot.querySelectorAll('.file-mutation-card[data-path], details.code-collapsible[data-path]')) as HTMLDetailsElement[];
                        blockEl = candidates.find(c => {
                            const cp = (c.dataset.path || '').replace(/\\/g, '/').toLowerCase().trim();
                            return cp === normMsgPath || cp.endsWith('/' + normMsgPath) || normMsgPath.endsWith('/' + cp);
                        }) || null;
                    }
                    if (!blockEl && message.messageId && message.blockIndex !== undefined) {
                        blockEl = document.getElementById(`block-${message.messageId}-${message.blockIndex}`) as HTMLDetailsElement;
                    }

                    // Support SPARQL block spinner and results rendering resolution
                    const sparqlBlock = document.getElementById(message.blockIndex) as HTMLElement;
                    if (sparqlBlock && sparqlBlock.classList.contains('sparql-block')) {
                        const status = sparqlBlock.querySelector('.sparql-execution-status') as HTMLElement | null;
                        if (status) {
                            status.style.color = message.success ? 'var(--vscode-charts-green)' : 'var(--vscode-charts-red)';
                            status.innerHTML = message.success
                                ? '<i class="codicon codicon-check"></i> Query execution completed.'
                                : '<i class="codicon codicon-error"></i> Query execution failed.';
                        }
                        // Unlock all action buttons
                        sparqlBlock.querySelectorAll('.run-local-sparql-btn, .run-reprompt-sparql-btn').forEach((btn: any) => {
                            btn.disabled = false;
                            btn.style.opacity = '1';
                        });

                        const localBtn = sparqlBlock.querySelector('.run-local-sparql-btn') as HTMLButtonElement;
                        if (localBtn) {
                            localBtn.innerHTML = '<i class="codicon codicon-terminal"></i> Run';
                        }

                        const repromptBtn = sparqlBlock.querySelector('.run-reprompt-sparql-btn') as HTMLButtonElement;
                        if (repromptBtn) {
                            repromptBtn.innerHTML = '<i class="codicon codicon-play"></i> Run & Reprompt';
                        }

                        // Display the compiled SPARQL table directly in the card body if returned
                        if (message.sparqlResult) {
                            const renderArea = sparqlBlock.querySelector('.sparql-results-render-area') as HTMLElement;
                            if (renderArea) {
                                renderArea.style.display = 'block';
                                const cleanHtml = (window as any).DOMPurify.sanitize((window as any).marked.parse(message.sparqlResult));
                                renderArea.innerHTML = cleanHtml;

                                if (message.constructedGraph && message.constructedGraph.nodes && message.constructedGraph.nodes.length > 0) {
                                    const graphBox = document.createElement('div');
                                    graphBox.className = 'diagram-render-zone';
                                    graphBox.style.cssText = 'height: 280px; width: 100%; margin-top: 10px; border-radius: 6px; border: 1px solid var(--vscode-widget-border);';
                                    renderArea.appendChild(graphBox);
                                    if (typeof (window as any).renderCytoscapeDiagram === 'function') {
                                        (window as any).renderCytoscapeDiagram(message.constructedGraph, graphBox);
                                    }
                                }
                            }
                        }
                    }

                    if (blockEl && message.success) {
                        // 1. Remove failure / malformed alert styles
                        blockEl.classList.remove('malformed', 'apply-failed');
                        blockEl.style.removeProperty('border');
                        blockEl.style.removeProperty('background-color');
                        (blockEl as HTMLElement).style.border = '';
                        (blockEl as HTMLElement).style.backgroundColor = '';

                        // 2. Remove any injected Auto Repair / Manual Stitch buttons from block actions
                        blockEl.querySelectorAll('.fix-ai-btn, .manual-fix-btn, .repairBtn, .row-fix-ai-btn, .row-manual-stitch-btn').forEach(el => el.remove());

                        const hunkVal = message.hunkIndex !== undefined ? message.hunkIndex : -1;

                        if (message.messageId && message.blockIndex !== undefined) {
                            if (!state.appliedState[message.messageId]) state.appliedState[message.messageId] = {};
                            if (!state.appliedState[message.messageId][message.blockIndex]) state.appliedState[message.messageId][message.blockIndex] = [];

                            if (isUndo) {
                                state.appliedState[message.messageId][message.blockIndex] = state.appliedState[message.messageId][message.blockIndex].filter(v => v !== hunkVal);
                                if (hunkVal === -1) state.appliedState[message.messageId][message.blockIndex] = [];
                            } else {
                                if (!state.appliedState[message.messageId][message.blockIndex].includes(hunkVal)) {
                                    state.appliedState[message.messageId][message.blockIndex].push(hunkVal);
                                }
                            }
                        }

                        const restoreBtn = (btn: HTMLButtonElement) => {
                            if (!btn) return;
                            const bubble = btn.closest('.aider-hunk-bubble, .code-collapsible, .file-mutation-card');
                            const undoBtn = bubble?.querySelector('.undo-hunk-btn, .undo-block-btn, .undo-mutation-btn') as HTMLElement;
                            const redoBtn = bubble?.querySelector('.redo-mutation-btn, .redo-block-btn') as HTMLButtonElement | null;
                            const actionAttr = bubble?.getAttribute('data-action');
                            const isDeleteCode = actionAttr === 'delete_code';
                            const isPatch = !isDeleteCode && (actionAttr === 'patch' || bubble?.classList.contains('aider-diff-container') || bubble?.querySelector('.aider-hunk-group') !== null);

                            delete btn.dataset.applying;
                            btn.disabled = false;
                            btn.classList.remove('delete-btn', 'apply-failed-btn', 'sequential-applying', 'stop-btn-red');
                            btn.style.removeProperty('background-color');
                            btn.style.removeProperty('color');
                            btn.style.removeProperty('border-color');

                            if (redoBtn && redoBtn !== btn) {
                                delete redoBtn.dataset.applying;
                                redoBtn.disabled = false;
                                redoBtn.classList.remove('stop-btn-red');
                                redoBtn.style.removeProperty('background-color');
                                redoBtn.style.removeProperty('color');
                                redoBtn.style.removeProperty('border-color');
                                redoBtn.innerHTML = '<i class="codicon codicon-redo"></i>';
                                redoBtn.title = 'Redo / Re-apply this change';
                            }

                            const isMainBtn = btn.id && btn.id.startsWith('apply-btn-');
                            const readyIcon = isDeleteCode
                                ? 'codicon-trash'
                                : (isMainBtn
                                    ? (btn.classList.contains('apply-all-btn') ? 'codicon-check-all' : (isPatch ? 'codicon-diff-modified' : 'codicon-tools'))
                                    : (isPatch ? 'codicon-arrow-swap' : 'codicon-tools'));

                            if (isUndo || message.rejected) {
                                btn.classList.remove('applied');
                                if (isDeleteCode) btn.classList.add('delete-btn');
                                btn.innerHTML = `<i class="codicon ${readyIcon}"></i>`;
                                btn.title = isDeleteCode ? "Review Diff & Delete Code Block" : "Review Diff & Apply";
                                if (undoBtn) {
                                    undoBtn.style.display = 'none';
                                    undoBtn.disabled = false;
                                    undoBtn.innerHTML = '<i class="codicon codicon-discard"></i>';
                                }
                            } else if (message.alreadyApplied) {
                                btn.classList.add('applied');
                                btn.innerHTML = '<i class="codicon codicon-check"></i>';
                                btn.title = "Successfully applied. Click to re-apply.";

                                const actions = bubble?.querySelector('.code-actions');
                                const rawCodeAttr = bubble?.getAttribute('data-raw-code');
                                const rawCode = rawCodeAttr ? decodeURIComponent(rawCodeAttr) : (bubble?.querySelector('pre code')?.textContent || "");
                                const targetPath = bubble?.getAttribute('data-path') || '';
                                const bIdx = parseInt(bubble?.getAttribute('data-block-index') || "0", 10);

                                // Ensure a dedicated Redo button is visible right after applying
                                if (actions && !actions.querySelector('.redo-mutation-btn, .redo-block-btn')) {
                                    const newRedoBtn = document.createElement('button');
                                    newRedoBtn.className = 'code-action-btn secondary-btn redo-mutation-btn';
                                    newRedoBtn.title = 'Redo / Re-apply this change';
                                    newRedoBtn.innerHTML = '<i class="codicon codicon-redo"></i>';
                                    newRedoBtn.onclick = (e: MouseEvent) => {
                                        e.stopPropagation();
                                        if (newRedoBtn.dataset.applying === 'true') {
                                            delete newRedoBtn.dataset.applying;
                                            newRedoBtn.classList.remove('stop-btn-red');
                                            newRedoBtn.style.removeProperty('background-color');
                                            newRedoBtn.style.removeProperty('color');
                                            newRedoBtn.innerHTML = '<i class="codicon codicon-redo"></i>';
                                            vscode.postMessage({ command: 'stopGeneration' });
                                            return;
                                        }
                                        newRedoBtn.dataset.applying = 'true';
                                        newRedoBtn.classList.add('stop-btn-red');
                                        newRedoBtn.style.setProperty('background-color', 'var(--vscode-charts-red, #e51400)', 'important');
                                        newRedoBtn.style.setProperty('color', '#ffffff', 'important');
                                        newRedoBtn.title = 'Applying... Click to stop';
                                        newRedoBtn.innerHTML = '<div class="spinner" style="border-color: rgba(255,255,255,0.35); border-top-color: #ffffff;"></div>';
                                        const cmd = isDeleteCode ? 'deleteCodeBlock' : (isPatch ? 'replaceCode' : 'applyFileContent');
                                        vscode.postMessage({
                                            command: cmd,
                                            filePath: targetPath,
                                            content: rawCode,
                                            messageId: message.messageId,
                                            blockIndex: bIdx,
                                            blockId: bubble?.id,
                                            options: { silent: false, autoSave: false, blockId: bubble?.id, blockIndex: bIdx }
                                        });
                                    };
                                    actions.insertBefore(newRedoBtn, btn);
                                }

                                if (isPatch) {
                                    let activeUndoBtn = undoBtn as HTMLButtonElement;
                                    if (!activeUndoBtn && actions) {
                                        activeUndoBtn = document.createElement('button');
                                        activeUndoBtn.className = 'code-action-btn delete-btn undo-mutation-btn';
                                        activeUndoBtn.title = 'Undo this patch (apply inverse)';
                                        activeUndoBtn.innerHTML = '<i class="codicon codicon-discard"></i>';
                                        actions.insertBefore(activeUndoBtn, btn);
                                    }
                                    if (activeUndoBtn) {
                                        activeUndoBtn.style.display = 'inline-flex';
                                        activeUndoBtn.disabled = false;
                                        activeUndoBtn.innerHTML = '<i class="codicon codicon-discard"></i>';
                                        activeUndoBtn.onclick = (e: MouseEvent) => {
                                            e.stopPropagation();
                                            activeUndoBtn.disabled = true;
                                            activeUndoBtn.innerHTML = '<div class="spinner"></div>';
                                            vscode.postMessage({
                                                command: 'replaceCode',
                                                filePath: targetPath,
                                                content: rawCode,
                                                messageId: message.messageId,
                                                blockIndex: bIdx,
                                                blockId: bubble?.id,
                                                options: { undo: true, silent: true, autoSave: true, blockId: bubble?.id, blockIndex: bIdx }
                                            });
                                        };
                                    }
                                }
                            } else if (message.reviewingDiff) {
                                btn.classList.remove('applied');
                                btn.innerHTML = '<i class="codicon codicon-diff"></i>';
                                btn.title = "Reviewing diff in tab. Validate changes (✓) in the diff editor to complete application.";
                            } else {
                                btn.classList.remove('applied');
                                btn.innerHTML = `<i class="codicon ${readyIcon}"></i>`;
                                btn.title = isMainBtn 
                                    ? "Interactive diff opened. Edit right side and validate to apply."
                                    : "Apply this hunk surgically.";
                            }
                        };

                        // Update specific Apply button (and any active Redo button) for this block
                        const mainBtn = document.getElementById(`apply-btn-${message.messageId}-${message.blockIndex}`) as HTMLButtonElement;
                        if (mainBtn) restoreBtn(mainBtn);

                        const mutationApplyBtn = blockEl?.querySelector('.apply-mutation-btn') as HTMLButtonElement;
                        if (mutationApplyBtn) restoreBtn(mutationApplyBtn);

                        const activeRedoBtn = blockEl?.querySelector('.redo-mutation-btn[data-applying="true"], .redo-block-btn[data-applying="true"]') as HTMLButtonElement;
                        if (activeRedoBtn && mutationApplyBtn) restoreBtn(mutationApplyBtn);

                        targetRows.forEach(row => {
                            row.querySelectorAll('.row-single-apply-btn, .row-single-redo-btn').forEach((rb: any) => {
                                delete rb.dataset.applying;
                                rb.classList.remove('stop-btn-red');
                                rb.style.removeProperty('background-color');
                                rb.style.removeProperty('color');
                            });
                        });

                        blockEl.querySelectorAll('.apply-failed-btn').forEach((b: any) => restoreBtn(b));

                        const allHunkTabs = blockEl.querySelectorAll('.hunk-tab');
                        const isSingleHunkBlock = allHunkTabs.length <= 1;

                        if (!isSingleHunkBlock && message.hunkIndex !== undefined && message.hunkIndex !== -1) {
                            const tab = blockEl.querySelector(`.hunk-tab-${message.hunkIndex}`) as HTMLElement;
                            const pane = blockEl.querySelector(`.hunk-pane-${message.hunkIndex}`) as HTMLElement;

                            if (tab) {
                                if (message.alreadyApplied) {
                                    tab.classList.add('status-completed');
                                    tab.classList.remove('status-failed');
                                    const icon = tab.querySelector('.hunk-status-icon i');
                                    if (icon) icon.className = 'codicon codicon-check';
                                } else {
                                    tab.classList.remove('status-completed');
                                    const icon = tab.querySelector('.hunk-status-icon i');
                                    if (icon) icon.className = 'codicon codicon-primitive-dot';
                                }
                            }

                            if (pane) {
                                const hunkBtn = pane.querySelector('.apply-btn, .apply-hunk-btn') as HTMLButtonElement;
                                if (hunkBtn) restoreBtn(hunkBtn);
                            }

                            const completedTabs = blockEl.querySelectorAll('.hunk-tab.status-completed');
                            if (allHunkTabs.length > 0 && allHunkTabs.length === completedTabs.length) {
                                const mainBtn = blockEl.querySelector('.code-actions .apply-btn, .apply-mutation-btn') as HTMLButtonElement;
                                if (mainBtn) restoreBtn(mainBtn);
                                if (!state.appliedState[message.messageId][message.blockIndex].includes(-1)) {
                                    state.appliedState[message.messageId][message.blockIndex].push(-1);
                                }
                            }
                        } else {
                            if (mainApplyBtn) restoreBtn(mainApplyBtn);
                            if (mutationApplyBtn) restoreBtn(mutationApplyBtn);

                            blockEl.querySelectorAll('.aider-hunk-actions .apply-btn, .apply-hunk-btn').forEach((b: any) => restoreBtn(b));

                            blockEl.querySelectorAll('.aider-hunk-bubble').forEach(h => {
                                const icon = h.querySelector('.hunk-toggle-icon');
                                if (icon) icon.className = 'codicon codicon-chevron-right hunk-toggle-icon';
                            });
                        }

                        // Re-sync main button state and results list for the entire message
                        if (message.messageId) {
                            import('./messageRenderer.js').then(m => {
                                m.syncResultsListRows(message.messageId);
                                m.checkAndSyncMessageAppliedState(message.messageId);
                            });
                        }

                        // Collapse block automatically upon application
                        if (message.alreadyApplied && !isUndo && blockEl && blockEl.open) {
                            import('./utils.js').then(utils => {
                                utils.collapseBlockWithScrollPreservation(blockEl, document.getElementById('messages'));
                            });
                        }
                    } else if (message.success && message.blockIndex === undefined) {
                        // --- AUTO-APPLY FALLBACK ---
                        // If applied without a blockIndex (e.g. from background automation pipeline),
                        // mark all blocks of this messageId as applied in the state and sync the UI!
                        if (!state.appliedState[message.messageId]) {
                            state.appliedState[message.messageId] = {};
                        }

                        const wrapper = document.querySelector(`.message-wrapper[data-message-id='${message.messageId}']`);
                        if (wrapper) {
                            const blocks = wrapper.querySelectorAll('details.code-collapsible');
                            blocks.forEach((block: any, idx) => {
                                state.appliedState[message.messageId][idx] = [-1];
                                const applyBtn = block.querySelector('.code-actions .apply-btn') as HTMLButtonElement;
                                if (applyBtn) {
                                    applyBtn.classList.add('applied');
                                    applyBtn.innerHTML = '<i class="codicon codicon-check"></i>';
                                }
                            });
                        }
                        checkAndSyncMessageAppliedState(message.messageId);


                    } else if (blockEl && !message.success) {
                        // 1. STOP ALL SPINNERS & RESTORE BUTTON STATES
                        const targetApplyBtn = blockEl.querySelector('.apply-btn, .apply-mutation-btn') as HTMLButtonElement;
                        if (targetApplyBtn) {
                            targetApplyBtn.disabled = false;
                            targetApplyBtn.classList.remove('applied');
                            targetApplyBtn.classList.add('delete-btn', 'apply-failed-btn');
                            targetApplyBtn.innerHTML = '<i class="codicon codicon-error"></i> Failed';
                            targetApplyBtn.title = message.error || "Patch failed to match file content on disk. Click to retry.";
                        }

                        // Reset any active repair buttons in this block
                        blockEl.querySelectorAll('.fix-ai-btn, .hunk-fix-ai-btn, .repairBtn, .row-fix-ai-btn').forEach((activeRepairBtn: any) => {
                            activeRepairBtn.disabled = false;
                            activeRepairBtn.innerHTML = activeRepairBtn.classList.contains('hunk-fix-ai-btn')
                                ? '<span class="codicon codicon-sparkle"></span> Fix Hunk'
                                : '<span class="codicon codicon-sparkle"></span> Fix with AI';
                        });

                        if (mainApplyBtn) {
                            mainApplyBtn.disabled = false;
                            mainApplyBtn.classList.remove('applied', 'sequential-applying');
                            mainApplyBtn.classList.add('delete-btn', 'apply-failed-btn');
                            mainApplyBtn.innerHTML = '<i class="codicon codicon-error"></i>';
                        }

                        // 2. TAB SYNC: Highlight the failing tab
                        if (message.hunkIndex !== undefined) {
                            const tab = blockEl.querySelector(`.hunk-tab-${message.hunkIndex}`) as HTMLElement;
                            if (tab) {
                                tab.classList.add('status-failed', 'active');
                                tab.querySelector('.hunk-status-icon i')!.className = 'codicon codicon-error';

                                blockEl.querySelectorAll('.hunk-tab, .hunk-tab-content').forEach(el => {
                                    if (el !== tab && !el.classList.contains(`hunk-pane-${message.hunkIndex}`)) {
                                        el.classList.remove('active');
                                    }
                                });
                                blockEl.querySelector(`.hunk-pane-${message.hunkIndex}`)?.classList.add('active');
                            }
                        }

                        // 3. VISUAL RED ALERT: Highlight card in red and expand it so the user can inspect
                        blockEl.classList.add('malformed', 'apply-failed');
                        (blockEl as HTMLElement).style.border = '2px solid var(--vscode-charts-red)';
                        (blockEl as HTMLElement).style.backgroundColor = 'rgba(244, 71, 71, 0.08)';
                        (blockEl as HTMLDetailsElement).open = true;

                        // 4. INSERT "Fix with AI" & "Manual Stitch" CONTROLS INSIDE THE SPECIFIC HUNK PANE AS WELL
                        const rawCode = blockEl.dataset.rawCode ? decodeURIComponent(blockEl.dataset.rawCode) : (blockEl.querySelector('pre code')?.textContent || "");

                        if (message.hunkIndex !== undefined && message.hunkIndex !== -1) {
                            const targetPane = blockEl.querySelector(`.hunk-pane-${message.hunkIndex}`) as HTMLElement;
                            if (targetPane) {
                                const hunkActions = targetPane.querySelector('.aider-hunk-actions');
                                if (hunkActions && !hunkActions.querySelector('.hunk-fix-ai-btn')) {
                                    const paneFixBtn = document.createElement('button');
                                    paneFixBtn.className = 'code-action-btn apply-btn hunk-fix-ai-btn';
                                    paneFixBtn.style.cssText = 'background-color: var(--vscode-charts-purple) !important; color: white !important;';
                                    paneFixBtn.innerHTML = '<span class="codicon codicon-sparkle"></span> Fix Hunk';
                                    paneFixBtn.title = `Ask AI to repair Hunk ${message.hunkIndex + 1} against disk content`;
                                    paneFixBtn.onclick = (e: MouseEvent) => {
                                        e.stopPropagation();
                                        paneFixBtn.disabled = true;
                                        paneFixBtn.innerHTML = '<div class="spinner"></div> Fixing...';
                                        vscode.postMessage({
                                            command: 'replaceCode',
                                            filePath: message.filePath,
                                            content: "REPAIR_REQUESTED",
                                            messageId: message.messageId,
                                            blockIndex: message.blockIndex,
                                            hunkIndex: message.hunkIndex,
                                            options: { silent: true, blockIndex: message.blockIndex, hunkIndex: message.hunkIndex }
                                        });
                                    };
                                    hunkActions.insertBefore(paneFixBtn, hunkActions.firstChild);
                                }
                            }
                        }

                        // 5. ALSO ADD CARD-LEVEL ACTION BUTTONS
                        const actions = blockEl.querySelector('.code-actions');
                        if (actions) {
                            if (!actions.querySelector('.fix-ai-btn')) {
                                const fixAiBtn = document.createElement('button');
                                fixAiBtn.className = 'code-action-btn apply-btn fix-ai-btn';
                                fixAiBtn.style.cssText = 'background-color: var(--vscode-charts-purple) !important; color: white !important;';
                                fixAiBtn.innerHTML = '<span class="codicon codicon-sparkle"></span> Fix Failed Hunk';
                                fixAiBtn.title = "Ask AI to repair this specific patch against current disk content";
                                fixAiBtn.onclick = (e: MouseEvent) => {
                                    e.stopPropagation();
                                    fixAiBtn.disabled = true;
                                    fixAiBtn.innerHTML = '<div class="spinner"></div> Repairing...';
                                    vscode.postMessage({ 
                                        command: 'replaceCode', 
                                        filePath: message.filePath, 
                                        content: "REPAIR_REQUESTED", 
                                        messageId: message.messageId, 
                                        blockIndex: message.blockIndex,
                                        hunkIndex: message.hunkIndex,
                                        options: { silent: true, blockIndex: message.blockIndex, hunkIndex: message.hunkIndex }
                                    });
                                };
                                actions.insertBefore(fixAiBtn, actions.firstChild);
                            }

                            if (!actions.querySelector('.manual-fix-btn')) {
                                const manualFixBtn = document.createElement('button');
                                manualFixBtn.className = 'code-action-btn secondary-btn manual-fix-btn';
                                manualFixBtn.style.cssText = 'border-color: var(--vscode-charts-orange); color: var(--vscode-charts-orange);';
                                manualFixBtn.innerHTML = '<span class="codicon codicon-tools"></span> Manual Stitch';
                                manualFixBtn.title = "Open side-by-side manual stitching view";
                                manualFixBtn.onclick = (e: MouseEvent) => {
                                    e.stopPropagation();
                                    openRawCodeModal(
                                        message.messageId, 
                                        message.blockIndex, 
                                        message.filePath, 
                                        rawCode, 
                                        message.hunkIndex !== undefined ? message.hunkIndex : 0,
                                        blockEl?.id
                                    );
                                };
                                actions.insertBefore(manualFixBtn, actions.children[1] || actions.firstChild);
                            }
                        }
                    }




                    // Update Progress Bar on complete
                    if (message.totalCount > 0) {
                        const bar = document.getElementById(`progress-bar-${message.messageId}`);
                        if (bar) {
                            const pct = Math.round(((message.currentIndex + 1) / message.totalCount) * 100);
                            bar.style.width = `${pct}%`;
                            if (pct === 100) {
                                bar.style.background = 'var(--vscode-charts-green)';
                            }
                        }
                    }

                    // Update master button state via authoritative calculation
                    if (message.messageId) {
                        if (!message.success) {
                            import('./messageRenderer.js').then(m => {
                                m.syncResultsListRows(message.messageId);
                                m.checkAndSyncMessageAppliedState(message.messageId);
                            });
                        } else {
                            checkAndSyncMessageAppliedState(message.messageId);
                        }

                        const resultsList = document.getElementById(`results-${message.messageId}`) || wrapper?.querySelector('.apply-results-list');
                        if (resultsList && isUndo) {
                            const stillPending = resultsList.querySelectorAll('.spinner, .codicon-loading').length;
                            if (stillPending === 0) {
                                const progressBar = document.getElementById(`progress-container-${message.messageId}`);
                                if (progressBar) progressBar.style.display = 'none';
                                (resultsList as HTMLElement).style.display = 'none';
                            }
                        }
                    }                    
                }
                break;

            // Handle direct replaceCode command from the extension
            case 'replaceCode':
                {
                    const { filePath, content, options } = message;
                    vscode.commands.executeCommand('lollms-vs-coder.replaceCode', filePath, content, this, message.id, options ?? {});
                }
                break;
            case 'provideFileContentForDiff':
                {
                    const { currentContent, changeIndex } = message;
                    if (changeIndex === 9999) {
                        // Special routing for File Repair Studio code preview
                        import('./ui.js').then(ui => {
                            ui.fileRepairStudioState.currentCode = currentContent || '';
                            ui.renderRepairCodePreview(currentContent || '');
                        });
                        break;
                    }
                    const changes = (window as any).currentStagingChanges || [];
                    const change = changes[changeIndex];
                    if (change && typeof (window as any).renderSplitDiff === 'function') {
                        (window as any).renderSplitDiff(currentContent || '', change.content || '');
                    } else {
                        const viewer = document.getElementById('staging-diff-content');
                        if (viewer) {
                            viewer.innerHTML = '<div style="padding:20px; color:var(--vscode-errorForeground);">Failed to load diff.</div>';
                        }
                    }
                }
                break;
            case 'showContextDetails':
                {
                    const { title, content } = message;
                    if (dom.contextViewerModal && dom.contextViewerDisplay && dom.contextViewerTitle) {
                        dom.contextViewerTitle.textContent = title;

                        // We use a custom configuration for the sanitizer to allow data-uri images in the preview
                        const previewHtml = (window as any).marked.parse(content);
                        dom.contextViewerDisplay.innerHTML = (window as any).DOMPurify.sanitize(previewHtml, {
                            ADD_TAGS: ['img', 'span', 'i', 'details', 'summary', 'b', 'strong'],
                            ADD_ATTR: ['src', 'style', 'class', 'open'],
                            ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|ftp|tel|file):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i // Default
                        });

                        // Specific fix: allow data: URIs for the base64 images
                        const images = dom.contextViewerDisplay.querySelectorAll('img');
                        images.forEach(img => {
                            // Ensure data URIs are preserved if sanitizer stripped them due to strict default regex
                            const rawMatch = content.match(/src="(data:image\/[^"]+)"/);
                            if (rawMatch && !img.src.startsWith('data:')) {
                                img.src = rawMatch[1];
                            }
                        });

                        dom.contextViewerModal.classList.add('visible');

                        // Apply syntax highlighting to code blocks in the modal
                        dom.contextViewerDisplay.querySelectorAll('pre code').forEach(block => {
                            (window as any).Prism.highlightElement(block);
                        });
                    }
                }
                break;
            }
    } catch(e: any) {
        console.error("Lollms Webview Error: Failed to process message from extension.", e);
        vscode.postMessage({ command: 'showError', message: 'Webview error: ' + e.message });
    }
}

