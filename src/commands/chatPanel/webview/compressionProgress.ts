
/**
 * Live animated HUD for context compression.
 *
 * Renders every compression stage the moment it runs, and makes the single most
 * important distinction explicit to the user: whether the step is deterministic
 * (LLM-free: deduplication, tree pruning, symbol/structure shrinking, muting) or
 * whether the model is being called (history planning and chunk summarization).
 *
 * The card is injected into the existing generating overlay so it disappears
 * automatically once the task finishes, and it never needs markup or CSS edits
 * in chatPanel.html / chatPanel.css.
 */

type CompressionEngine = 'llm' | 'deterministic';
type CompressionStatus = 'running' | 'done' | 'warn';

interface CompressionStepInput {
    phase?: string;
    title?: string;
    engine?: CompressionEngine;
    detail?: string;
    status?: CompressionStatus;
    percent?: number | null;
}

interface CompressionStep {
    key: string;
    title: string;
    engine: CompressionEngine;
    detail: string;
    status: CompressionStatus;
}

const CARD_ID = 'compression-progress-card';
const STYLE_ID = 'compression-progress-style';

const order: string[] = [];
const steps = new Map<string, CompressionStep>();
let lastPercent: number | null = null;
let reportedPercent: number | null = null;
let completedCount = 0;

const ENGINE_META: Record<CompressionEngine, { label: string; color: string; icon: string }> = {
    llm: { label: 'Uses LLM', color: 'var(--vscode-charts-orange, #e08a2e)', icon: '🤖' },
    deterministic: { label: 'LLM-free', color: 'var(--vscode-charts-green, #49c05a)', icon: '⚡' },
};

function escapeHtml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function ensureStyles(): void {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
@keyframes cph-spin { to { transform: rotate(360deg); } }
@keyframes cph-orbit { to { transform: rotate(360deg); } }
@keyframes cph-pulse { 0%,100% { transform: scale(.75); opacity: .4; } 50% { transform: scale(1.2); opacity: 1; } }
@keyframes cph-scan { 0% { transform: translateX(-14px); } 100% { transform: translateX(30px); } }
@keyframes cph-fade-in { from { opacity: 0; transform: translateY(-2px); } to { opacity: 1; transform: none; } }
@keyframes cph-shimmer { 0% { background-position: 0% 0; } 100% { background-position: 200% 0; } }
.cph-card {
    margin-top: 8px; padding: 8px 10px; border-radius: 6px;
    border-left: 3px solid var(--vscode-charts-orange, #e08a2e);
    background: rgba(127,127,127,0.08);
    display: flex; flex-direction: column; gap: 6px;
    animation: cph-fade-in .25s ease;
}
.cph-head { display: flex; align-items: center; gap: 10px; }
.cph-svg { flex: 0 0 auto; overflow: visible; }
.cph-ring {
    fill: none; stroke: var(--vscode-charts-orange, #e08a2e); stroke-width: 1.6;
    stroke-dasharray: 10 46; transform-origin: 18px 18px;
    animation: cph-spin 1.6s linear infinite;
}
.cph-node {
    fill: var(--vscode-charts-green, #49c05a); transform-box: fill-box; transform-origin: center;
    animation: cph-pulse 1.4s ease-in-out infinite;
}
.cph-orbit {
    fill: var(--vscode-charts-blue, #4aa3ff); transform-origin: 18px 18px;
    animation: cph-orbit 2.4s linear infinite;
}
.cph-scan {
    fill: var(--vscode-charts-orange, #e08a2e); opacity: .18;
    animation: cph-scan 1.8s linear infinite;
}
.cph-titles { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.cph-title { font-size: 11.5px; font-weight: 700; }
.cph-sub { font-size: 10px; opacity: .72; }
.cph-counter {
    margin-left: auto; font-size: 9px; font-weight: 700; letter-spacing: .4px;
    padding: 2px 7px; border-radius: 9px; white-space: nowrap;
    border: 1px solid var(--vscode-charts-orange, #e08a2e); color: var(--vscode-charts-orange, #e08a2e);
}
.cph-bar-wrap { display: flex; align-items: center; gap: 8px; }
.cph-bar {
    position: relative; flex: 1 1 auto; height: 6px; border-radius: 3px;
    background: rgba(127,127,127,0.22); overflow: hidden;
}
.cph-bar-fill {
    height: 100%; width: 0%; border-radius: 3px; transition: width .3s ease;
    background: linear-gradient(90deg, var(--vscode-charts-green, #49c05a), var(--vscode-charts-blue, #4aa3ff));
}
.cph-bar-fill.is-active {
    background-image:
        linear-gradient(90deg, var(--vscode-charts-green, #49c05a), var(--vscode-charts-blue, #4aa3ff)),
        linear-gradient(90deg, rgba(255,255,255,.35) 0%, rgba(255,255,255,0) 50%, rgba(255,255,255,.35) 100%);
    background-size: 100% 100%, 200% 100%;
    background-blend-mode: normal;
    animation: cph-shimmer 1.4s linear infinite;
}
.cph-pct {
    flex: 0 0 auto; min-width: 34px; text-align: right;
    font-size: 10px; font-weight: 700; font-variant-numeric: tabular-nums; opacity: .85;
}
.cph-steps {
    list-style: none; margin: 0; padding: 0;
    display: flex; flex-direction: column; gap: 4px;
    max-height: 190px; overflow-y: auto;
}
.cph-step {
    display: flex; gap: 8px; align-items: flex-start;
    font-size: 10.5px; padding: 3px 4px; border-radius: 4px;
    animation: cph-fade-in .22s ease;
}
.cph-step-icon { flex: 0 0 auto; width: 14px; display: inline-flex; justify-content: center; margin-top: 1px; }
.cph-step-body { min-width: 0; }
.cph-step-title { font-weight: 600; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.cph-step-detail { opacity: .68; font-size: 9.8px; line-height: 1.3; }
.cph-badge {
    font-size: 8.6px; font-weight: 800; letter-spacing: .3px;
    padding: 1px 6px; border-radius: 9px; border: 1px solid currentColor; white-space: nowrap;
}
.cph-spin-dot {
    width: 11px; height: 11px; border-radius: 50%;
    border: 2px solid rgba(127,127,127,0.35);
    border-top-color: var(--vscode-charts-orange, #e08a2e);
    animation: cph-spin .8s linear infinite;
}
`;
    document.head.appendChild(style);
}

function statusIcon(status: CompressionStatus): string {
    if (status === 'running') return '<span class="cph-spin-dot"></span>';
    if (status === 'warn') return '<span class="codicon codicon-warning" style="color:var(--vscode-charts-red,#e05252);"></span>';
    return '<span class="codicon codicon-check" style="color:var(--vscode-charts-green,#49c05a);"></span>';
}

function renderStepsHtml(): string {
    return order.map(key => {
        const step = steps.get(key);
        if (!step) return '';
        const meta = ENGINE_META[step.engine];
        const badge = `<span class="cph-badge" style="color:${meta.color};">${meta.icon} ${meta.label}</span>`;
        const detail = step.detail ? `<div class="cph-step-detail">${escapeHtml(step.detail)}</div>` : '';
        return `<li class="cph-step">
            <span class="cph-step-icon">${statusIcon(step.status)}</span>
            <div class="cph-step-body">
                <div class="cph-step-title">${escapeHtml(step.title)} ${badge}</div>
                ${detail}
            </div>
        </li>`;
    }).join('');
}

/**
 * Derives a determinate progress percentage from the observed steps.
 * Completed stages advance the bar; the currently running stage is credited a
 * small in-flight fraction so the bar keeps visibly moving between stages.
 * An explicit percentage from the backend always takes precedence.
 */
function computeProgressPercent(): number {
    const total = order.length;
    if (total === 0) return 0;

    if (typeof reportedPercent === 'number') {
        return Math.max(0, Math.min(100, Math.round(reportedPercent)));
    }

    const base = (completedCount / total) * 100;
    const activeFraction = completedCount < total ? 0.5 * (100 / total) : 0;
    return Math.min(100, Math.round(base + activeFraction));
}

function ensureCard(mount: HTMLElement): HTMLElement {
    let card = document.getElementById(CARD_ID) as HTMLElement | null;
    if (!card) {
        card = document.createElement('div');
        card.id = CARD_ID;
    }
    if (card.parentElement !== mount) {
        mount.appendChild(card);
    }
    return card;
}

function render(): void {
    ensureStyles();
    const mount = document.getElementById('generating-overlay') || document.getElementById('messages');
    if (!mount) return;

    const card = ensureCard(mount as HTMLElement);
    const llmCount = order.filter(key => steps.get(key)?.engine === 'llm').length;
    const current = steps.get(order[order.length - 1]);
    const currentEngine: CompressionEngine = current ? current.engine : 'deterministic';
    const accent = ENGINE_META[currentEngine].color;
    const subtitle = current
        ? `${current.title}${current.detail ? ' — ' + current.detail : ''}`
        : 'Preparing…';

    const percent = computeProgressPercent();
    const isComplete = completedCount >= order.length && order.length > 0;
    const fillClass = isComplete ? 'cph-bar-fill' : 'cph-bar-fill is-active';

    card.className = 'cph-card';
    card.style.borderLeftColor = accent;
    card.innerHTML = `
        <div class="cph-head">
            <svg class="cph-svg" width="36" height="36" viewBox="0 0 36 36" aria-hidden="true">
                <circle class="cph-ring" cx="18" cy="18" r="13"></circle>
                <circle class="cph-node" cx="18" cy="6" r="3"></circle>
                <circle class="cph-orbit" cx="31" cy="18" r="2.6"></circle>
                <rect class="cph-scan" x="2" y="10" width="6" height="16" rx="3"></rect>
            </svg>
            <div class="cph-titles">
                <strong class="cph-title">Context compression</strong>
                <span class="cph-sub">${escapeHtml(subtitle)}</span>
            </div>
            <span class="cph-counter" style="border-color:${accent}; color:${accent};">${completedCount}/${order.length} step${order.length === 1 ? '' : 's'} · ${llmCount} LLM</span>
        </div>
        <div class="cph-bar-wrap">
            <div class="cph-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}">
                <div class="${fillClass}" style="width:${percent}%;"></div>
            </div>
            <span class="cph-pct">${percent}%</span>
        </div>
        <ul class="cph-steps">${renderStepsHtml()}</ul>
    `;

    const list = card.querySelector('.cph-steps') as HTMLElement | null;
    if (list) list.scrollTop = list.scrollHeight;
}

export function handleCompressionProgress(input?: CompressionStepInput): void {
    if (!input || !input.title) return;

    const key = String(input.phase || input.title);
    const isNewStep = !steps.has(key);
    if (isNewStep) {
        // A new stage starting implies the previously running stage has finished.
        steps.forEach(step => {
            if (step.status === 'running') step.status = 'done';
        });
        order.push(key);
    }

    steps.set(key, {
        key,
        title: String(input.title),
        engine: input.engine === 'llm' ? 'llm' : 'deterministic',
        detail: String(input.detail || ''),
        status: input.status === 'done' ? 'done' : (input.status === 'warn' ? 'warn' : 'running'),
    });

    // Recompute the number of finished stages so the bar reflects real work done.
    completedCount = order.filter(k => steps.get(k)?.status !== 'running').length;

    if (typeof input.percent === 'number' && Number.isFinite(input.percent)) {
        reportedPercent = Math.max(0, Math.min(100, input.percent));
    } else {
        reportedPercent = null;
    }
    lastPercent = computeProgressPercent();

    render();
}

export function clearCompressionProgress(): void {
    document.getElementById(CARD_ID)?.remove();
    order.length = 0;
    steps.clear();
    lastPercent = null;
    reportedPercent = null;
    completedCount = 0;
}
