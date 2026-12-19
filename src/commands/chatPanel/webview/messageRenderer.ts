import { dom, vscode, state } from './dom.js';
import { isScrolledToBottom, scrollMessagesToBottom, collapseBlockWithScrollPreservation, parseAiderHunks, parseFileTagAttributes, isValidFilePath, createFilePatternMatcher } from './utils.js';
import { extractFileBlocks, normalizePseudoFileBlocks } from './plugins/fileOpPlugin.js';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import mermaid from 'mermaid';
import Prism from 'prismjs';
import cytoscape from 'cytoscape';
import coseBilkent from 'cytoscape-cose-bilkent';
import cytoscapeDagre from 'cytoscape-dagre';

cytoscape.use(coseBilkent);
cytoscape.use(cytoscapeDagre);
import { renderWorkspaceMatrix, openRawCodeModal, updateProgressBar, setCalculatingTokens } from './ui.js';
import { applyDiffToString, applySearchReplace, normalizeAiderContent } from './utils.js';
import { detectDefaultShellLang } from './utils.js';
import { renderAssistantMessage } from './renderers/assistant_message_renderer.js';

// CodeMirror imports
import { EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { searchKeymap, openSearchPanel, search, getSearchQuery } from "@codemirror/search";
import { markdown } from "@codemirror/lang-markdown";
import { oneDark } from "@codemirror/theme-one-dark";


// 🛠️ PLUGINS REGISTRY
import { registerPlugin, pluginRegistry, PluginContext } from './pluginSystem.js';
import { initSubAgentPanel } from './plugins/subAgentPlugin.js';
import { contextExpansionPlugin } from './plugins/contextExpansionPlugin.js';
import { projectMemoryPlugin } from './plugins/projectMemoryPlugin.js';
import { milestonePlugin } from './plugins/milestonePlugin.js';
import { processingPlugin, findBalancedProcessingBlockRanges } from './plugins/processingPlugin.js';
import { formPlugin, parseAndRenderFormContent } from './plugins/formPlugin.js';
import { fileOpPlugin, fileMutationPlugin, getTreePlugin, showFilePlugin, unpackDirectoryPlugin, peekFilesPlugin, loadStructurePlugin, showSymbolPlugin, runTestsPlugin, readExternalFilePlugin, executeCodePlugin, grepPlugin, manageSymbolsPlugin, readFullFilePlugin } from './plugins/fileOpPlugin.js';
import { breakpointPlugin } from './plugins/breakpointPlugin.js';
import { imageAssetPlugin } from './plugins/imageAssetPlugin.js';
import { imageGenPlugin } from './plugins/imageGenPlugin.js';
import { imageResultPlugin } from './plugins/imageResultPlugin.js';
import { planStatusPlugin } from './plugins/planStatusPlugin.js';
import { toolPlugin } from './plugins/toolPlugin.js';
import { sparqlPlugin } from './plugins/sparqlPlugin.js';
import { missionBriefingPlugin } from './plugins/missionBriefingPlugin.js';
import { thinkPlugin } from './plugins/thinkPlugin.js';

import { loadKnowledgePlugin, updateKnowledgePlugin } from './plugins/knowledgePlugin.js';
import { insightPlugin } from './plugins/insightPlugin.js';
import { gitDiffPlugin } from './plugins/gitDiffPlugin.js';
import { userInstructionPlugin } from './plugins/userInstructionPlugin.js';
import { requestMoreRoundsPlugin } from './plugins/requestMoreRoundsPlugin.js';
import { findingsPlugin } from './plugins/findingsPlugin.js';
import { reformulationPlugin } from './plugins/reformulationPlugin.js';

let pluginsInitialized = false;

export function ensurePluginsInitialized() {
    if (pluginsInitialized && pluginRegistry.length > 0) return;
    pluginRegistry.length = 0;
    const allPlugins = [
        thinkPlugin,
        fileMutationPlugin,
        loadKnowledgePlugin,
        updateKnowledgePlugin,
        contextExpansionPlugin,
        projectMemoryPlugin,
        milestonePlugin,
        processingPlugin,
        formPlugin,
        fileOpPlugin,
        getTreePlugin,
        showFilePlugin,
        unpackDirectoryPlugin,
        peekFilesPlugin,
        loadStructurePlugin,
        showSymbolPlugin,
        manageSymbolsPlugin,
        grepPlugin,
        readFullFilePlugin,
        runTestsPlugin,
        readExternalFilePlugin,
        executeCodePlugin,
        breakpointPlugin,
        imageAssetPlugin,
        imageGenPlugin,
        imageResultPlugin,
        planStatusPlugin,
        toolPlugin,
        sparqlPlugin,
        missionBriefingPlugin,
        insightPlugin,
        gitDiffPlugin,
        userInstructionPlugin,
        requestMoreRoundsPlugin,
        findingsPlugin,
        reformulationPlugin
    ];
    allPlugins.forEach(p => {
        if (p) {
            registerPlugin(p);
        }
    });
    try { initSubAgentPanel(); } catch { /* panel is optional; never block rendering */ }
    if (pluginRegistry.length > 0) {
        pluginsInitialized = true;
    }
}

// Initial eager attempt
ensurePluginsInitialized();
installAgentUiListener();
(window as any).renderCytoscapeDiagram = renderCytoscapeDiagram;

export function makeTreeInteractive(treeText: string): string {
    if (!treeText || (!treeText.includes('[M]') && !treeText.includes('[D]'))) return treeText;

    const lines = treeText.split('\n');
    const dirStack: { indent: number; dir: string }[] = [];
    const outputLines: string[] = [];

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trim();
        const indentMatch = line.match(/^(\s*)/);
        const indent = indentMatch ? indentMatch[1].length : 0;

        const dirMatch = trimmed.match(/^([a-zA-Z0-9_\-\.\/]+)\/:\s*$/);
        if (dirMatch) {
            let dirName = dirMatch[1].replace(/^\.\/?/, '');
            while (dirStack.length > 0 && dirStack[dirStack.length - 1].indent >= indent) {
                dirStack.pop();
            }
            const parentDir = dirStack.length > 0 ? dirStack[dirStack.length - 1].dir : '';
            const fullDir = parentDir ? (dirName ? `${parentDir}/${dirName}` : parentDir) : dirName;
            dirStack.push({ indent, dir: fullDir });
            outputLines.push(line);
            continue;
        }

        const fileTagMatch = line.match(/^(\s*(?:├──|└──|\|──)\s+)([a-zA-Z0-9_\-\.]+)\s+(\[(?:M|D)\])/);
        if (fileTagMatch) {
            const fileName = fileTagMatch[2];
            const tag = fileTagMatch[3];
            const isMuted = tag === '[M]';

            let currentDir = '';
            for (let s = dirStack.length - 1; s >= 0; s--) {
                if (dirStack[s].indent < indent) {
                    currentDir = dirStack[s].dir;
                    break;
                }
            }
            const relPath = currentDir ? `${currentDir}/${fileName}` : fileName;
            const title = isMuted 
                ? `Click to unmute ${relPath} and activate full content [C]` 
                : `Click to upgrade ${relPath} to full code [C]`;

            const chipHtml = `<span class="tree-unmute-tag" data-path="${relPath}" title="${title}">${tag}</span>`;
            outputLines.push(line.replace(tag, chipHtml));
            continue;
        }

        outputLines.push(line);
    }

    return outputLines.join('\n');
}
(window as any).makeTreeInteractive = makeTreeInteractive;

export function areFilesMatching(pathA: string, pathB: string): boolean {
    if (!pathA || !pathB) return false;
    const cleanA = pathA.replace(/\\/g, '/').toLowerCase().trim().replace(/^\.?\/+/, '');
    const cleanB = pathB.replace(/\\/g, '/').toLowerCase().trim().replace(/^\.?\/+/, '');
    if (cleanA === cleanB) return true;
    if (cleanA.includes('/') && !cleanB.includes('/')) {
        const partsA = cleanA.split('/');
        return partsA[partsA.length - 1] === cleanB && partsA.slice(1).join('/') === cleanB;
    }
    if (cleanB.includes('/') && !cleanA.includes('/')) {
        const partsB = cleanB.split('/');
        return partsB[partsB.length - 1] === cleanA && partsB.slice(1).join('/') === cleanA;
    }
    return false;
}

export function isProjectFile(filePathOrItem: any): boolean {
    const f = typeof filePathOrItem === 'string' ? filePathOrItem : (filePathOrItem?.path || '');
    if (!f) return true;
    const norm = f.replace(/\\/g, '/').toLowerCase().trim();
    if (
        norm.includes('.lollms/external_files') || 
        norm.startsWith('.lollms/external_files') ||
        norm.startsWith('external/') || 
        norm.includes('/external/') ||
        norm.startsWith('http://') ||
        norm.startsWith('https://') ||
        norm.includes('.lollms/')
    ) {
        return false;
    }

    const isAbs = /^[a-zA-Z]:[\\/]/.test(norm) || norm.startsWith('/');
    if (isAbs) {
        const wsFolders: any[] = (window as any).workspaceFolders || (state as any).workspaceFolders || [];
        if (wsFolders.length > 0) {
            const isInsideAny = wsFolders.some((wf: any) => {
                const raw = typeof wf === 'string' ? wf : (wf.fsPath || wf.uri || '');
                let cleanWf = raw.replace(/\\/g, '/').toLowerCase().trim();
                try { cleanWf = decodeURIComponent(cleanWf); } catch {}
                cleanWf = cleanWf.replace(/^file:\/\/\/?/i, '');
                return cleanWf && (norm === cleanWf || norm.startsWith(cleanWf + '/'));
            });
            if (!isInsideAny) {
                return false;
            }
        } else {
            return false;
        }
    }

    return true;
}
(window as any).isProjectFile = isProjectFile;

export function stripThinkingTags(text: string): string {
    if (typeof text !== 'string') return '';
    return text
        .replace(/<(?:think|thinking|thought|analysis|reasoning)\b[^>]*>[\s\S]*?<\/(?:think|thinking|thought|analysis|reasoning)>/gi, '')
        .replace(/<(?:think|thinking|thought|analysis|reasoning)\b[^>]*>[\s\S]*$/gi, '')
        .trim();
}
(window as any).stripThinkingTags = stripThinkingTags;


const RENDER_THROTTLE_MS = 200;

const langMap: { [key: string]: string } = {
    'js': 'javascript',
    'ts': 'typescript',
    'py': 'python',
    'sh': 'bash',
    'shell': 'bash',
    'cs': 'csharp',
    'cpp': 'cpp',
    'c++': 'cpp',
    'h': 'c',
    'hpp': 'cpp',
    'txt': 'plaintext',
    'md': 'markdown',
    'yml': 'yaml',
    'yaml': 'yaml',
    'json': 'json',
    'skill': 'json',
    'vue': 'html',
    'svelte': 'html',
    'ejs': 'html',
    'erb': 'html',
    'hbs': 'html',
    'handlebars': 'html',
    'xml': 'xml',
    'htm': 'html',
    'html': 'html',
    'svg': 'markup'
};

try {
    marked.setOptions({
        breaks: true,
        gfm: true,
    } as any);
} catch (e) {
    console.error("Failed to configure marked:", e);
}

const sanitizer = typeof DOMPurify === 'function' ? (DOMPurify as any)(window) : DOMPurify;
const SANITIZE_CONFIG = {
    ADD_TAGS: ['iframe', 'script', 'style', 'button', 'i', 'span', 'details', 'summary', 'b', 'strong', 'code', 'pre', 'ul', 'ol', 'li', 'div', 'input', 'textarea', 'select', 'option', 'label', 'svg', 'path', 'circle'],
    ADD_ATTR: [
        'target', 'allow', 'allowfullscreen', 'frameborder', 'scrolling', 
        'onclick', 'data-value', 'data-type', 'data-message-id', 'data-pid',
        'data-files', 'data-block-id', 'data-action', 'data-id', 'data-section', 'data-title', 
        'data-content', 'data-importance', 'data-mem-id', 'data-path', 'data-symbol',
        'data-block-index', 'data-raw-code', 'data-code', 'data-lang', 'data-hunk-index', 'data-idx', 'data-closed',
        'data-base', 'data-label', 'data-branch', 'data-files-count', 'data-raw-instruction', 'data-title',
        'data-start-ms', 'data-form-id', 'data-group', 'data-question-name', 'data-question-label', 'type', 'name', 'value', 'checked', 'placeholder', 'selected', 'rows',
        'open', 'style', 'viewBox', 'd', 'cx', 'cy', 'r', 'fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-dashoffset', 'stroke-linecap', 'stroke-linejoin', 'pathLength', 'aria-hidden', 'width', 'height'
    ],
    // IMPORTANT: Allow all classes for our custom UI blocks
    ADD_CLASSES: { 
        '*': [
            'user-instruction-card', 'user-instruction-header', 'user-instruction-title-group',
            'user-instruction-icon', 'user-instruction-headings', 'user-instruction-kicker',
            'user-instruction-title', 'user-instruction-badges', 'user-instruction-badge',
            'user-instruction-streaming', 'user-instruction-body', 'user-instruction-footer',
            'user-instruction-hint', 'user-instruction-actions', 'copy-user-instruction-btn',
            'report-user-instruction-btn',
            'expansion-request-block', 'context-expansion-block', 'expansion-header', 'expansion-body', 
            'expansion-file-list', 'expansion-file-item', 'code-action-btn', 'apply-btn', 
            'add-files-to-context-btn', 'add-and-reprompt-btn', 'copy-files-to-clipboard-btn',
            'learning-card', 'learning-card-header', 'learning-body', 'learning-title', 
            'learning-content', 'learning-meta', 'project-memory-block', 'memory-summary',
            // File Operations Cards & Rows
            'file-operation-block', 'file-operation-header', 'file-operation-details', 
            'file-operation-actions', 'file-op-btn', 'path-old', 'path-new', 'file-operation-arrow',
            // Milestones, Progress, and Builder Reports
            'milestone-card', 'milestone-card-header', 'milestone-body', 'milestone-section', 
            'win', 'hurdle', 'fix', 'milestone-section-title', 'milestone-section-content',
            'builder_report', 'objective', 'briefing', 'timeline', 'timeline-item', 
            'timeline-dot', 'spinner', 'step', 'active', 'success', 'failed', 'git-event',
            'agent-thought-step', 'thought-label', 'collapsible-content',
            'memory-hydration-block',
            'context-verifier-alert', 'blame-librarian-btn',
            'turn-injection-bubble',
            // Findings card (findingsPlugin)
            'findings-card', 'findings-details', 'findings-header', 'findings-title-group',
            'findings-icon', 'findings-kicker', 'findings-badges', 'findings-streaming',
            'findings-body', 'findings-footer', 'copy-findings-btn',
            // User message reformulation card (reformulationPlugin)
            'reformulation-card', 'reformulation-details', 'reformulation-header',
            'reformulation-title-group', 'reformulation-icon', 'reformulation-kicker',
            'reformulation-badges', 'reformulation-streaming', 'reformulation-body',
            'reformulation-footer', 'copy-reformulation-btn'
        ] 
    }
};

function unescapeXml(safe: string): string {
    if (!safe) return '';
    return safe.replace(/&(lt|gt|amp|apos|quot);/g, (match, entity) => {
        const map: { [key: string]: string } = {
            'lt': '<',
            'gt': '>',
            'amp': '&',
            'apos': "'",
            'quot': '"'
        };
        return map[entity] || match;
    });
}

/**
 * Renders lines of code with a specific diff type (added, removed, or unchanged).
 */
function renderLines(lines: string[], type: 'added' | 'removed' | 'unchanged'): string {
    return lines.map(line => {
        // Escape special characters to ensure code symbols are rendered correctly.
        const escaped = line.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;");
        const safeLine = escaped.length === 0 ? ' ' : escaped;
        return `<div class="aider-diff-line aider-diff-${type}"><span class="aider-diff-code">${safeLine}</span></div>`;
    }).join('');
}

function createButton(text: string, icon: string, onClick: () => void, className = 'code-action-btn', tooltip?: string): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.className = className;
    btn.title = tooltip || text;
    
    btn.innerHTML = `<span class="codicon ${icon}"></span>`;
    
    btn.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        try {
            onClick();
            // Removed optimistic 'applied' logic. 
            // Color change is now driven by extension success signal.
        } catch (err) {
            console.error(`Error executing action for ${text || tooltip}:`, err);
        }
    };
    return btn;
}

// Dynamic block creation moved to specialized plugins to unify Discussion/Agent modes.

function enablePanZoom(container: HTMLElement) {
    let zoomScale = 1;
    let panX = 0;
    let panY = 0;
    let isDragging = false;
    let startX = 0;
    let startY = 0;

    const svg = container.querySelector('svg') as unknown as SVGSVGElement;
    if (!svg) return;

    container.style.overflow = 'hidden';
    container.style.cursor = 'grab';
    container.style.border = '1px solid var(--vscode-widget-border)';
    container.style.borderRadius = '4px';
    container.style.background = 'var(--vscode-editor-background)';
    container.style.minHeight = '400px'; 
    container.style.position = 'relative';

    svg.style.transformOrigin = '0 0';
    svg.style.transition = 'transform 0.1s ease-out';
    svg.style.width = '100%'; 
    svg.style.height = '100%';
    
    svg.style.display = 'block';

    const updateTransform = () => {
        svg.style.transform = `translate(${panX}px, ${panY}px) scale(${zoomScale})`;
    };

    container.addEventListener('wheel', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const delta = e.deltaY > 0 ? 0.9 : 1.1;
        zoomScale *= delta;
        updateTransform();
    }, { passive: false });

    container.addEventListener('mousedown', (e) => {
        isDragging = true;
        startX = e.clientX - panX;
        startY = e.clientY - panY;
        container.style.cursor = 'grabbing';
        svg.style.transition = 'none';
    });

    window.addEventListener('mousemove', (e) => {
        if (!isDragging) return;
        e.preventDefault();
        panX = e.clientX - startX;
        panY = e.clientY - startY;
        updateTransform();
    });

    const stopDrag = () => {
        if(isDragging) {
            isDragging = false;
            container.style.cursor = 'grab';
            svg.style.transition = 'transform 0.1s ease-out';
        }
    };

    window.addEventListener('mouseup', stopDrag);
}
/**
 * Renders a visual block indicating a fact has been saved to Project Memory.
 * Now collapsible and action-aware.
 */
/**
 * Renders a small interactive button to block decay for a specific memory.
 */
function renderReinforceTag(id: string): string {
    return `
    <div class="project-memory-block" style="border-left-color: var(--vscode-charts-green); margin: 8px 0;">
        <div style="display:flex; align-items:center; justify-content:space-between; padding: 8px 12px; background: rgba(15, 157, 88, 0.05);">
            <div style="display:flex; align-items:center; gap:10px;">
                <span class="codicon codicon-pulse" style="color:var(--vscode-charts-green)"></span>
                <span class="memory-summary-text" style="font-size: 10px;">REINFORCE MEMORY: ${sanitizer.sanitize(id)}</span>
            </div>
            <button class="code-action-btn apply-btn sync-memory-btn" 
                    data-action="update" 
                    data-id="${id}" 
                    data-importance="100"
                    title="Refresh this memory to prevent decay">
                <i class="codicon codicon-zap"></i> Reinforce
            </button>
        </div>
    </div>`;
}

function renderMemoryTag(action: string, id: string, title: string, content: string): string {
    const isDelete = action === 'delete';
    const actionLabel = isDelete ? 'Forgotten' : (action === 'update' ? 'Reinforced' : 'Learned');
    const headerTitle = `Genie Memory: ${actionLabel}`;

    if (isDelete) {
        return `
        <div class="project-memory-block memory-deleted" data-mem-id="${id}">
            <div class="memory-summary" style="padding: 10px;">
                <span class="codicon codicon-trash" style="color:var(--vscode-charts-red)"></span>
                <span class="memory-summary-text">REMOVED FROM MEMORY: ${sanitizer.sanitize(id)}</span>
            </div>
        </div>`;
    }

    const safeContent = encodeURIComponent(content);
    const safeTitle = encodeURIComponent(title);

    return `
    <div class="learning-card" data-mem-id="${id}">
        <div class="learning-card-header">
            <span class="codicon codicon-chip"></span>
            <span>${headerTitle}</span>
        </div>
        <div class="learning-body">
            <div class="learning-title">${sanitizer.sanitize(title || id)}</div>
            <div class="learning-content">${sanitizer.sanitize(content)}</div>
            <div class="learning-meta">
                <span>Identity: ${sanitizer.sanitize(id)}</span>
                <button class="icon-btn sync-memory-btn" 
                        data-action="${action}" 
                        data-id="${id}" 
                        data-title="${safeTitle}" 
                        data-content="${safeContent}"
                        title="Sync this discovery to project vault">
                    <i class="codicon codicon-sync"></i>
                </button>
            </div>
        </div>
    </div>`;
}

// Helper to render skill creation blocks
function renderSkillBlock(rawContent: string, attrs: { title?: string, description?: string, category?: string }, messageId: string): string {
    let title = attrs.title || "New Skill";
    let description = attrs.description || "";
    let category = attrs.category || "";
    let finalContent = rawContent;

    // Legacy CDATA/Tag extraction fallback
    const contentTagMatch = rawContent.match(/<content>\s*(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?\s*<\/content>/s);
    if (contentTagMatch) finalContent = contentTagMatch[1].trim();
    
    const safeContent = encodeURIComponent(finalContent);
    const safeTitle = encodeURIComponent(title);
    const safeDesc = encodeURIComponent(description);
    const safeCat = encodeURIComponent(category);

    // Sanitize the inner markdown content once
    const previewHtml = sanitizer.sanitize(marked.parse(finalContent) as string, SANITIZE_CONFIG);

    return `
    <div class="skill-creation-block" data-message-id="${messageId}">
        <div class="skill-header">
            <span class="codicon codicon-lightbulb" style="color:var(--vscode-charts-yellow)"></span> 
            <div style="display:flex; flex-direction:column; gap:2px;">
                <span style="font-size: 13px;">Propose New Skill: <strong>${sanitizer.sanitize(title)}</strong></span>
                ${category ? `<span style="font-size: 10px; opacity: 0.7;">📁 ${sanitizer.sanitize(category)}</span>` : ''}
            </div>
        </div>
        ${description ? `<div style="padding: 8px 16px; font-size: 12px; opacity: 0.9; border-bottom: 1px solid var(--vscode-widget-border); font-style: italic;">${sanitizer.sanitize(description)}</div>` : ''}
        <div class="skill-preview markdown-body">${previewHtml}</div>
        <div class="skill-actions">
            <button class="code-action-btn apply-btn save-skill-btn" data-content="${safeContent}" data-scope="local" data-title="${safeTitle}" data-description="${safeDesc}" data-category="${safeCat}">
                <span class="codicon codicon-save"></span> Save to Project
            </button>
            <button class="code-action-btn apply-btn save-skill-btn" data-content="${safeContent}" data-scope="global" data-title="${safeTitle}" data-description="${safeDesc}" data-category="${safeCat}">
                <span class="codicon codicon-globe"></span> Save Global
            </button>
            <button class="code-action-btn apply-btn save-skill-file-btn" data-content="${safeContent}" data-title="${safeTitle}" data-description="${safeDesc}" data-category="${safeCat}">
                <span class="codicon codicon-export"></span> Save to File...
            </button>
        </div>
    </div>`;
}

/**
 * Cleans up Mermaid code to prevent rendering errors.
 * Wraps node labels in quotes and escapes characters that break the parser.
 */
function preprocessMermaid(code: string): string {
    // If it's a class diagram, we trust the generator quoted it correctly
    if (code.includes('classDiagram')) {
        return code;
    }
    return code.split('\n').map(line => {
        const trimmed = line.trim();
        if (trimmed.match(/^(subgraph|end|class|state|note|participant|sequenceDiagram|classDiagram|stateDiagram|erDiagram|journey|gantt|pie|gitGraph|flowchart|graph)/i)) {
            return line;
        }

        return line.replace(/([a-zA-Z0-9_-]+)\s*([\[\(\{]{1,2})\s*([^"'\n\r\t]+?)\s*([\]\)\}]{1,2})/g, (match, id, open, label, close) => {
            const safeLabel = label.replace(/"/g, "'");
            return `${id}${open}"${safeLabel.trim()}"${close}`;
        });
    }).join('\n');
}

export function renderCytoscapeDiagram(data: any, container: HTMLElement) {
    if (!(window as any).renderCytoscapeDiagram) {
        (window as any).renderCytoscapeDiagram = renderCytoscapeDiagram;
    }
    container.style.width = '100%';
    container.style.height = '250px';
    container.style.position = 'relative';
    container.style.overflow = 'hidden';
    container.style.background = 'var(--vscode-editor-background)';
    container.style.borderRadius = '6px';
    container.style.border = '1px solid var(--vscode-widget-border)';

    const rawNodes = data.nodes || [];
    const rawEdges = data.edges || [];
    const elements: any[] = [];

    const getEstDimensions = (label: any, type: string) => {
        const safeLabel = typeof label === 'string' ? label : String(label || '');
        const cleanLabel = safeLabel.replace(/📁\s*/, '').trim();
        const charCount = cleanLabel.length;

        let width = Math.max(50, Math.min(180, charCount * 6.5 + 16));
        let height = 25;

        if (type === 'class' || type === 'function' || type === 'method') {
            width = Math.max(55, Math.min(200, charCount * 7 + 22));
            height = 32;
        }
        return { width, height };
    };

    const nodeIds = new Set<string>();

    if (data.elements && Array.isArray(data.elements)) {
        data.elements.forEach((ele: any) => {
            if (ele.group === 'nodes' || (!ele.group && ele.data && !ele.data.source)) {
                if (ele.data && ele.data.id) {
                    nodeIds.add(ele.data.id);
                    if (!ele.data.isParent) {
                        const labelVal = ele.data.label || ele.data.name || ele.data.id || 'Node';
                        const dims = getEstDimensions(labelVal, ele.data.type);
                        ele.data.estWidth = dims.width;
                        ele.data.estHeight = dims.height;
                        ele.data.label = labelVal;
                    }
                }
            }
            elements.push(ele);
        });
    } else {
        rawNodes.forEach((n: any) => {
            if (n.id) {
                nodeIds.add(n.id);
                const labelVal = n.label || n.name || n.id || 'Node';
                const dims = getEstDimensions(labelVal, n.type);
                elements.push({
                    group: 'nodes',
                    data: {
                        id: n.id,
                        label: labelVal,
                        type: n.type || 'file',
                        filePath: n.filePath || '',
                        estWidth: dims.width,
                        estHeight: dims.height
                    }
                });
            }
        });

        // Defensive Sieve: Filter out any edges pointing to unrendered/missing nodes
        rawEdges.forEach((e: any) => {
            if (e.source && e.target && nodeIds.has(e.source) && nodeIds.has(e.target)) {
                elements.push({
                    group: 'edges',
                    data: {
                        id: e.id || `${e.source}-${e.target}-${Math.random()}`,
                        source: e.source,
                        target: e.target,
                        label: e.label || ''
                    }
                });
            } else {
                console.warn(`[Cytoscape Sieve] Stripped orphaned edge: ${e.source} -> ${e.target}`);
            }
        });
    }

    // Double-check element list for standard elements format as well
    let securedElements = elements;
    if (data.elements && Array.isArray(data.elements)) {
        securedElements = elements.filter(ele => {
            const isEdge = ele.group === 'edges' || (ele.data && ele.data.source);
            if (isEdge) {
                return nodeIds.has(ele.data.source) && nodeIds.has(ele.data.target);
            }
            return true;
        });
    }

    const cyStyle: any[] = [
        {
            selector: 'node',
            style: {
                'label': 'data(label)',
                'color': '#ffffff',
                'font-family': 'var(--vscode-font-family), monospace',
                'font-size': '8px',
                'text-valign': 'center',
                'text-halign': 'center',
                'background-color': '#2d2d2d',
                'border-width': '1px',
                'border-color': '#555555',
                'width': 'data(estWidth)',
                'height': 'data(estHeight)',
                'shape': 'round-rectangle',
                'text-wrap': 'wrap',
                'text-max-width': '100px'
            }
        },
        {
            selector: 'node[type="file"]',
            style: {
                'background-color': '#1f4e79',
                'border-color': '#569cd6',
                'shape': 'round-rectangle'
            }
        },
        {
            selector: 'node[type="class"]',
            style: {
                'background-color': '#2d6a4f',
                'border-color': '#4ec9b0',
                'shape': 'ellipse'
            }
        },
        {
            selector: 'node[type="function"]',
            style: {
                'background-color': '#8c7a1e',
                'border-color': '#dcdcaa',
                'shape': 'ellipse'
            }
        },
        {
            selector: 'node[type="library"]',
            style: {
                'background-color': '#8f5c2c',
                'border-color': '#d19a66',
                'shape': 'hexagon'
            }
        },
        {
            selector: 'node[type="folder"]',
            style: {
                'background-color': '#114b7a',
                'border-color': '#ffffff',
                'shape': 'round-rectangle'
            }
        },
        {
            selector: 'node:parent',
            style: {
                'background-color': '#000000',
                'background-opacity': 0.25,
                'border-color': '#555555',
                'border-width': '1px',
                'border-style': 'dashed',
                'label': 'data(label)',
                'text-valign': 'top',
                'text-halign': 'center',
                'color': '#aaaaaa',
                'font-size': '8px',
                'font-weight': 'bold',
                'padding': '8px'
            }
        },
        {
            selector: 'edge',
            style: {
                'width': 1,
                'line-color': '#555555',
                'target-arrow-color': '#555555',
                'target-arrow-shape': 'triangle',
                'curve-style': 'bezier',
                'arrow-scale': 0.6,
                'font-size': '6px',
                'color': '#888888',
                'text-background-opacity': 0.8,
                'text-background-color': '#1e1e1e',
                'text-background-padding': '1px',
                'text-background-shape': 'round-rectangle'
            }
        },
        {
            selector: 'edge[label]',
            style: {
                'label': 'data(label)'
            }
        },
        {
            selector: 'node:selected',
            style: {
                'border-color': '#ff9d00',
                'border-width': '2px',
                'background-color': '#ff9d00',
                'color': '#000000'
            }
        }
    ];

    const layoutStyle = data.layout || 'cose-bilkent';
    let layoutConfig: any = {
            name: 'cose-bilkent',
            animate: 'end',
            animationEasing: 'ease-out-quad',
            animationDuration: 1000,
            randomize: true,
            nodeDimensionsIncludeLabels: true, // Factor in text labels during overlap calculations
            nodeRepulsion: 15000,             // Significantly increased repulsion to aggressively push dense clusters apart
            idealEdgeLength: 160,             // Longer edges to allow clusters to breathe
            edgeElasticity: 0.1,              // Softer edges so they can stretch much further
            nestingFactor: 0.05,              // Reduced nesting constraint to let compounds expand
            gravity: 0.05,                    // Greatly reduced gravity (center pull) to let repulsion spread the nodes
            numIter: 5000,                    // More iterations to ensure a settled, overlap-free layout
            tile: true
        };

    if (layoutStyle === 'dagre' || layoutStyle === 'hierarchical') {
        layoutConfig = {
            name: 'dagre',
            nodeSep: 80,
            rankSep: 100,
            rankDir: 'TB'
        };
    } else if (layoutStyle === 'circle') {
        layoutConfig = { name: 'circle', radius: 150 };
    } else if (layoutStyle === 'grid') {
        layoutConfig = { name: 'grid' };
    }

    const cy = cytoscape({
        container: container,
        elements: securedElements, // Pass the secured, orphaned-free elements list to Cytoscape
        style: cyStyle,
        layout: layoutConfig,
        zoomingEnabled: true,
        panningEnabled: true,
        boxSelectionEnabled: false,
        autounselectify: false
    });

    cy.on('dblclick', 'node', function(evt: any) {
        const node = evt.target;
        const nodeData = node.data();
        if (nodeData && nodeData.filePath) {
            vscode.postMessage({ 
                command: 'openFile', 
                path: nodeData.filePath 
            });
        }
    });
}

function renderDiagram(codeElement: HTMLElement, language: string, container: HTMLElement) {
    const diagramContainer = document.createElement('div');
    diagramContainer.className = 'diagram-container';

    const helpNote = document.createElement('div');
    helpNote.style.cssText = 'font-size: 10px; opacity: 0.6; margin-bottom: 5px; text-align: right;';
    helpNote.innerHTML = '<span class="codicon codicon-zoom-in" style="font-size:10px"></span> Scroll to Zoom | <span class="codicon codicon-move" style="font-size:10px"></span> Drag to Pan';
    container.appendChild(helpNote);
    container.appendChild(diagramContainer);

    if (language === 'mermaid') {
        const id = `mermaid-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
        const rawText = codeElement.textContent || '';
        const sanitizedText = preprocessMermaid(rawText);

        try {
            mermaid.render(id, sanitizedText).then((result: any) => {
                const svg = typeof result === 'string' ? result : result.svg;
                diagramContainer.innerHTML = svg;
                enablePanZoom(diagramContainer);
            }).catch((e: any) => {
                console.error("Mermaid render error:", e);
                diagramContainer.innerHTML = `
                    <div style="color:var(--vscode-errorForeground); padding:10px; font-size:11px; background:var(--vscode-inputValidation-errorBackground); border-radius:4px; border: 1px solid var(--vscode-errorForeground);">
                        <strong>Mermaid Error:</strong> ${sanitizer.sanitize(e.message)}
                    </div>`;
            });
        } catch (e: any) {
             diagramContainer.innerText = "Error rendering Mermaid diagram.";
        }
    } else if (language === 'svg') {
        diagramContainer.innerHTML = sanitizer.sanitize(codeElement.textContent || '', { USE_PROFILES: { svg: true } });
        enablePanZoom(diagramContainer);
    } else if (language === 'cytoscape' || language === 'json') {
        const rawText = codeElement.textContent || '';
        try {
            const parsed = JSON.parse(rawText);
            renderCytoscapeDiagram(parsed, diagramContainer);
        } catch (e: any) {
            diagramContainer.innerHTML = `
                <div style="color:var(--vscode-errorForeground); padding:10px; font-size:11px; background:var(--vscode-inputValidation-errorBackground); border-radius:4px; border: 1px solid var(--vscode-errorForeground);">
                    <strong>Cytoscape Error:</strong> ${sanitizer.sanitize(e.message)}
                </div>`;
        }
    }
}

function startEdit(messageDiv: HTMLElement, messageId: string, role: string) {
    let originalContent: any;
    try {
        originalContent = JSON.parse(messageDiv.dataset.originalContent || '""');
    } catch (e) {
        originalContent = "";
    }

    let textContent = "";
    let localImages: { name: string, data: string }[] = [];

    if (typeof originalContent === 'string') {
        textContent = originalContent;
    } else if (Array.isArray(originalContent)) {
        textContent = originalContent.filter(part => part.type === 'text').map(part => part.text).join('\n');
        localImages = originalContent
            .filter(part => part.type === 'image_url')
            .map((part, idx) => ({ name: `image_${idx}.png`, data: part.image_url.url }));
    }

    const contentDiv = messageDiv.querySelector('.message-content') as HTMLElement;
    const actionsDiv = messageDiv.querySelector('.message-actions') as HTMLElement;
    if (!contentDiv || !actionsDiv) return;

    if (!textContent && contentDiv) {
        textContent = (contentDiv.innerText || contentDiv.textContent || "").trim();
    }

    const editOverlay = document.createElement('div');
    editOverlay.className = 'edit-overlay';

    // 1. Image Staging Area for Editor
    const imageStaging = document.createElement('div');
    imageStaging.className = 'attachment-preview-area';
    imageStaging.style.display = localImages.length > 0 ? 'flex' : 'none';

    const renderLocalImages = () => {
        imageStaging.innerHTML = '';
        localImages.forEach((img, idx) => {
            const card = document.createElement('div');
            card.className = 'staged-image-card';
            card.style.backgroundImage = `url(${img.data})`;
            
            const delBtn = document.createElement('div');
            delBtn.className = 'remove-btn';
            delBtn.innerHTML = '<span class="codicon codicon-close"></span>';
            delBtn.onclick = () => { localImages.splice(idx, 1); renderLocalImages(); };
            
            card.appendChild(delBtn);
            imageStaging.appendChild(card);
        });
        imageStaging.style.display = localImages.length > 0 ? 'flex' : 'none';
    };

    // 2. Toolbar with Image Addition
    const toolbar = document.createElement('div');
    toolbar.className = 'rich-input-toolbar';
    toolbar.style.borderRadius = '4px 4px 0 0';
    toolbar.innerHTML = `
        <button class="toolbar-tool" data-wrap-type="code" title="Code Block"><i class="codicon codicon-code"></i></button>
        <button class="toolbar-tool" id="edit-add-image" title="Add Image"><i class="codicon codicon-file-media"></i></button>
        <div class="toolbar-separator"></div>
        <button class="toolbar-tool" data-wrap-type="aider-search" title="Aider SEARCH"><i class="codicon codicon-search"></i><span>SEARCH</span></button>
        <button class="toolbar-tool" data-wrap-type="aider-sep" title="Aider Separator"><i class="codicon codicon-git-compare"></i><span>SEP</span></button>
        <button class="toolbar-tool" data-wrap-type="aider-replace" title="Aider REPLACE"><i class="codicon codicon-replace"></i><span>REPLACE</span></button>
        <div class="toolbar-separator"></div>
        <button class="toolbar-tool" data-wrap-type="bold" title="Bold"><i class="codicon codicon-bold"></i></button>
        <button class="toolbar-tool" data-wrap-type="italic" title="Italic"><i class="codicon codicon-italic"></i></button>
    `;

    const editorContainer = document.createElement('div');
    editorContainer.className = 'edit-editor-container';
    
    const buttonsDiv = document.createElement('div');
    buttonsDiv.className = 'edit-buttons';
    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'edit-cancel-btn';
    cancelBtn.textContent = 'Cancel';
    const saveBtn = document.createElement('button');
    saveBtn.className = 'edit-save-btn secondary-btn';
    saveBtn.textContent = 'Save';
    const saveAndSendBtn = document.createElement('button');
    saveAndSendBtn.className = 'edit-save-send-btn apply-btn';
    saveAndSendBtn.innerHTML = '<span class="codicon codicon-send" style="font-size:12px; margin-right:4px;"></span> Save & Send';

    buttonsDiv.appendChild(cancelBtn);
    buttonsDiv.appendChild(saveBtn);
    buttonsDiv.appendChild(saveAndSendBtn);

    editOverlay.appendChild(toolbar);
    editOverlay.appendChild(imageStaging);
    editOverlay.appendChild(editorContainer);
    editOverlay.appendChild(buttonsDiv);

    renderLocalImages();

    // Note: Since Edit Mode uses CodeMirror (EditorView), we need a specific wrapper
    // for CM integration if we want the selection to work exactly like the textarea.
    // For now, if your startEdit uses a standard textarea fallback, the global wrapText works.
    // Connect toolbar buttons to the CodeMirror editView instance
    toolbar.querySelectorAll('.toolbar-tool').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            const type = (btn as HTMLElement).dataset.wrapType;
            if (type && (window as any).wrapText) {
                // Pass the EditorView instance (editView) directly to wrapText
                (window as any).wrapText(type, editView);
            }
        });
    });
    
    contentDiv.innerHTML = '';
    contentDiv.appendChild(editOverlay);
    actionsDiv.style.opacity = '0';
    actionsDiv.style.pointerEvents = 'none';
    
    const updateCodeMirrorSearchCounter = (view: EditorView) => {
        const searchPanel = view.dom.querySelector('.cm-search') as HTMLElement | null;
        if (!searchPanel) return;

        const mainInput = searchPanel.querySelector('input[main-field="true"]') as HTMLInputElement | null;
        if (!mainInput) return;

        let counterEl = searchPanel.querySelector('.cm-search-match-count') as HTMLSpanElement | null;
        if (!counterEl) {
            counterEl = document.createElement('span');
            counterEl.className = 'cm-search-match-count';
            counterEl.style.cssText = 'font-size: 11px; padding: 0 6px; font-family: var(--vscode-editor-font-family, monospace); white-space: nowrap; user-select: none; opacity: 0.85; align-self: center;';
            mainInput.insertAdjacentElement('afterend', counterEl);
        }

        const query = getSearchQuery(view.state);
        if (!query.search) {
            counterEl.textContent = '';
            counterEl.style.display = 'none';
            return;
        }

        counterEl.style.display = 'inline-block';

        if (!query.valid) {
            counterEl.textContent = '0/0';
            counterEl.style.color = 'var(--vscode-errorForeground, #f48771)';
            return;
        }

        const { from, to } = view.state.selection.main;
        const cursor = query.getCursor(view.state);
        const MAX_MATCHES = 10000;
        let total = 0;
        let exactMatchIdx = 0;
        let containingMatchIdx = 0;
        let exceeded = false;
        let prevFrom = -1;
        let prevTo = -1;

        let next = cursor.next();
        while (!next.done) {
            const m = next.value;
            if (m.from === prevFrom && m.to === prevTo) {
                break;
            }
            prevFrom = m.from;
            prevTo = m.to;

            total++;
            if (exactMatchIdx === 0 && m.from === from && m.to === to) {
                exactMatchIdx = total;
            } else if (containingMatchIdx === 0 && m.from <= from && to <= m.to) {
                containingMatchIdx = total;
            }

            if (total >= MAX_MATCHES) {
                exceeded = true;
                break;
            }
            next = cursor.next();
        }

        const currentIdx = exactMatchIdx || containingMatchIdx;
        const totalLabel = exceeded ? `${MAX_MATCHES}+` : String(total);
        counterEl.textContent = `${currentIdx}/${totalLabel}`;
        counterEl.style.color = total === 0
            ? 'var(--vscode-errorForeground, #f48771)'
            : 'var(--vscode-descriptionForeground, #cccccc)';
    };

    const editState = EditorState.create({
        doc: textContent,
        extensions: [
            keymap.of([
                ...defaultKeymap,
                ...historyKeymap,
                ...searchKeymap,
                {
                    key: "Mod-s",
                    run: (view) => {
                        saveBtn.click();
                        return true;
                    }
                },
                {
                    key: "Mod-f",
                    run: (view) => {
                        const res = openSearchPanel(view);
                        requestAnimationFrame(() => updateCodeMirrorSearchCounter(view));
                        return res;
                    }
                }
            ]),
            search({ top: true }),
            EditorView.updateListener.of((update) => {
                if (update.docChanged || update.selectionSet || update.transactions.some(tr => tr.effects.length > 0)) {
                    if (update.view.dom.querySelector('.cm-search')) {
                        updateCodeMirrorSearchCounter(update.view);
                    } else if (update.transactions.some(tr => tr.effects.length > 0)) {
                        requestAnimationFrame(() => updateCodeMirrorSearchCounter(update.view));
                    }
                }
            }),
            history(),
            markdown(),
            oneDark,
            EditorView.lineWrapping,
        ]
    });

    const editView = new EditorView({
        state: editState,
        parent: editorContainer
    });
    editView.focus();

    cancelBtn.onclick = () => {
        renderMessageContent(messageId, textContent, true);
        actionsDiv.style.opacity = '';
        actionsDiv.style.pointerEvents = '';
    };

    const getFinalContentFromEditor = () => {
        const newText = editView.state.doc.toString();
        let finalContent: any = newText;

        if (localImages.length > 0) {
            finalContent = [];
            if (newText.trim()) finalContent.push({ type: 'text', text: newText });
            localImages.forEach(img => {
                finalContent.push({ type: 'image_url', image_url: { url: img.data } });
            });
        }
        return finalContent;
    };

    saveBtn.onclick = () => {
        const finalContent = getFinalContentFromEditor();

        messageDiv.dataset.originalContent = JSON.stringify(finalContent);
        vscode.postMessage({
            command: 'updateMessage',
            messageId: messageId,
            newContent: finalContent
        });
        renderMessageContent(messageId, finalContent, true);

        actionsDiv.style.opacity = '';
        actionsDiv.style.pointerEvents = '';
    };

    saveAndSendBtn.onclick = () => {
        const finalContent = getFinalContentFromEditor();
        const textCheck = typeof finalContent === 'string' 
            ? finalContent.trim() 
            : (Array.isArray(finalContent) ? finalContent.map((p: any) => p.text || '').join('').trim() : '');

        if (!textCheck && localImages.length === 0) {
            return;
        }

        saveAndSendBtn.disabled = true;
        saveAndSendBtn.innerHTML = '<div class="spinner" style="width:12px; height:12px; border-width:2px; margin-right:4px;"></div> Sending...';

        messageDiv.dataset.originalContent = JSON.stringify(finalContent);
        renderMessageContent(messageId, finalContent, true);

        actionsDiv.style.opacity = '';
        actionsDiv.style.pointerEvents = '';

        vscode.postMessage({
            command: 'saveAndSendMessage',
            messageId: messageId,
            newContent: finalContent,
            role: role
        });
    };

    // Handle Image additions in editor
    toolbar.querySelector('#edit-add-image')?.addEventListener('click', () => {
        const input = document.getElementById('fileInput') as HTMLInputElement;
        const listener = async () => {
            const files = input.files;
            if (files) {
                for (const file of Array.from(files)) {
                    const reader = new FileReader();
                    reader.onload = (e) => {
                        localImages.push({ name: file.name, data: e.target?.result as string });
                        renderLocalImages();
                    };
                    reader.readAsDataURL(file);
                }
            }
            input.removeEventListener('change', listener);
        };
        input.addEventListener('change', listener);
        input.click();
    });

    // Handle Paste in Editor
    editorContainer.addEventListener('paste', (e: ClipboardEvent) => {
        const items = e.clipboardData?.items;
        if (!items) return;
        for (const item of Array.from(items)) {
            if (item.type.indexOf('image') !== -1) {
                const blob = item.getAsFile();
                if (blob) {
                    const reader = new FileReader();
                    reader.onload = (ev) => {
                        localImages.push({ name: `pasted_${Date.now()}.png`, data: ev.target?.result as string });
                        renderLocalImages();
                    };
                    reader.readAsDataURL(blob);
                    e.preventDefault();
                }
            }
        }
    });
}

// Safely expose startEdit globally after its complete definition
(window as any).startEdit = startEdit;

let _lastExtractPathsInput = '';
let _lastExtractPathsOutput: any[] = [];

function findBalancedProcessingBlockRanges(text: string, excludedRanges: { start: number; end: number }[] = []): { start: number; end: number }[] {
    const ranges: { start: number; end: number }[] = [];
    if (!text) return ranges;
    const openRegex = /<details\b[^>]*\bclass=["'][^"']*\bprocessing-block\b[^"']*["'][^>]*>/gi;
    let m: RegExpExecArray | null;
    while ((m = openRegex.exec(text)) !== null) {
        const start = m.index;
        if (excludedRanges.some(r => start >= r.start && start < r.end)) continue;
        const tagFinder = /<\/?details\b[^>]*>/gi;
        tagFinder.lastIndex = start + m[0].length;
        let depth = 1;
        let end = text.length;
        let tm: RegExpExecArray | null;
        while ((tm = tagFinder.exec(text)) !== null) {
            if (tm[0].toLowerCase().startsWith('</')) {
                depth--;
                if (depth === 0) {
                    end = tm.index + tm[0].length;
                    break;
                }
            } else {
                depth++;
            }
        }
        ranges.push({ start, end });
        openRegex.lastIndex = end;
    }
    return ranges;
}

function findProtectedCodeRangesInText(
    text: string,
    excludedRanges: { start: number; end: number }[],
    toolFenceTagRe?: RegExp
): { start: number; end: number }[] {
    const ranges: { start: number; end: number }[] = [];
    if (!text) return ranges;

    const isExcluded = (offset: number) => excludedRanges.some(r => offset >= r.start && offset < r.end);
    const findInlineEnd = (line: string, startCol: number): number => {
        let ticks = 0;
        while (startCol + ticks < line.length && line[startCol + ticks] === '`') ticks++;
        if (ticks === 0) return -1;
        let i = startCol + ticks;
        while (i < line.length) {
            if (line[i] === '`') {
                let c = 0;
                while (i + c < line.length && line[i + c] === '`') c++;
                if (c === ticks) return i + c;
                i += c;
            } else {
                i++;
            }
        }
        return -1;
    };

    let openFence: { start: number; bodyStart: number; char: string; len: number; langHint: string } | null = null;
    let lineStart = 0;
    const len = text.length;
    while (lineStart < len) {
        const nlIdx = text.indexOf('\n', lineStart);
        const nextLineStart = nlIdx === -1 ? len : nlIdx + 1;
        const lineEnd = (nlIdx === -1 ? len : nlIdx) - (nlIdx > lineStart && text[nlIdx - 1] === '\r' ? 1 : 0);
        const lineText = text.slice(lineStart, lineEnd);

        if (!openFence && isExcluded(lineStart)) {
            lineStart = nextLineStart;
            continue;
        }

        const fm = lineText.match(/^[ \t]*(`{3,}|~{3,})(.*)$/);
        if (openFence) {
            if (fm && fm[1][0] === openFence.char && fm[1].length >= openFence.len && (fm[2] || '').trim() === '') {
                const innerTrim = text.slice(openFence.bodyStart, lineStart).trim();
                const isToolWrapper = !!(toolFenceTagRe &&
                    (!openFence.langHint || ['xml', 'tool', 'tools', 'sparql'].includes(openFence.langHint)) &&
                    innerTrim.startsWith('<') &&
                    toolFenceTagRe.test(innerTrim.substring(1)));
                if (!isToolWrapper) {
                    ranges.push({ start: openFence.start, end: nextLineStart });
                }
                openFence = null;
            }
            lineStart = nextLineStart;
            continue;
        }

        if (fm) {
            const marker = fm[1];
            const ch = marker[0];
            const mLen = marker.length;
            const trailing = (fm[2] || '').trim();
            const isInline = ch === '`' && trailing.includes(marker);
            if (!isInline) {
                openFence = { start: lineStart, bodyStart: nextLineStart, char: ch, len: mLen, langHint: trailing.toLowerCase() };
                lineStart = nextLineStart;
                continue;
            }
        }

        let col = 0;
        while (col < lineText.length) {
            if (lineText[col] === '`') {
                const endCol = findInlineEnd(lineText, col);
                if (endCol !== -1) {
                    if (!isExcluded(lineStart + col)) {
                        ranges.push({ start: lineStart + col, end: lineStart + endCol });
                    }
                    col = endCol;
                    continue;
                }
            }
            col++;
        }
        lineStart = nextLineStart;
    }

    if (openFence) {
        ranges.push({ start: openFence.start, end: len });
    }
    return ranges;
}

/**
 * Computes the INTERIOR body ranges (between an opening and closing tag, excluding
 * the opening tag itself) for code/tool payload tags whose contents must be opaque
 * to other tag plugins — e.g. `<execute_code>...</execute_code>`, `<file ...>...</file>`,
 * `<lollms_tool>...</lollms_tool>`. Starting the range AFTER the opening tag keeps the
 * owning plugin's match (which begins at the open tag) valid while blocking any other
 * plugin that tries to fire inside the payload.
 */
function findProtectedTagBodyRanges(text: string, tagNames: string[]): { start: number; end: number }[] {
    const ranges: { start: number; end: number }[] = [];
    if (!text || !tagNames || tagNames.length === 0) return ranges;
    const names = tagNames.join('|');
    const re = new RegExp(`<(${names})\\b[^>]*>`, 'gi');
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
        const tag = m[1];
        const bodyStart = m.index + m[0].length;
        const closeRe = new RegExp(`<\\/${tag}\\s*>`, 'i');
        const rest = text.slice(bodyStart);
        const closeMatch = closeRe.exec(rest);
        const bodyEnd = closeMatch ? bodyStart + closeMatch.index : text.length;
        if (bodyEnd > bodyStart) {
            ranges.push({ start: bodyStart, end: bodyEnd });
        }
        // Advance past the closing tag if found so nested/adjacent same-tag bodies are handled.
        if (closeMatch) {
            re.lastIndex = bodyStart + closeMatch.index + closeMatch[0].length;
        }
    }
    return ranges;
}

function extractFilePaths(content: string): ({ type: 'file' | 'diff' | 'insert' | 'replace' | 'delete' | 'search_replace' | 'rename' | 'select' | 'file_delete' | null, path: string, stripFirstLine: boolean, isClosed: boolean, start: number, end: number, fenceLength?: number })[] {
    if (content === _lastExtractPathsInput) return _lastExtractPathsOutput;
    const fileBlocks = extractFileBlocks(content);
    const fileRanges = fileBlocks.map(b => ({ start: b.start, end: b.end }));

    const thinkRanges: { start: number, end: number }[] = [];
    const thinkRegex = /<(think|thinking|thought|analysis|reasoning)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi;
    let tm: RegExpExecArray | null;
    while ((tm = thinkRegex.exec(content)) !== null) {
        thinkRanges.push({ start: tm.index, end: tm.index + tm[0].length });
    }

    const processingBlockRanges = findBalancedProcessingBlockRanges(content, fileRanges);

    const execCodeRanges: { start: number, end: number }[] = [];
    const execRegex = /<(execute_code|execute_command|lollms_tool)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi;
    let em: RegExpExecArray | null;
    while ((em = execRegex.exec(content)) !== null) {
        execCodeRanges.push({ start: em.index, end: em.index + em[0].length });
    }

    const isProtectedOffset = (offset: number) => {
        return fileRanges.some(r => offset >= r.start && offset < r.end) ||
               thinkRanges.some(r => offset >= r.start && offset < r.end) ||
               processingBlockRanges.some(r => offset >= r.start && offset < r.end) ||
               execCodeRanges.some(r => offset >= r.start && offset < r.end);
    };

    const isSearchMarker = (l: string) => /^<{7}\s*search\b/i.test(l.trim());
    const isReplaceMarker = (l: string) => /^>{7}\s*replace\b/i.test(l.trim());

    const infos: any[] = [];
    const lines = content.split('\n');
    let inBlock = false;
    let fenceLength = 0;
    let depth = 0;
    let currentOffset = 0;
    let blockStartOffset = 0;

    for (let i = 0; i < lines.length; i++) {
        const lineWithNewline = lines[i] + (i < lines.length - 1 ? '\n' : '');
        const lineText = lines[i]; 
        const line = lineText.trim();
        const match = lineText.match(/^(\s*)(`{3,})/);

        if (isProtectedOffset(currentOffset)) {
            currentOffset += lineWithNewline.length;
            continue;
        }

        if (!inBlock) {
            // Permissive naked Aider detection (handles <<<<<<< SEARCH, <<<<<<<SEARCH, <<<<<<< search)
            if (isSearchMarker(line)) {
                inBlock = true;
                fenceLength = 0;
                depth = 1;
                blockStartOffset = currentOffset;
                let inferredPath = "";
                const knownExts = /\.(py|ts|js|jsx|tsx|json|html|css|scss|md|txt|c|cpp|h|hpp|rs|go|java|cs|php|rb|sh|yaml|yml|xml|toml|sql|vue|svelte)$/i;

                for (let k = i - 1; k >= Math.max(0, i - 15); k--) {
                    const lineK = lines[k];
                    const allBackticks = [...lineK.matchAll(/`([^`\n\r]+)`/g)].map(m => m[1].trim());
                    const bestBacktick = allBackticks.reverse().find(b => isValidFilePath(b));
                    if (bestBacktick) {
                        inferredPath = bestBacktick;
                        break;
                    }
                    const pathMatch = lineK.match(/([a-zA-Z0-9._\-\/]+\.[a-zA-Z0-9]+)/);
                    if (pathMatch && isValidFilePath(pathMatch[1])) {
                        inferredPath = pathMatch[1];
                        break;
                    }
                }
                infos.push({ type: 'replace', path: inferredPath, stripFirstLine: false, start: blockStartOffset, isClosed: false, fenceLength: 0 });
                currentOffset += lineWithNewline.length;
                continue;
            }

            const xmlRename = line.match(/<rename\s+old=["']([^"']+)["']\s+new=["']([^"']+)["']\s*\/>/i);
            const xmlDelete = line.match(/<delete\s+path=["']([^"']+)["']\s*\/>/i);
            const xmlSelect = line.match(/<select\s+path=["']([^"']+)["']\s*\/>/i);

            if (xmlRename || xmlDelete || xmlSelect) {
                const type = xmlRename ? 'rename' : (xmlDelete ? 'file_delete' : 'select');
                const path = xmlRename ? `${xmlRename[1]} -> ${xmlRename[2]}` : (xmlDelete ? xmlDelete[1] : xmlSelect![1]);
                infos.push({ type, path, start: currentOffset, end: currentOffset + lineWithNewline.length, isClosed: true });
            }

            if (match) {
                const nextLine = lines[i+1] ? lines[i+1].trim() : "";
                if (nextLine.startsWith('```') || nextLine === "") {
                    currentOffset += lineWithNewline.length;
                    continue;
                }

                inBlock = true;
                fenceLength = match[2].length;
                depth = 1;
                blockStartOffset = currentOffset;

                let type: any = null;
                let pathStr = '';
                let stripFirstLine = false;
                const headerText = line.substring(match[0].length).trim();

                if (headerText.includes(':')) {
                    const parts = headerText.split(':');
                    let prefix = parts[0].trim().toLowerCase();

                    if ((prefix === 'language' || prefix === 'lang') && parts.length > 2) {
                        prefix = parts[1].trim().toLowerCase();
                        pathStr = parts.slice(2).join(':').trim();
                    } else {
                        pathStr = parts.slice(1).join(':').trim();
                    }

                    const actionTypes = ['insert', 'replace', 'diff', 'delete_code'];
                    if (actionTypes.includes(prefix)) {
                        type = prefix === 'delete_code' ? 'delete' : prefix;
                    } else {
                        type = 'file';
                    }

                    pathStr = pathStr.replace(/\s*\(\d+\s*hunks?\)$/i, '').trim();
                } else if (headerText.toLowerCase().trim() === 'diff') {
                    type = 'diff';
                }

                if (type === 'diff' && !pathStr) {
                    for (let k = i + 1; k < Math.min(i + 10, lines.length); k++) {
                        const contentLine = lines[k].trim();
                        const diffPathMatch = contentLine.match(/^(?:---|\+\+\+)\s+(?:[ab]\/)?([^\s\n\r]+)/);
                        if (diffPathMatch && diffPathMatch[1] && diffPathMatch[1] !== '/dev/null') {
                            pathStr = diffPathMatch[1];
                            break;
                        }
                    }
                }

                if (!pathStr) {
                    for (let k = i - 1; k >= Math.max(0, i - 15); k--) {
                        const lineK = lines[k].trim();
                        if (!lineK) continue;

                        const headerMatch = lineK.match(/^(?:(?:\*\*|__)?(?:File|Diff|Insert|Replace|DeleteCode|Patch)(?:\*\*|__)?[:\s])\s*[`"']?([^\s`"']+\.[a-zA-Z0-9_\-]+)[`"']?/i);
                        if (headerMatch && isValidFilePath(headerMatch[1])) {
                            pathStr = headerMatch[1].trim();
                            break;
                        }

                        const allBackticks = [...lineK.matchAll(/`([^`\n\r]+)`/g)].map(m => m[1].trim());
                        const bestBacktick = allBackticks.reverse().find(b => isValidFilePath(b));
                        if (bestBacktick) {
                            pathStr = bestBacktick;
                            break;
                        }

                        const pathMatch = lineK.match(/([a-zA-Z0-9._\-\/]+\.[a-zA-Z0-9_\-]+)/);
                        if (pathMatch && isValidFilePath(pathMatch[1])) {
                            pathStr = pathMatch[1];
                            break;
                        }
                    }
                }

                infos.push({ type, path: pathStr, stripFirstLine, start: blockStartOffset, isClosed: false });
            }
        } else {
            if (isSearchMarker(lineText)) {
                infos[infos.length - 1].type = 'replace';
            }

            if (fenceLength === 0 && isReplaceMarker(line)) {
                inBlock = false;
                depth = 0;
                infos[infos.length - 1].end = currentOffset + lineWithNewline.length;
                infos[infos.length - 1].isClosed = true;
            } else if (match && match[2].length >= fenceLength && fenceLength > 0) {
                const hasLabel = line.substring(match[0].length).trim().length > 0;
                if (hasLabel) depth++;
                else depth--;

                if (depth === 0) {
                    inBlock = false;
                    infos[infos.length - 1].end = currentOffset + lineWithNewline.length;
                    infos[infos.length - 1].isClosed = true;
                }
            }
        }
        currentOffset += lineWithNewline.length;
    }

    if (inBlock && infos.length > 0) {
        infos[infos.length - 1].end = currentOffset;
    }

    _lastExtractPathsInput = content;
    _lastExtractPathsOutput = infos;
    return infos;
}

function looksLikeDiff(text: string): boolean {
    const lines = text.split('\n');
    let headerLines = 0;
    let chunkMarkers = 0;
    
    for (let i = 0; i < Math.min(lines.length, 20); i++) {
        const line = lines[i].trim();
        // Standard unified diff headers
        if (line.startsWith('--- ') || line.startsWith('+++ ')) {
            headerLines++;
        }
        // Check for hunk markers. We are lenient here to support simplified 
        // formats like "@@" or "@@ -1,1 +1,1 @@"
        if (line.startsWith('@@')) {
            chunkMarkers++;
        }
    }
    
    // It's a diff if we have the file headers OR at least one hunk marker 
    // combined with common diff line prefixes (+/-)
    const hasDiffMarkers = text.includes('\n+') || text.includes('\n-');
    
    return (headerLines >= 2) || (chunkMarkers >= 1 && hasDiffMarkers);
}

function enhanceCodeBlocks(container: HTMLElement, messageId: string, contentSource?: any, isFinal: boolean = false) {
    // Select both placeholders and any un-enhanced markdown code blocks containing Aider markers
    const pres = Array.from(container.querySelectorAll('pre.lollms-placeholder, pre:not(.code-line-gutter)'));
    if (pres.length === 0) return;

    // Capture the existing details expansion states before we modify the DOM
    const preservedStates = new Map<string, { open: boolean, activeTabIdx: number }>();
    container.querySelectorAll('.code-collapsible').forEach((el: any) => {
        if (el.id) {
            const activeTab = el.querySelector('.hunk-tab.active');
            let activeTabIdx = 0;
            if (activeTab) {
                const tabIndexMatch = activeTab.className.match(/hunk-tab-(\d+)/);
                if (tabIndexMatch) activeTabIdx = parseInt(tabIndexMatch[1], 10);
            }
            preservedStates.set(el.id, {
                open: el.open,
                activeTabIdx
            });
        }
    });

    let originalContentText = '';
    if (contentSource !== undefined) {
        if (Array.isArray(contentSource)) {
            originalContentText = contentSource.map(p => p.type === 'text' ? p.text : '').join('\n');
        } else {
            originalContentText = String(contentSource);
        }
    } else {
        const messageDiv = container.querySelector('.message') as HTMLElement;
        if (messageDiv && messageDiv.dataset.originalContent) {
            try {
                const raw = JSON.parse(messageDiv.dataset.originalContent);
                originalContentText = Array.isArray(raw) ? raw.filter((p: any) => p.type === 'text').map((p: any) => p.text).join('\n') : String(raw);
            } catch (e) {
                originalContentText = "";
            }
        }
    }

    const codeBlockInfos = extractFilePaths(originalContentText);
    let actionableBlockCount = 0;

    pres.forEach((pre) => {
        const code = pre.querySelector(':scope > code');
        if (
            !code ||
            pre.parentElement?.classList.contains('code-collapsible') ||
            pre.closest('.think-block, .think-body, .skill-preview, .processing-block, .processing-body, .librarian-plan-card, .librarian-decision-card, .plan-scratchpad, .debug-report-card, .user-instruction-card, .execute-code-card')
        ) {
            return;
        }

        const preLang = pre.getAttribute('data-lang') || '';
        let language = preLang || 'plaintext';

        // --- LANGUAGE SANITIZATION ---
        // If Prism captures the path (e.g. language-python:main.py), strip it
        if (language.includes(':')) {
            language = language.split(':')[0];
        }

        let filePath = '', isDiff = false, diffFilePath = '';

        const blockIdx = parseInt(pre.getAttribute('data-block-index') || '0', 10);
        const info = codeBlockInfos[blockIdx];
        if (info) {
            if (info.type === 'file' || info.type === 'insert' || info.type === 'replace' || info.type === 'delete') filePath = info.path;
            else if (info.type === 'diff') { diffFilePath = info.path; isDiff = true; }
        }

        if (langMap[language.toLowerCase()]) language = langMap[language.toLowerCase()];
        code.className = `language-${language}`;

        let codeText = code.textContent || '';
        if (!isDiff && (language === 'diff' || looksLikeDiff(codeText))) {
            isDiff = true;
            const headerMatch = codeText.match(/^(?:---|\+\+\+)\s+(?:[ab]\/)?([^\s\n\r]+)/m);
            if (headerMatch && headerMatch[1] && headerMatch[1] !== '/dev/null') diffFilePath = headerMatch[1].trim();
        }

        // Normalize any lone ======= separators or un-bracketed hunks to standard Aider format
        codeText = normalizeAiderContent(codeText);

        const hunks = parseAiderHunks(codeText);
        const isAider = hunks.length > 0;

        const hasAiderMarkers = codeText.includes('<<<<<<< SEARCH') && codeText.includes('>>>>>>> REPLACE') && codeText.includes('=======');

        let isMalformedAider = false;
        if (hasAiderMarkers && !isAider) {
            if (!info || info.type === 'replace') {
                isMalformedAider = true;
            }
        }

        const isCytoscapeJson = language === 'json' && codeText.includes('"nodes"') && codeText.includes('"edges"');
        const isDiagram = language === 'mermaid' || language === 'svg' || language === 'cytoscape' || isCytoscapeJson;

        const pathVal = isDiff ? diffFilePath : filePath;
        const appliedHunksCheck = state.appliedState?.[messageId]?.[blockIdx] || [];
        const isAlreadyAppliedOnLoad = appliedHunksCheck.includes(-1);

        const details = document.createElement('details');
        details.className = 'code-collapsible' + (isMalformedAider ? ' malformed' : '');
        details.open = !isAlreadyAppliedOnLoad;
        details.dataset.rawCode = codeText;
        details.id = `block-${messageId}-${blockIdx}`;
        details.dataset.path = pathVal;
        details.dataset.blockIndex = String(blockIdx);

        // Format path representation to display targeted OOP members beautifully if present
        let displayPathVal = pathVal;
        if (pathVal.includes(':')) {
            const parts = pathVal.split(':');
            displayPathVal = parts.join(' › ');
        }

        const summary = document.createElement('summary');
        summary.className = 'code-summary';
        summary.innerHTML = `<div class="summary-lang-label"><span class="lang-badge" data-lang="${language.toLowerCase()}">${language}</span>${pathVal ? ` : <input type="text" class="path-editor-input" value="${pathVal}" style="display:none;"><span class="path-display-label" style="font-family: var(--vscode-editor-font-family); font-size: 11px; font-weight: bold; margin-left: 8px; color: var(--vscode-textLink-foreground); cursor: pointer;" title="Double-click to edit path">${displayPathVal}</span><button class="code-action-btn goto-file-btn" style="height: 18px; font-size: 9px; padding: 0 5px;" title="Goto: Open this file">Goto</button>` : ''}${isMalformedAider ? '<span class="malformed-badge">Malformed Patch</span>' : ''}</div>`;

        const gotoBtn = summary.querySelector('.goto-file-btn') as HTMLElement;
        if (gotoBtn) {
            gotoBtn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                const finalPath = (details.querySelector('.path-editor-input') as HTMLInputElement)?.value || pathVal;
                if (finalPath) {
                    vscode.postMessage({ command: 'openFile', path: finalPath.trim() });
                }
            };
        }

        const pathDisplayLabel = summary.querySelector('.path-display-label') as HTMLElement;
        const pathEditorInput = summary.querySelector('.path-editor-input') as HTMLInputElement;
        if (pathDisplayLabel && pathEditorInput) {
            pathDisplayLabel.ondblclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                pathDisplayLabel.style.display = 'none';
                pathEditorInput.style.display = 'inline-block';
                pathEditorInput.focus();
                pathEditorInput.select();
            };
            pathEditorInput.onblur = () => {
                pathDisplayLabel.textContent = pathEditorInput.value;
                pathDisplayLabel.style.display = 'inline-block';
                pathEditorInput.style.display = 'none';
            };
            pathEditorInput.onkeydown = (e) => {
                if (e.key === 'Enter') {
                    pathEditorInput.blur();
                } else if (e.key === 'Escape') {
                    pathEditorInput.value = pathVal;
                    pathEditorInput.blur();
                }
            };
        }

        const actions = document.createElement('div');
        actions.className = 'code-actions';
        summary.appendChild(actions);

        const isDisabled = !isFinal && (info ? !info.isClosed : false);
        actions.appendChild(createButton('Copy', 'codicon-copy', () => {
            vscode.postMessage({ command: 'copyToClipboard', text: codeText });
        }));

        // ADDED: Raw Aider Button
        if (isAider) {
            actions.appendChild(createButton('Raw', 'codicon-source-control', () => {
                if (dom.rawCodeDisplay) {
                    dom.rawCodeFilename.textContent = pathVal || "Unspecified File";
                    dom.rawCodeDisplay.textContent = codeText;
                    dom.rawCodeDisplay.dataset.messageId = messageId;
                    dom.rawCodeDisplay.dataset.blockIndex = String(blockIdx);
                    dom.rawCodeModal.classList.add('visible');
                }
            }, 'code-action-btn', 'Open manual stitching view'));
        }

        // ADDED: Save Button for all blocks
        actions.appendChild(createButton('Save', 'codicon-save', () => {
            vscode.postMessage({ command: 'saveCodeToFile', content: codeText, language: language });
        }, 'code-action-btn', 'Save code to file...'));

        
        // ADDED: Inspect Code Block Button
        const isValidPath = isValidFilePath(pathVal);

        if (isValidPath) {
            actions.appendChild(createButton('Inspect', 'codicon-eye', () => {
                const isApplied = state.appliedState?.[messageId]?.[blockIdx]?.includes(-1) || false;
                vscode.postMessage({ 
                    command: 'inspectPatch', 
                    filePath: pathVal, 
                    content: codeText, 
                    messageId: messageId,
                    blockIndex: blockIdx,
                    type: isAider ? 'replace' : (isDiff ? 'diff' : 'file'),
                    isApplied: isApplied
                });
            }, 'code-action-btn', 'Inspect this code for potential errors'));
        }

        if (isValidPath && ['file', 'replace', 'insert', 'diff'].includes(info?.type || (isAider ? 'replace' : ''))) {
            actionableBlockCount++;
            const currentMsgId = messageId;
            const applyBtnId = `apply-btn-${currentMsgId}-${blockIdx}`;

            // Re-apply logic: Check if it's already applied to set initial visual state
            const appliedHunks = state.appliedState?.[currentMsgId]?.[blockIdx] || [];
            const isFullyApplied = appliedHunks.includes(-1);

            if (isMalformedAider) {
                // Safeguard: Never render a full-file apply button for malformed aider blocks!
                // Instead, render an AI Repair button
                const repairBtn = createButton(
                    'Fix Patch', 
                    'codicon-sparkle', 
                    () => {
                        repairBtn.disabled = true;
                        repairBtn.innerHTML = '<div class="spinner"></div> Repairing...';
                        vscode.postMessage({ 
                            command: 'replaceCode', 
                            filePath: pathVal, 
                            content: "REPAIR_REQUESTED", 
                            messageId: currentMsgId, 
                            blockIndex: blockIdx,
                            options: { silent: true }
                        });
                    }, 
                    'code-action-btn apply-btn',
                    'Ask Lollms to repair this malformed patch'
                );
                repairBtn.id = applyBtnId;
                repairBtn.disabled = isDisabled;
                actions.appendChild(repairBtn);
            } else {
                const triggerLegacyApply = (targetBtn: HTMLButtonElement) => {
                    if (targetBtn.dataset.applying === 'true') {
                        delete targetBtn.dataset.applying;
                        targetBtn.classList.remove('stop-btn-red');
                        targetBtn.style.removeProperty('background-color');
                        targetBtn.style.removeProperty('color');
                        targetBtn.style.removeProperty('border-color');
                        if (targetBtn.dataset.prevHtml) targetBtn.innerHTML = targetBtn.dataset.prevHtml;
                        if (targetBtn.dataset.prevTitle) targetBtn.title = targetBtn.dataset.prevTitle;
                        vscode.postMessage({ command: 'stopGeneration' });
                        return;
                    }
                    const finalPath = (details.querySelector('.path-editor-input') as HTMLInputElement)?.value || pathVal;
                    const cmd = isDiff ? 'applyPatchContent' : (isAider ? 'replaceCode' : 'applyFileContent');

                    targetBtn.dataset.applying = 'true';
                    targetBtn.dataset.prevHtml = targetBtn.innerHTML;
                    targetBtn.dataset.prevTitle = targetBtn.title;
                    targetBtn.classList.add('stop-btn-red');
                    targetBtn.style.setProperty('background-color', 'var(--vscode-charts-red, #e51400)', 'important');
                    targetBtn.style.setProperty('color', '#ffffff', 'important');
                    targetBtn.style.setProperty('border-color', 'var(--vscode-charts-red, #e51400)', 'important');
                    targetBtn.title = 'Applying... Click to stop';
                    targetBtn.innerHTML = '<div class="spinner" style="border-color: rgba(255,255,255,0.35); border-top-color: #ffffff;"></div>';

                    vscode.postMessage({ 
                        command: cmd, 
                        filePath: finalPath, 
                        content: codeText, 
                        messageId: currentMsgId, 
                        blockIndex: blockIdx,
                        blockId: details.id
                    });
                };

                const applyBtn = createButton(
                    isFullyApplied ? 'Applied' : 'Apply', 
                    isFullyApplied ? 'codicon-check' : (isAider ? 'codicon-arrow-swap' : 'codicon-tools'), 
                    () => triggerLegacyApply(applyBtn), 
                    `code-action-btn apply-btn ${isFullyApplied ? 'applied' : ''}`
                );
                applyBtn.id = applyBtnId;
                applyBtn.disabled = isDisabled;
                actions.appendChild(applyBtn);

                if (isFullyApplied) {
                    const redoBtn = createButton(
                        'Redo',
                        'codicon-redo',
                        () => triggerLegacyApply(redoBtn),
                        'code-action-btn secondary-btn redo-block-btn',
                        'Redo / Re-apply this change'
                    );
                    redoBtn.disabled = isDisabled;
                    actions.appendChild(redoBtn);

                    const undoBtn = createButton(
                        'Undo',
                        'codicon-discard',
                        () => {
                            const finalPath = (details.querySelector('.path-editor-input') as HTMLInputElement)?.value || pathVal;
                            undoBtn.innerHTML = '<div class="spinner"></div>';
                            vscode.postMessage({ 
                                command: isAider ? 'replaceCode' : (isDiff ? 'applyPatchContent' : 'applyFileContent'), 
                                filePath: finalPath, 
                                content: codeText, 
                                messageId: currentMsgId, 
                                blockIndex: blockIdx,
                                blockId: details.id,
                                options: { undo: true }
                            });
                        },
                        'code-action-btn delete-btn undo-block-btn',
                        'Undo all changes for this block'
                    );
                    undoBtn.disabled = isDisabled;
                    actions.appendChild(undoBtn);
                }
            }
        } else {
            // Action buttons for runnable script/command code blocks
            const runnableLangs = ['python', 'py', 'javascript', 'js', 'typescript', 'ts', 'bash', 'sh', 'powershell', 'pwsh', 'batch', 'cmd'];
            if (runnableLangs.includes(language.toLowerCase())) {
                // 1. Send to Active Opened Terminal
                const terminalBtn = createButton('Terminal', 'codicon-terminal', () => {
                    vscode.postMessage({ command: 'runInActiveTerminal', code: codeText });
                }, 'code-action-btn secondary-btn', 'Send to currently opened VS Code terminal');
                terminalBtn.disabled = isDisabled;
                actions.appendChild(terminalBtn);

                // 2. Captured Local Run
                const runBtn = createButton('Run', 'codicon-play', () => {
                    runBtn.disabled = true;
                    runBtn.innerHTML = '<div class="spinner"></div>';
                    vscode.postMessage({ command: 'runScript', code: codeText, language: language, reprompt: false });
                    setTimeout(() => { 
                        runBtn.disabled = false; 
                        runBtn.innerHTML = '<span class="codicon codicon-play"></span>'; 
                    }, 3000);
                }, 'code-action-btn secondary-btn', 'Run and capture output');
                runBtn.disabled = isDisabled;
                actions.appendChild(runBtn);

                // 3. Run & Reprompt AI
                const repromptBtn = createButton('Run & Reprompt', 'codicon-sync', () => {
                    repromptBtn.disabled = true;
                    repromptBtn.innerHTML = '<div class="spinner"></div>';
                    vscode.postMessage({ command: 'runScript', code: codeText, language: language, reprompt: true });
                    setTimeout(() => { 
                        repromptBtn.disabled = false; 
                        repromptBtn.innerHTML = '<span class="codicon codicon-sync"></span>'; 
                    }, 3000);
                }, 'code-action-btn apply-btn', 'Run command and feed output back to AI');
                repromptBtn.disabled = isDisabled;
                actions.appendChild(repromptBtn);
            }
        }

        const parent = pre.parentNode;
        if (!parent) return;

        // Make text tree code blocks interactive for unmuting directly on click
        if (codeText.includes('[M]') || codeText.includes('[D]')) {
            if (codeText.includes('├──') || codeText.includes('└──') || codeText.includes('/:') || codeText.includes('./:')) {
                code.innerHTML = makeTreeInteractive(code.textContent || '');
            }
        }

        // 1. Handle Diagrams
        if (isDiagram && !isDisabled) {
            const rz = document.createElement('div');
            rz.className = 'diagram-render-zone';
            parent.insertBefore(rz, pre);
            renderDiagram(code as HTMLElement, language, rz);
            pre.remove();
            return; // Exit early to prevent duplicate raw code rendering
        }

        // Ensure Carriage Returns (\r\n) from Windows/editor environments are normalized 
        // to UNIX Newlines (\n) before evaluating any markers.
        const normalizedCodeText = codeText.replace(/\r\n/g, '\n');

        // Capture indices of all primary markers in the normalized text
        const searchPos = normalizedCodeText.indexOf('<<<<<<< SEARCH');
        const sepPos = normalizedCodeText.indexOf('=======');
        const replacePos = normalizedCodeText.indexOf('>>>>>>> REPLACE');

        // Robust structural verification of Aider segments
        if (hasAiderMarkers) {
            if (searchPos === -1 || sepPos === -1 || replacePos === -1 || searchPos > sepPos || sepPos > replacePos) {
                isMalformedAider = true;
                details.className = 'code-collapsible malformed';
            }
        }

        // Assemble Header (Summary)
        details.appendChild(summary);


        if (isAider && !isMalformedAider) {
            // --- AIDER MODE: TABBED HUNK NAVIGATION ---
            const tabContainer = document.createElement('div');
            tabContainer.className = 'hunk-tabs-container';

            const nav = document.createElement('div');
            nav.className = 'hunk-tabs-nav';
            tabContainer.appendChild(nav);

            const contentWrapper = document.createElement('div');
            contentWrapper.className = 'hunk-contents-wrapper';
            tabContainer.appendChild(contentWrapper);

            const currentMsgId = messageId;

            // Retrieve previously active tab for this block if it was selected by the user
            const savedState = preservedStates.get(details.id);
            const initialActiveTabIdx = savedState ? savedState.activeTabIdx : 0;

            const hunks = parseAiderHunks(normalizedCodeText);
            const robustMatches = hunks.map(h => [h.fullMatch, h.searchPart, h.replacePart]);

            robustMatches.forEach((m, hIdx) => {
                const appliedHunks = state.appliedState?.[currentMsgId]?.[blockIdx] || [];
                const isHunkApplied = appliedHunks.includes(hIdx) || appliedHunks.includes(-1);

                // 1. Create Tab
                const tab = document.createElement('div');
                tab.className = `hunk-tab hunk-tab-${hIdx} ${isHunkApplied ? 'status-completed' : ''}`;
                tab.innerHTML = `<span class="hunk-status-icon"><i class="codicon ${isHunkApplied ? 'codicon-check' : 'codicon-primitive-dot'}"></i></span> HUNK ${hIdx + 1}`;
                nav.appendChild(tab);

                // 2. Create Content Pane
                const pane = document.createElement('div');
                pane.className = `hunk-tab-content hunk-pane-${hIdx}`;
                pane.id = `pane-${currentMsgId}-${blockIdx}-${hIdx}`;

                const sLines = (m[1] || "").replace(/\r\n/g, '\n').split('\n');
                const rLines = (m[2] || "").replace(/\r\n/g, '\n').split('\n');

                // Calculate common prefix and suffix lines to minimize diff highlight area
                let pref = 0;
                while (pref < sLines.length && pref < rLines.length && sLines[pref].trim() === rLines[pref].trim()) {
                    pref++;
                }
                let suff = 0;
                while (suff < (sLines.length - pref) && suff < (rLines.length - pref) && sLines[sLines.length - 1 - suff].trim() === rLines[rLines.length - 1 - suff].trim()) {
                    suff++;
                }

                pane.innerHTML = `
                    <div class="aider-hunk-bubble">
                        <div class="aider-hunk-content">
                            <pre style="margin:0; padding:12px; background:var(--vscode-editor-background); border:none; overflow:auto; max-height: 400px;">${renderLines(sLines.slice(0, pref), 'unchanged')}${renderLines(sLines.slice(pref, sLines.length - suff), 'removed')}${renderLines(rLines.slice(pref, rLines.length - suff), 'added')}${renderLines(sLines.slice(sLines.length - suff), 'unchanged')}</pre>
                        </div>
                        <div class="aider-hunk-header" style="border-top: 1px solid var(--vscode-widget-border); border-bottom: none;">
                            <div style="font-size: 10px; opacity:0.7;">Actions for Hunk ${hIdx + 1}</div>
                            <div class="aider-hunk-actions">
                                <button class="code-action-btn delete-btn undo-hunk-btn" style="display: ${isHunkApplied ? 'flex' : 'none'}" title="Undo this hunk"><i class="codicon codicon-discard"></i> UNDO</button>
                                <button class="code-action-btn apply-btn ${isHunkApplied ? 'applied' : ''}" title="Apply this hunk"><i class="codicon ${isHunkApplied ? 'codicon-check' : 'codicon-git-commit'}"></i> APPLY</button>
                            </div>
                        </div>
                    </div>
                `;

                // 3. Tab Interaction
                tab.onclick = () => {
                    nav.querySelectorAll('.hunk-tab').forEach(t => t.classList.remove('active'));
                    contentWrapper.querySelectorAll('.hunk-tab-content').forEach(p => p.classList.remove('active'));
                    tab.classList.add('active');
                    pane.classList.add('active');
                    // Store selection inside the details DOM element to retain state during fast re-renders
                    details.dataset.activeTabIdx = String(hIdx);
                };

                // 4. Action Logic
                const hunkApply = pane.querySelector('.apply-btn') as HTMLElement;
                const hunkUndo = pane.querySelector('.undo-hunk-btn') as HTMLElement;

                hunkApply.onclick = () => {
                    if (hunkApply.dataset.applying === 'true') {
                        delete hunkApply.dataset.applying;
                        hunkApply.classList.remove('stop-btn-red');
                        hunkApply.style.removeProperty('background-color');
                        hunkApply.style.removeProperty('color');
                        if (hunkApply.dataset.prevHtml) hunkApply.innerHTML = hunkApply.dataset.prevHtml;
                        vscode.postMessage({ command: 'stopGeneration' });
                        return;
                    }
                    const finalPath = (details.querySelector('.path-editor-input') as HTMLInputElement)?.value || pathVal;
                    hunkApply.dataset.applying = 'true';
                    hunkApply.dataset.prevHtml = hunkApply.innerHTML;
                    hunkApply.classList.add('stop-btn-red');
                    hunkApply.style.setProperty('background-color', 'var(--vscode-charts-red, #e51400)', 'important');
                    hunkApply.style.setProperty('color', '#ffffff', 'important');
                    hunkApply.title = 'Applying... Click to stop';
                    hunkApply.innerHTML = '<div class="spinner" style="border-color: rgba(255,255,255,0.35); border-top-color: #ffffff;"></div>';
                    vscode.postMessage({ command: 'replaceCode', filePath: finalPath, content: m[0], messageId: currentMsgId, blockIndex: blockIdx, hunkIndex: hIdx, blockId: details.id });
                };

                hunkUndo.onclick = () => {
                    const finalPath = (details.querySelector('.path-editor-input') as HTMLInputElement)?.value || pathVal;
                    (hunkUndo as HTMLButtonElement).disabled = true;
                    vscode.postMessage({ command: 'replaceCode', filePath: finalPath, content: m[0], messageId: currentMsgId, blockIndex: blockIdx, hunkIndex: hIdx, options: { undo: true } });
                };

                if (hIdx === initialActiveTabIdx) { tab.classList.add('active'); pane.classList.add('active'); }
                contentWrapper.appendChild(pane);
            });

            // Restore active tab selection from preserved states
            if (savedState) {
                const activeTab = nav.querySelector(`.hunk-tab-${savedState.activeTabIdx}`) as HTMLElement;
                const activePane = contentWrapper.querySelector(`.hunk-pane-${savedState.activeTabIdx}`) as HTMLElement;
                if (activeTab && activePane) {
                    nav.querySelectorAll('.hunk-tab').forEach(t => t.classList.remove('active'));
                    contentWrapper.querySelectorAll('.hunk-tab-content').forEach(p => p.classList.remove('active'));
                    activeTab.classList.add('active');
                    activePane.classList.add('active');
                }
            }

            details.appendChild(tabContainer);
            pre.replaceWith(details);
        } else {
            // --- STANDARD MODE: GUTTER + SYNTAX HIGHLIGHTING ---
            const preEl = pre as HTMLElement;
            preEl.style.display = 'flex';
            preEl.style.flexDirection = 'row';
            preEl.style.overflow = 'auto';

            const gutter = document.createElement('div');
            gutter.className = 'code-line-gutter';
            const lineCount = normalizedCodeText.split('\n').length;
            let gutterHtml = '';
            for (let li = 1; li <= lineCount; li++) {
                gutterHtml += (li === 1 ? '' : '<br>') + li;
            }
            gutter.innerHTML = gutterHtml;

            pre.insertBefore(gutter, pre.firstChild);

            // Move the original pre inside the details
            parent.replaceChild(details, pre);
            details.appendChild(pre);

            const blockClosed = info ? info.isClosed : true;
            if (!code.hasAttribute('data-prism-highlighted') && (isFinal || blockClosed || lineCount <= 150)) {
                Prism.highlightElement(code);
                code.setAttribute('data-prism-highlighted', 'true');
            }
        }

        // Restore details toggled state
        const savedState = preservedStates.get(details.id);
        if (savedState) {
            details.open = savedState.open;
        }
    });
}


function enhanceWithCommandButtons(container: HTMLElement) {
    const content = container.querySelector('.message-content');
    if (!content) return;
    
    const commandRegex = /\[command:([\w.-]+)\|label:([^|]+)\|params:(\{.*?\})\]/g;
    
    let newHtml = content.innerHTML;
    newHtml = newHtml.replace(commandRegex, (match, commandId, label, paramsStr) => {
        try {
            const params = JSON.parse(paramsStr.replace(/&quot;/g, '"'));
            const buttonId = `cmd-btn-${Date.now()}${Math.random()}`;
            setTimeout(() => {
                const btn = document.getElementById(buttonId);
                if (btn) {
                    btn.addEventListener('click', () => {
                        vscode.postMessage({
                            command: 'executeLollmsCommand',
                            details: { command: commandId, params: params }
                        });
                    });
                }
            }, 0);
            return `<button id="${buttonId}" class="lollms-command-btn"><span class="codicon codicon-symbol-event"></span> ${label}</button>`;
        } catch (e) {
            console.error("Failed to parse command button params:", e);
            return match;
        }
    });
    content.innerHTML = newHtml;
}

export interface ParsedThought {
    tag: string;
    content: string;
    closed: boolean;
}

export function processThinkTags(content: string): { thoughts: ParsedThought[], processedContent: string, findings: string[] } {
    if (!(window as any).processThinkTags) {
        (window as any).processThinkTags = processThinkTags;
    }
    const thoughts: ParsedThought[] = [];
    const findings: string[] = [];
    if (typeof content !== 'string') return { thoughts, processedContent: '', findings };

    // 1. Identify all backtick code block ranges to protect them from parsing
    const protectedRanges: { start: number, end: number }[] = [];
    const fenceRegex = /```[\s\S]*?(?:```|$)|`[^`\n\r]+`/g;
    let fMatch;
    while ((fMatch = fenceRegex.exec(content)) !== null) {
        protectedRanges.push({ start: fMatch.index, end: fMatch.index + fMatch[0].length });
    }

    const isIndexProtected = (index: number) => {
        return protectedRanges.some(r => index >= r.start && index < r.end);
    };

    const lines = content.split('\n');
    let workingContent = '';

    const openTags = ['<think>', '<thinking>', '<analysis>', '<reasoning>'];
    const closeTags = ['</think>', '</thinking>', '</analysis>', '</reasoning>'];
    const findingsOpen = '<findings>';
    const findingsClose = '</findings>';

    let activeThought: ParsedThought | null = null;
    let activeFindings: string[] | null = null;
    let currentOffset = 0;

    for (let i = 0; i < lines.length; i++) {
        const lineText = lines[i];
        const lineTrim = lineText.trim();
        const lineWithNL = lineText + (i < lines.length - 1 ? '\n' : '');

        if (isIndexProtected(currentOffset)) {
            if (activeFindings) activeFindings.push(lineText);
            else if (activeThought) activeThought.content += lineWithNL;
            else workingContent += lineWithNL;
            currentOffset += lineWithNL.length;
            continue;
        }

        // Findings block handling (takes precedence, line-starting tags)
        if (!activeThought && lineTrim.startsWith(findingsOpen)) {
            activeFindings = [];
            const rest = lineTrim.substring(findingsOpen.length);
            if (rest.trim()) activeFindings.push(rest);
        } else if (activeFindings && lineTrim.startsWith(findingsClose)) {
            const body = activeFindings.join('\n').trim();
            if (body) findings.push(body);
            activeFindings = null;
        } else if (activeFindings) {
            activeFindings.push(lineText);
        } else {
            const openMatch = openTags.find(t => lineTrim.startsWith(t));
            const closeMatch = closeTags.find(t => lineTrim.startsWith(t));

            if (openMatch && !activeThought) {
                const tagName = openMatch.replace(/[<>]/g, '');
                activeThought = {
                    tag: tagName,
                    content: lineTrim.substring(openMatch.length) + (i < lines.length - 1 ? '\n' : ''),
                    closed: false
                };
            } else if (closeMatch && activeThought) {
                activeThought.closed = true;
                activeThought.content = activeThought.content.trim();
                thoughts.push(activeThought);
                activeThought = null;
            } else if (closeMatch && !activeThought) {
                const tagName = closeMatch.replace(/[<>/]/g, '');
                thoughts.push({ tag: tagName, content: workingContent.trim(), closed: true });
                workingContent = '';
            } else if (activeThought) {
                activeThought.content += lineWithNL;
            } else {
                workingContent += lineWithNL;
            }
        }

        currentOffset += lineWithNL.length;
    }

    // Handle unclosed active streaming thoughts / findings
    if (activeThought) {
        activeThought.content = activeThought.content.trim();
        thoughts.push(activeThought);
    }
    if (activeFindings) {
        const body = activeFindings.join('\n').trim();
        if (body) findings.push(body);
    }

    return { thoughts, processedContent: workingContent.trim(), findings };
}

// --- STREAM THROTTLER & DEBOUNCED RENDERER ---
const streamQueues = new Map<string, { buffer: string; lastRender: number }>();
let streamFlushTimer: number | null = null;

function flushStreamQueues() {
    streamFlushTimer = null;
    if (streamQueues.size === 0) return;

    const now = Date.now();
    let nextDelay = Infinity;

    streamQueues.forEach((data, messageId) => {
        const elapsed = now - data.lastRender;
        if (elapsed >= 150) {
            renderMessageContent(messageId, data.buffer);
            data.lastRender = Date.now();
        } else {
            nextDelay = Math.min(nextDelay, 150 - elapsed);
        }
    });

    if (streamQueues.size > 0 && nextDelay !== Infinity) {
        streamFlushTimer = window.setTimeout(() => {
            requestAnimationFrame(flushStreamQueues);
        }, Math.max(16, nextDelay));
    }
}

export function scheduleRender(messageId: string) {
    const stream = state.streamingMessages[messageId];
    if (!stream) return;

    if (!streamQueues.has(messageId)) {
        streamQueues.set(messageId, { buffer: stream.buffer, lastRender: 0 });
    } else {
        streamQueues.get(messageId)!.buffer = stream.buffer;
    }

    if (streamFlushTimer === null) {
        streamFlushTimer = window.setTimeout(() => {
            requestAnimationFrame(flushStreamQueues);
        }, 16);
    }
}


// --- LIGHTWEIGHT VIRTUAL SCROLL LIST ENGINE ---
// Deactivated virtual windowing to resolve layout-shifting feedback loops when scrolling up.
// Keeps scrolling 100% stable, smooth, and predictable across all views.
export function triggerVirtualListRecalculation() {
    // No-op to preserve interface compatibility
}

function runVirtualWindowing() {
    const container = dom.messagesDiv;
    if (!container) return;
    const wrappers = Array.from(container.querySelectorAll('.message-wrapper')) as HTMLElement[];
    wrappers.forEach(w => {
        w.style.display = 'flex';
        w.style.height = '';
    });
    let listContainer = document.getElementById('chat-messages-container');
    if (listContainer) {
        listContainer.style.paddingTop = '0px';
        listContainer.style.paddingBottom = '0px';
    }
}

function renderDebugReport(dataStr: string): string {
    try {
        const data = JSON.parse(dataStr.replace(/&apos;/g, "'"));
        
        // Format variables if present
        let varHtml = '<div style="opacity:0.6; font-style:italic;">No variables captured.</div>';
        if (data.variables) {
            const lines = data.variables.split('\n').filter((l: string) => l.includes('='));
            if (lines.length > 0) {
                varHtml = '<table class="debug-var-table">';
                lines.forEach((l: string) => {
                    const [name, rest] = l.split('=');
                    const valueMatch = rest.match(/^(.*?)\s*\((.*?)\)$/);
                    const val = valueMatch ? valueMatch[1] : rest;
                    const type = valueMatch ? valueMatch[2] : 'unknown';
                    varHtml += `<tr>
                        <td class="var-name">${sanitizer.sanitize(name.trim())}</td>
                        <td class="var-type">${sanitizer.sanitize(type)}</td>
                        <td class="var-val">${sanitizer.sanitize(val.trim())}</td>
                    </tr>`;
                });
                varHtml += '</table>';
            }
        }

        return `
        <div class="debug-report-card">
            <div class="debug-header">
                <span class="codicon codicon-error"></span>
                <span>Runtime Exception</span>
            </div>
            <div class="debug-section">
                <span class="debug-label">Error Message</span>
                <div style="font-weight:600; color:var(--vscode-errorForeground);">${sanitizer.sanitize(data.message)}</div>
            </div>
            <div class="debug-section">
                <span class="debug-label">Crash Site: ${sanitizer.sanitize(data.file)}</span>
                <div class="debug-code-box">
                    <span class="debug-line-num">${data.line}</span>
                    <code>${sanitizer.sanitize(data.code)}</code>
                </div>
            </div>
            <div class="debug-section">
                <span class="debug-label">Live Variables (State)</span>
                ${varHtml}
            </div>
            <details class="debug-section" style="border:none;">
                <summary class="debug-label" style="cursor:pointer; margin:0;">View Full Stack Trace</summary>
                <pre style="font-size:10px; margin-top:10px; opacity:0.8;">${sanitizer.sanitize(data.stack)}</pre>
            </details>
        </div>`;
    } catch (e) {
        return `<div class="error">Failed to render debug report.</div>`;
    }
}

function renderMissionControl(dataStr: string): string {
    try {
        const cleanStr = dataStr.replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
        const data = JSON.parse(cleanStr);
        const renderMd = (text: string) => sanitizer.sanitize(marked.parse(text) as string, SANITIZE_CONFIG);

        const agents = [
            { id: 'librarian', label: 'Librarian', icon: 'library', content: data.librarian },
            { id: 'inspector', label: 'Inspector', icon: 'search', content: data.inspector },
            { id: 'debugger', label: 'Debugger', icon: 'debug', content: data.debugger },
            { id: 'web', label: 'Web Research', icon: 'globe', content: data.web },
            { id: 'skills', label: 'Skills', icon: 'lightbulb', content: data.skills }
        ];

        const activeColumns = agents
            .filter(a => a.content && !a.content.includes('Inactive'))
            .map(a => `
                <div class="agent-col">
                    <div class="agent-col-header"><span class="codicon codicon-${a.icon}"></span> ${a.label}</div>
                    <div class="agent-col-body markdown-body">${renderMd(a.content)}</div>
                </div>
            `).join('');

        return `
        <div class="mission-control-panel">
            <div class="technical-briefing-card" style="margin: 0 0 15px 0; border-left-color: var(--vscode-charts-purple);">
                <div class="briefing-header"><span class="codicon codicon-organization"></span> Team Briefing (Live Sync)</div>
                <div class="briefing-content">${renderMd(data.briefing)}</div>
            </div>
            <div class="mission-control-columns">
                ${activeColumns}
            </div>
        </div>`;
    } catch(e) {
        return `<div class="error">Failed to render Mission Control dashboard.</div>`;
    }
}

/**
 * Renders the high-fidelity Aider hunk-by-hunk visualizer
 */
function renderAiderDiff(pre: HTMLElement, rawCode: string, filePath: string, messageId: string, blockIdx: number, isFinal: boolean) {
    const details = document.createElement('details');
    details.className = 'code-collapsible aider-diff-container';
    details.open = true;
    details.id = `block-${messageId}-${blockIdx}`;
    details.setAttribute('data-raw-code', rawCode);
    details.dataset.rawCode = rawCode;
    details.dataset.path = filePath;
    details.dataset.blockIndex = String(blockIdx);

    const summary = document.createElement('summary');
    summary.className = 'code-summary';
    
    const label = document.createElement('div');
    label.className = 'summary-lang-label';
    label.innerHTML = `
        <span class="codicon codicon-diff-modified"></span>
        <input type="text" class="path-editor-input" value="${filePath}" 
               onchange="this.closest('.code-collapsible').dataset.path = this.value"
               title="Edit target path if incorrect">
        <button class="code-action-btn goto-file-btn" style="height: 18px; font-size: 9px; padding: 0 5px;" title="Goto: Open this file">Goto</button>
    `;

    const gotoBtn = label.querySelector('.goto-file-btn') as HTMLElement;
    if (gotoBtn) {
        gotoBtn.onclick = (e) => {
            e.stopPropagation();
            const currentPath = (label.querySelector('.path-editor-input') as HTMLInputElement).value;
            vscode.postMessage({ command: 'openFile', path: currentPath });
        };
    }
    summary.appendChild(label);

    const actions = document.createElement('div');
    actions.className = 'code-actions';
    
    // 1. Copy button
    actions.appendChild(createButton('Copy', 'codicon-copy', () => {
        vscode.postMessage({ command: 'copyToClipboard', text: rawCode });
    }));

    // 2. Raw Stitching button
    actions.appendChild(createButton('Raw', 'codicon-source-control', () => {
        if (dom.rawCodeDisplay) {
            dom.rawCodeFilename.textContent = filePath || "Unspecified File";
            dom.rawCodeDisplay.textContent = rawCode;
            dom.rawCodeDisplay.dataset.messageId = messageId;
            dom.rawCodeDisplay.dataset.blockIndex = String(blockIdx);
            dom.rawCodeModal.classList.add('visible');
        }
    }, 'code-action-btn', 'Open manual stitching view'));

    // 3. Save button
    actions.appendChild(createButton('Save', 'codicon-save', () => {
        vscode.postMessage({ command: 'saveCodeToFile', content: rawCode, language: 'diff' });
    }, 'code-action-btn', 'Save code to file...'));

    // 4. Inspect button (Surgical HUD)
    actions.appendChild(createButton('Inspect', 'codicon-eye', () => {
        const isApplied = state.appliedState?.[messageId]?.[blockIdx]?.includes(-1) || false;
        vscode.postMessage({ 
            command: 'inspectPatch', 
            filePath: filePath, 
            content: rawCode, 
            messageId: messageId,
            blockIndex: blockIdx,
            type: 'replace',
            isApplied: isApplied
        });
    }, 'code-action-btn', 'Inspect this code for potential errors'));

    // 5. Apply All button (Sequential)
    const applyAllBtn = document.createElement('button');
    applyAllBtn.className = 'code-action-btn apply-btn apply-all-btn';
    applyAllBtn.id = `apply-btn-${messageId}-${blockIdx}`;
    applyAllBtn.innerHTML = '<span class="codicon codicon-tools"></span> Apply All';
    applyAllBtn.title = "Apply all hunks in this block sequentially";
    
    actions.appendChild(applyAllBtn);
    summary.appendChild(actions);

    const hunkGroup = document.createElement('div');
    hunkGroup.className = 'aider-hunk-group';

    const hunks = parseAiderHunks(normalizeAiderContent(rawCode));

    hunks.forEach((hunk, hIdx) => {
        const searchPart = hunk.searchPart || "";
        const replacePart = hunk.replacePart || "";

        const hunkBubble = document.createElement('div');
        hunkBubble.className = 'aider-hunk-bubble';
        hunkBubble.innerHTML = `
            <div class="aider-hunk-header" onclick="this.closest('.aider-hunk-bubble').classList.toggle('collapsed')">
                <div style="display:flex; align-items:center; gap:8px; pointer-events: none;">
                    <i class="codicon codicon-chevron-down hunk-toggle-icon"></i>
                    <span>HUNK ${hIdx + 1} of ${hunks.length}</span>
                </div>
                <div class="aider-hunk-actions">
                    <button class="code-action-btn apply-btn" data-block-index="${blockIdx}" data-hunk-index="${hIdx}">
                        <span class="codicon codicon-arrow-swap"></span> Apply Hunk
                    </button>
                </div>
            </div>
            <div class="aider-hunk-content">
                ${searchPart.split('\n').map(l => `<div class="aider-diff-line aider-diff-removed">${l}</div>`).join('')}
                ${replacePart.split('\n').map(l => `<div class="aider-diff-line aider-diff-added">${l}</div>`).join('')}
            </div>
        `;
        hunkGroup.appendChild(hunkBubble);
    });

    details.appendChild(summary);
    details.appendChild(hunkGroup);
    pre.replaceWith(details);
}


// ─── EMBEDDED AGENT MODE: round fences (<agent_round>) render inside the SAME answer block ───
const AGENT_ROUND_RE = /(?:&lt;|<)agent_round\b([^>]*?)(?:&gt;|>)([\s\S]*?)(?:&lt;\/|<\/)agent_round(?:&gt;|>)/gi;

export interface AgentRoundAttrs {
    type: 'plan' | 'tool' | 'exec' | 'verify' | 'question';
    title: string;
    status: 'running' | 'done' | 'failed';
    /** Stable agent identity used to group rounds into a single collapsible / tab. */
    agent: string;
}

/** Tolerant attribute parser: order-agnostic, unknown attrs ignored, safe defaults. */
export function parseAgentRoundAttrs(attrStr: string): AgentRoundAttrs {
    const attrs: AgentRoundAttrs = { type: 'tool', title: '', status: 'done', agent: '' };
    if (!attrStr) return attrs;

    const agentMatch = attrStr.match(/agent\s*=\s*"([^"]*)"|agent\s*=\s*'([^']*)'/i);
    if (agentMatch) {
        const rawAgent = (agentMatch[1] ?? agentMatch[2] ?? '').replace(/&(lt|gt|amp|apos|quot);/g, (m, e) => {
            const map: { [k: string]: string } = { lt: '<', gt: '>', amp: '&', apos: "'", quot: '"' };
            return map[e] || m;
        });
        attrs.agent = rawAgent.trim();
    }

    const typeMatch = attrStr.match(/type\s*=\s*["']([^"']*)["']/i);
    if (typeMatch && ['plan', 'tool', 'exec', 'verify', 'question'].includes(typeMatch[1].toLowerCase())) {
        attrs.type = typeMatch[1].toLowerCase() as AgentRoundAttrs['type'];
    }
    const titleMatch = attrStr.match(/title\s*=\s*"([^"]*)"|title\s*=\s*'([^']*)'/i);
    if (titleMatch) {
        const raw = (titleMatch[1] ?? titleMatch[2] ?? '').replace(/&(lt|gt|amp|apos|quot);/g, (m, e) => {
            const map: { [k: string]: string } = { lt: '<', gt: '>', amp: '&', apos: "'", quot: '"' };
            return map[e] || m;
        });
        attrs.title = raw;
    }
    const statusMatch = attrStr.match(/status\s*=\s*["']([^"']*)["']/i);
    if (statusMatch && ['running', 'done', 'failed'].includes(statusMatch[1].toLowerCase())) {
        attrs.status = statusMatch[1].toLowerCase() as AgentRoundAttrs['status'];
    }
    return attrs;
}

/** Explicit user toggle overrides keyed `agent-round:{messageId}:{idx}` (survive re-renders). */
const agentRoundUserToggles = new Map<string, boolean>();

const AGENT_ROUND_ICONS: Record<AgentRoundAttrs['type'], string> = {
    plan: '🗂',
    tool: '🛠',
    exec: '⚡',
    verify: '🛡',
    question: '❓'
};

/**
 * Renders one <agent_round> fence as a collapsible section INSIDE the single answer block.
 * Mirrors renderFileOpBlock/renderFormBlock conventions: details + summary + inline styling.
 */
export function renderAgentRoundSection(messageId: string, idx: number, attrs: AgentRoundAttrs, innerContent: string): string {
    const roundKey = `agent-round:${messageId}:${idx}`;
    const userOverride = agentRoundUserToggles.get(roundKey);
    const isOpen = userOverride !== undefined ? userOverride : attrs.status === 'running';
    const openAttr = isOpen ? 'open' : '';

    let statusChip: string;
    if (attrs.status === 'running') {
        statusChip = `<span class="agent-round-status" style="font-size:9.5px; font-weight:700; color:var(--vscode-charts-blue); display:inline-flex; align-items:center; gap:4px;"><span style="display:inline-block; width:9px; height:9px; border:1.5px solid var(--vscode-charts-blue); border-top-color:transparent; border-radius:50%; animation:agentRoundSpin 0.75s linear infinite;"></span>⟳ running</span>`;
    } else if (attrs.status === 'failed') {
        statusChip = `<span class="agent-round-status" style="font-size:9.5px; font-weight:700; color:var(--vscode-charts-red);">✗ failed</span>`;
    } else {
        statusChip = `<span class="agent-round-status" style="font-size:9.5px; font-weight:700; color:var(--vscode-charts-green);">✓ done</span>`;
    }

    let bodyHtml = '';
    const inner = (innerContent || '').trim();
    if (inner) {
        try {
            bodyHtml = sanitizer.sanitize(marked.parse(inner) as string, SANITIZE_CONFIG);
        } catch {
            bodyHtml = `<pre style="white-space:pre-wrap;">${escapeHtml(inner)}</pre>`;
        }
    }

    return `
<details class="agent-round" id="agent-round-${escapeHtml(messageId)}-${idx}" data-agent-round-key="${escapeHtml(roundKey)}" data-round-type="${escapeHtml(attrs.type)}" data-round-status="${escapeHtml(attrs.status)}" ${openAttr} style="margin: 8px 0; border: 1px solid var(--vscode-widget-border); border-left: 3px solid var(--vscode-charts-blue); border-radius: 6px; background: var(--vscode-editor-inactiveSelectionBackground); overflow: hidden;">
    <summary class="agent-round-summary" style="padding: 6px 12px; cursor: pointer; font-weight: 600; font-size: 11.5px; display: flex; align-items: center; gap: 8px; background: var(--vscode-sideBarSectionHeader-background); user-select: none;">
        <span style="display:inline-flex; align-items:center; gap:6px; flex:1; min-width:0;">
            <span>${AGENT_ROUND_ICONS[attrs.type]}</span>
            <span style="text-transform:uppercase; letter-spacing:0.5px; font-size:9.5px; opacity:0.85;">${escapeHtml(attrs.type)}</span>
            <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${escapeHtml(attrs.title)}">${escapeHtml(attrs.title || '')}</span>
        </span>
        ${statusChip}
    </summary>
    <div class="agent-round-body markdown-body" style="padding: 8px 14px; font-size: 11.5px; line-height: 1.5;">
        ${bodyHtml}
    </div>
</details>`;
}

/**
 * Groups the flat list of parsed agent rounds into per-agent buckets and renders them:
 *  - 1 agent  → a single outer collapsible containing that agent's rounds
 *  - ≥2 agents → a tabs-style collapsible (one tab per agent)
 *  - no agent tag on any round → falls back to the flat per-round rendering (legacy).
 * Each agent bucket's inner rounds reuse renderAgentRoundSection for consistent styling.
 */
export function renderAgentRoundsGroup(messageId: string, rounds: Array<{ attrs: AgentRoundAttrs; inner: string }>): string {
    if (rounds.length === 0) return '';

    // Bucket by agent identity, preserving first-seen order. Untagged rounds share a bucket keyed ''.
    const buckets: Array<{ agent: string; rounds: Array<{ attrs: AgentRoundAttrs; inner: string }> }> = [];
    const byAgent = new Map<string, { agent: string; rounds: Array<{ attrs: AgentRoundAttrs; inner: string }> }>();
    for (const r of rounds) {
        const key = r.attrs.agent || '';
        let bucket = byAgent.get(key);
        if (!bucket) {
            bucket = { agent: key, rounds: [] };
            byAgent.set(key, bucket);
            buckets.push(bucket);
        }
        bucket.rounds.push(r);
    }

    // Legacy / untagged rounds: keep the flat per-round rendering untouched (backward-compatible).
    const hasAnyAgentTag = rounds.some(r => !!r.attrs.agent);
    if (!hasAnyAgentTag) {
        return rounds.map((r, i) => renderAgentRoundSection(messageId, i, r.attrs, r.inner)).join('');
    }

    // Build one collapsible panel per agent. Inner rounds render flat (already grouped).
    const panels = buckets.map((bucket, bIdx) => {
        const running = bucket.rounds.some(r => r.attrs.status === 'running');
        const failed = !running && bucket.rounds.some(r => r.attrs.status === 'failed');
        const agentLabel = bucket.agent || 'Main Agent';
        const statusChip = running
            ? `<span style="font-size:9.5px; font-weight:700; color:var(--vscode-charts-blue); display:inline-flex; align-items:center; gap:4px;"><span style="display:inline-block; width:9px; height:9px; border:1.5px solid var(--vscode-charts-blue); border-top-color:transparent; border-radius:50%; animation:agentRoundSpin 0.75s linear infinite;"></span>running</span>`
            : failed
                ? `<span style="font-size:9.5px; font-weight:700; color:var(--vscode-charts-red);">✗ failed</span>`
                : `<span style="font-size:9.5px; font-weight:700; color:var(--vscode-charts-green);">✓ done</span>`;
        const inner = bucket.rounds.map((r, i) => renderAgentRoundSection(`${messageId}:a${bIdx}`, i, r.attrs, r.inner)).join('');
        return { label: `${escapeHtml(agentLabel)} · ${bucket.rounds.length}`, statusChip, inner };
    });

    // Single agent → one outer collapsible.
    if (panels.length === 1) {
        const p = panels[0];
        return `<details class="agent-group" data-agent-group="${escapeHtml(buckets[0].agent)}" open style="margin: 10px 0; border: 1px solid var(--vscode-widget-border); border-radius: 8px; overflow: hidden; background: var(--vscode-editor-background);">
    <summary style="padding: 8px 12px; cursor: pointer; font-weight: 700; font-size: 12px; display: flex; align-items: center; gap: 8px; background: var(--vscode-sideBarSectionHeader-background); user-select: none;">
        <i class="codicon codicon-robot"></i>
        <span style="flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">🤖 ${p.label}</span>
        ${p.statusChip}
    </summary>
    <div style="padding: 4px 8px;">${p.inner}</div>
</details>`;
    }

    // ≥2 agents → tabs-style collapsible, one tab per agent.
    const tabButtons = panels.map((p, i) => `<button class="agent-tab" data-agent-tab="${i}" style="flex:0 0 auto; padding: 6px 12px; font-size: 11px; font-weight: 600; cursor: pointer; border: none; border-bottom: 2px solid ${i === 0 ? 'var(--vscode-charts-blue)' : 'transparent'}; background: ${i === 0 ? 'var(--vscode-editor-background)' : 'transparent'}; color: var(--vscode-foreground); opacity: ${i === 0 ? '1' : '0.7'};">${p.label}</button>`).join('');
    const tabPanels = panels.map((p, i) => `<div class="agent-tab-panel" data-agent-panel="${i}" style="display: ${i === 0 ? 'block' : 'none'}; padding: 4px 8px;"><div style="display:flex; justify-content:flex-end; margin-bottom:4px;">${p.statusChip}</div>${p.inner}</div>`).join('');
    return `<details class="agent-tabs-group" open style="margin: 10px 0; border: 1px solid var(--vscode-widget-border); border-radius: 8px; overflow: hidden; background: var(--vscode-editor-background);">
    <summary style="padding: 8px 12px; cursor: pointer; font-weight: 700; font-size: 12px; display: flex; align-items: center; gap: 8px; background: var(--vscode-sideBarSectionHeader-background); user-select: none;">
        <i class="codicon codicon-organization"></i>
        <span style="flex:1;">🤖 ${panels.length} sub-agents</span>
    </summary>
    <div>
        <div class="agent-tabs-bar" style="display:flex; gap:2px; border-bottom:1px solid var(--vscode-widget-border); background: var(--vscode-sideBar-background, var(--vscode-sideBarSectionHeader-background)); overflow-x:auto;">${tabButtons}</div>
        ${tabPanels}
    </div>
</details>`;
}

export function renderFileOpBlock(type: 'delete' | 'move' | 'copy' | 'prune', params: any, messageId: string): string {
    const blockId = `file-op-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`;
    let title = "";
    let icon = "";
    let detailsHtml = "";
    let buttonText = "";
    let command = "";
    let cmdData = {};

    switch (type) {
        case 'prune':
            const prunePaths = Array.isArray(params.paths) ? params.paths :[];
            title = "Propose Context Pruning";
            icon = "codicon-clear-all";
            buttonText = "Remove from Context";
            detailsHtml = prunePaths.map((p: string) => `<div class="expansion-file-item"><span class="codicon codicon-history"></span> <span>${sanitizer.sanitize(p)}</span></div>`).join('');
            command = "syncFilesContext";
            cmdData = { remove: prunePaths };
            break;
        case 'delete':
            const delPaths: string[] = Array.isArray(params.paths) ? params.paths : (params.path ? [params.path] :[]);
            title = "Propose Deletion (Files/Folders)";
            icon = "codicon-trash";
            
            // Generate individual rows with buttons
            detailsHtml = delPaths.map((p: string, idx: number) => {
                const safePath = sanitizer.sanitize(p);
                const rowId = `${blockId}-item-${idx}`;
                return `
                <div class="expansion-file-item" id="${rowId}" style="display:flex; justify-content:space-between; align-items:center; gap:10px; padding: 4px 8px;">
                    <div style="display:flex; align-items:center; gap:8px; flex:1; min-width:0;">
                        <span class="codicon codicon-file"></span>
                        <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${safePath}</span>
                    </div>
                    <button class="code-action-btn delete-btn delete-single-btn" style="height:20px; font-size:9px; padding:0 6px; flex-shrink:0;"
                        data-path="${safePath}" data-row-id="${rowId}">
                        Delete
                    </button>
                </div>`;
            }).join('');

            // Special layout: The "Delete All" button goes in the footer
            return `
            <div class="file-operation-block" id="${blockId}">
                <div class="file-operation-header">
                    <span class="codicon ${icon}"></span> 
                    <span>${title}</span>
                </div>
                <div class="expansion-body" style="padding: 8px 0;">
                    <div class="expansion-file-list" style="margin-bottom:8px;">
                        ${detailsHtml}
                    </div>
                    <div class="file-operation-actions" style="padding: 0 12px 8px 12px;">
                        <button class="code-action-btn apply-btn delete-all-btn" style="width:100%; justify-content:center; background-color:var(--vscode-errorForeground) !important; color:white !important;"
                            data-paths="${delPaths.join(',')}" data-block-id="${blockId}">
                            Delete All Selected (${delPaths.length})
                        </button>
                    </div>
                </div>
            </div>`;
        case 'move':
        case 'copy':
            const ops: {src: string, dest: string}[] = params.operations ||[];
            title = type === 'move' ? "Propose Move/Rename" : "Propose Copy";
            icon = type === 'move' ? "codicon-arrow-swap" : "codicon-files";
            buttonText = type === 'move' ? "Apply Move" : "Apply Copy";
            detailsHtml = ops.map((op: {src: string, dest: string}) => `
                <div class="file-operation-details" style="margin-bottom:4px;">
                    <span class="path-old">${sanitizer.sanitize(op.src)}</span>
                    <span class="codicon codicon-arrow-right file-operation-arrow"></span>
                    <span class="path-new">${sanitizer.sanitize(op.dest)}</span>
                </div>
            `).join('');
            command = type === 'move' ? "bulkMoveFiles" : "bulkCopyFiles";
            cmdData = { operations: ops };
            break;
    }

    const safeCmdData = JSON.stringify(cmdData).replace(/"/g, '&quot;');
    return `
    <div class="file-operation-block" id="${blockId}">
        <div class="file-operation-header">
            <span class="codicon ${icon}"></span> 
            <span>${title}</span>
        </div>
        <div class="expansion-body">
            <div class="expansion-file-list" style="margin-bottom:12px;">
                ${detailsHtml}
            </div>
            <div class="file-operation-actions">
                <button class="code-action-btn apply-btn file-op-action-btn" 
                    data-command="${command}"
                    data-payload="${safeCmdData}">
                    ${buttonText}
                </button>
            </div>
        </div>
    </div>`;
}

function renderFormBlock(xmlContent: string, messageId: string): string {
    const innerMatch = xmlContent.match(/<(?:lollms_form|form)\b[^>]*>([\s\S]*?)<\/(?:lollms_form|form)>/i);
    const inner = innerMatch ? innerMatch[1] : xmlContent;
    return parseAndRenderFormContent(xmlContent, inner, messageId);
}

function renderMilestoneCard(attrs: any): string {
    return `
    <div class="milestone-card">
        <div class="milestone-card-header">
            <span class="codicon codicon-bookmark"></span>
            <h3>Milestone: ${sanitizer.sanitize(attrs.title)}</h3>
        </div>
        <div class="milestone-body">
            <div class="milestone-section win">
                <div class="milestone-section-title"><span class="codicon codicon-check"></span> Achievements</div>
                <div class="milestone-section-content">${sanitizer.sanitize(attrs.achievements)}</div>
            </div>
            <div class="milestone-section hurdle">
                <div class="milestone-section-title"><span class="codicon codicon-warning"></span> Challenges & Hurdles</div>
                <div class="milestone-section-content">${sanitizer.sanitize(attrs.challenges)}</div>
            </div>
            <div class="milestone-section fix">
                <div class="milestone-section-title"><span class="codicon codicon-tools"></span> Applied Solutions</div>
                <div class="milestone-section-content">${sanitizer.sanitize(attrs.solutions)}</div>
            </div>
        </div>
    </div>`;
}



interface MessageSegment {
    type: 'markdown' | 'plugin';
    content: string;
    start: number;
    end: number;
    plugin?: any;
    match?: RegExpExecArray;
}

/**
 * Removes harness-only scaffolding from an internal tool-result observation so the
 * user never sees the batch banner, the injected "user" role word, emoji success
 * icons, or a duplicated project-tree dump.
 */
function sanitizeObservationText(text: string): string {
    let out = text || '';
    // Strip the harness batch banner + trailing instruction line.
    out = out.replace(/^###\s*BATCH EXECUTION RESULTS[^\n]*\n+/i, '');
    out = out.replace(/\n*Review all results above[\s\S]*$/i, '');
    // Strip per-action headers while keeping the useful payload.
    out = out.replace(/[\u2705\u274C\u2714\u2716\uD83D\uDFE2\uD83D\uDD34]\s*/g, '');
    out = out.replace(/^####\s*Action\s*\d+\s*\[[^\]]*\]\s*-\s*\S*\s*\n+/gim, '');
    out = out.replace(/^---+\s*$/gm, '');
    // Strip a leading injected role word ("user") the model echoed back.
    out = out.replace(/^\s*user\s*\n+/i, '');
    // Collapse a DUPLICATE project tree dump: if a second "PROJECT TREE" marker
    // appears, drop everything from that duplicate marker to its end.
    const treeMarkers = [...out.matchAll(/PROJECT TREE\s*[:-]?/gi)];
    if (treeMarkers.length > 1) {
        const dupStart = treeMarkers[1].index ?? -1;
        if (dupStart > 0) out = out.slice(0, dupStart);
    }
    return out.trim();
}

/** Renders an internal tool-result observation as a compact, collapsed card. */
function renderInternalObservationCard(text: string): string {
    const body = text
        ? sanitizer.sanitize(marked.parse(text) as string, SANITIZE_CONFIG)
        : '<em style="opacity:0.6;">No output.</em>';
    return `
        <details class="internal-observation-card" style="margin:6px 0; border:1px solid var(--vscode-widget-border); border-radius:6px; background:var(--vscode-editor-background);">
            <summary style="cursor:pointer; padding:6px 10px; font-size:11px; font-style:italic; opacity:0.75; user-select:none;">
                <i class="codicon codicon-go-to-search"></i> Tool result (internal)
            </summary>
            <div class="markdown-body" style="padding:8px 12px; font-size:12px; line-height:1.55; max-height:420px; overflow-y:auto; border-top:1px solid var(--vscode-widget-border);">
                ${body}
            </div>
        </details>
    `;
}

export function renderMessageContent(messageId: string, rawContent: any, isFinal: boolean = false) {
    if (isFinal) {
        streamQueues.delete(messageId);
        if (streamQueues.size === 0 && streamFlushTimer !== null) {
            clearTimeout(streamFlushTimer);
            streamFlushTimer = null;
        }
    }

    const wrapper = document.querySelector(`.message-wrapper[data-message-id='${messageId}']`);
    if (!wrapper) return;
    const contentDiv = wrapper.querySelector('.message-content') as HTMLElement;
    if (!contentDiv) return;

    // Internal harness observation turns (in-loop tool results) are NOT user/assistant
    // conversation. Strip the harness banner, emoji icons and duplicated tree dump, then
    // render a compact, collapsed "Tool result" card instead of a normal message bubble.
    if (/^sparse_obs_/.test(messageId)) {
        const rawText = Array.isArray(rawContent)
            ? rawContent.filter(p => p.type === 'text').map(p => p.text).join('\n')
            : (typeof rawContent === 'string' ? rawContent : '');
        contentDiv.innerHTML = renderInternalObservationCard(sanitizeObservationText(rawText));
        return;
    }

    let sourceText = "";
    let imagesHtml = "";

    if (Array.isArray(rawContent)) {
        sourceText = rawContent.filter(p => p.type === 'text').map(p => p.text).join('\n');

        const imageParts = rawContent.filter(p => p.type === 'image_url' && (p.image_url?.url || p.url));
        if (imageParts.length > 0) {
            const renderedImages = imageParts.map((imgPart: any, imgIdx: number) => {
                const url = imgPart.image_url?.url || imgPart.url || "";
                if (!url) return "";
                const isMuted = imgPart.isMuted === true || imgPart.muted === true;
                const mutedClass = isMuted ? 'muted-image' : '';
                const mutedBadge = isMuted 
                    ? `<div class="image-suppressed-badge"><span class="codicon codicon-error"></span> Suppressed (Text-only model)</div>` 
                    : '';

                return `
                    <div class="message-inline-image-card ${mutedClass}" data-img-idx="${imgIdx}" onclick="(window.openSovereignZoom || window.openImageZoom)('${url}')" title="${isMuted ? 'Image suppressed: model is text-only' : 'Click to zoom image'}">
                        ${mutedBadge}
                        <img src="${url}" alt="Attached Image" loading="lazy" />
                    </div>
                `;
            }).filter(Boolean).join('');

            if (renderedImages) {
                imagesHtml = `<div class="message-images-gallery">${renderedImages}</div>`;
            }
        }
    } else {
        sourceText = String(rawContent || "");
    }

    // The <user_message_reformulation> block is extracted and rendered as a styled card by
    // reformulationPlugin (registered below) — do NOT strip it here.
    sourceText = sourceText.replace(/^\s+/, '');

    // Format human-friendly display for form decision responses
    if (typeof sourceText === 'string' && sourceText.startsWith('FORM_SUBMISSION:')) {
        try {
            const rawJson = sourceText.substring(16).trim();
            const parsed = JSON.parse(rawJson);
            const items = Object.entries(parsed).map(([k, v]) => `- **${k}**: \`${v}\``).join('\n');
            sourceText = `✅ **Decision Confirmed**\n${items || '- Confirmed'}\n\nPlease proceed to Stage 3 to implement the verified code.`;
        } catch {}
    }

    // 1. RETAIN IN-PLACE SEQUENTIAL CONTENT (Thoughts are parsed in-place as chronological segments)
    let mainProcessedContent = normalizePseudoFileBlocks(sourceText)
        .replace(
            /<execute_command\b[^>]*>[\s\r\n]*(?:<command\b[^>]*>([\s\S]*?)<\/command>|([\s\S]*?))[\s\r\n]*<\/execute_command>/gi,
            (_m, cmd1, cmd2) => {
                const body = (cmd1 ?? cmd2 ?? '').trim();
                return `<execute_code lang="${detectDefaultShellLang(body)}">\n${body}\n</execute_code>\n\n`;
            }
        )
        .replace(
            /<execute_command\b((?:[^>"']|"[^"]*"|'[^']*')*?)\/>/gi,
            (_m, attrs) => {
                const raw = attrs || '';
                // Quote-aware extraction so `>` and escaped `\"` inside the command do not truncate the match.
                const q = /\bcommand\s*=\s*(?:"((?:\\[\s\S]|[^"\\])*)"|'((?:\\[\s\S]|[^'\\])*)')/i.exec(raw);
                const cmd = (q ? (q[1] ?? q[2] ?? '') : raw.replace(/^[^=]*=/, '')).replace(/\\"/g, '"').trim();
                return `<execute_code lang="${detectDefaultShellLang(cmd)}">\n${cmd}\n</execute_code>\n\n`;
            }
        )
        .replace(
            /<tool_response\b[^>]*>[\s\S]*?<\/tool_response>/gi,
            (_m) => ''
        )
        .replace(
            /<tool_use_error\b[^>]*>([\s\S]*?)<\/tool_use_error>/gi,
            (_m, errBody) => `\n\n<div class="tool-use-error-card" style="margin: 8px 0; padding: 10px 14px; border: 1.5px solid var(--vscode-charts-red); border-radius: 6px; background: rgba(231, 76, 60, 0.1); color: var(--vscode-foreground);"><div style="font-weight: 700; font-size: 11.5px; color: var(--vscode-charts-red); display: flex; align-items: center; gap: 6px; margin-bottom: 4px;"><i class="codicon codicon-error"></i> Tool Call Error</div><div style="font-size: 11px; font-family: var(--vscode-editor-font-family); white-space: pre-wrap;">${escapeHtml((errBody || '').trim())}</div></div>\n\n`
        );
    mainProcessedContent = mainProcessedContent.replace(
        /(<\/(?:add_files_to_context|remove_files_from_context|unpack_directory|peek_files|file|project_memory|skill|load_structure|read_definitions|show_symbol|execute_code|lollms_tool|lollms_form|mute_files|unmute_files|manage_symbols|query_architecture|sparql|run_tests|read_external_file|grep|user_instruction|mission_briefing|delete_files|request_more_rounds|details)>)([^\r\n\s<])/gi,
        '$1\n\n$2'
    );

    // Partition zones in contentDiv to ensure DOM elements are preserved in-place
    let thoughtsZone = contentDiv.querySelector(':scope > .message-thoughts-zone') as HTMLElement;
    let imagesZone = contentDiv.querySelector(':scope > .message-images-zone') as HTMLElement;
    let bodyZone = contentDiv.querySelector(':scope > .message-body-zone') as HTMLElement;

    if (!imagesZone || !bodyZone) {
        contentDiv.innerHTML = `
            <div class="message-images-zone"></div>
            <div class="message-body-zone"></div>
        `;
        imagesZone = contentDiv.querySelector('.message-images-zone') as HTMLElement;
        bodyZone = contentDiv.querySelector('.message-body-zone') as HTMLElement;
    }

    if (thoughtsZone) {
        thoughtsZone.innerHTML = "";
        thoughtsZone.style.display = "none";
    }

    // Short-circuit identical re-renders before running marked / DOMPurify
    if (bodyZone &&
        bodyZone.getAttribute('data-last-source-text') === sourceText &&
        bodyZone.getAttribute('data-last-is-final') === String(isFinal)) {
        // Never short-circuit when a harness-stats dashboard is due but absent from the DOM,
        // otherwise the collapsible stats panel silently fails to appear at end-of-turn.
        const statsDue = /<harness_stats\b/i.test(sourceText);
        if (!statsDue || bodyZone.querySelector('.harness-stats-slot')) {
            return;
        }
    }

    // 2. EXTRACT VALID XML TAG PLUGINS (WITH FENCE, THINK, AND PROCESSING-BLOCK ISOLATION)
    const segments: MessageSegment[] = [];
    const ctx: PluginContext = { messageId, isFinal, capabilities: state.capabilities, vscode };
    let mutationTagIndex = 0;

    // Precompute protected ranges in dependency order so <file>, processing-blocks, code fences, inline code, and <think> do not corrupt each other
    const protectedFileRanges = extractFileBlocks(mainProcessedContent).map(b => ({ start: b.start, end: b.end }));
    const protectedProcessingRanges = findBalancedProcessingBlockRanges(mainProcessedContent, protectedFileRanges);
    const toolFenceTagRe = /^(?:get_tree|show_file|add_files_to_context|remove_files_from_context|mute_files|unmute_files|delete_files|delete_file|load_knowledge|update_knowledge|unpack_directory|load_structure|read_definitions|show_symbol|get_symbol_code|read_symbol|peek_files|read_full_file|read_file|read_external_file|grep|grep_search|search_files|manage_symbols|query_architecture|sparql|run_tests|lollms_tool|execute_code|lollms_form)\b/i;
    const protectedCodeRanges = findProtectedCodeRangesInText(
        mainProcessedContent,
        [...protectedFileRanges, ...protectedProcessingRanges],
        toolFenceTagRe
    ).concat(
        // Interior bodies of code/tool payload tags (e.g. <execute_code>...</execute_code>)
        // are opaque to ALL other tag plugins regardless of registry order, so a lollms_form
        // or findings tag written inside a script payload never renders as a widget.
        findProtectedTagBodyRanges(mainProcessedContent, [
            'execute_code', 'execute_command', 'lollms_tool',
            'file', 'update_function', 'manage_symbols'
        ])
    );

    const protectedThinkRanges: { start: number; end: number }[] = [];
    const thinkBlockRe = /<(think|thinking|thought|analysis|reasoning)\b[^>]*>[\s\S]*?(?:<\/(?:think|thinking|thought|analysis|reasoning)\s*>|$)/gi;
    let tbMatch: RegExpExecArray | null;
    while ((tbMatch = thinkBlockRe.exec(mainProcessedContent)) !== null) {
        const idx = tbMatch.index;
        const inFileOrProc = protectedFileRanges.some(r => idx >= r.start && idx < r.end) ||
            protectedProcessingRanges.some(r => idx >= r.start && idx < r.end);
        const isInsideCode = protectedCodeRanges.some(r => idx >= r.start && idx < r.end);
        if (!inFileOrProc && !isInsideCode) {
            protectedThinkRanges.push({ start: idx, end: idx + tbMatch[0].length });
        }
    }

    ensurePluginsInitialized();

    pluginRegistry.forEach(plugin => {
        if (!plugin) return;
        if (plugin.extractBlocks) {
            const extracted = plugin.extractBlocks(mainProcessedContent, ctx);
            extracted.forEach(b => {
                const isThinkPlugin = plugin.id === 'think' || plugin.id === 'think_tag';
                const isProcessingPlugin = plugin.id === 'processing_block' || plugin.id === 'processing_blocks';
                const inThink = !isThinkPlugin && protectedThinkRanges.some(r => b.start >= r.start && b.start < r.end);
                const inProc = !isProcessingPlugin && protectedProcessingRanges.some(r => b.start >= r.start && b.start < r.end);
                const inFile = plugin.id !== 'file_mutation' && protectedFileRanges.some(r => b.start >= r.start && b.start < r.end);
                const inCode = protectedCodeRanges.some(r => b.start >= r.start && b.start < r.end);
                if (inThink || inProc || inFile || inCode) return;

                // Bidirectional interval overlap check
                const isOverlapping = segments.some(s => b.start < s.end && b.end > s.start);
                if (!isOverlapping && b.html) {
                    segments.push({
                        type: 'plugin',
                        content: b.html,
                        start: b.start,
                        end: b.end,
                        plugin
                    });
                }
            });
            return;
        }

        if (!plugin || !plugin.tagPattern) return;
        plugin.tagPattern.lastIndex = 0;
        let pMatch;
        while ((pMatch = plugin.tagPattern.exec(mainProcessedContent)) !== null) {
            const matchIndex = pMatch.index;
            const fullMatch = pMatch[0];

            const inCode = protectedCodeRanges.some(r => matchIndex >= r.start && matchIndex < r.end);
            if (inCode) continue;

            const isThinkPlugin = plugin.id === 'think' || plugin.id === 'think_tag';
            const inThink = !isThinkPlugin && protectedThinkRanges.some(r => matchIndex >= r.start && matchIndex < r.end);
            if (inThink) continue;

            const isProcessingPlugin = plugin.id === 'processing_block' || plugin.id === 'processing_blocks';
            const inProc = !isProcessingPlugin && protectedProcessingRanges.some(r => matchIndex >= r.start && matchIndex < r.end);
            if (inProc) continue;

            const inFile = protectedFileRanges.some(r => matchIndex >= r.start && matchIndex < r.end);
            if (inFile) continue;

            // Exclude matching if it overlaps with previously matched plugins
            const isOverlapping = segments.some(s => 
                (matchIndex >= s.start && matchIndex < s.end) ||
                (matchIndex + fullMatch.length > s.start && matchIndex + fullMatch.length <= s.end) ||
                (s.start >= matchIndex && s.start < matchIndex + fullMatch.length)
            );
            if (isOverlapping) continue;

            const currentBlockIdx = plugin.id === 'file_mutation' ? mutationTagIndex++ : undefined;
            const html = plugin.render(pMatch, { ...ctx, blockIndex: currentBlockIdx });
            if (html) {
                segments.push({
                    type: 'plugin',
                    content: html,
                    start: matchIndex,
                    end: matchIndex + fullMatch.length,
                    plugin
                });
            }
        }
    });

    // Fallback protection: if an unclosed/malformed <think> block wasn't captured by thinkPlugin, wrap it safely so raw tags never leak
    protectedThinkRanges.forEach((tr, fallbackIdx) => {
        const covered = segments.some(s => tr.start >= s.start && tr.start < s.end);
        if (!covered) {
            const rawSlice = mainProcessedContent.slice(tr.start, tr.end);
            const inner = rawSlice
                .replace(/^<(?:think|thinking|thought|analysis|reasoning)\b[^>]*>/i, '')
                .replace(/<\/(?:think|thinking|thought|analysis|reasoning)>\s*$/i, '')
                .trim();
            const safeBody = sanitizer.sanitize(escapeHtml(inner));
            const cardId = `think-block-fallback-${messageId}-${fallbackIdx}`;
            const detailsId = `think-details-fallback-${messageId}-${fallbackIdx}`;
            segments.push({
                type: 'plugin',
                content: `<div class="think-block" id="${cardId}" data-closed="${isFinal ? 'true' : 'false'}"><details class="think-details" id="${detailsId}"><summary class="think-summary"><div class="think-summary-left"><i class="codicon codicon-chevron-right think-chevron"></i><span class="think-icon-slot">${isFinal ? '<span class="codicon codicon-circuit-board think-status-icon"></span>' : '<span class="spinner think-spinner"></span>'}</span><span class="thought-title-label">${isFinal ? 'Thought Process' : 'Thinking...'}</span></div><div class="think-summary-right"></div></summary><div class="think-body markdown-body">${safeBody || '...'}</div></details></div>`,
                start: tr.start,
                end: tr.end
            });
        }
    });

    // 2.5 EXTRACT EMBEDDED AGENT ROUND FENCES (same answer block; never sibling messages)
    // Collect all non-overlapping rounds first, then emit ONE grouped block (single collapsible
    // for one agent, or a tabs-style collapsible across agents) anchored at the first round.
    const collectedRounds: Array<{ attrs: AgentRoundAttrs; inner: string; start: number; end: number }> = [];
    let agentRoundMatch: RegExpExecArray | null;
    AGENT_ROUND_RE.lastIndex = 0;
    while ((agentRoundMatch = AGENT_ROUND_RE.exec(mainProcessedContent)) !== null) {
        const roundStart = agentRoundMatch.index;
        const roundEnd = roundStart + agentRoundMatch[0].length;
        const isOverlapping = segments.some(s => roundStart < s.end && roundEnd > s.start);
        if (isOverlapping) continue;
        collectedRounds.push({ attrs: parseAgentRoundAttrs(agentRoundMatch[1]), inner: agentRoundMatch[2], start: roundStart, end: roundEnd });
    }
    if (collectedRounds.length > 0) {
        const groupHtml = renderAgentRoundsGroup(messageId, collectedRounds.map(r => ({ attrs: r.attrs, inner: r.inner })));
        if (groupHtml) {
            const firstStart = collectedRounds[0].start;
            const lastEnd = collectedRounds.reduce((m, r) => Math.max(m, r.end), collectedRounds[0].end);
            // One group segment spans from the first to the last round, so all interior
            // round text is swallowed by the single rendered block (no gaps needed).
            segments.push({ type: 'plugin', content: groupHtml, start: firstStart, end: lastEnd });
        }
    }

    // 3. EXTRACT FENCED CODE BLOCKS OUTSIDE OF PLUGINS
    const codeBlocks = extractFilePaths(mainProcessedContent);
    codeBlocks.forEach((block, idx) => {
        // Skip if this code block overlaps with an already segmented XML plugin (Bidirectional check)
        const isOverlapping = segments.some(s => block.start < s.end && block.end > s.start);
        if (isOverlapping) return;

        const blockText = mainProcessedContent.substring(block.start, block.end);
        const lines = blockText.split(/\r?\n/);
        if (lines.length === 0) return;

        if (lines.length > 1 && lines[lines.length - 1] === '') {
            lines.pop();
        }

        const firstLine = lines[0].trim();
        const match = firstLine.match(/^`{3,}(\S*)/);
        const language = match ? match[1] : '';

        // For naked Aider blocks (fenceLength === 0), do NOT slice off lines 0 and length-1!
        const rawCode = (block.fenceLength === 0)
            ? lines.join('\n')
            : (block.isClosed ? lines.slice(1, lines.length - 1).join('\n') : lines.slice(1).join('\n'));

        const escapedCode = rawCode
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;");

        const placeholderHtml = `<pre class="lollms-placeholder" data-block-index="${idx}" data-lang="${language.replace(/"/g, '&quot;')}"><code>${escapedCode}</code></pre>`;

        segments.push({
            type: 'plugin',
            content: placeholderHtml,
            start: block.start,
            end: block.end
        });
    });

    const allSegments: MessageSegment[] = [...segments];
    allSegments.sort((a, b) => a.start - b.start);

    const finalSegments: MessageSegment[] = [];
    let cursor = 0;

    allSegments.forEach(seg => {
        if (seg.start > cursor) {
            finalSegments.push({
                type: 'markdown',
                content: mainProcessedContent.substring(cursor, seg.start),
                start: cursor,
                end: seg.start
            });
        }
        finalSegments.push(seg);
        cursor = seg.end;
    });

    if (cursor < mainProcessedContent.length) {
        finalSegments.push({
            type: 'markdown',
            content: mainProcessedContent.substring(cursor),
            start: cursor,
            end: mainProcessedContent.length
        });
    }

    // 4. CLEAN AND ESCAPE REMAINING INLINE CONVERSATIONAL TAGS
    // Since active line-start widgets have been extracted and replaced with segments,
    // any remaining occurrences in the markdown segments are *by definition* inline references.
    finalSegments.forEach(seg => {
        if (seg.type === 'markdown') {
            seg.content = seg.content
                .replace(/<\/(?:think|thinking|thought|analysis|reasoning)\s*>/gi, '')
                .replace(/&lt;\/(?:think|thinking|thought|analysis|reasoning)\s*&gt;/gi, '');
            const forbiddenRanges: { start: number, end: number }[] = [];
            const inlineFenceRegex = /```[\s\S]*?(?:```|$)|`[^`\n\r]+`/g;
            let m;
            while ((m = inlineFenceRegex.exec(seg.content)) !== null) {
                forbiddenRanges.push({ start: m.index, end: m.index + m[0].length });
            }

            const isIndexInsideFence = (index: number) => {
                return forbiddenRanges.some(r => index >= r.start && index < r.end);
            };

            const inlineTagRegex = /<(add_files_to_context|query_architecture|project_memory|lollms_tool|move_files|copy_files|delete_files|remove_files_from_context|mute_files|unmute_files)\b([^>]*?)>([\s\S]*?)<\/\1>/gi;
            seg.content = seg.content.replace(inlineTagRegex, (match, tag, attrs, body, offset) => {
                if (isIndexInsideFence(offset)) return match;
                return `\`<${tag}${attrs}>${body}</${tag}>\``;
            });

            const inlineSelfClosingRegex = /<(lollms_tool|generate_image|edit_image_asset|milestone|plan_status)\s+([^>]*?)\s*\/>/gi;
            seg.content = seg.content.replace(inlineSelfClosingRegex, (match, tag, attrs, offset) => {
                if (isIndexInsideFence(offset)) return match;
                return `\`<${tag} ${attrs} />\``;
            });
        }
    });

    // 5. UNIFIED TOOL DISPATCHER (AGENT MODE SUPPORT)
    finalSegments.forEach(seg => {
        if (seg.type === 'markdown') {
            const jsonRegex = /```json[\r\n]+([\s\S]+?)[\r\n]+```/g;
            let jMatch;
            while ((jMatch = jsonRegex.exec(seg.content)) !== null) {
                try {
                    const toolObj = JSON.parse(jMatch[1]);
                    if (toolObj && toolObj.tool) {
                        const plugin = pluginRegistry.find(p => p && p.toolName === toolObj.tool);
                        if (plugin) {
                            const pluginHtml = plugin.render(toolObj, ctx);
                            if (pluginHtml) {
                                seg.content = seg.content.replace(jMatch[0], pluginHtml);
                            }
                        }
                    }
                } catch (e) {}
            }
        }
    });

    // 6. BUILD FINAL HTML STREAM
    let finalHtml = "";
    finalSegments.forEach(seg => {
        if (seg.type === 'plugin') {
            finalHtml += seg.content;
        } else {
            // Check if marked can be parsed safely
            try {
                finalHtml += `<div class="markdown-body">${marked.parse(seg.content)}</div>`;
            } catch (err) {
                finalHtml += `<div class="markdown-body"><pre>${seg.content}</pre></div>`;
            }
        }
    });

    // --- ACTIONS & MUTATIONS AGGREGATOR (EXECUTE ALL & APPLY ALL) ---
    const xmlFileBlocks = extractFileBlocks(sourceText);
    const xmlActionableCount = xmlFileBlocks.filter((b: any) => {
        const attrs = parseFileTagAttributes(b.attrStr, b.rawContent);
        return !!(attrs && attrs.path && !/^block\s+\d+$/i.test(attrs.path.trim()));
    }).length;

    const globalBlockInfos = extractFilePaths(sourceText).filter(info => {
        return info.path && !/^block\s+\d+$/i.test(info.path.trim());
    });
    const legacyActionableCount = globalBlockInfos.filter(info => {
        return info.path && ['file', 'diff', 'insert', 'replace', 'delete'].includes(info.type || '');
    }).length;

    const totalActionableCount = xmlActionableCount + legacyActionableCount;

    // Detect Multi-Step updates structure in the current response
    const detectedMultiSteps = detectMultiStepsInContent(sourceText);

    // Reserve compact discrete action-bar slot at the end of the message bubble
    if (isFinal) {
        finalHtml += `<div class="message-action-pills-slot" id="msg-action-pills-${messageId}"></div>`;
    }

    // Update images and main body zones separately to keep the thoughts zone stable
    if (imagesZone) {
        imagesZone.innerHTML = DOMPurify.sanitize(imagesHtml, SANITIZE_CONFIG);
    }

    if (bodyZone) {
        const sanitized = DOMPurify.sanitize(finalHtml, SANITIZE_CONFIG);

        // Skip DOM work entirely if rendered content is unchanged
        if (bodyZone.getAttribute('data-last-rendered-html') === sanitized) {
            return;
        }

        // Preserve toggle open/closed states of any active details elements across re-renders
        const preservedOpenStates = new Map<string, boolean>();
        bodyZone.querySelectorAll('details[id], .think-block[id] details, .plan-scratchpad[id] details, .librarian-compressed-directive').forEach((d: any) => {
            const id = d.id || d.closest('[id]')?.id;
            if (id) preservedOpenStates.set(id, d.open);
        });

        if (!isFinal && bodyZone.children.length > 0) {
            // High-Performance Flicker-Free Reconciler
            const temp = document.createElement('div');
            temp.innerHTML = sanitized;

            // Map existing enhanced code blocks and interactive cards so they are NEVER destroyed during streaming
            const existingEnhanced = new Map<string, HTMLElement>();
            bodyZone.querySelectorAll('.code-collapsible[id], .file-mutation-card[id], .plan-scratchpad[id], .librarian-compressed-directive').forEach((el: any) => {
                const key = el.id || el.getAttribute('data-block-id');
                if (key) existingEnhanced.set(key, el);
            });

            // Substitute placeholders in temp with existing enhanced blocks to prevent flash-to-pre
            temp.querySelectorAll('.lollms-placeholder').forEach((pre: any) => {
                const bIdx = pre.getAttribute('data-block-index');
                const targetId = `block-${messageId}-${bIdx}`;
                const existing = existingEnhanced.get(targetId);
                if (existing) {
                    const existingCode = existing.getAttribute('data-raw-code') || existing.dataset.rawCode || '';
                    const newCode = pre.querySelector('code')?.textContent || '';
                    if (existingCode === newCode) {
                        pre.replaceWith(existing);
                    }
                }
            });

            // Reconcile child nodes in-place
            const newNodes = Array.from(temp.childNodes);
            const oldNodes = Array.from(bodyZone.childNodes);

            let idx = 0;
            while (idx < newNodes.length && idx < oldNodes.length) {
                const nNode = newNodes[idx];
                const oNode = oldNodes[idx];

                if (nNode === oNode) {
                    idx++;
                    continue;
                }

                if (nNode.nodeType === Node.ELEMENT_NODE && oNode.nodeType === Node.ELEMENT_NODE) {
                    const nEl = nNode as HTMLElement;
                    const oEl = oNode as HTMLElement;

                    if (nEl.id && oEl.id && nEl.id === oEl.id) {
                        // Keep <details>/<summary> intact during streaming so think blocks can be toggled smoothly
                        if (oEl.classList.contains('think-block') && nEl.classList.contains('think-block')) {
                            oEl.setAttribute('data-closed', nEl.getAttribute('data-closed') || 'false');
                            const oTitle = oEl.querySelector('.thought-title-label');
                            const nTitle = nEl.querySelector('.thought-title-label');
                            if (oTitle && nTitle && oTitle.textContent !== nTitle.textContent) {
                                oTitle.textContent = nTitle.textContent;
                            }
                            const oIconSlot = oEl.querySelector('.think-icon-slot');
                            const nIconSlot = nEl.querySelector('.think-icon-slot');
                            if (oIconSlot && nIconSlot && oIconSlot.innerHTML !== nIconSlot.innerHTML) {
                                oIconSlot.innerHTML = nIconSlot.innerHTML;
                            }
                            const oRight = oEl.querySelector('.think-summary-right') as HTMLElement | null;
                            const nRight = nEl.querySelector('.think-summary-right') as HTMLElement | null;
                            if (oRight && nRight) {
                                const oIsLive = !!oRight.querySelector('.think-duration.is-live');
                                const nIsLive = !!nRight.querySelector('.think-duration.is-live');
                                if (oIsLive !== nIsLive || (!nIsLive && oRight.innerHTML !== nRight.innerHTML)) {
                                    oRight.innerHTML = nRight.innerHTML;
                                }
                            }
                            const oBody = oEl.querySelector('.think-body') as HTMLElement | null;
                            const nBody = nEl.querySelector('.think-body') as HTMLElement | null;
                            if (oBody && nBody && oBody.innerHTML !== nBody.innerHTML) {
                                const wasAtBottom = oBody.scrollHeight - oBody.scrollTop - oBody.clientHeight < 24;
                                const prevScrollTop = oBody.scrollTop;
                                oBody.innerHTML = nBody.innerHTML;
                                oBody.scrollTop = wasAtBottom ? oBody.scrollHeight : prevScrollTop;
                            }
                            idx++;
                            continue;
                        }
                        // Prevent flickering: If code card is already enhanced and code has not changed, do not wipe innerHTML
                        if (oEl.classList.contains('code-collapsible') || oEl.classList.contains('file-mutation-card')) {
                            const nCode = nEl.getAttribute('data-raw-code') || nEl.dataset.rawCode || '';
                            const oCode = oEl.getAttribute('data-raw-code') || oEl.dataset.rawCode || '';
                            if (nCode && oCode && nCode === oCode) {
                                idx++;
                                continue;
                            }
                        }
                        if (nEl.innerHTML !== oEl.innerHTML) {
                            oEl.innerHTML = nEl.innerHTML;
                        }
                        idx++;
                        continue;
                    }

                    if (nEl.classList.contains('markdown-body') && oEl.classList.contains('markdown-body')) {
                        if (nEl.innerHTML !== oEl.innerHTML) {
                            oEl.innerHTML = nEl.innerHTML;
                        }
                        idx++;
                        continue;
                    }
                }

                bodyZone.replaceChild(nNode, oNode);
                idx++;
            }

            while (idx < newNodes.length) {
                bodyZone.appendChild(newNodes[idx]);
                idx++;
            }

            while (bodyZone.childNodes.length > newNodes.length) {
                bodyZone.removeChild(bodyZone.lastChild!);
            }
        } else {
            bodyZone.innerHTML = sanitized;
        }

        // Defense-in-depth: strip orphaned closing-tag runs that leaked into text
        // nodes (e.g. a closing code fence fused into `\`\`\`</div></details>`).
        // DOMPurify keeps such escaped text verbatim, so we scrub it post-insert.
        scrubLeakedClosers(bodyZone);

        // Secure Auto-render invocation for Math expressions (only when final and math delimiters exist)

        bodyZone.setAttribute('data-last-rendered-html', sanitized);
        bodyZone.setAttribute('data-last-source-text', sourceText);
        bodyZone.setAttribute('data-last-is-final', String(isFinal));

        // Restore preserved open states for user-toggled details
        preservedOpenStates.forEach((isOpen, id) => {
            const safeId = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(id) : id;
            const target = bodyZone.querySelector(`details#${safeId}, #${safeId} details`) as HTMLDetailsElement;
            if (target) target.open = isOpen;
        });
    }

    // Secure Auto-render invocation for Math expressions (only when final and math delimiters exist)
    if (isFinal &&
        typeof (window as any).renderMathInElement === 'function' &&
        (sourceText.includes('$') || sourceText.includes('\\(') || sourceText.includes('\\['))) {
        try {
            (window as any).renderMathInElement(contentDiv, {
                delimiters: [
                    {left: '$$', right: '$$', display: true},
                    {left: '$', right: '$', display: false},
                    {left: '\\\\(', right: '\\\\)', display: false},
                    {left: '\\\\[', right: '\\\\]', display: true}
                ],
                throwOnError: false
            });
        } catch (mathErr) {
            console.warn("KaTeX renderMathInElement failed", mathErr);
        }
    }

    // Highlight only code blocks that have NOT yet been highlighted by Prism
    contentDiv.querySelectorAll('.think-block pre code:not([data-prism-highlighted]), .plan-scratchpad pre code:not([data-prism-highlighted]), .file-mutation-card pre code:not([data-prism-highlighted]), .code-collapsible pre code:not([data-prism-highlighted]), .processing-block pre code:not([data-prism-highlighted]), .user-instruction-card pre code:not([data-prism-highlighted]), .execute-code-card pre code:not([data-prism-highlighted])').forEach(block => {
        Prism.highlightElement(block);
        block.setAttribute('data-prism-highlighted', 'true');
    });

    enhanceCodeBlocks(bodyZone, messageId, rawContent, isFinal);

    // Synchronize master batch button and code changes list
    if (isFinal) {
        syncResultsListRows(messageId);
        checkAndSyncMessageAppliedState(messageId);
    }

    // Render collapsed-by-default Harness Performance Stats & Execution Summary if present
    // Bulletproof extraction (index-based; robust to huge escaped payloads & regex edge cases)
    let statsRawAttr = '';
    {
        const hsIdx = sourceText.indexOf('<harness_stats');
        if (hsIdx !== -1) {
            const afterTag = sourceText.slice(hsIdx);
            const dq1 = afterTag.indexOf("data='");
            const dq2 = afterTag.indexOf('data="');
            let qStart = -1; let qChar = "'";
            if (dq1 !== -1 && (dq2 === -1 || dq1 < dq2)) { qStart = dq1 + 6; qChar = "'"; }
            else if (dq2 !== -1) { qStart = dq2 + 6; qChar = '"'; }
            if (qStart !== -1) {
                const qEnd = afterTag.indexOf(qChar, qStart);
                if (qEnd !== -1) statsRawAttr = afterTag.slice(qStart, qEnd);
            }
        }
    }
    const statsMatch = statsRawAttr ? true : null;
    if (statsMatch) {
        try {
            if (bodyZone) bodyZone.querySelectorAll('.harness-stats-slot').forEach((n: any) => n.remove());
            const rawAttr = statsRawAttr;
            const rawJson = rawAttr
                .replace(/&lt;/g, '<')
                .replace(/&gt;/g, '>')
                .replace(/&quot;/g, '"')
                .replace(/&#39;/g, "'")
                .replace(/&amp;/g, '&');
            const stats = JSON.parse(rawJson);
            const statsSlot = document.createElement('div');
            statsSlot.className = 'harness-stats-slot';
            const totalSec = ((stats.totalDurationMs || 0) / 1000).toFixed(1);
            const perRound: any[] = Array.isArray(stats.perRound) ? stats.perRound : [];
            const maxTok = Math.max(1, ...perRound.map(r => (r.inputTokens || 0) + (r.outputTokens || 0)));

            const execSummary = stats.executionSummary || null;
            const summaryRounds: any[] = Array.isArray(execSummary?.rounds) ? execSummary.rounds : [];
            const discComp = stats.discussionComparison || null;
            const objectiveText = typeof stats.objective === 'string' ? stats.objective.trim() : '';

            // Definitive stop reason for this turn (set by the extension host in chatPanel.ts).
            // Prefer the flat field, then the nested executionSummary copy for older payloads.
            const rawStopReason = String(stats.stopReason || execSummary?.stopReason || 'unknown');
            const STOP_REASON_LABELS: Record<string, { label: string; icon: string; color: string }> = {
                explicit_end_tag: { label: 'Explicit End Tag', icon: 'codicon-pass-filled', color: 'var(--vscode-charts-green)' },
                clean_stop: { label: 'Natural Completion', icon: 'codicon-check', color: 'var(--vscode-charts-green)' },
                single_turn: { label: 'Single Turn (Auto-Apply Off)', icon: 'codicon-circle-large-outline', color: 'var(--vscode-charts-blue)' },
                max_rounds: { label: 'Max Rounds Reached', icon: 'codicon-warning', color: 'var(--vscode-charts-orange)' },
                form_presented: { label: 'Waiting for Form Answer', icon: 'codicon-comment-discussion', color: 'var(--vscode-charts-blue)' },
                delete_files_confirmation: { label: 'Waiting for Delete Confirmation', icon: 'codicon-trash', color: 'var(--vscode-charts-orange)' },
                user_interaction: { label: 'Waiting for User Response', icon: 'codicon-person', color: 'var(--vscode-charts-blue)' },
                loop_protection: { label: 'Stopped (Loop Protection)', icon: 'codicon-shield', color: 'var(--vscode-charts-purple)' },
                empty_response: { label: 'Stopped (Empty Responses)', icon: 'codicon-debug-disconnect', color: 'var(--vscode-charts-red)' },
                multi_phase_plan: { label: 'Multi-Phase Plan', icon: 'codicon-list-ordered', color: 'var(--vscode-charts-purple)' },
                unknown: { label: 'Unknown', icon: 'codicon-question', color: 'var(--vscode-descriptionForeground)' }
            };
            const stopMeta = STOP_REASON_LABELS[rawStopReason] || { label: rawStopReason, icon: 'codicon-circle-outline', color: 'var(--vscode-descriptionForeground)' };
            const stopReasonChip = `<span style="display:inline-flex; align-items:center; gap:4px; font-size:10.5px;"><i class="codicon ${stopMeta.icon}" style="color:${stopMeta.color};"></i> <span style="opacity:0.85;">Stop Reason:</span> <strong style="color:${stopMeta.color};">${escapeHtml(stopMeta.label)}</strong></span>`;

            // --- Turn Statistics: Activity Repartition (Scouting / Coding / Explaining) ---
            let scoutR = 0, codeR = 0, explainR = 0, scoutTok = 0, codeTok = 0, explainTok = 0;
            perRound.forEach((r: any) => {
                const tok = (r.inputTokens || 0) + (r.outputTokens || 0);
                if ((r.patchesCount || 0) > 0) { codeR++; codeTok += tok; }
                else if ((r.scoutingCount || 0) > 0) { scoutR++; scoutTok += tok; }
                else { explainR++; explainTok += tok; }
            });
            const actTotalTok = scoutTok + codeTok + explainTok;
            const actUseTokens = actTotalTok > 0;
            const segValue = (tok: number, rounds: number) => actUseTokens ? tok : rounds;
            const segTotal = actUseTokens ? actTotalTok : (scoutR + codeR + explainR || 1);
            const segPct = (v: number) => segTotal > 0 ? Math.round((v / segTotal) * 100) : 0;

            const buildDonut = (segs: Array<{ label: string; value: number; color: string }>) => {
                const total = segs.reduce((s, x) => s + x.value, 0) || 1;
                const rr = 42; const circ = 2 * Math.PI * rr; let off = 0;
                const arcs = segs.map(s => {
                    const len = (s.value / total) * circ;
                    const arc = `<circle cx="60" cy="60" r="${rr}" fill="none" stroke="${s.color}" stroke-width="16" stroke-dasharray="${len.toFixed(2)} ${(circ - len).toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}" transform="rotate(-90 60 60)"><title>${s.label}: ${s.value.toLocaleString()} (${segPct(s.value)}%)</title></circle>`;
                    off += len; return arc;
                }).join('');
                return `<svg width="120" height="120" style="display:block;">${arcs}<text x="60" y="58" text-anchor="middle" font-size="15" font-weight="700" fill="currentColor">${segTotal.toLocaleString()}</text><text x="60" y="73" text-anchor="middle" font-size="8" fill="currentColor" opacity="0.7">${actUseTokens ? 'tokens' : 'rounds'}</text></svg>`;
            };
            const activityDonutSvg = buildDonut([
                { label: 'Scouting', value: segValue(scoutTok, scoutR), color: '#3498db' },
                { label: 'Coding', value: segValue(codeTok, codeR), color: '#2ecc71' },
                { label: 'Explaining', value: segValue(explainTok, explainR), color: '#f39c12' }
            ]);
            const activityLegend = [
                { label: 'Scouting', color: '#3498db', tok: scoutTok, r: scoutR },
                { label: 'Coding', color: '#2ecc71', tok: codeTok, r: codeR },
                { label: 'Explaining', color: '#f39c12', tok: explainTok, r: explainR }
            ].map(x => `<div style="display:flex; align-items:center; gap:6px; font-size:10.5px;">
                <span style="display:inline-block; width:9px; height:9px; border-radius:2px; background:${x.color};"></span>
                <span style="flex:1;">${x.label}</span>
                <span style="opacity:0.85;">${x.tok.toLocaleString()} tok | ${x.r} round(s) | ${segPct(segValue(x.tok, x.r))}%</span>
            </div>`).join('');
            const activityRepartitionHtml = `
                <div style="padding:10px 12px; border:1px solid var(--vscode-widget-border); border-radius:6px; background:var(--vscode-sideBar-background); display:flex; flex-direction:column; gap:8px;">
                    <div style="font-size:11px; font-weight:700;"><i class="codicon codicon-pie-chart" style="color:var(--vscode-charts-orange);"></i> Activity Repartition (Scouting / Coding / Explaining)</div>
                    <div style="display:flex; gap:14px; align-items:center; flex-wrap:wrap;">
                        ${activityDonutSvg}
                        <div style="flex:1; min-width:180px; display:flex; flex-direction:column; gap:5px;">${activityLegend}</div>
                    </div>
                </div>`;

            // --- Turn Statistics: Generation vs Execution time split ---
            let genMsTotal = 0, execMsTotal = 0;
            perRound.forEach((r: any) => { genMsTotal += (r.generationMs || 0); execMsTotal += (r.executionMs || 0); });
            const timeTotalMs = genMsTotal + execMsTotal;
            const timeHasReal = timeTotalMs > 0;
            const timeSegs = [
                { label: 'Generation', ms: genMsTotal, color: '#9b59b6' },
                { label: 'Execution', ms: execMsTotal, color: '#e67e22' }
            ];
            const buildTimeDonut = (segs: Array<{ label: string; ms: number; color: string }>, totalMs: number) => {
                const total = totalMs || 1; const rr = 42; const circ = 2 * Math.PI * rr; let off = 0;
                const arcs = segs.map(sg => { const len = (sg.ms / total) * circ; const a = `<circle cx="60" cy="60" r="${rr}" fill="none" stroke="${sg.color}" stroke-width="16" stroke-dasharray="${len.toFixed(2)} ${(circ - len).toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}" transform="rotate(-90 60 60)"><title>${sg.label}: ${(sg.ms / 1000).toFixed(1)}s</title></circle>`; off += len; return a; }).join('');
                return `<svg width="120" height="120" style="display:block;">${arcs}<text x="60" y="58" text-anchor="middle" font-size="14" font-weight="700" fill="currentColor">${(total / 1000).toFixed(1)}s</text><text x="60" y="73" text-anchor="middle" font-size="8" fill="currentColor" opacity="0.7">total</text></svg>`;
            };
            const timeDonutSvg = buildTimeDonut(timeSegs, timeTotalMs);
            const timeLegend = timeSegs.map(sg => `<div style="display:flex; align-items:center; gap:6px; font-size:10.5px;"><span style="display:inline-block; width:9px; height:9px; border-radius:2px; background:${sg.color};"></span><span style="flex:1;">${sg.label}</span><span style="opacity:0.85;">${(sg.ms / 1000).toFixed(1)}s | ${timeTotalMs > 0 ? Math.round((sg.ms / timeTotalMs) * 100) : 0}%</span></div>`).join('');
            const timeRepartitionHtml = `
                <div style="padding:10px 12px; border:1px solid var(--vscode-widget-border); border-radius:6px; background:var(--vscode-sideBar-background); display:flex; flex-direction:column; gap:8px;">
                    <div style="font-size:11px; font-weight:700;"><i class="codicon codicon-clock" style="color:var(--vscode-charts-purple);"></i> Generation vs Execution Time</div>
                    <div style="display:flex; gap:14px; align-items:center; flex-wrap:wrap;">
                        ${timeHasReal ? timeDonutSvg : '<div style="opacity:0.6; font-size:11px;">No timing data.</div>'}
                        <div style="flex:1; min-width:180px; display:flex; flex-direction:column; gap:5px;">${timeLegend}</div>
                    </div>
                </div>`;

            // --- Turn Statistics: Tool Reliability (Success vs Failure) ---
            let okActions = 0, failActions = 0;
            let okPatchCount = 0, failPatchCount = 0;
            const failureItems: Array<{ round: number; kind: 'tool' | 'patch'; label: string; detail: string }> = [];
            summaryRounds.forEach((r: any) => {
                if (Array.isArray(r.scoutingActions)) {
                    r.scoutingActions.forEach((act: any) => {
                        if (act.success) { okActions++; return; }
                        failActions++;
                        failureItems.push({
                            round: r.round,
                            kind: 'tool',
                            label: act.tag || act.name || 'action',
                            detail: act.detail || ''
                        });
                    });
                }
                if (Array.isArray(r.patchesApplied)) okPatchCount += r.patchesApplied.length;
                if (Array.isArray(r.patchesFailed)) {
                    failPatchCount += r.patchesFailed.length;
                    r.patchesFailed.forEach((fp: any) => failureItems.push({
                        round: r.round,
                        kind: 'patch',
                        label: fp.filePath || 'patch',
                        detail: fp.error || ''
                    }));
                }
            });
            const okTotal = okActions + okPatchCount;
            const failTotal = failActions + failPatchCount;
            const relTotal = okTotal + failTotal;
            const failRatePct = relTotal > 0 ? Math.round((failTotal / relTotal) * 100) : 0;
            const buildReliabilityPie = (ok: number, fail: number) => {
                const total = ok + fail || 1;
                const rr = 42; const circ = 2 * Math.PI * rr;
                const okLen = (ok / total) * circ;
                const failLen = (fail / total) * circ;
                const okPct = Math.round((ok / total) * 100);
                const failPct = 100 - okPct;
                const okArc = `<circle cx="60" cy="60" r="${rr}" fill="none" stroke="#2ecc71" stroke-width="16" stroke-dasharray="${okLen.toFixed(2)} ${(circ - okLen).toFixed(2)}" stroke-dashoffset="0" transform="rotate(-90 60 60)"><title>Success: ${ok} (${okPct}%)</title></circle>`;
                const failArc = fail > 0 ? `<circle cx="60" cy="60" r="${rr}" fill="none" stroke="#e74c3c" stroke-width="16" stroke-dasharray="${failLen.toFixed(2)} ${(circ - failLen).toFixed(2)}" stroke-dashoffset="${(-okLen).toFixed(2)}" transform="rotate(-90 60 60)"><title>Failure: ${fail} (${failPct}%)</title></circle>` : '';
                return `<svg width="120" height="120" style="display:block;">${okArc}${failArc}<text x="60" y="58" text-anchor="middle" font-size="15" font-weight="700" fill="currentColor">${relTotal}</text><text x="60" y="73" text-anchor="middle" font-size="8" fill="currentColor" opacity="0.7">calls</text></svg>`;
            };
            const failColor = failRatePct >= 30 ? 'var(--vscode-charts-red)' : (failRatePct >= 10 ? 'var(--vscode-charts-orange)' : 'var(--vscode-charts-green)');
            const reliabilityHtml = `
                <div style="padding:10px 12px; border:1px solid var(--vscode-widget-border); border-radius:6px; background:var(--vscode-sideBar-background); display:flex; flex-direction:column; gap:8px;">
                    <div style="font-size:11px; font-weight:700; display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;">
                        <span><i class="codicon codicon-shield" style="color:${failColor};"></i> Tool Reliability (Success vs Failure)</span>
                        ${failTotal > 0 ? `<button type="button" class="code-action-btn secondary-btn stats-list-failures-btn" style="height:20px; font-size:10px; padding:0 8px;"><i class="codicon codicon-list-unordered" style="color:var(--vscode-charts-red);"></i> List Failures (${failTotal})</button>` : ''}
                    </div>
                    <div style="display:flex; gap:14px; align-items:center; flex-wrap:wrap;">
                        ${relTotal > 0 ? buildReliabilityPie(okTotal, failTotal) : '<div style="opacity:0.6; font-size:11px;">No tool calls recorded.</div>'}
                        <div style="flex:1; min-width:180px; display:flex; flex-direction:column; gap:5px;">
                            <div style="display:flex; align-items:center; gap:6px; font-size:10.5px;"><span style="display:inline-block; width:9px; height:9px; border-radius:2px; background:#2ecc71;"></span><span style="flex:1;">Succeeded</span><span style="opacity:0.85;">${okTotal} call(s) | ${relTotal > 0 ? Math.round((okTotal / relTotal) * 100) : 0}%</span></div>
                            <div style="display:flex; align-items:center; gap:6px; font-size:10.5px;"><span style="display:inline-block; width:9px; height:9px; border-radius:2px; background:#e74c3c;"></span><span style="flex:1;">Failed</span><span style="opacity:0.85;">${failTotal} call(s) | ${failRatePct}%</span></div>
                            <div style="font-size:9.5px; opacity:0.7; margin-top:2px;">Tool actions: ${okActions} ok / ${failActions} failed Patches: ${okPatchCount} ok / ${failPatchCount} failed</div>
                        </div>
                    </div>
                    ${failTotal > 0 ? `<div class="stats-failures-list" style="display:none; flex-direction:column; gap:4px; max-height:220px; overflow-y:auto; border-top:1px dashed var(--vscode-widget-border); padding-top:8px;">${failureItems.map((f, fi) => `
                        <div style="display:flex; align-items:flex-start; gap:6px; font-size:10.5px; padding:4px 6px; border-radius:4px; background:var(--vscode-editor-inactiveSelectionBackground);">
                            <i class="codicon ${f.kind === 'patch' ? 'codicon-diff-removed' : 'codicon-error'}" style="color:var(--vscode-charts-red); flex-shrink:0; margin-top:1px;"></i>
                            <div style="flex:1; min-width:0; display:flex; flex-direction:column; gap:1px;">
                                <div><span style="opacity:0.7;">R${f.round}</span> · <span style="font-weight:600; opacity:0.7;">${f.kind === 'patch' ? 'Patch' : 'Tool'}</span> · <code style="word-break:break-all;">${escapeHtml(f.label)}</code></div>
                                ${f.detail ? `<div style="opacity:0.75; font-size:9.5px; word-break:break-word;">${escapeHtml(f.detail)}</div>` : ''}
                            </div>
                            <button type="button" class="code-action-btn secondary-btn stats-jump-failure-btn" data-round="${f.round}" title="Jump to Round ${f.round} in Summary" style="height:18px; font-size:9px; padding:0 6px; flex-shrink:0;">R${f.round} →</button>
                        </div>`).join('')}</div>` : ''}
                </div>`;

            // --- Turn Statistics: Cumulative token usage over rounds ---
            const cumRounds: Array<{ round: number; cumIn: number; cumOut: number; cumTot: number }> = [];
            let cumIn = 0, cumOut = 0;
            perRound.forEach((r: any) => {
                cumIn += (r.inputTokens || 0);
                cumOut += (r.outputTokens || 0);
                cumRounds.push({ round: r.round, cumIn, cumOut, cumTot: cumIn + cumOut });
            });
            const maxCum = Math.max(1, ...cumRounds.map(p => p.cumTot));
            const lineW = Math.max(260, cumRounds.length * 40 + 30);
            const lineH = 130;
            const padL = 42, padR = 10, padT = 10, padB = 22;
            const plotW = lineW - padL - padR, plotH = lineH - padT - padB;
            const cx = (i: number) => padL + (cumRounds.length > 1 ? (i / (cumRounds.length - 1)) * plotW : plotW / 2);
            const cy = (v: number) => padT + plotH - (v / maxCum) * plotH;
            const polyOf = (key: 'cumIn' | 'cumOut' | 'cumTot') => cumRounds.map((p, i) => `${cx(i).toFixed(1)},${cy(p[key]).toFixed(1)}`).join(' ');
            const areaOf = cumRounds.length > 0
                ? `${padL},${(padT + plotH).toFixed(1)} ${polyOf('cumTot')} ${(cx(cumRounds.length - 1)).toFixed(1)},${(padT + plotH).toFixed(1)}`
                : '';
            const cumDots = cumRounds.map((p, i) => `<circle cx="${cx(i).toFixed(1)}" cy="${cy(p.cumTot).toFixed(1)}" r="2.5" fill="#9b59b6"><title>R${p.round}: ${p.cumTot.toLocaleString()} tok cumulative</title></circle><text x="${cx(i).toFixed(1)}" y="${lineH - 6}" font-size="8.5" text-anchor="middle" fill="currentColor" opacity="0.7">R${p.round}</text>`).join('');
            const cumGrid = [0, 0.25, 0.5, 0.75, 1].map(f => {
                const y = (padT + plotH - f * plotH).toFixed(1);
                return `<line x1="${padL}" y1="${y}" x2="${lineW - padR}" y2="${y}" stroke="currentColor" stroke-opacity="0.08" stroke-width="1"/><text x="${padL - 4}" y="${(+y + 3).toFixed(1)}" font-size="8" text-anchor="end" fill="currentColor" opacity="0.6">${Math.round(maxCum * f).toLocaleString()}</text>`;
            }).join('');
            const cumulativeSvg = cumRounds.length > 0 ? `
                <svg width="${lineW}" height="${lineH}" style="display:block;">
                    ${cumGrid}
                    <polygon points="${areaOf}" fill="#9b59b6" fill-opacity="0.12"/>
                    <polyline points="${polyOf('cumIn')}" fill="none" stroke="#3498db" stroke-width="1.5" stroke-dasharray="3 2"/>
                    <polyline points="${polyOf('cumOut')}" fill="none" stroke="#2ecc71" stroke-width="1.5" stroke-dasharray="3 2"/>
                    <polyline points="${polyOf('cumTot')}" fill="none" stroke="#9b59b6" stroke-width="2"/>
                    ${cumDots}
                </svg>` : '<div style="opacity:0.6; font-size:11px;">No per-round data.</div>';
            const cumulativeChartHtml = `
                <div style="padding:10px 12px; border:1px solid var(--vscode-widget-border); border-radius:6px; background:var(--vscode-sideBar-background); display:flex; flex-direction:column; gap:6px;">
                    <div style="font-size:11px; font-weight:700; display:flex; justify-content:space-between; flex-wrap:wrap; gap:6px;">
                        <span><i class="codicon codicon-graph" style="color:var(--vscode-charts-purple);"></i> Token Consumption Over Rounds (cumulative)</span>
                        <span style="font-size:9.5px; opacity:0.75;">solid purple = total | dashed blue = input | dashed green = output</span>
                    </div>
                    <div style="overflow-x:auto;">${cumulativeSvg}</div>
                </div>`;

            // --- Turn Statistics: Round budget + context occupancy gauges ---
            const roundsUsed = execSummary?.totalRounds || stats.rounds || perRound.length || 0;
            const roundLimit = execSummary?.maxRoundsLimit || roundsUsed || 1;
            const budgetPct = roundLimit > 0 ? Math.min(100, Math.round((roundsUsed / roundLimit) * 100)) : 100;
            const hitCap = execSummary?.stoppedByMaxRounds === true || roundsUsed >= roundLimit;
            const budgetColor = hitCap ? 'var(--vscode-charts-orange)' : 'var(--vscode-charts-green)';
            const ctxTok = Number(discComp?.activeContextTokens) || 0;
            const ctxWin = Number(discComp?.contextWindowSize) || 128000;
            const ctxPct = ctxWin > 0 ? Math.min(100, Math.round((ctxTok / ctxWin) * 100)) : 0;
            const ctxColor = ctxPct >= 85 ? 'var(--vscode-charts-red)' : (ctxPct >= 60 ? 'var(--vscode-charts-orange)' : 'var(--vscode-charts-blue)');
            const budgetGaugeHtml = `
                <div style="padding:10px 12px; border:1px solid var(--vscode-widget-border); border-radius:6px; background:var(--vscode-sideBar-background); display:flex; flex-direction:column; gap:10px;">
                    <div style="font-size:11px; font-weight:700;"><i class="codicon codicon-dashboard" style="color:${budgetColor};"></i> Budget &amp; Context Gauges</div>
                    <div style="display:flex; flex-direction:column; gap:3px;">
                        <div style="display:flex; justify-content:space-between; font-size:9.5px; opacity:0.8;"><span>Round Budget${hitCap ? ' - <strong style="color:var(--vscode-charts-orange);">LIMIT REACHED</strong>' : ''}</span><span>${roundsUsed} / ${roundLimit} rounds</span></div>
                        <div style="width:100%; height:8px; border-radius:4px; overflow:hidden; background:rgba(128,128,128,0.2);"><div style="width:${budgetPct}%; height:100%; background:${budgetColor};"></div></div>
                    </div>
                    <div style="display:flex; flex-direction:column; gap:3px;">
                        <div style="display:flex; justify-content:space-between; font-size:9.5px; opacity:0.8;"><span>Active Context Occupancy</span><span>${ctxTok.toLocaleString()} / ${ctxWin.toLocaleString()} tok (${ctxPct}%)</span></div>
                        <div style="width:100%; height:8px; border-radius:4px; overflow:hidden; background:rgba(128,128,128,0.2);"><div style="width:${ctxPct}%; height:100%; background:${ctxColor};"></div></div>
                    </div>
                </div>`;

            const barsSvg = perRound.map((r, i) => {
                const inPct = Math.round(((r.inputTokens || 0) / maxTok) * 100);
                const outPct = Math.round(((r.outputTokens || 0) / maxTok) * 100);
                const x = i * 42 + 10;
                return `<g transform="translate(${x},0)">
                    <rect x="0" y="${100 - inPct}" width="14" height="${inPct}" fill="#3498db" rx="2"><title>R${r.round} Input: ${r.inputTokens}</title></rect>
                    <rect x="16" y="${100 - outPct}" width="14" height="${outPct}" fill="#2ecc71" rx="2"><title>R${r.round} Output: ${r.outputTokens}</title></rect>
                    <text x="15" y="114" font-size="9" fill="currentColor" text-anchor="middle">R${r.round}</text>
                </g>`;
            }).join('');

            const svgWidth = Math.max(200, perRound.length * 42 + 20);
            const tableRows = perRound.map(r => `
                <tr>
                    <td style="padding:4px 8px; border-bottom:1px solid var(--vscode-widget-border);">R${r.round}</td>
                    <td style="padding:4px 8px; border-bottom:1px solid var(--vscode-widget-border);">${(r.inputTokens || 0).toLocaleString()}</td>
                    <td style="padding:4px 8px; border-bottom:1px solid var(--vscode-widget-border);">${(r.outputTokens || 0).toLocaleString()}</td>
                    <td style="padding:4px 8px; border-bottom:1px solid var(--vscode-widget-border);">${((r.durationMs || 0) / 1000).toFixed(1)}s</td>
                    <td style="padding:4px 8px; border-bottom:1px solid var(--vscode-widget-border);">${r.scoutingCount || 0} / ${r.patchesCount || 0}</td>
                </tr>`).join('');

            // Build Task vs Global Discussion Token Consumption Comparison Card
            let comparisonHtml = '';
            if (discComp) {
                const taskTotal = Number(stats.totalTokens) || ((Number(stats.totalInputTokens) || 0) + (Number(stats.totalOutputTokens) || 0));
                const globalTotal = Math.max(taskTotal, Number(discComp.globalTotalTokens) || taskTotal);
                const priorTotal = Math.max(0, globalTotal - taskTotal);
                const taskSharePct = globalTotal > 0 ? Math.min(100, Math.round((taskTotal / globalTotal) * 100)) : 100;
                const priorSharePct = 100 - taskSharePct;
                const activeCtxTok = Number(discComp.activeContextTokens) || 0;
                const ctxWinSize = Number(discComp.contextWindowSize) || 128000;
                const ctxOccPct = ctxWinSize > 0 ? Math.min(100, Math.round((activeCtxTok / ctxWinSize) * 100)) : 0;
                const globalSec = ((Number(discComp.globalDurationMs) || Number(stats.totalDurationMs) || 0) / 1000).toFixed(1);

                comparisonHtml = `
                <div class="stats-comparison-card" style="padding:10px 12px; border:1px solid var(--vscode-widget-border); border-radius:6px; background:var(--vscode-sideBar-background); display:flex; flex-direction:column; gap:8px;">
                    <div style="font-size:11px; font-weight:700; display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;">
                        <span><i class="codicon codicon-dashboard" style="color:var(--vscode-charts-purple);"></i> Token Consumption: Current Task vs. Global Discussion</span>
                        <span style="font-size:10px; opacity:0.75;">Task is ${taskSharePct}% of ${discComp.globalTasksCount || 1} task(s)</span>
                    </div>
                    <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(150px, 1fr)); gap:8px;">
                        <div style="padding:6px 8px; border-radius:4px; border:1px solid var(--vscode-widget-border); background:var(--vscode-editor-background);">
                            <div style="font-size:9.5px; opacity:0.7;">Current Task Total</div>
                            <div style="font-size:13px; font-weight:700; color:var(--vscode-charts-green);">${taskTotal.toLocaleString()} tok</div>
                            <div style="font-size:9.5px; opacity:0.75;">${(stats.totalInputTokens || 0).toLocaleString()} in / ${(stats.totalOutputTokens || 0).toLocaleString()} out · ${totalSec}s</div>
                        </div>
                        <div style="padding:6px 8px; border-radius:4px; border:1px solid var(--vscode-widget-border); background:var(--vscode-editor-background);">
                            <div style="font-size:9.5px; opacity:0.7;">Global Discussion Total</div>
                            <div style="font-size:13px; font-weight:700; color:var(--vscode-charts-blue);">${globalTotal.toLocaleString()} tok</div>
                            <div style="font-size:9.5px; opacity:0.75;">${(discComp.globalInputTokens || 0).toLocaleString()} in / ${(discComp.globalOutputTokens || 0).toLocaleString()} out · ${globalSec}s</div>
                        </div>
                        <div style="padding:6px 8px; border-radius:4px; border:1px solid var(--vscode-widget-border); background:var(--vscode-editor-background);">
                            <div style="font-size:9.5px; opacity:0.7;">Prior Tasks in Discussion</div>
                            <div style="font-size:13px; font-weight:700;">${priorTotal.toLocaleString()} tok</div>
                            <div style="font-size:9.5px; opacity:0.75;">${discComp.priorTasksCount || 0} earlier task(s) (${priorSharePct}%)</div>
                        </div>
                        <div style="padding:6px 8px; border-radius:4px; border:1px solid var(--vscode-widget-border); background:var(--vscode-editor-background);">
                            <div style="font-size:9.5px; opacity:0.7;">Active Context Window</div>
                            <div style="font-size:13px; font-weight:700;">${ctxOccPct}%</div>
                            <div style="font-size:9.5px; opacity:0.75;">${activeCtxTok.toLocaleString()} / ${ctxWinSize.toLocaleString()} tok</div>
                        </div>
                    </div>
                    <div style="display:flex; flex-direction:column; gap:3px;">
                        <div style="display:flex; justify-content:space-between; font-size:9.5px; opacity:0.75;">
                            <span>Cumulative Discussion Share (Blue = Prior ${priorSharePct}% · Green = Current Task ${taskSharePct}%)</span>
                            <span>${globalTotal.toLocaleString()} tok</span>
                        </div>
                        <div style="display:flex; width:100%; height:7px; border-radius:4px; overflow:hidden; background:rgba(255,255,255,0.08);">
                            ${priorSharePct > 0 ? `<div style="width:${priorSharePct}%; background:#3498db;" title="Prior tasks: ${priorTotal.toLocaleString()} tok"></div>` : ''}
                            <div style="width:${taskSharePct}%; background:#2ecc71;" title="Current task: ${taskTotal.toLocaleString()} tok"></div>
                        </div>
                    </div>
                </div>`;
            }

            // Build Execution Summary & Rounds Tab HTML
            let summaryPaneHtml = '';
            const hasSummaryTab = !!(execSummary || objectiveText);
            if (hasSummaryTab) {
                const roundCardsHtml = summaryRounds.map(r => {
                    const badges: string[] = [];
                    if (Array.isArray(r.patchesApplied) && r.patchesApplied.length > 0) { const uniq = new Set(r.patchesApplied); badges.push(`${uniq.size} file(s) touched`); }
                    if (Array.isArray(r.patchesFailed) && r.patchesFailed.length > 0) badges.push(`❌ ${r.patchesFailed.length} failed`);
                    if (Array.isArray(r.blockedFiles) && r.blockedFiles.length > 0) badges.push(`🛡️ ${r.blockedFiles.length} blocked`);
                    if (Array.isArray(r.scoutingActions) && r.scoutingActions.length > 0) badges.push(`🔍 ${r.scoutingActions.length} scouting/tool action(s)`);
                    if (badges.length === 0 && Array.isArray(r.notes) && r.notes.length > 0) badges.push(r.notes[0]);

                    const lines: string[] = [];
                    if (Array.isArray(r.patchesApplied) && r.patchesApplied.length > 0) {
                        lines.push(`<div><strong>Applied Patches (${r.appliedCount || r.patchesApplied.length} block(s)):</strong> ${r.patchesApplied.map((fp: string) => `✅ <code>${escapeHtml(fp)}</code>`).join(', ')}</div>`);
                    }
                    if (Array.isArray(r.patchesFailed) && r.patchesFailed.length > 0) {
                        r.patchesFailed.forEach((fp: any) => {
                            lines.push(`<div style="color:var(--vscode-charts-red);">❌ <strong>Patch Failed</strong> (<code>${escapeHtml(fp.filePath || '')}</code>): ${escapeHtml(fp.error || '')}</div>`);
                        });
                    }
                    if (Array.isArray(r.blockedFiles) && r.blockedFiles.length > 0) {
                        lines.push(`<div style="color:var(--vscode-charts-orange);">🛡️ <strong>Blocked Blind Patch:</strong> ${r.blockedFiles.map((bf: string) => `<code>${escapeHtml(bf)}</code>`).join(', ')}</div>`);
                    }
                    if (Array.isArray(r.scoutingActions) && r.scoutingActions.length > 0) {
                        r.scoutingActions.forEach((act: any) => {
                            const icon = act.success ? '✅' : '❌';
                            const detailText = act.detail ? `: <code>${escapeHtml(act.detail)}</code>` : '';
                            lines.push(`<div>${icon} <strong>${escapeHtml(act.tag || act.name || 'action')}</strong>${detailText}</div>`);
                        });
                    }
                    if (Array.isArray(r.notes) && r.notes.length > 0) {
                        lines.push(`<div style="opacity:0.85; font-style:italic;">Outcome: ${r.notes.map((n: string) => escapeHtml(n)).join('; ')}</div>`);
                    }

                    return `
                    <div class="harness-round-card" data-round="${r.round}" style="padding:8px 10px; border:1px solid var(--vscode-widget-border); border-radius:4px; background:var(--vscode-sideBar-background); display:flex; flex-direction:column; gap:4px; transition:outline 0.2s;">
                        <div style="font-size:11px; font-weight:700; display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;">
                            <span>Round ${r.round}</span>
                            ${badges.length > 0 ? `<span style="font-size:10px; font-weight:600; opacity:0.8;">${escapeHtml(badges.join(' · '))}</span>` : ''}
                        </div>
                        <div style="font-size:10.5px; display:flex; flex-direction:column; gap:2px; line-height:1.4;">
                            ${lines.join('') || '<span style="opacity:0.6;">Completed</span>'}
                        </div>
                    </div>`;
                }).join('');

                // Aggregate flat list of every unique file touched across all rounds this turn
                const touchedMap = new Map();
                summaryRounds.forEach((r: any) => {
                    (Array.isArray(r.patchesApplied) ? r.patchesApplied : []).forEach((fp: string) => {
                        if (!fp) return;
                        const arr = touchedMap.get(fp) || [];
                        if (!arr.includes(r.round)) arr.push(r.round);
                        touchedMap.set(fp, arr);
                    });
                });
                let touchedFilesHtml = '';
                if (touchedMap.size > 0) {
                    const rows = Array.from(touchedMap.entries()).map(([fp, rds]: any) =>
                        `<div><code>${escapeHtml(fp)}</code> <span style="opacity:0.65;">- round(s) ${rds.map((n: number) => 'R' + n).join(', ')}</span></div>`).join('');
                    touchedFilesHtml = `
                    <div style="padding:8px 10px; border:1px solid var(--vscode-widget-border); border-radius:4px; background:var(--vscode-sideBar-background); display:flex; flex-direction:column; gap:4px;">
                        <div style="font-size:11px; font-weight:700;"><i class="codicon codicon-files" style="color:var(--vscode-charts-green);"></i> Files Touched This Turn (${touchedMap.size})</div>
                        <div style="display:flex; flex-direction:column; gap:2px; font-size:10.5px; line-height:1.45;">${rows}</div>
                    </div>`;
                }

                const kpiLine = execSummary ? [
                    `<span><strong>${execSummary.totalRounds || stats.rounds}</strong> Round(s)</span>`,
                    `<span><strong>${execSummary.totalApplied || 0}</strong> Patch(es) Applied</span>`,
                    `<span><strong>${execSummary.totalScouting || 0}</strong> Scouting/Tool Action(s)</span>`,
                    execSummary.totalFailed > 0 ? `<span style="color:var(--vscode-charts-red);"><strong>${execSummary.totalFailed}</strong> Failed</span>` : '',
                    execSummary.stoppedByMaxRounds ? `<span style="color:var(--vscode-charts-orange);">⚠️ Max Rounds Reached (${execSummary.maxRoundsLimit})</span>` : '',
                    stopReasonChip
                ].filter(Boolean).join(' · ') : '';

                summaryPaneHtml = `
                <div class="stats-tab-pane stats-pane-summary" style="display:none; flex-direction:column; gap:8px;">
                    ${objectiveText ? `<div style="padding:8px 10px; border-left:3px solid var(--vscode-charts-blue); background:var(--vscode-sideBar-background); border-radius:4px; font-size:11px;"><strong>🎯 Task Objective:</strong> ${escapeHtml(objectiveText)}</div>` : ''}
                    ${kpiLine ? `<div style="font-size:11px; padding:4px 8px; border-radius:4px; background:var(--vscode-editor-inactiveSelectionBackground);">${kpiLine}</div>` : ''}
                    ${touchedFilesHtml}
                    <div style="display:flex; flex-direction:column; gap:6px; max-height:320px; overflow-y:auto;">
                        ${roundCardsHtml || '<div style="opacity:0.6; font-size:11px;">No round actions recorded.</div>'}
                    </div>
                </div>`;
            }

            // ── Dedicated Stop Reason Tab ──────────────────────────────────────
            // Human-friendly explanation per stop reason, so operators can diagnose turns without the raw enum.
            const STOP_REASON_DESCRIPTIONS: Record<string, string> = {
                explicit_end_tag: 'The model finished its work and emitted the explicit end tag (</end>), signaling the turn is complete.',
                clean_stop: 'The turn naturally concluded after all discovered actions were applied.',
                single_turn: 'Auto Mode / auto-apply is disabled; the turn only ran a single round.',
                max_rounds: 'The turn reached the maximum auto-mode rounds before completing. Increase the round limit or split the task into smaller phases.',
                form_presented: 'A form was rendered for the user; the turn is paused until the form is answered.',
                delete_files_confirmation: 'A delete-files confirmation was surfaced; the turn is paused pending user approval.',
                user_interaction: 'The turn is waiting for a user response before proceeding.',
                loop_protection: 'The turn was halted by loop protection to prevent an infinite cycle of repeated actions.',
                empty_response: 'The model returned consecutive empty responses; the turn was stopped to avoid an empty feedback loop.',
                multi_phase_plan: 'A multi-phase execution plan was produced and the turn yielded for phased execution.',
                unknown: 'No definitive stop reason was recorded for this turn.'
            };
            const stopDescription = STOP_REASON_DESCRIPTIONS[rawStopReason] || 'No description available for this stop reason.';
            const hitCapFlag = hitCap || rawStopReason === 'max_rounds' || execSummary?.stoppedByMaxRounds === true;
            const stopSuggestion = rawStopReason === 'max_rounds'
                ? 'Consider raising the auto-mode round limit in settings, or break the task into smaller sub-tasks.'
                : rawStopReason === 'empty_response'
                ? 'The model may have hit a provider issue. Check the model connection, retry, or reduce the context size.'
                : rawStopReason === 'loop_protection'
                ? 'Inspect the round log for repeated scouting actions that kept failing, and correct the root cause before re-running.'
                : (rawStopReason === 'form_presented' || rawStopReason === 'delete_files_confirmation' || rawStopReason === 'user_interaction')
                ? 'This is an expected pause — interact with the form/confirmation card that was surfaced above to continue.'
                : '';
            const stopRelRatioPct = relTotal > 0 ? Math.round((okTotal / relTotal) * 100) : 0;
            const stopPaneHtml = `
                    <div class="stats-tab-pane stats-pane-stop" style="display:none; flex-direction:column; gap:10px;">
                        <div style="padding:18px 20px; border-radius:10px; background:linear-gradient(135deg, rgba(0,0,0,0.18), rgba(0,0,0,0.06)); border:2px solid ${stopMeta.color}; display:flex; align-items:center; gap:18px; flex-wrap:wrap;">
                            <div style="width:56px; height:56px; border-radius:50%; background:${stopMeta.color}; display:flex; align-items:center; justify-content:center; flex-shrink:0;">
                                <i class="codicon ${stopMeta.icon}" style="font-size:28px; color:#ffffff;"></i>
                            </div>
                            <div style="flex:1; min-width:160px;">
                                <div style="font-size:10px; font-weight:800; letter-spacing:0.5px; text-transform:uppercase; opacity:0.72;">Turn End Reason</div>
                                <div style="font-size:22px; font-weight:800; color:${stopMeta.color}; line-height:1.2;">${escapeHtml(stopMeta.label)}</div>
                                <div style="font-size:11px; font-family:var(--vscode-editor-font-family, monospace); opacity:0.65; margin-top:2px;">${escapeHtml(rawStopReason)}</div>
                            </div>
                            <div style="display:flex; flex-direction:column; align-items:flex-end; gap:3px; flex-shrink:0;">
                                <span style="font-size:9px; opacity:0.6; text-transform:uppercase; font-weight:700;">Rounds</span>
                                <span style="font-size:16px; font-weight:700; font-family:var(--vscode-editor-font-family, monospace);">${roundsUsed} / ${roundLimit}</span>
                                ${hitCapFlag ? `<span style="font-size:9.5px; color:var(--vscode-charts-orange); font-weight:700;"><i class="codicon codicon-warning"></i> CAP HIT</span>` : ''}
                            </div>
                        </div>
                        <div style="padding:12px 14px; border:1px solid var(--vscode-widget-border); border-radius:6px; background:var(--vscode-sideBar-background);">
                            <div style="font-size:11px; font-weight:700; margin-bottom:6px;"><i class="codicon codicon-info" style="color:${stopMeta.color};"></i> What This Means</div>
                            <div style="font-size:12px; line-height:1.5; opacity:0.9;">${escapeHtml(stopDescription)}</div>
                        </div>
                        <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(140px, 1fr)); gap:8px;">
                            <div style="padding:10px 12px; border:1px solid var(--vscode-widget-border); border-radius:6px; background:var(--vscode-editor-background);">
                                <div style="font-size:9.5px; opacity:0.7; text-transform:uppercase; font-weight:700;">Rounds Consumed</div>
                                <div style="font-size:18px; font-weight:700; color:var(--vscode-charts-purple);">${roundsUsed}</div>
                                <div style="font-size:9.5px; opacity:0.65;">of ${roundLimit} allowed (${budgetPct}%)</div>
                            </div>
                            <div style="padding:10px 12px; border:1px solid var(--vscode-widget-border); border-radius:6px; background:var(--vscode-editor-background);">
                                <div style="font-size:9.5px; opacity:0.7; text-transform:uppercase; font-weight:700;">Patches Applied</div>
                                <div style="font-size:18px; font-weight:700; color:var(--vscode-charts-green);">${execSummary?.totalApplied || 0}</div>
                                <div style="font-size:9.5px; opacity:0.65;">${execSummary?.totalFailed || 0} failed</div>
                            </div>
                            <div style="padding:10px 12px; border:1px solid var(--vscode-widget-border); border-radius:6px; background:var(--vscode-editor-background);">
                                <div style="font-size:9.5px; opacity:0.7; text-transform:uppercase; font-weight:700;">Scouting Actions</div>
                                <div style="font-size:18px; font-weight:700; color:var(--vscode-charts-blue);">${execSummary?.totalScouting || 0}</div>
                                <div style="font-size:9.5px; opacity:0.65;">tool/action calls</div>
                            </div>
                            <div style="padding:10px 12px; border:1px solid var(--vscode-widget-border); border-radius:6px; background:var(--vscode-editor-background);">
                                <div style="font-size:9.5px; opacity:0.7; text-transform:uppercase; font-weight:700;">Tool Reliability</div>
                                <div style="font-size:18px; font-weight:700; color:${failColor};">${relTotal > 0 ? stopRelRatioPct + '%' : '—'}</div>
                                <div style="font-size:9.5px; opacity:0.65;">${relTotal > 0 ? okTotal + ' ok / ' + failTotal + ' failed' : 'no tool calls'}</div>
                            </div>
                        </div>
                        ${stopSuggestion ? `<div style="padding:12px 14px; border-left:4px solid var(--vscode-charts-blue); background:rgba(0,122,204,0.08); border-radius:6px; font-size:12px; line-height:1.5;"><strong><i class="codicon codicon-lightbulb"></i> Suggestion:</strong> ${escapeHtml(stopSuggestion)}</div>` : ''}
                    </div>`;

            const summaryPieces = [
                `${stats.rounds} Round(s)`,
                `${(stats.totalTokens || 0).toLocaleString()} tok (${(stats.totalInputTokens || 0).toLocaleString()} in / ${(stats.totalOutputTokens || 0).toLocaleString()} out)`,
                `${totalSec}s`
            ];
            if (execSummary) {
                summaryPieces.push(`${execSummary.totalApplied || 0} Patch(es)`);
                summaryPieces.push(`${execSummary.totalScouting || 0} Action(s)`);
            }
            if (discComp) {
                summaryPieces.push(`Discussion Total: ${(discComp.globalTotalTokens || 0).toLocaleString()} tok`);
            }
            summaryPieces.push(`Stop: ${stopMeta.label}`);

            const detailsId = `harness-stats-${messageId}`;
            let wasOpen = false;
            try {
                const existingStatsDetails = bodyZone.querySelector('details#' + (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(detailsId) : detailsId)) as HTMLDetailsElement | null;
                wasOpen = existingStatsDetails ? existingStatsDetails.open : false;
            } catch {}

            // ─── Patch Ledger: EVERY applied AND failed patch across all rounds, with repair tracking ───
            interface FlatPatchEntry { round: number; path: string; }
            interface PatchLedgerEntry { round: number; path: string; status: 'applied' | 'failed' | 'pending'; error?: string; repairedByRound?: number; blockId?: string; }
            const flatPatches: FlatPatchEntry[] = [];
            const patchLedger: PatchLedgerEntry[] = [];
            summaryRounds.forEach((r: any) => {
                (Array.isArray(r.patchesFailed) ? r.patchesFailed : []).forEach((fp: any) => {
                    const p = typeof fp === 'string' ? fp : (fp?.filePath || '');
                    if (!p) return;
                    patchLedger.push({ round: r.round, path: p, status: 'failed', error: typeof fp === 'object' ? (fp.error || '') : '' });
                });
                (Array.isArray(r.patchesApplied) ? r.patchesApplied : []).forEach((fp: any) => {
                    const p = typeof fp === 'string' ? fp : (fp?.filePath || '');
                    if (!p) return;
                    flatPatches.push({ round: r.round, path: p });
                    patchLedger.push({ round: r.round, path: p, status: 'applied' });
                });
            });
            // Fallback bridge: the host's per-round arrays can be empty even when patches were really
            // applied (manual Apply buttons / pipeline count-only reports). In that case, rebuild the
            // ledger from the ACTUAL rendered patch blocks so the tab is never silently missing.
            // This ALWAYS runs (not only when empty) so earlier rounds are merged in, not dropped.
            {
                // Auto-mode creates a NEW assistant message per round (chatPanel.ts), so patches
                // applied in earlier rounds live in OTHER message bubbles. Scan every message in
                // the active discussion (ending at this one) — not just the current messageId —
                // otherwise the ledger silently shows only the last round's patches.
                try {
                    const wrappers = Array.from(document.querySelectorAll('.message-wrapper[data-message-id]')) as HTMLElement[];
                    let stopIdx = wrappers.length - 1;
                    const selfIdx = wrappers.findIndex(w => w.dataset.messageId === messageId);
                    if (selfIdx >= 0) stopIdx = selfIdx;
                    const fallbackRound = Math.max(1, summaryRounds.length || 1);
                    const seenBlocks = new Set<string>();
                    // Bound the scan to THIS TURN only: walk back to the last user message so
                    // patches from earlier turns in the same discussion are never leaked in.
                    let turnStartIdx = 0;
                    for (let wi = stopIdx; wi >= 0; wi--) {
                        const w = wrappers[wi];
                        if (!w) continue;
                        if (w.classList.contains('user-message-wrapper') || w.querySelector('.user-message')) {
                            turnStartIdx = wi + 1;
                            break;
                        }
                    }
                    for (let wi = turnStartIdx; wi <= stopIdx; wi++) {
                        const wid = wrappers[wi]?.dataset.messageId || '';
                        if (!wid) continue;
                        let domPatches: any[] = [];
                        try { domPatches = getPatchesForMessage(wid) || []; } catch { continue; }
                        domPatches.forEach((p: any) => {
                            const pth = String(p?.path || '').trim();
                            if (!pth) return;
                            // Collapse multi-hunk entries of the same block file into a single ledger row.
                            const dedupeKey = `${p?.blockId || (wid + ':' + pth)}::${pth}`;
                            if (seenBlocks.has(dedupeKey)) return;
                            seenBlocks.add(dedupeKey);
                            const isApplied = !!p?.isApplied;
                            // Merge: if the host already recorded this file from a per-round array,
                            // keep that richer entry (real round number) and only add what is missing.
                            const hostHasPath = patchLedger.some(e => e.status === 'applied' && _pathMatches(e.path, pth));
                            if (isApplied && hostHasPath) return;
                            // Unapplied-but-valid blocks are PENDING, never "failed".
                            patchLedger.push({
                                round: fallbackRound,
                                path: pth,
                                status: isApplied ? 'applied' : 'pending',
                                blockId: p?.blockId || undefined
                            });
                            if (isApplied) flatPatches.push({ round: fallbackRound, path: pth });
                        });
                    }
                } catch { /* DOM bridge is best-effort; never break the stats panel */ }
            }

            // A failed patch counts as "repaired" when the SAME file applies successfully in a LATER round.
            patchLedger.filter(e => e.status === 'failed').forEach(entry => {
                const repaired = patchLedger.find(o => o.status === 'applied' && o.round > entry.round && _pathMatches(o.path, entry.path));
                if (repaired) entry.repairedByRound = repaired.round;
            });
            const _ledgerRank = (s: string) => s === 'failed' ? 0 : (s === 'pending' ? 1 : 2);
            patchLedger.sort((a, b) => (a.round - b.round) || (_ledgerRank(a.status) - _ledgerRank(b.status)));

            // Visibility guard: the host can report appliedCount > 0 while its per-round path
            // arrays are empty. Never hide the tab in that case — surface the reported count.
            const hostReportedApplied = Number(execSummary?.totalApplied) || 0;
            const hasPatchesTab = patchLedger.length > 0 || hostReportedApplied > 0;
            const appliedTotal = flatPatches.length || hostReportedApplied;
            const failedTotal = patchLedger.filter(e => e.status === 'failed').length;
            const pendingTotal = patchLedger.filter(e => e.status === 'pending').length;
            const repairedTotal = patchLedger.filter(e => e.status === 'failed' && e.repairedByRound !== undefined).length;
            let patchesPaneHtml = '';
            if (hasPatchesTab) {
                const ledgerRowsHtml = patchLedger.map((entry, idx) => {
                    const isApplied = entry.status === 'applied';
                    const isPending = entry.status === 'pending';
                    const repaired = !isApplied && entry.repairedByRound !== undefined;
                    const safePathAttr = escapeHtml(entry.path).replace(/"/g, '&quot;');
                    const displayPath = escapeHtml(entry.path);
                    const cleanPath = entry.path.includes(':') && !/^[a-zA-Z]:[\\/]/.test(entry.path) ? entry.path.split(':')[0] : entry.path;
                    const cleanPathAttr = escapeHtml(cleanPath).replace(/"/g, '&quot;');
                    const rowBorder = !isApplied && !repaired
                        ? (isPending ? 'var(--vscode-widget-border)' : 'var(--vscode-charts-red)')
                        : (!isApplied ? 'var(--vscode-charts-blue)' : 'var(--vscode-widget-border)');

                    const statusIcon = isApplied
                        ? '<i class="codicon codicon-pass-filled" style="color:var(--vscode-charts-green); font-size:13px;"></i>'
                        : (isPending
                            ? '<i class="codicon codicon-circle-large-outline" style="color:var(--vscode-descriptionForeground); font-size:13px;"></i>'
                            : (repaired
                                ? '<i class="codicon codicon-check" style="color:var(--vscode-charts-blue); font-size:13px;"></i>'
                                : '<i class="codicon codicon-error" style="color:var(--vscode-charts-red); font-size:13px;"></i>'));
                    const statusPill = isApplied
                        ? '<span style="font-size:9.5px; font-weight:700; color:var(--vscode-charts-green); background:rgba(46,204,113,0.12); border:1px solid rgba(46,204,113,0.35); border-radius:10px; padding:1px 7px; white-space:nowrap; flex-shrink:0;">✓ Applied</span>'
                        : (isPending
                            ? '<span style="font-size:9.5px; font-weight:700; color:var(--vscode-descriptionForeground); background:rgba(128,128,128,0.12); border:1px solid rgba(128,128,128,0.35); border-radius:10px; padding:1px 7px; white-space:nowrap; flex-shrink:0;">◷ Pending</span>'
                            : (repaired
                                ? `<span style="font-size:9.5px; font-weight:700; color:var(--vscode-charts-blue); background:rgba(52,152,219,0.12); border:1px solid rgba(52,152,219,0.35); border-radius:10px; padding:1px 7px; white-space:nowrap; flex-shrink:0;">↻ Repaired in R${entry.repairedByRound}</span>`
                                : '<span style="font-size:9.5px; font-weight:700; color:var(--vscode-charts-red); background:rgba(231,76,60,0.12); border:1px solid rgba(231,76,60,0.35); border-radius:10px; padding:1px 7px; white-space:nowrap; flex-shrink:0;">✗ Failed</span>'));

                    return `
                    <div class="patch-ledger-row" data-patch-path="${safePathAttr}" data-patch-round="${entry.round}" data-patch-idx="${idx}" data-patch-status="${entry.status}"
                         style="display:flex; align-items:center; gap:8px; padding:6px 10px; border:1px solid ${rowBorder}; border-radius:4px; background:var(--vscode-editor-background);">
                        <button type="button" class="patch-ledger-undo-btn" data-path="${safePathAttr}" data-round="${entry.round}" data-block-id="${escapeHtml(entry.blockId || '')}" title="Undo this applied patch"
                                style="width:22px; height:22px; padding:0; flex-shrink:0; display:inline-flex; align-items:center; justify-content:center; border:1px solid var(--vscode-widget-border); border-radius:4px; background:transparent; cursor:${isApplied ? 'pointer' : 'not-allowed'}; opacity:${isApplied ? '0.9' : '0.3'};" ${isApplied ? '' : 'disabled'}>
                            <i class="codicon codicon-discard" style="font-size:12px; color:${isApplied ? 'var(--vscode-charts-red)' : 'var(--vscode-descriptionForeground)'};"></i>
                        </button>
                        <span style="display:inline-flex; align-items:center; flex-shrink:0;">${statusIcon}</span>
                        <span style="font-size:9.5px; opacity:0.6; font-weight:700; min-width:26px; flex-shrink:0;">R${entry.round}</span>
                        <a href="#" class="patch-file-link" data-path="${cleanPathAttr}" title="Open ${cleanPathAttr} in editor"
                           style="flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--vscode-textLink-foreground); text-decoration:none; font-family:var(--vscode-editor-font-family); font-size:11px; cursor:pointer;">${displayPath}</a>
                        ${statusPill}
                        <button type="button" class="icon-btn patch-jump-btn" data-path="${safePathAttr}" data-block-id="${escapeHtml(entry.blockId || '')}" title="Jump to this patch's position in the chat"
                                style="width:22px; height:22px; padding:0; flex-shrink:0; opacity:0.8;">
                            <i class="codicon codicon-link-external" style="font-size:12px; color:var(--vscode-textLink-foreground);"></i>
                        </button>
                    </div>${!isApplied && entry.error ? `<div style="font-size:10px; color:var(--vscode-charts-red); opacity:0.85; padding:0 10px 6px 58px; word-break:break-word; font-family:var(--vscode-editor-font-family);">${escapeHtml(entry.error)}</div>` : ''}`;
                }).join('');

                patchesPaneHtml = `
                <div class="stats-tab-pane stats-pane-patches" style="display:none; flex-direction:column; gap:8px;">
                    <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; padding:8px 12px; border:1px solid var(--vscode-widget-border); border-radius:6px; background:var(--vscode-sideBar-background); flex-wrap:wrap;">
                        <div style="font-size:11.5px; font-weight:700; display:flex; flex-direction:column; gap:3px;">
                            <span><i class="codicon codicon-diff-multiple" style="color:var(--vscode-charts-blue);"></i> Patch Ledger (${patchLedger.length} entr${patchLedger.length !== 1 ? 'ies' : 'y'})</span>
                            <span style="font-size:9.5px; opacity:0.7; font-weight:normal; display:flex; gap:10px; flex-wrap:wrap;">
                                <span style="color:var(--vscode-charts-green);">✓ ${appliedTotal} applied</span>
                                ${failedTotal > 0 ? `<span style="color:var(--vscode-charts-red);">✗ ${failedTotal} failed</span>` : ''}
                                ${pendingTotal > 0 ? `<span style="color:var(--vscode-descriptionForeground);">◷ ${pendingTotal} pending</span>` : ''}
                                ${repairedTotal > 0 ? `<span style="color:var(--vscode-charts-blue);">↻ ${repairedTotal} auto-repaired</span>` : ''}
                            </span>
                        </div>
                        <button type="button" class="code-action-btn secondary-btn patch-undo-last-btn"
                                style="height:24px; font-size:10.5px; padding:0 10px; border-color:var(--vscode-charts-red); color:var(--vscode-charts-red);">
                            <i class="codicon codicon-discard"></i> Undo Last Patch
                        </button>
                    </div>
                    <div style="display:flex; flex-direction:column; gap:4px; max-height:420px; overflow-y:auto;">
                        ${ledgerRowsHtml || `<div style="padding:12px; border:1px dashed var(--vscode-widget-border); border-radius:6px; font-size:11px; line-height:1.5; opacity:0.85;">
                            <div style="font-weight:700; margin-bottom:4px;"><i class="codicon codicon-info" style="color:var(--vscode-charts-blue);"></i> ${hostReportedApplied} patch(es) applied this turn</div>
                            <div style="opacity:0.8;">The harness reported <strong>${hostReportedApplied}</strong> applied patch(es), but no matching patch block was found in this message's DOM — so per-file rows cannot be listed. Scroll the message above to review the applied code blocks directly.</div>
                        </div>`}
                    </div>
                </div>`;
            }

            statsSlot.innerHTML = `
            <details class="harness-stats-collapsible" id="${detailsId}" ${wasOpen ? 'open' : ''} style="margin-top:8px; border:1px solid var(--vscode-widget-border); border-radius:6px; background:var(--vscode-editor-background);">
                <summary style="padding:6px 10px; cursor:pointer; font-size:11px; font-weight:600; display:flex; align-items:center; justify-content:space-between; user-select:none;">
                    <span><i class="codicon codicon-graph-line" style="color:var(--vscode-charts-blue);"></i> Harness Stats: ${summaryPieces.join(' · ')}</span>
                </summary>
                <div style="padding:10px 12px; border-top:1px solid var(--vscode-widget-border); display:flex; flex-direction:column; gap:10px;">
                    <div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap;">
                        <button type="button" class="code-action-btn apply-btn stats-tab-btn" data-tab="charts" style="height:22px; font-size:10px; padding:0 8px;">📊 Charts &amp; Tokens</button>
                        ${hasSummaryTab ? `<button type="button" class="code-action-btn secondary-btn stats-tab-btn" data-tab="summary" style="height:22px; font-size:10px; padding:0 8px;">📋 Summary &amp; Rounds</button>` : ''}
                        ${hasPatchesTab ? `<button type="button" class="code-action-btn secondary-btn stats-tab-btn" data-tab="patches" style="height:22px; font-size:10px; padding:0 8px;">🧾 Patch Ledger (${patchLedger.length || hostReportedApplied})</button>` : ''}
                        <button type="button" class="code-action-btn secondary-btn stats-tab-btn" data-tab="table" style="height:22px; font-size:10px; padding:0 8px;">📈 Per-Round Table</button>
                        <button type="button" class="code-action-btn secondary-btn stats-tab-btn" data-tab="stop" style="height:22px; font-size:10px; padding:0 8px; border-color:${stopMeta.color}; color:${stopMeta.color};">🛑 Stop Reason</button>
                        <div style="flex:1;"></div>
                        <button type="button" class="code-action-btn secondary-btn stats-export-md-btn" style="height:22px; font-size:10px; padding:0 8px;"><i class="codicon codicon-markdown"></i> Export MD</button>
                        <button type="button" class="code-action-btn secondary-btn stats-export-html-btn" style="height:22px; font-size:10px; padding:0 8px;"><i class="codicon codicon-code"></i> Export HTML / PDF</button>
                    </div>
                    <div class="stats-tab-pane stats-pane-charts" style="display:flex; flex-direction:column; gap:10px; overflow-x:auto;">
                        ${comparisonHtml}
                        ${budgetGaugeHtml}
                        <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(260px, 1fr)); gap:10px;">
                            ${activityRepartitionHtml}
                            ${timeRepartitionHtml}
                            ${reliabilityHtml}
                            ${cumulativeChartHtml}
                        </div>
                        <div style="padding:10px 12px; border:1px solid var(--vscode-widget-border); border-radius:6px; background:var(--vscode-sideBar-background);">
                            <div style="font-size:10px; opacity:0.75; margin-bottom:4px;">Per-Round Tokens (Blue = Input Green = Output)</div>
                            <svg width="${svgWidth}" height="122" style="display:block;">${barsSvg}</svg>
                        </div>
                    </div>
                    ${summaryPaneHtml}
                    ${stopPaneHtml}
                    ${patchesPaneHtml}
                    <div class="stats-tab-pane stats-pane-table" style="display:none; overflow-x:auto;">
                        <table style="width:100%; border-collapse:collapse; font-size:11px; text-align:left;">
                            <thead><tr><th style="padding:4px 8px;">Round</th><th style="padding:4px 8px;">Input</th><th style="padding:4px 8px;">Output</th><th style="padding:4px 8px;">Time</th><th style="padding:4px 8px;">Scout/Patch</th></tr></thead>
                            <tbody>${tableRows}</tbody>
                            <tfoot>
                                <tr style="font-weight:700; border-top:2px solid var(--vscode-widget-border);">
                                    <td style="padding:5px 8px;">Task Total</td>
                                    <td style="padding:5px 8px;">${(stats.totalInputTokens || 0).toLocaleString()}</td>
                                    <td style="padding:5px 8px;">${(stats.totalOutputTokens || 0).toLocaleString()}</td>
                                    <td style="padding:5px 8px;">${totalSec}s</td>
                                    <td style="padding:5px 8px;">${execSummary ? `${execSummary.totalScouting || 0} / ${execSummary.totalApplied || 0}` : '-'}</td>
                                </tr>
                                ${discComp ? `
                                <tr style="font-weight:700; color:var(--vscode-charts-blue);">
                                    <td style="padding:5px 8px;">Global Discussion (${discComp.globalTasksCount || 1} task(s))</td>
                                    <td style="padding:5px 8px;">${(discComp.globalInputTokens || 0).toLocaleString()}</td>
                                    <td style="padding:5px 8px;">${(discComp.globalOutputTokens || 0).toLocaleString()}</td>
                                    <td style="padding:5px 8px;">${(((discComp.globalDurationMs || 0)) / 1000).toFixed(1)}s</td>
                                    <td style="padding:5px 8px;">${(discComp.globalTotalTokens || 0).toLocaleString()} tok total</td>
                                </tr>` : ''}
                            </tfoot>
                        </table>
                    </div>
                </div>
            </details>

`;

            bodyZone.appendChild(statsSlot);

            statsSlot.querySelectorAll('.stats-tab-btn').forEach((btn: any) => {
                btn.onclick = () => {
                    const t = btn.dataset.tab;
                    statsSlot.querySelectorAll('.stats-tab-btn').forEach((b: any) => {
                        b.classList.toggle('apply-btn', b.dataset.tab === t);
                        b.classList.toggle('secondary-btn', b.dataset.tab !== t);
                    });
                    const chartsEl = statsSlot.querySelector('.stats-pane-charts') as HTMLElement | null;
                    const summaryEl = statsSlot.querySelector('.stats-pane-summary') as HTMLElement | null;
                    const stopEl = statsSlot.querySelector('.stats-pane-stop') as HTMLElement | null;
                    const tableEl = statsSlot.querySelector('.stats-pane-table') as HTMLElement | null;
                    const patchesEl = statsSlot.querySelector('.stats-pane-patches') as HTMLElement | null;
                    if (chartsEl) chartsEl.style.display = t === 'charts' ? 'flex' : 'none';
                    if (summaryEl) summaryEl.style.display = t === 'summary' ? 'flex' : 'none';
                    if (stopEl) stopEl.style.display = t === 'stop' ? 'flex' : 'none';
                    if (tableEl) tableEl.style.display = t === 'table' ? 'block' : 'none';
                    if (patchesEl) patchesEl.style.display = t === 'patches' ? 'flex' : 'none';
                };
            });

            // ─── Patch Ledger tab: file links, jump-to-block, per-entry undo, undo-last handlers ───
            statsSlot.querySelectorAll('.patch-file-link').forEach((link: any) => {
                link.onclick = (e: MouseEvent) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const p = link.dataset.path;
                    if (!p) return;
                    // Open the modified file in the editor...
                    vscode.postMessage({ command: 'openFile', path: p });
                    // ...and surface the exact modification position in the chat (patch block).
                    jumpToPatchInChat(p);
                };
            });

            statsSlot.querySelectorAll('.patch-jump-btn').forEach((btn: any) => {
                btn.onclick = (e: MouseEvent) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const directBlockId = btn.dataset.blockId;
                    const directEl = directBlockId ? document.getElementById(directBlockId) : null;
                    if (directEl) {
                        if (directEl.tagName.toLowerCase() === 'details') (directEl as HTMLDetailsElement).open = true;
                        directEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        directEl.classList.add('flash-highlight');
                        setTimeout(() => directEl.classList.remove('flash-highlight'), 1500);
                        return;
                    }
                    const p = btn.dataset.path;
                    if (p && !jumpToPatchInChat(p)) {
                        btn.innerHTML = '<i class="codicon codicon-warning" style="font-size:11px; color:var(--vscode-charts-orange);"></i>';
                        setTimeout(() => { btn.innerHTML = '<i class="codicon codicon-link-external" style="font-size:12px; color:var(--vscode-textLink-foreground);"></i>'; }, 1200);
                    }
                };
            });

            // Per-entry undo button (front of each ledger row).
            statsSlot.querySelectorAll('.patch-ledger-undo-btn').forEach((btn: any) => {
                btn.onclick = (e: MouseEvent) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (btn.disabled) return;
                    const p = btn.dataset.path;
                    const directBlockId = btn.dataset.blockId;
                    let target: { messageId: string; block: HTMLElement } | null = null;
                    if (directBlockId) {
                        const el = document.getElementById(directBlockId);
                        if (el) target = { messageId, block: el };
                    }
                    if (!target && p) target = findAppliedPatchBlockForPath(p);
                    if (!target) {
                        btn.innerHTML = '<i class="codicon codicon-info" style="font-size:12px; color:var(--vscode-charts-orange);"></i>';
                        btn.title = 'No applied block for this patch was found in the chat.';
                        setTimeout(() => { btn.innerHTML = '<i class="codicon codicon-discard" style="font-size:12px; color:var(--vscode-charts-red);"></i>'; btn.title = 'Undo this applied patch'; }, 1400);
                        return;
                    }
                    btn.disabled = true;
                    btn.innerHTML = '<span class="spinner" style="width:10px; height:10px; border-width:1.5px;"></span>';
                    try { triggerPatchUndo(target); } catch (err) { console.warn('[patch-ledger] undo failed:', err); }
                    setTimeout(() => { btn.disabled = false; btn.innerHTML = '<i class="codicon codicon-discard" style="font-size:12px; color:var(--vscode-charts-red);"></i>'; }, 1400);
                };
            });

            statsSlot.querySelector('.patch-undo-last-btn')?.addEventListener('click', (e: Event) => {
                e.preventDefault();
                e.stopPropagation();
                const btn = e.currentTarget as HTMLButtonElement;
                const target = findLastAppliedPatch();
                if (!target) {
                    btn.innerHTML = '<i class="codicon codicon-info"></i> Nothing to Undo';
                    setTimeout(() => { btn.innerHTML = '<i class="codicon codicon-discard"></i> Undo Last Patch'; }, 1500);
                    return;
                }
                btn.disabled = true;
                btn.innerHTML = '<span class="spinner" style="width:10px; height:10px; border-width:1.5px; margin-right:4px;"></span> Undoing...';
                try {
                    triggerPatchUndo(target);
                } catch (err) {
                    console.warn('[patch-undo] failed:', err);
                }
                setTimeout(() => {
                    btn.disabled = false;
                    btn.innerHTML = '<i class="codicon codicon-discard"></i> Undo Last Patch';
                }, 1400);
            });

            // Auto-focus the Stop Reason tab if the turn ended abnormally so the user notices why.
            if (rawStopReason === 'max_rounds' || rawStopReason === 'empty_response' || rawStopReason === 'loop_protection') {
                const stopBtnAuto = statsSlot.querySelector('.stats-tab-btn[data-tab="stop"]') as HTMLElement | null;
                if (stopBtnAuto) stopBtnAuto.click();
            }

            // Toggle the inline failure list inside the Tool Reliability card
            statsSlot.querySelector('.stats-list-failures-btn')?.addEventListener('click', (e: Event) => {
                const btn = e.currentTarget as HTMLElement;
                const listEl = statsSlot.querySelector('.stats-failures-list') as HTMLElement | null;
                if (!listEl) return;
                const isOpen = listEl.style.display !== 'none';
                listEl.style.display = isOpen ? 'none' : 'flex';
                btn.classList.toggle('apply-btn', !isOpen);
                btn.classList.toggle('secondary-btn', isOpen);
            });

            // Jump from a failure entry to its round card in the Summary tab
            statsSlot.querySelectorAll('.stats-jump-failure-btn').forEach((btn: any) => {
                btn.onclick = () => {
                    const targetRound = String(btn.dataset.round || '');
                    const summaryBtn = statsSlot.querySelector('.stats-tab-btn[data-tab="summary"]') as HTMLElement | null;
                    if (summaryBtn) summaryBtn.click();
                    if (targetRound) {
                        const roundCard = statsSlot.querySelector(`.stats-pane-summary .harness-round-card[data-round="${targetRound}"]`) as HTMLElement | null;
                        if (roundCard) {
                            roundCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
                            roundCard.style.outline = '2px solid var(--vscode-charts-orange)';
                            setTimeout(() => { roundCard.style.outline = ''; }, 1500);
                        }
                    }
                };
            });

            statsSlot.querySelector('.stats-export-md-btn')?.addEventListener('click', () => {
                const mdSections: string[] = [];
                mdSections.push(`# Harness Performance & Execution Report`);
                if (objectiveText) {
                    mdSections.push(`\n## 🎯 Task Objective\n${objectiveText}`);
                }
                mdSections.push(`\n## 📊 Token Consumption & Performance\n- **Rounds**: ${stats.rounds}\n- **Current Task Total**: ${(stats.totalTokens || 0).toLocaleString()} tokens (${(stats.totalInputTokens || 0).toLocaleString()} in / ${(stats.totalOutputTokens || 0).toLocaleString()} out)\n- **Current Task Duration**: ${totalSec}s`);
                if (discComp) {
                    const taskTotal = Number(stats.totalTokens) || 0;
                    const globalTotal = Math.max(taskTotal, Number(discComp.globalTotalTokens) || taskTotal);
                    const sharePct = globalTotal > 0 ? Math.round((taskTotal / globalTotal) * 100) : 100;
                    mdSections.push(`- **Global Discussion Total**: ${globalTotal.toLocaleString()} tokens across ${discComp.globalTasksCount || 1} task(s) (${(discComp.globalInputTokens || 0).toLocaleString()} in / ${(discComp.globalOutputTokens || 0).toLocaleString()} out)\n- **Current Task Share of Discussion**: ${sharePct}% (Prior tasks: ${(discComp.priorTotalTokens || 0).toLocaleString()} tokens)\n- **Active Context Occupancy**: ${(discComp.activeContextTokens || 0).toLocaleString()} / ${(discComp.contextWindowSize || 128000).toLocaleString()} tokens`);
                }
                if (execSummary) {
                    mdSections.push(`\n## 📋 Multi-Turn Execution Summary\n- **Patches Applied**: ${execSummary.totalApplied || 0}\n- **Scouting / Tool Actions**: ${execSummary.totalScouting || 0}\n- **Failed Patches**: ${execSummary.totalFailed || 0}\n- **Stop Reason**: ${stopMeta.label} (\`${rawStopReason}\`)${execSummary.stoppedByMaxRounds ? `\n- **Rounds Limit**: Reached ${execSummary.maxRoundsLimit}/${execSummary.maxRoundsLimit}` : ''}`);
                } else {
                    mdSections.push(`\n## 📋 Execution Summary\n- **Stop Reason**: ${stopMeta.label} (\`${rawStopReason}\`)`);
                }
                if (relTotal > 0) {
                    mdSections.push(`\n## 🛡️ Tool Reliability\n- **Total calls**: ${relTotal}\n- **Succeeded**: ${okTotal} (${Math.round((okTotal / relTotal) * 100)}%)\n- **Failed**: ${failTotal} (${failRatePct}%)\n- **Tool actions**: ${okActions} ok / ${failActions} failed\n- **Patches**: ${okPatchCount} ok / ${failPatchCount} failed`);
                }
                if (summaryRounds.length > 0) {
                    const rText = summaryRounds.map(r => {
                        const items: string[] = [`### Round ${r.round}`];
                        if (Array.isArray(r.patchesApplied) && r.patchesApplied.length > 0) {
                            items.push(`- **Applied Patches (${r.appliedCount || r.patchesApplied.length})**: ${r.patchesApplied.map((fp: string) => `\`${fp}\``).join(', ')}`);
                        }
                        if (Array.isArray(r.patchesFailed) && r.patchesFailed.length > 0) {
                            r.patchesFailed.forEach((fp: any) => items.push(`- **Patch Failed** (\`${fp.filePath || ''}\`): ${fp.error || ''}`));
                        }
                        if (Array.isArray(r.blockedFiles) && r.blockedFiles.length > 0) {
                            items.push(`- **Blocked Blind Patch**: ${r.blockedFiles.map((bf: string) => `\`${bf}\``).join(', ')}`);
                        }
                        if (Array.isArray(r.scoutingActions) && r.scoutingActions.length > 0) {
                            r.scoutingActions.forEach((act: any) => items.push(`- ${act.success ? '✅' : '❌'} **${act.tag || act.name}**${act.detail ? `: \`${act.detail}\`` : ''}`));
                        }
                        if (Array.isArray(r.notes) && r.notes.length > 0) {
                            items.push(`- *Outcome*: ${r.notes.join('; ')}`);
                        }
                        return items.join('\n');
                    }).join('\n\n');
                    mdSections.push(`\n${rText}`);
                }
                mdSections.push(`\n## 📈 Per-Round Metrics\n| Round | Input | Output | Duration | Scout/Patch |\n|---|---|---|---|---|\n` +
                    perRound.map(r => `| R${r.round} | ${r.inputTokens} | ${r.outputTokens} | ${((r.durationMs || 0) / 1000).toFixed(1)}s | ${r.scoutingCount}/${r.patchesCount} |`).join('\n'));
                vscode.postMessage({ command: 'saveCodeToFile', content: mdSections.join('\n'), language: 'markdown' });
            });

            statsSlot.querySelector('.stats-export-html-btn')?.addEventListener('click', () => {
                const exportObjectiveHtml = objectiveText ? `<div class="box"><strong>🎯 Task Objective:</strong> ${escapeHtml(objectiveText)}</div>` : '';
                const exportCompHtml = discComp ? `<div class="box"><strong>📊 Token Comparison:</strong> Current Task: <strong>${(stats.totalTokens || 0).toLocaleString()} tok</strong> (${(stats.totalInputTokens || 0).toLocaleString()} in / ${(stats.totalOutputTokens || 0).toLocaleString()} out) vs. Global Discussion: <strong>${(discComp.globalTotalTokens || 0).toLocaleString()} tok</strong> across ${discComp.globalTasksCount || 1} task(s) (Prior: ${(discComp.priorTotalTokens || 0).toLocaleString()} tok · Active Context: ${(discComp.activeContextTokens || 0).toLocaleString()} / ${(discComp.contextWindowSize || 128000).toLocaleString()})</div>` : '';
                const exportRoundsHtml = summaryRounds.length > 0
                    ? `<h2>📋 Execution Summary by Round</h2>` + summaryRounds.map(r => {
                        const lis: string[] = [];
                        if (Array.isArray(r.patchesApplied) && r.patchesApplied.length > 0) lis.push(`<li><strong>Applied (${r.appliedCount || r.patchesApplied.length}):</strong> ${r.patchesApplied.map((fp: string) => `<code>${escapeHtml(fp)}</code>`).join(', ')}</li>`);
                        if (Array.isArray(r.patchesFailed) && r.patchesFailed.length > 0) r.patchesFailed.forEach((fp: any) => lis.push(`<li><strong>Failed</strong> (<code>${escapeHtml(fp.filePath || '')}</code>): ${escapeHtml(fp.error || '')}</li>`));
                        if (Array.isArray(r.blockedFiles) && r.blockedFiles.length > 0) lis.push(`<li><strong>Blocked:</strong> ${r.blockedFiles.map((bf: string) => `<code>${escapeHtml(bf)}</code>`).join(', ')}</li>`);
                        if (Array.isArray(r.scoutingActions) && r.scoutingActions.length > 0) r.scoutingActions.forEach((act: any) => lis.push(`<li>${act.success ? '✅' : '❌'} <code>${escapeHtml(act.tag || act.name)}</code>${act.detail ? `: <code>${escapeHtml(act.detail)}</code>` : ''}</li>`));
                        if (Array.isArray(r.notes) && r.notes.length > 0) lis.push(`<li><em>${r.notes.map((n: string) => escapeHtml(n)).join('; ')}</em></li>`);
                        return `<div class="round-card"><h3>Round ${r.round}</h3><ul>${lis.join('') || '<li>Completed</li>'}</ul></div>`;
                    }).join('')
                    : '';
                const stopBadgeHtml = `<div class="box" style="border-left-color:${stopMeta.color === 'var(--vscode-charts-green)' ? '#2ecc71' : (stopMeta.color === 'var(--vscode-charts-red)' ? '#e74c3c' : (stopMeta.color === 'var(--vscode-charts-orange)' ? '#f39c12' : '#3498db'))};"><strong>🛑 Stop Reason:</strong> ${escapeHtml(stopMeta.label)} <code>(${escapeHtml(rawStopReason)})</code></div>`;
                const htmlDoc = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Harness Performance & Execution Report</title><style>
body{font-family:-apple-system,Segoe UI,sans-serif;padding:24px;line-height:1.5;color:#222;background:#fff;}
.tabs{display:flex;gap:6px;margin:16px 0;border-bottom:1px solid #ddd;flex-wrap:wrap;}
.tab{padding:6px 14px;border:1px solid #ddd;border-bottom:none;border-radius:6px 6px 0 0;background:#f5f5f5;cursor:pointer;font-size:13px;}
.tab.active{background:#fff;font-weight:700;}
.pane{display:none;}
.pane.active{display:block;}
table{border-collapse:collapse;width:100%;margin-top:16px;}
th,td{border:1px solid #ccc;padding:6px 8px;text-align:left;font-size:12px;}
.box{padding:10px 14px;border:1px solid #ddd;border-left:4px solid #3498db;border-radius:4px;margin:10px 0;background:#f9f9f9;}
.round-card{padding:8px 12px;border:1px solid #ddd;border-radius:4px;margin:8px 0;}
.round-card h3{margin:0 0 6px 0;font-size:14px;}
code{background:#eee;padding:1px 4px;border-radius:3px;}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:16px;}
.chartcard{padding:12px;border:1px solid #ddd;border-radius:6px;background:#fafafa;}
.chartcard h4{margin:0 0 8px 0;font-size:13px;}
@media print{.no-print{display:none;} .pane{display:block !important;}}
</style></head><body>
<button class="no-print" onclick="window.print()" style="padding:6px 12px;cursor:pointer;">Print / Save as PDF</button>
<h1>Harness Performance &amp; Execution Report</h1>
${exportObjectiveHtml}
${stopBadgeHtml}
<p><strong>Rounds:</strong> ${stats.rounds} | <strong>Task Tokens:</strong> ${(stats.totalTokens || 0).toLocaleString()} (${(stats.totalInputTokens || 0).toLocaleString()} in / ${(stats.totalOutputTokens || 0).toLocaleString()} out) | <strong>Duration:</strong> ${totalSec}s</p>
<div class="tabs no-print">
  <button class="tab active" data-tab="charts">Charts &amp; Tokens</button>
  <button class="tab" data-tab="summary">Summary &amp; Rounds</button>
  <button class="tab" data-tab="table">Per-Round Table</button>
</div>
<div class="pane active" id="pane-charts">
  ${exportCompHtml}
  <div class="grid">
    <div class="chartcard"><h4>Generation vs Execution Time</h4><div style="display:flex;gap:16px;align-items:center;flex-wrap:wrap;">${timeDonutSvg}<div style="display:flex;flex-direction:column;gap:5px;font-size:12px;"><div>Generation: ${(genMsTotal / 1000).toFixed(1)}s</div><div>Execution: ${(execMsTotal / 1000).toFixed(1)}s</div></div></div></div>
    <div class="chartcard"><h4>Activity Repartition</h4>${activityDonutSvg}</div>
    <div class="chartcard"><h4>Tool Reliability (Success vs Failure)</h4><div style="display:flex;gap:16px;align-items:center;flex-wrap:wrap;">${relTotal > 0 ? buildReliabilityPie(okTotal, failTotal) : '<p>No tool calls.</p>'}<div style="display:flex;flex-direction:column;gap:5px;font-size:12px;"><div>&#10003; Succeeded: ${okTotal} (${relTotal > 0 ? Math.round((okTotal / relTotal) * 100) : 0}%)</div><div>&#10007; Failed: ${failTotal} (${failRatePct}%)</div></div></div></div>
    <div class="chartcard"><h4>Token Consumption Over Rounds (cumulative)</h4>${cumulativeSvg}</div>
  </div>
  <div class="chartcard" style="margin-top:16px;"><h4>Per-Round Tokens (Blue=Input Green=Output)</h4><svg width="${svgWidth}" height="122">${barsSvg}</svg></div>
</div>
<div class="pane" id="pane-summary">
  ${summaryRounds.length > 0 ? summaryRounds.map(r => { const lis: string[] = []; if (Array.isArray(r.patchesApplied) && r.patchesApplied.length > 0) lis.push('<li><strong>Applied (' + (r.appliedCount || r.patchesApplied.length) + '):</strong> ' + r.patchesApplied.map((fp: string) => '<code>' + escapeHtml(fp) + '</code>').join(', ') + '</li>'); if (Array.isArray(r.patchesFailed) && r.patchesFailed.length > 0) r.patchesFailed.forEach((fp: any) => lis.push('<li><strong>Failed</strong> (<code>' + escapeHtml(fp.filePath || '') + '</code>): ' + escapeHtml(fp.error || '') + '</li>')); if (Array.isArray(r.blockedFiles) && r.blockedFiles.length > 0) lis.push('<li><strong>Blocked:</strong> ' + r.blockedFiles.map((bf: string) => '<code>' + escapeHtml(bf) + '</code>').join(', ') + '</li>'); if (Array.isArray(r.scoutingActions) && r.scoutingActions.length > 0) r.scoutingActions.forEach((act: any) => lis.push('<li>' + (act.success ? '&#10003;' : '&#10007;') + ' <code>' + escapeHtml(act.tag || act.name) + '</code>' + (act.detail ? ': <code>' + escapeHtml(act.detail) + '</code>' : '') + '</li>')); if (Array.isArray(r.notes) && r.notes.length > 0) lis.push('<li><em>' + r.notes.map((n: string) => escapeHtml(n)).join('; ') + '</em></li>'); return '<div class="round-card"><h3>Round ' + r.round + '</h3><ul>' + (lis.join('') || '<li>Completed</li>') + '</ul></div>'; }).join('') : '<p>No rounds.</p>'}
</div>
<div class="pane" id="pane-table">
  <table><thead><tr><th>Round</th><th>Input</th><th>Output</th><th>Gen (s)</th><th>Exec (s)</th><th>Total (s)</th><th>Scout/Patch</th></tr></thead><tbody>${perRound.map(r => '<tr><td>R' + r.round + '</td><td>' + r.inputTokens + '</td><td>' + r.outputTokens + '</td><td>' + ((r.generationMs || 0) / 1000).toFixed(1) + '</td><td>' + ((r.executionMs || 0) / 1000).toFixed(1) + '</td><td>' + ((r.durationMs || 0) / 1000).toFixed(1) + '</td><td>' + (r.scoutingCount || 0) + '/' + (r.patchesCount || 0) + '</td></tr>').join('')}</tbody></table>
</div>
<script>
document.querySelectorAll('.tab').forEach(function(b){b.addEventListener('click',function(){document.querySelectorAll('.tab').forEach(function(x){x.classList.remove('active');});document.querySelectorAll('.pane').forEach(function(x){x.classList.remove('active');});b.classList.add('active');var p=document.getElementById('pane-'+b.getAttribute('data-tab'));if(p)p.classList.add('active');});});
</script>
</body></html>`;
                vscode.postMessage({ command: 'saveCodeToFile', content: htmlDoc, language: 'html' });
            });
        } catch {}
    }

    // Render discrete footer buttons at the end of the message bubble (Patches, Scouting, Codes)
    if (isFinal) {
        const pillsSlot = contentDiv.querySelector(`#msg-action-pills-${messageId}`) as HTMLElement;
        if (pillsSlot) {
            const patches = getPatchesForMessage(messageId);
            const scoutingActions = getExecutableActionsForMessage(messageId);
            const execCards = Array.from(contentDiv.querySelectorAll('.execute-code-card'));
            const alerts = ((state as any).messageAlerts?.[messageId] || []) as any[];

            const pills: string[] = [];
            if (patches.length > 0) {
                pills.push(`<button type="button" class="code-action-btn secondary-btn msg-open-panel-btn" data-panel-type="patches" data-message-id="${messageId}" style="height:22px; font-size:10px; padding:0 8px; opacity:0.85;" title="Open Patches Panel (${patches.length} patch${patches.length > 1 ? 'es' : ''})"><i class="codicon codicon-diff-modified" style="color:var(--vscode-charts-blue);"></i> Apply All Patches (${patches.length})</button>`);
            }
            if (scoutingActions.length > 0) {
                pills.push(`<button type="button" class="code-action-btn secondary-btn msg-open-panel-btn" data-panel-type="scouting" data-message-id="${messageId}" style="height:22px; font-size:10px; padding:0 8px; opacity:0.85;" title="Open Scouting Tasks Panel (${scoutingActions.length} task${scoutingActions.length > 1 ? 's' : ''})"><i class="codicon codicon-search" style="color:var(--vscode-charts-purple);"></i> Execute All Scouting (${scoutingActions.length})</button>`);
            }
            if (execCards.length > 0) {
                pills.push(`<button type="button" class="code-action-btn secondary-btn msg-open-panel-btn" data-panel-type="exec" data-message-id="${messageId}" style="height:22px; font-size:10px; padding:0 8px; opacity:0.85;" title="Open Code Execution Panel (${execCards.length} script${execCards.length > 1 ? 's' : ''})"><i class="codicon codicon-terminal" style="color:var(--vscode-charts-green);"></i> Execute All Codes (${execCards.length})</button>`);
            }
            if (alerts.length > 0) {
                pills.push(`<button type="button" id="msg-alerts-btn-${messageId}" class="code-action-btn secondary-btn msg-open-panel-btn" data-panel-type="alerts" data-message-id="${messageId}" style="height:22px; font-size:10px; padding:0 8px; opacity:0.85;" title="View Sovereign Shield alerts &amp; events for this round"><i class="codicon codicon-shield" style="color:var(--vscode-charts-orange);"></i> Alerts (${alerts.length})</button>`);
            }
            pills.push(`<button type="button" class="code-action-btn secondary-btn collapse-msg-bottom-btn" data-message-id="${messageId}" style="height:22px; font-size:10px; padding:0 8px; opacity:0.7; margin-left:auto;" title="Collapse this message"><i class="codicon codicon-chevron-up"></i></button>`);

            pillsSlot.innerHTML = `<div class="message-bottom-bar" style="display:flex; flex-wrap:wrap; align-items:center; gap:6px; margin-top:10px; padding-top:6px; border-top:1px dashed rgba(255,255,255,0.08);">${pills.join('')}</div>`;

            pillsSlot.querySelectorAll('.msg-open-panel-btn').forEach((btn: any) => {
                btn.onclick = (e: MouseEvent) => {
                    e.preventDefault();
                    e.stopPropagation();
                    openMessageActionPanel(btn.dataset.messageId, btn.dataset.panelType);
                };
            });
        }
    }



    finalSegments.forEach(seg => {
            if (seg.type === 'plugin' && seg.plugin?.initialize) {
            seg.plugin.initialize(contentDiv, ctx);
        }
    });

    // Synchronize master batch button with initial/hydrated applied states
    if (isFinal) {
        checkAndSyncMessageAppliedState(messageId);
    }

    triggerVirtualListRecalculation();
}









export interface ExecutableActionItem {
    id: string;
    index: number;
    type: 'tool' | 'get_tree' | 'show_file' | 'peek' | 'add_context' | 'unmute' | 'mute' | 'remove_context' | 'load_structure' | 'manage_symbols' | 'show_symbol' | 'read_full_file' | 'read_external_file' | 'grep' | 'unpack_directory' | 'sparql' | 'load_knowledge' | 'run_tests';
    name: string;
    label: string;
    detail: string;
    icon: string;
    color: string;
    blockId?: string;
    payload: any;
    isExecuted: boolean;
}

export function getExecutableActionsForMessage(messageId: string): ExecutableActionItem[] {
    const actions: ExecutableActionItem[] = [];
    const wrapper = document.querySelector(`.message-wrapper[data-message-id='${messageId}']`);
    if (!wrapper) return actions;

    const contentDiv = wrapper.querySelector('.message-content') as HTMLElement;
    if (!contentDiv) return actions;

    let actionIndex = 0;

    // Single unified querySelectorAll guarantees exact DOM/document order across ALL scouting & tool blocks
    const orderedNodes = Array.from(contentDiv.querySelectorAll([
        '.lollms-tool-card',
        '.lollms-tool-block',
        '.generation-block[data-tool-name]',
        '.sparql-block',
        '.assistant-executable-card',
        '.context-expansion-block',
        '.unmute-files-block',
        '.load-knowledge-card'
    ].join(', ')));

    orderedNodes.forEach((node: any) => {
        try {
            if (!node || node.closest('.processing-block')) return;
            const actionType = node.dataset?.actionType || '';

            if (node.classList.contains('context-expansion-block')) {
                const files = JSON.parse(node.dataset.files || '[]');
                if (Array.isArray(files) && files.length > 0) {
                    const addBtn = node.querySelector('.add-btn');
                    const isDone = addBtn?.classList.contains('applied') || addBtn?.disabled;
                    actions.push({
                        id: `add-ctx-${messageId}-${actionIndex}`,
                        index: actionIndex++,
                        type: 'add_context',
                        name: 'add_files_to_context',
                        label: `Add to Context (${files.length})`,
                        detail: files.join(', '),
                        icon: 'codicon-cloud-download',
                        color: 'var(--vscode-charts-blue)',
                        blockId: node.id,
                        payload: files,
                        isExecuted: !!isDone
                    });
                }
                return;
            }

            if (actionType === 'get_tree') {
                const payload = JSON.parse(decodeURIComponent(node.dataset.payload || '{}'));
                const btn = node.querySelector('.exec-scouting-local-btn, .exec-scouting-reprompt-btn');
                const isDone = node.classList.contains('status-completed') || btn?.classList.contains('applied') || btn?.disabled;
                actions.push({
                    id: `get-tree-${messageId}-${actionIndex}`,
                    index: actionIndex++,
                    type: 'get_tree',
                    name: 'get_tree',
                    label: 'Get Tree',
                    detail: payload.path || 'workspace root',
                    icon: 'codicon-list-tree',
                    color: 'var(--vscode-charts-green)',
                    blockId: node.id,
                    payload,
                    isExecuted: !!isDone
                });
                return;
            }

            if (actionType === 'show_file') {
                const payload = JSON.parse(decodeURIComponent(node.dataset.payload || '{}'));
                const btn = node.querySelector('.exec-scouting-local-btn, .exec-scouting-reprompt-btn');
                const isDone = node.classList.contains('status-completed') || btn?.classList.contains('applied') || btn?.disabled;
                actions.push({
                    id: `show-file-${messageId}-${actionIndex}`,
                    index: actionIndex++,
                    type: 'show_file',
                    name: 'show_file',
                    label: `Show File: ${payload.path || ''}`,
                    detail: `${payload.path || ''} (${payload.expanded_symbols ? 'symbols+expand' : (payload.mode || 'full')})`,
                    icon: 'codicon-file-code',
                    color: 'var(--vscode-charts-blue)',
                    blockId: node.id,
                    payload,
                    isExecuted: !!isDone
                });
                return;
            }

            if (actionType === 'unmute' || node.classList.contains('unmute-files-block')) {
                const rawPaths = node.dataset.paths || node.dataset.payload;
                const paths = JSON.parse(decodeURIComponent(rawPaths || '[]'));
                if (Array.isArray(paths) && paths.length > 0) {
                    const unmuteBtn = node.querySelector('.unmute-btn');
                    const isDone = unmuteBtn?.classList.contains('applied') || unmuteBtn?.disabled;
                    actions.push({
                        id: `unmute-${messageId}-${actionIndex}`,
                        index: actionIndex++,
                        type: 'unmute',
                        name: 'unmute_files',
                        label: `Unmute Files (${paths.length})`,
                        detail: paths.join(', '),
                        icon: 'codicon-eye',
                        color: 'var(--vscode-charts-green)',
                        blockId: node.id,
                        payload: paths,
                        isExecuted: !!isDone
                    });
                }
                return;
            }

            if (actionType === 'mute' || actionType === 'remove_context') {
                const rawPaths = node.dataset.paths || node.dataset.payload;
                const paths = JSON.parse(decodeURIComponent(rawPaths || '[]'));
                if (Array.isArray(paths) && paths.length > 0) {
                    const btn = node.querySelector('.file-op-btn');
                    const isDone = btn?.classList.contains('applied') || btn?.disabled;
                    const isMute = actionType === 'mute';
                    actions.push({
                        id: `${actionType}-${messageId}-${actionIndex}`,
                        index: actionIndex++,
                        type: isMute ? 'mute' : 'remove_context',
                        name: isMute ? 'mute_files' : 'remove_files_from_context',
                        label: `${isMute ? 'Mute' : 'Remove'} Files (${paths.length})`,
                        detail: paths.join(', '),
                        icon: isMute ? 'codicon-eye-closed' : 'codicon-clear-all',
                        color: 'var(--vscode-charts-orange)',
                        blockId: node.id,
                        payload: paths,
                        isExecuted: !!isDone
                    });
                }
                return;
            }

            if (actionType === 'load_structure') {
                const raw = node.dataset.files || node.dataset.paths || node.dataset.payload;
                const files = raw ? JSON.parse(decodeURIComponent(raw)) : (node.dataset.path ? [node.dataset.path] : []);
                if (Array.isArray(files) && files.length > 0) {
                    const loadBtn = node.querySelector('.load-structure-btn');
                    const isDone = node.classList.contains('status-completed') || loadBtn?.classList.contains('applied');
                    actions.push({
                        id: `struct-${messageId}-${actionIndex}`,
                        index: actionIndex++,
                        type: 'load_structure',
                        name: 'load_structure',
                        label: `Load Structure (${files.length})`,
                        detail: files.join(', '),
                        icon: 'codicon-symbol-class',
                        color: 'var(--vscode-charts-blue)',
                        blockId: node.id,
                        payload: files,
                        isExecuted: !!isDone
                    });
                }
                return;
            }

            if (actionType === 'manage_symbols') {
                const payload = JSON.parse(decodeURIComponent(node.dataset.payload || '{}'));
                if (payload.path) {
                    const btn = node.querySelector('.exec-scouting-local-btn, .exec-scouting-reprompt-btn');
                    const isDone = node.classList.contains('status-completed') || btn?.classList.contains('applied') || btn?.disabled;
                    const symSummary = payload.mode
                        ? `mode=${payload.mode}`
                        : [
                            payload.activate?.length ? `+${payload.activate.join(',')}` : '',
                            payload.deactivate?.length ? `-${payload.deactivate.join(',')}` : ''
                        ].filter(Boolean).join(' ');
                    actions.push({
                        id: `manage-sym-${messageId}-${actionIndex}`,
                        index: actionIndex++,
                        type: 'manage_symbols',
                        name: 'manage_symbols',
                        label: `Manage Symbols: ${payload.path}`,
                        detail: `${payload.path}${symSummary ? ` (${symSummary})` : ''}`,
                        icon: 'codicon-symbol-structure',
                        color: 'var(--vscode-charts-purple, #9b59b6)',
                        blockId: node.id,
                        payload,
                        isExecuted: !!isDone
                    });
                }
                return;
            }

            if (actionType === 'show_symbol') {
                const btn = node.querySelector('.execute-sym-btn');
                const target = btn?.dataset.target || node.dataset.target || '';
                const rawSymbols = btn?.dataset.symbols || node.dataset.symbols;
                let symbolsList: string[] = [];
                if (rawSymbols) {
                    try { symbolsList = JSON.parse(decodeURIComponent(rawSymbols)); } catch { symbolsList = [rawSymbols]; }
                }
                const symbol = btn?.dataset.symbol || node.dataset.symbol || '';
                const symLabel = symbolsList.length > 0 ? symbolsList.join(', ') : symbol;
                const isDone = node.classList.contains('status-completed') || btn?.classList.contains('applied') || btn?.disabled;

                actions.push({
                    id: `sym-${messageId}-${actionIndex}`,
                    index: actionIndex++,
                    type: 'show_symbol',
                    name: 'show_symbol',
                    label: `Show Symbol: ${target}`,
                    detail: symLabel ? `${target} [${symLabel}]` : target,
                    icon: 'codicon-symbol-method',
                    color: 'var(--vscode-charts-orange)',
                    blockId: node.id,
                    payload: {
                        target,
                        symbol: symbol || (symbolsList.length === 1 ? symbolsList[0] : undefined),
                        symbols: symbolsList.length > 0 ? symbolsList : undefined
                    },
                    isExecuted: !!isDone
                });
                return;
            }

            if (actionType === 'peek') {
                const payload = JSON.parse(decodeURIComponent(node.dataset.payload || '[]'));
                const paths = Array.isArray(payload) ? payload.map((p: any) => typeof p === 'string' ? p : p.path).filter(Boolean) : [];
                const isDone = node.classList.contains('status-completed') || node.querySelector('.execute-peek-reprompt-btn')?.disabled;
                actions.push({
                    id: `peek-${messageId}-${actionIndex}`,
                    index: actionIndex++,
                    type: 'peek',
                    name: 'peek_files',
                    label: `Peek Files (${paths.length})`,
                    detail: paths.join(', '),
                    icon: 'codicon-eye',
                    color: 'var(--vscode-charts-green)',
                    blockId: node.id,
                    payload,
                    isExecuted: !!isDone
                });
                return;
            }

            if (actionType === 'read_full_file') {
                const payload = JSON.parse(decodeURIComponent(node.dataset.payload || '{}'));
                const btn = node.querySelector('.exec-scouting-local-btn, .exec-scouting-reprompt-btn');
                const isDone = node.classList.contains('status-completed') || btn?.classList.contains('applied') || btn?.disabled;
                actions.push({
                    id: `read-full-${messageId}-${actionIndex}`,
                    index: actionIndex++,
                    type: 'read_full_file',
                    name: 'read_full_file',
                    label: `Read File: ${payload.path || ''}`,
                    detail: payload.path || '',
                    icon: 'codicon-file-code',
                    color: 'var(--vscode-charts-green)',
                    blockId: node.id,
                    payload,
                    isExecuted: !!isDone
                });
                return;
            }

            if (actionType === 'read_external_file') {
                const payload = JSON.parse(decodeURIComponent(node.dataset.payload || '{}'));
                const btn = node.querySelector('.read-ext-reprompt-btn, .read-ext-local-btn');
                const isDone = node.classList.contains('status-completed') || btn?.classList.contains('applied');
                actions.push({
                    id: `read-ext-${messageId}-${actionIndex}`,
                    index: actionIndex++,
                    type: 'read_external_file',
                    name: 'read_external_file',
                    label: `Read External (${payload.path || 'list'})`,
                    detail: payload.path || 'List linked external files',
                    icon: 'codicon-link',
                    color: 'var(--vscode-charts-teal, #00b4d8)',
                    blockId: node.id,
                    payload,
                    isExecuted: !!isDone
                });
                return;
            }

            if (actionType === 'grep') {
                const payload = JSON.parse(decodeURIComponent(node.dataset.payload || '{}'));
                const btn = node.querySelector('.exec-scouting-local-btn, .exec-scouting-reprompt-btn');
                const isDone = node.classList.contains('status-completed') || btn?.classList.contains('applied') || btn?.disabled;
                actions.push({
                    id: `grep-${messageId}-${actionIndex}`,
                    index: actionIndex++,
                    type: 'grep',
                    name: 'grep',
                    label: `Grep: ${payload.pattern || ''}`,
                    detail: payload.path ? `"${payload.pattern}" in ${payload.path}` : `"${payload.pattern || ''}"`,
                    icon: 'codicon-search',
                    color: 'var(--vscode-charts-blue)',
                    blockId: node.id,
                    payload,
                    isExecuted: !!isDone
                });
                return;
            }

            if (actionType === 'unpack_directory') {
                const payload = JSON.parse(decodeURIComponent(node.dataset.payload || '{}'));
                const dirs = Array.isArray(payload.dirs) ? payload.dirs : [];
                const btn = node.querySelector('.exec-scouting-local-btn, .exec-scouting-reprompt-btn');
                const isDone = node.classList.contains('status-completed') || btn?.classList.contains('applied') || btn?.disabled;
                actions.push({
                    id: `unpack-${messageId}-${actionIndex}`,
                    index: actionIndex++,
                    type: 'unpack_directory',
                    name: 'unpack_directory',
                    label: `Unpack Directory (${dirs.length})`,
                    detail: dirs.join(', '),
                    icon: 'codicon-folder-opened',
                    color: 'var(--vscode-charts-blue)',
                    blockId: node.id,
                    payload,
                    isExecuted: !!isDone
                });
                return;
            }

            if (actionType === 'sparql' || node.classList.contains('sparql-block')) {
                const query = decodeURIComponent(node.dataset.query || '');
                const btn = node.querySelector('.run-local-sparql-btn, .run-reprompt-sparql-btn');
                const isDone = node.classList.contains('status-completed') || btn?.classList.contains('applied') || btn?.disabled;
                actions.push({
                    id: `sparql-${messageId}-${actionIndex}`,
                    index: actionIndex++,
                    type: 'sparql',
                    name: 'sparql',
                    label: 'SPARQL Query',
                    detail: query.split('\n')[0].trim().slice(0, 80),
                    icon: 'codicon-graph',
                    color: 'var(--vscode-charts-purple, #9b59b6)',
                    blockId: node.id,
                    payload: { query },
                    isExecuted: !!isDone
                });
                return;
            }

            if (actionType === 'load_knowledge' || node.classList.contains('load-knowledge-card')) {
                const secPath = node.dataset.path || '';
                const btn = node.querySelector('.btn-trigger-load-knowledge');
                const isDone = node.classList.contains('status-completed') || btn?.disabled;
                actions.push({
                    id: `load-kn-${messageId}-${actionIndex}`,
                    index: actionIndex++,
                    type: 'load_knowledge',
                    name: 'load_knowledge',
                    label: 'Load Knowledge',
                    detail: secPath,
                    icon: 'codicon-book',
                    color: 'var(--vscode-charts-blue)',
                    blockId: node.id,
                    payload: { path: secPath },
                    isExecuted: !!isDone
                });
                return;
            }

            if (actionType === 'run_tests') {
                const payload = JSON.parse(decodeURIComponent(node.dataset.payload || '{}'));
                const targets = Array.isArray(payload.targets) ? payload.targets : [];
                const btn = node.querySelector('.run-tests-reprompt-btn, .run-tests-local-btn');
                const isDone = node.classList.contains('status-completed') || btn?.classList.contains('applied');
                actions.push({
                    id: `run-tests-${messageId}-${actionIndex}`,
                    index: actionIndex++,
                    type: 'run_tests',
                    name: 'run_tests',
                    label: `Run Tests (${targets.join(', ')})`,
                    detail: `${payload.runner || 'auto'}: ${targets.join(', ')}`,
                    icon: 'codicon-beaker',
                    color: 'var(--vscode-charts-green)',
                    blockId: node.id,
                    payload,
                    isExecuted: !!isDone
                });
                return;
            }

            // Generic lollms_tool block
            const toolBtn = node.querySelector('[data-tool]');
            const toolName = node.dataset.toolName || toolBtn?.dataset.tool || 'unknown_tool';
            if (toolName === 'unknown_tool' && !toolBtn) return;

            let params: any = {};
            try {
                const rawParams = node.dataset.params || toolBtn?.dataset.params;
                if (rawParams) params = JSON.parse(rawParams);
            } catch {}

            let icon = 'codicon-tools';
            let color = 'var(--vscode-charts-orange)';
            if (toolName.includes('command') || toolName.includes('script') || toolName.includes('terminal')) {
                icon = 'codicon-terminal';
                color = 'var(--vscode-charts-red)';
            } else if (toolName.includes('search') || toolName.includes('scrape') || toolName.includes('web')) {
                icon = 'codicon-globe';
                color = 'var(--vscode-charts-blue)';
            } else if (toolName.includes('file')) {
                icon = 'codicon-file-code';
                color = 'var(--vscode-charts-green)';
            }

            let detail = '';
            if (params.command) detail = String(params.command);
            else if (params.query) detail = String(params.query);
            else if (params.path || params.file) detail = String(params.path || params.file);
            else if (params.url) detail = String(params.url);
            else {
                const entries = Object.entries(params).filter(([k]) => !k.startsWith('_'));
                detail = entries.slice(0, 2).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`).join(', ');
            }

            const isDone = (toolBtn?.disabled === true && (toolBtn?.classList.contains('applied') || toolBtn?.innerHTML.includes('check'))) ||
                           node.classList.contains('applied');

            actions.push({
                id: `tool-${messageId}-${actionIndex}`,
                index: actionIndex++,
                type: 'tool',
                name: toolName,
                label: toolName,
                detail: detail || 'Execute tool',
                icon,
                color,
                blockId: node.id,
                payload: { name: toolName, params },
                isExecuted: isDone
            });
        } catch {}
    });

    return actions;
}

export function syncToolsListRows(messageId: string) {
    if (!messageId) return;
    const wrapper = document.querySelector(`.message-wrapper[data-message-id='${messageId}']`);
    if (!wrapper) return;

    const pillsContainer = wrapper.querySelector(`#tools-pills-${messageId}`) as HTMLElement;
    const resultsList = wrapper.querySelector(`#tools-results-${messageId}`) as HTMLElement;
    if (!resultsList) return;

    const actions = getExecutableActionsForMessage(messageId);
    if (actions.length === 0) return;

    // Update count in header
    const countEl = wrapper.querySelector(`#tools-count-${messageId}`);
    if (countEl) countEl.textContent = `${actions.length} action${actions.length > 1 ? 's' : ''}`;

    // Render Pills
    if (pillsContainer) {
        pillsContainer.innerHTML = actions.map(act => `
            <div class="tool-pill" data-block-id="${act.blockId || ''}" style="cursor:pointer; display:inline-flex; align-items:center; gap:5px; padding:3px 8px; border-radius:4px; background:var(--vscode-editor-background); border:1px solid var(--vscode-widget-border); font-size:11px;" title="Click to scroll to this tool">
                <i class="codicon ${act.icon}" style="color:${act.color};"></i>
                <span style="font-weight:600;">${act.name}</span>
            </div>
        `).join('');

        pillsContainer.querySelectorAll('.tool-pill').forEach((pill: any) => {
            pill.onclick = (e: MouseEvent) => {
                e.stopPropagation();
                const bId = pill.dataset.blockId;
                if (bId) {
                    const block = document.getElementById(bId);
                    if (block) {
                        block.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        block.classList.add('flash-highlight');
                        setTimeout(() => block.classList.remove('flash-highlight'), 1200);
                    }
                }
            };
        });
    }

    // Render Rows in resultsList
    resultsList.innerHTML = actions.map(act => {
        const isDone = act.isExecuted;
        const stateClass = isDone ? 'status-success' : 'status-pending';

        return `
            <div class="tool-row ${stateClass}" 
                 id="tool-row-${messageId}-${act.index}" 
                 data-tool-idx="${act.index}" 
                 data-block-id="${act.blockId || ''}"
                 style="display:flex; align-items:center; gap:8px; padding:6px 10px; border-radius:4px; border:1px solid var(--vscode-widget-border); background:var(--vscode-editor-background); transition: background 0.15s, border-color 0.15s;">
                <span class="status-icon" style="width:16px; height:16px; display:inline-flex; align-items:center; justify-content:center; flex-shrink:0;">
                    ${isDone 
                        ? '<i class="codicon codicon-check" style="color:var(--vscode-charts-green)"></i>' 
                        : '<i class="codicon codicon-primitive-dot" style="opacity:0.5;"></i>'}
                </span>
                <span class="tool-order-num" style="font-size:10px; font-weight:700; opacity:0.65; flex-shrink:0;">${act.index + 1}.</span>
                <span class="tool-icon" style="flex-shrink:0;"><i class="codicon ${act.icon}" style="color:${act.color};"></i></span>
                <span class="tool-name clickable" title="Click to jump to block" style="font-weight:bold; font-size:11.5px; color:var(--vscode-textLink-foreground); cursor:pointer; flex-shrink:0;">
                    ${act.name}
                </span>
                <span class="tool-detail" title="${act.detail}" style="font-size:10.5px; opacity:0.8; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; flex:1; font-family:var(--vscode-editor-font-family, monospace);">
                    ${act.detail}
                </span>
                <button class="icon-btn tool-jump-btn" data-block-id="${act.blockId || ''}" title="Scroll to tool card in message" style="width:20px; height:20px; padding:0; flex-shrink:0;">
                    <i class="codicon codicon-link-external" style="font-size:11px;"></i>
                </button>
                <button class="code-action-btn secondary-btn tool-single-run-btn" data-tool-idx="${act.index}" ${isDone ? 'disabled' : ''} style="height:20px; font-size:9px; padding:0 6px; flex-shrink:0;">
                    <i class="codicon ${isDone ? 'codicon-check' : 'codicon-play'}"></i> ${isDone ? 'Done' : 'Run'}
                </button>
            </div>
        `;
    }).join('');

    // Wire up jump buttons
    resultsList.querySelectorAll('.tool-jump-btn, .tool-name').forEach((el: any) => {
        el.onclick = (e: MouseEvent) => {
            e.stopPropagation();
            const row = el.closest('.tool-row') as HTMLElement;
            const bId = row?.dataset.blockId;
            if (bId) {
                const targetEl = document.getElementById(bId);
                if (targetEl) {
                    targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    targetEl.classList.add('flash-highlight');
                    setTimeout(() => targetEl.classList.remove('flash-highlight'), 1200);
                }
            }
        };
    });

    // Wire up single run buttons
    resultsList.querySelectorAll('.tool-single-run-btn').forEach((btn: any) => {
        btn.onclick = (e: MouseEvent) => {
            e.stopPropagation();
            const idx = parseInt(btn.dataset.toolIdx, 10);
            const act = actions.find(a => a.index === idx);
            if (!act || act.isExecuted) return;

            btn.disabled = true;
            btn.innerHTML = '<span class="spinner" style="width:10px; height:10px; border-width:1.5px;"></span> Running...';

            const progressContainer = wrapper.querySelector(`#tools-progress-container-${messageId}`) as HTMLElement;
            const progressBar = wrapper.querySelector(`#tools-progress-bar-${messageId}`) as HTMLElement;
            if (progressContainer) progressContainer.style.display = 'block';
            if (progressBar) {
                progressBar.style.width = '0%';
                progressBar.style.background = 'var(--vscode-charts-purple, #9b59b6)';
            }

            vscode.postMessage({
                command: 'executeAllMessageActions',
                messageId,
                actions: [{
                    id: act.id,
                    index: act.index,
                    type: act.type,
                    name: act.name,
                    payload: act.payload,
                    blockId: act.blockId
                }]
            });
        };
    });

    // Check if all actions are executed to update main execute button
    const allDone = actions.length > 0 && actions.every(a => a.isExecuted);
    const execBtn = wrapper.querySelector(`#execute-all-actions-${messageId}`) as HTMLButtonElement;
    const badge = wrapper.querySelector(`#tools-status-badge-${messageId}`) as HTMLElement;
    if (allDone) {
        if (execBtn) {
            execBtn.disabled = true;
            execBtn.classList.remove('apply-btn');
            execBtn.classList.add('applied');
            execBtn.style.setProperty('background', 'var(--vscode-charts-green)', 'important');
            execBtn.innerHTML = `<span class="codicon codicon-check"></span> All Tools Executed (${actions.length})`;
        }
        if (badge) {
            badge.style.background = 'var(--vscode-charts-green)';
            badge.textContent = 'All Executed';
        }
        const bar = wrapper.querySelector(`#tools-progress-bar-${messageId}`) as HTMLElement;
        if (bar) {
            bar.style.width = '100%';
            bar.style.background = 'var(--vscode-charts-green)';
        }
    }
}

export interface PatchItem {
    id: string;
    blockIndex: number;
    hunkIndex?: number;
    path: string;
    label: string;
    content: string;
    type: 'replace' | 'file' | 'diff' | 'delete_code';
    blockId: string;
    isApplied: boolean;
    isExcluded?: boolean;
}

export function getPatchesForMessage(messageId: string): PatchItem[] {
    const patches: PatchItem[] = [];
    const wrapper = document.querySelector(`.message-wrapper[data-message-id='${messageId}']`);
    if (!wrapper) return patches;

    const appliedStateForMsg = state.appliedState?.[messageId] || {};
    const excludedSet = state.excludedPatches?.[messageId] || new Set<string>();
    const blocks = Array.from(new Set(wrapper.querySelectorAll('details.code-collapsible, .file-mutation-card')));

    blocks.forEach((block: any, idx: number) => {
        const isMutationCard = block.classList.contains('file-mutation-card');
        const bIdxAttr = block.dataset.blockIndex;
        let blockIndex = bIdxAttr !== undefined && bIdxAttr !== "" ? parseInt(bIdxAttr, 10) : idx;
        if (isNaN(blockIndex)) blockIndex = idx;

        const appliedHunks = appliedStateForMsg[blockIndex] || [];
        const isBlockFullyApplied = appliedHunks.includes(-1);

        if (isMutationCard) {
            const rawPath = block.dataset.path || "";
            const action = block.dataset.action || "write";
            const symbol = block.dataset.symbol || "";
            const rawCodeAttr = block.dataset.rawCode;
            const codeText = rawCodeAttr ? decodeURIComponent(rawCodeAttr) : (block.querySelector('pre code')?.textContent || "");
            const applyBtn = block.querySelector('.apply-mutation-btn, .apply-btn');
            const targetPath = (symbol && action !== 'patch' && action !== 'delete_code') ? `${rawPath}:${symbol}` : rawPath;
            const changeType: PatchItem['type'] = action === 'delete_code'
                ? 'delete_code'
                : ((action === 'patch' || codeText.includes('<<<<<<< SEARCH')) ? 'replace' : 'file');

            const hunkTabs = Array.from(block.querySelectorAll('.hunk-tab')) as HTMLElement[];
            if (hunkTabs.length > 1) {
                hunkTabs.forEach((tab: HTMLElement, hIdx: number) => {
                    const pane = block.querySelector(`.hunk-pane-${hIdx}`);
                    const hunkBtn = pane?.querySelector('.apply-btn');
                    const isHunkApplied = isBlockFullyApplied || appliedHunks.includes(hIdx) || 
                        tab.classList.contains('status-completed') || hunkBtn?.classList.contains('applied') || false;
                    const patchId = `${blockIndex}-${hIdx}`;

                    patches.push({
                        id: patchId,
                        blockIndex,
                        hunkIndex: hIdx,
                        path: targetPath,
                        label: `${rawPath} (Hunk ${hIdx + 1})`,
                        content: codeText,
                        type: changeType,
                        blockId: block.id,
                        isApplied: isHunkApplied,
                        isExcluded: excludedSet.has(patchId)
                    });
                });
            } else {
                const isApplied = isBlockFullyApplied || appliedHunks.length > 0 || applyBtn?.classList.contains('applied') || false;
                const patchId = `${blockIndex}-full`;
                patches.push({
                    id: patchId,
                    blockIndex,
                    hunkIndex: undefined,
                    path: targetPath,
                    label: action === 'delete_code'
                        ? `${rawPath} (Delete Code)`
                        : `${rawPath}${symbol ? ` (${symbol})` : ''}`,
                    content: codeText,
                    type: changeType,
                    blockId: block.id,
                    isApplied,
                    isExcluded: excludedSet.has(patchId)
                });
            }
            return;
        }

        // Markdown code blocks
        const idParts = block.id ? block.id.split('-') : [];
        if (idParts.length > 0) {
            const parsed = parseInt(idParts[idParts.length - 1], 10);
            if (!isNaN(parsed)) blockIndex = parsed;
        }

        const rawCode = block.dataset.rawCode || block.querySelector('pre code')?.textContent || "";
        const pathInp = block.querySelector('.path-editor-input') as HTMLInputElement;
        let path = (pathInp ? pathInp.value.trim() : '') || block.dataset.path || "";
        if (!path) {
            const labelEl = block.querySelector('.path-display-label, .summary-lang-label');
            if (labelEl) {
                const text = (labelEl.textContent || '').trim();
                const m = text.match(/([a-zA-Z0-9._\-\/]+\.[a-zA-Z0-9_\-]+)/);
                if (m) path = m[1];
            }
        }

        // Strictly ignore blocks without an explicit file path (do not treat "Block X" as a patch or file)
        if (!path || /^block\s+\d+$/i.test(path.trim())) {
            return;
        }

        const hunkTabs = Array.from(block.querySelectorAll('.hunk-tab')) as HTMLElement[];
        const hunkBubbles = Array.from(block.querySelectorAll('.aider-hunk-bubble'));

        if (hunkTabs.length > 1) {
            hunkTabs.forEach((tab: HTMLElement, hIdx: number) => {
                const pane = block.querySelector(`.hunk-pane-${hIdx}`);
                const hunkBtn = pane?.querySelector('.apply-btn');
                const isHunkApplied = isBlockFullyApplied || appliedHunks.includes(hIdx) || 
                    tab.classList.contains('status-completed') || hunkBtn?.classList.contains('applied') || false;
                const patchId = `${blockIndex}-${hIdx}`;

                patches.push({
                    id: patchId,
                    blockIndex,
                    hunkIndex: hIdx,
                    path,
                    label: `${path} (Hunk ${hIdx + 1})`,
                    content: rawCode,
                    type: 'replace',
                    blockId: block.id,
                    isApplied: isHunkApplied,
                    isExcluded: excludedSet.has(patchId)
                });
            });
        } else if (hunkBubbles.length > 0) {
            hunkBubbles.forEach((hunk: any, hIdx: number) => {
                const btn = hunk.querySelector('.apply-btn');
                const isHunkApplied = isBlockFullyApplied || appliedHunks.includes(hIdx) || btn?.classList.contains('applied') || false;
                const patchId = `${blockIndex}-${hIdx}`;

                patches.push({
                    id: patchId,
                    blockIndex,
                    hunkIndex: hIdx,
                    path,
                    label: `${path} (Hunk ${hIdx + 1})`,
                    content: rawCode,
                    type: 'replace',
                    blockId: block.id,
                    isApplied: isHunkApplied,
                    isExcluded: excludedSet.has(patchId)
                });
            });
        } else {
            const applyBtn = block.querySelector('.code-actions .apply-btn');
            const labelText = block.querySelector('.summary-lang-label span')?.textContent || "";
            const changeType = labelText.toLowerCase().includes('diff') ? 'diff' : 'file';
            const isApplied = isBlockFullyApplied || appliedHunks.length > 0 || applyBtn?.classList.contains('applied') || false;
            const patchId = `${blockIndex}-full`;

            patches.push({
                id: patchId,
                blockIndex,
                hunkIndex: undefined,
                path,
                label: path,
                content: rawCode,
                type: changeType,
                blockId: block.id,
                isApplied,
                isExcluded: excludedSet.has(patchId)
            });
        }
    });

    return patches;
}

export function gatherChangesFromBlocks(messageId: string, isUndo: boolean = false) {
    const patches = getPatchesForMessage(messageId);
    if (isUndo) {
        return patches.filter(p => p.isApplied).map(p => ({
            type: p.type,
            path: p.path,
            content: p.content,
            label: p.label,
            blockIndex: p.blockIndex,
            hunkIndex: p.hunkIndex,
            blockId: p.blockId
        }));
    } else {
        return patches.filter(p => !p.isApplied && !p.isExcluded).map(p => ({
            type: p.type,
            path: p.path,
            content: p.content,
            label: p.label,
            blockIndex: p.blockIndex,
            hunkIndex: p.hunkIndex,
            blockId: p.blockId
        }));
    }
}


export function addMessage(message: any, isFinal: boolean = true, options?: { skipScroll?: boolean }) {
    if (dom.welcomeMessage) {
        dom.welcomeMessage.style.display = 'none';
    }

    const content = typeof message.content === 'string' ? message.content : "";

    // DETECTOR: Identify PURELY technical messages to un-wrap them.
    const technicalPatterns = [
        '<agent_task', 
        '<milestone', 
        '<project_memory', 
        '<git_event', 
        '<lollms_form',
        '<builder_report'
    ];

    const trimmedContent = content.trim();
    const isPurelyTechnical = technicalPatterns.some(p => {
        return trimmedContent.startsWith(p) && (trimmedContent.endsWith('/>') || trimmedContent.endsWith('>') || trimmedContent.includes('</'));
    }) && !trimmedContent.match(/^[a-zA-Z0-9]/);

    if (message.role === 'system' && content.startsWith('Attached file:')) {
        addAttachment(message);
    } else if (options?.skipScroll) {
        addChatMessage(message, isFinal, isPurelyTechnical);
    } else {
        // Prevent layout shifts during appending: batch scroll metrics
        const wasAtBottom = dom.messagesDiv && (dom.messagesDiv.scrollHeight - dom.messagesDiv.scrollTop - dom.messagesDiv.clientHeight < 40);
        addChatMessage(message, isFinal, isPurelyTechnical);
        if (wasAtBottom && dom.messagesDiv) {
            scrollMessagesToBottom(dom.messagesDiv);
        }
    }
}

function addAttachment(message: any) {
    if (!dom.attachmentsContainer) return;
    const wrapper = dom.attachmentsContainer.closest('.special-zone-message');
    if (wrapper) (wrapper as HTMLElement).style.display = 'flex';

    const data = message.attachmentData || {};
    const fileName = data.name || 'Unknown File';
    const textContent = data.text || '';
    const images = data.images || [];

    const details = document.createElement('details');
    details.className = 'attachment-item-details';
    details.dataset.messageId = message.id;

    // Create an interleaved preview: Images first as a gallery, then searchable text.
    // If the data contains page-markers, we could interleave precisely. 
    // For now, we provide a structured document view.
    const summaryEl = document.createElement('summary');
    summaryEl.className = 'attachment-item-summary';
    
    const isPdf = fileName.toLowerCase().endsWith('.pdf');
    const icon = isPdf ? 'codicon-file-pdf' : 'codicon-file-binary';

    summaryEl.innerHTML = `
        <div class="attachment-info">
            <span class="codicon ${icon}"></span> 
            <span style="font-weight: 600;">${fileName}</span>
            <span class="generation-stats" style="margin-left:10px; opacity:0.7;">Imported Data</span>
        </div>
        <div class="attachment-controls">
            <button class="remove-attachment-btn" title="Delete from Chat"><i class="codicon codicon-trash"></i></button>
        </div>
    `;

    // --- UPDATED IMAGE GALLERY RENDERING ---
    let bodyHtml = `<div class="attachment-content">`;
    
    if (images && images.length > 0) {
        const imageCards = images.map((img: any) => {
            const src = img.data.startsWith('data:') ? img.data : `data:image/png;base64,${img.data}`;
            return `
                <div class="staged-image-card" style="background-image: url(${src}); cursor: pointer;" 
                     onclick="(window.openSovereignZoom || window.openImageZoom)('${src}')" title="Click to view full screen">
                </div>`;
        }).join('');

        bodyHtml += `
            <div style="margin-bottom: 15px;">
                <div style="font-size: 10px; font-weight: 800; opacity: 0.6; margin-bottom: 8px; text-transform: uppercase; letter-spacing: 0.5px;">
                    <i class="codicon codicon-device-camera"></i> Extracted Pages/Visuals (${images.length})
                </div>
                <div class="image-grid">
                    ${imageCards}
                </div>
            </div>`;
    }

    if (textContent && textContent.trim().length > 0) {
        bodyHtml += `
            <div style="font-size: 10px; font-weight: 800; opacity: 0.5; margin-bottom: 5px; text-transform: uppercase;">Extracted Text Content</div>
            <div class="markdown-body" style="font-size: 12px; line-height: 1.6; max-height: 400px; overflow-y: auto; padding: 12px; background: var(--vscode-editor-background); border: 1px solid var(--vscode-widget-border); border-radius: 4px;">
                ${sanitizer.sanitize(marked.parse(textContent) as string)}
            </div>`;
    }
    
    bodyHtml += `</div>`;

    details.innerHTML = bodyHtml;
    
    details.prepend(summaryEl);

    summaryEl.querySelector('.remove-attachment-btn')?.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        vscode.postMessage({ command: 'requestDeleteMessage', messageId: message.id });
    });

    dom.attachmentsContainer.appendChild(details);
    
    const count = dom.attachmentsContainer.children.length;
    const headerTitle = wrapper?.querySelector('.role-name');
    if(headerTitle) headerTitle.textContent = `Attached Files (${count})`;
}

function addChatMessage(message: any, isFinal: boolean = true, isTechnical: boolean = false) {
    const { role, id, content: rawContent, startTime, model, personalityName } = message;
    
    if (!dom.chatMessagesContainer) return;

    const existingWrapper = dom.chatMessagesContainer.querySelector(`.message-wrapper[data-message-id='${id}']`);
    if (existingWrapper) {
        renderMessageContent(id, rawContent, isFinal);
        return;
    }

    const messageWrapper = document.createElement('div');
    messageWrapper.className = 'message-wrapper';
    messageWrapper.dataset.messageId = id;
    if (message.isPastedAsAi || (role === 'assistant' && !personalityName?.includes('Librarian'))) {
        messageWrapper.dataset.pastedAsAi = 'true';
    }
    if (startTime) messageWrapper.dataset.startTime = startTime;
    if (model) messageWrapper.dataset.model = model;
    if (personalityName) messageWrapper.dataset.personalityName = personalityName;
    if (message.personalityId) messageWrapper.dataset.personalityId = message.personalityId;
    if (Array.isArray(message.thinkDurations)) messageWrapper.dataset.thinkDurations = JSON.stringify(message.thinkDurations);

    const caps = state.capabilities || { agentMode: false, dynamicMode: false };
    const isAgent = caps.agentMode === true;
    const isDynamic = caps.dynamicMode === true && !isAgent;
    const isAssistant = !isAgent && !isDynamic;

    let modeClass = "";
    if (role === 'assistant') {
        if (isAgent) modeClass = "agent-mode-message";
        else if (isDynamic) modeClass = "dynamic-mode-message";
        else modeClass = "assistant-mode-message";
    }

    // Internal in-loop tool observations are injected as role:'user' turns (id prefix
    // sparse_obs_/sparse_end_/sparse_fail_). They are harness plumbing, NOT user input:
    // render them as a compact internal observation card so no "You"/avatar/"user" label leaks.
    const isInternalObservation = !!(id && /^sparse_(?:obs|end|fail)_/.test(String(id)))
        || (role === 'user' && typeof rawContent === 'string' && /^### BATCH EXECUTION RESULTS\b/.test(rawContent.trim()));

    // Internal loop-injected tool observation turns ("### BATCH EXECUTION RESULTS ...")
    // are harness plumbing, NOT user input. Render them as a compact internal
    // card (no avatar, no "You" label, no user bubble styling).
    const isToolObservationTurn = typeof id === 'string' && /^sparse_obs_/.test(id);

    const messageDiv = document.createElement('div');
    messageDiv.className = `message ${role}-message ${modeClass} ${isTechnical ? 'technical-event' : ''}${isToolObservationTurn ? ' tool-observation-message' : ''}`;
    messageDiv.dataset.originalContent = JSON.stringify(rawContent);
    if (isInternalObservation) messageDiv.dataset.internalObservation = 'true';

    const avatarDiv = document.createElement('div');
    avatarDiv.className = 'message-avatar';

    if (isInternalObservation) {
        // No avatar for internal harness observations.
        avatarDiv.style.display = 'none';
    } else if (role === 'user') {
        avatarDiv.innerHTML = '<span class="codicon codicon-account"></span>';
    } else if (role === 'system') {
        avatarDiv.innerHTML = '<span class="codicon codicon-warning" style="color:var(--vscode-charts-red)"></span>';
    } else if (isAgent) {
        avatarDiv.innerHTML = '<span class="codicon codicon-robot" style="color:var(--vscode-charts-red)"></span>';
    } else if (isDynamic) {
        avatarDiv.innerHTML = '<span class="codicon codicon-circuit-board" style="color:var(--vscode-charts-orange)"></span>';
    } else {
        const pId = message.personalityId || messageWrapper.dataset.personalityId;
        const pName = personalityName || messageWrapper.dataset.personalityName;
        const currentP = (window as any).state?.personalities?.find((p: any) => p && (p.id === pId || p.name === pName));
        if (currentP && currentP.icon) {
            avatarDiv.innerHTML = `<img src="${currentP.icon}" style="width: 100%; height: 100%; border-radius: 4px; object-fit: contain;" alt="${currentP.name}" />`;
            avatarDiv.style.backgroundColor = 'transparent';
            avatarDiv.style.border = 'none';
        } else {
            avatarDiv.innerHTML = '<span class="codicon codicon-hubot" style="color:var(--vscode-textLink-foreground)"></span>';
        }
    }

    // Observation turns carry no avatar (they are not a participant).
    if (!isToolObservationTurn) {
        messageDiv.appendChild(avatarDiv);
    }

    const bodyDiv = document.createElement('div');
    bodyDiv.className = 'message-body';
    messageDiv.appendChild(bodyDiv);

    messageWrapper.appendChild(messageDiv);

    const insertionControls = document.getElementById('message-insertion-controls');
    if (insertionControls) {
        dom.chatMessagesContainer.insertBefore(messageWrapper, insertionControls);
    } else {
        dom.chatMessagesContainer.appendChild(messageWrapper);
    }

    let isWaiting = false;
    const isEmptyContent = !rawContent || (typeof rawContent === 'string' && rawContent.trim() === '');
    if (role === 'assistant' && isEmptyContent) {
        state.streamingMessages[id] = { buffer: '', timer: null };
        isWaiting = true;
    }

    // Render shell structure (header, actions, .message-content) and content synchronously
    renderAssistantMessage(id, rawContent, isFinal);

    if (isWaiting && role === 'assistant') {
        const contentDiv = messageDiv.querySelector('.message-content');
        if (contentDiv && !contentDiv.querySelector('.waiting-animation')) {
            contentDiv.innerHTML = `
                <div class="waiting-animation" style="display:flex; align-items:center; gap:10px; opacity:0.95; padding:6px 0;">
                    <div class="lollms-spinner" style="flex-shrink:0;"></div>
                    <span class="thinking-text" style="font-style:italic; font-size:12px;">Thinking...</span>
                </div>
            `;
        }
    }
}

const renderDataBriefing = (briefing: string) => {
    const raw = (briefing || "").trim();
    if (!raw) return "";
    try {
        if (!raw.startsWith('{')) {
            return sanitizer.sanitize(marked.parse(raw) as string, SANITIZE_CONFIG);
        }
        const entries = JSON.parse(raw);
        const keys = Object.keys(entries);
        if (keys.length === 0) return "";
        const md = keys.map(id => `**[${id.replace(/_/g, ' ').toUpperCase()}]**\n${entries[id]}`).join('\n\n');
        return sanitizer.sanitize(marked.parse(md) as string, SANITIZE_CONFIG);
    } catch { return sanitizer.sanitize(raw); }
};


function formatTimeAgo(timestamp?: number): string {
    if (!timestamp || timestamp <= 0) return '';
    const now = Date.now();
    const diff = now - timestamp;
    if (diff < 0) return 'just now';
    const seconds = Math.floor(diff / 1000);
    if (seconds < 60) return `${seconds}s ago`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    if (days < 30) return `${days}d ago`;
    return new Date(timestamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

// --- presenters/ContextPresenter.ts ---
// Structural layout generator decoupled from visual rendering nodes & interactive binders.
export class ContextPresenter {
    public static renderModelSelectorBadge(currentModel: string, models: any[]): string {
        let displayLabel = currentModel;
        if (currentModel && currentModel.includes('::')) {
            const parts = currentModel.split('::');
            displayLabel = `${parts[1]} [${parts[0]}]`;
        }
        const matched = (models || []).find(m => m.id === currentModel || (m.id && m.id.split('::')[1] === currentModel));
        const hasVision = matched?.hasVision || (matched?.id && /vision|-vl|_vl|-v|_v|4v|5v|visual|multimodal|llava|bakllava|minicpm|mplug|internvl|cogvlm|pixtral|gpt-4o|gpt-4-turbo|gpt-4-vision|gpt-4\.1|gpt-4\.5|gpt-5|claude-3|claude-4|claude-(?:sonnet|opus|haiku)-4|gemini|omni|gemma-?3|gemma-?4|llama-?4|qwen3\.5|qwen-3\.5|qvq/i.test(matched.id));
        const visionIcon = hasVision ? `<span class="codicon codicon-eye" title="Vision Supported" style="color:var(--vscode-charts-green); margin-right: 4px; font-size: 13px;"></span>` : '';
        return `
        <div class="badge-wrapper" style="position: relative;">
            <span id="hud-model-badge" class="mode-badge model clickable" title="Active Model: ${currentModel}${hasVision ? ' (Vision Supported)' : ''}. Click to select across all server bindings.">
                <span class="codicon codicon-hubot"></span> ${visionIcon}<span class="badge-label">${displayLabel}</span>
            </span>
            <div id="hud-model-menu" class="custom-menu hidden"></div>
        </div>`;
    }

    public static renderFileList(
        list: (string | { path: string, bytes?: number, tokens?: number, state?: string, mtime?: number, isUnloaded?: boolean })[], 
        emptyMsg: string, 
        allowSummarize: boolean = false,
        fileTokensMap: Record<string, number> = {},
        sortOrder: 'heavy-to-light' | 'light-to-heavy' | 'name' | 'modified' | 'tree' | 'visible-first' | 'muted-first' = 'heavy-to-light',
        mutedFiles: string[] = [],
        options?: { isInlineBulkMode?: boolean; workspaceFiles?: string[]; showUnloaded?: boolean; filterQuery?: string }
    ): string {
        const registry = (window as any).lazyFilesRegistry;
        const mtimeMap = (state as any).fileMtimeMap || {};
        // Sparse Mode omits preloaded tree/files (append-only scouting); every loaded
        // file is treated as muted and file-mutation controls are hidden.
        const sparseMode = state.capabilities?.sparseMode === true;

        const isPathMuted = (p: string) => {
            return mutedFiles.some((m: string) => areFilesMatching(m, p));
        };

        // Normalize and deduplicate list items to objects with byte sizes, mtime, and approximate token conversions
        const normalizedMap = new Map<string, { path: string; fileName: string; dirName: string; bytes: number; tokens: number; mtime: number; state: any; symbols?: string[]; isMuted: boolean; isUnloaded: boolean }>();
        for (const item of (list || [])) {
            const rawPath = (typeof item === 'string' ? item : (item?.path || '')).replace(/\\/g, '/').trim();
            if (!rawPath) continue;
            const regItem = registry?.get(rawPath);
            const isUnloaded = typeof item === 'object' && item !== null ? !!item.isUnloaded : false;
            const isMuted = sparseMode ? true : (!isUnloaded && isPathMuted(rawPath));

            let bytes = 0;
            let tokens = 0;
            let mtime = 0;
            let fileState = undefined;
            let symbols: string[] | undefined = undefined;

            if (typeof item === 'object' && item !== null) {
                fileState = item.state;
                if (Array.isArray((item as any).symbols)) symbols = (item as any).symbols;
                if (typeof item.bytes === 'number' && item.bytes > 0) bytes = item.bytes;
                if (typeof item.tokens === 'number' && item.tokens > 0) tokens = item.tokens;
                if (typeof (item as any).mtime === 'number') mtime = (item as any).mtime;
            }

            if (regItem && typeof regItem === 'object') {
                if (bytes === 0 && typeof regItem.bytes === 'number' && regItem.bytes > 0) bytes = regItem.bytes;
                if (tokens === 0 && typeof regItem.tokens === 'number' && regItem.tokens > 0) tokens = regItem.tokens;
                if (mtime === 0 && typeof (regItem as any).mtime === 'number') mtime = (regItem as any).mtime;
                if (!fileState) fileState = regItem.state;
                if (!symbols && Array.isArray(regItem.symbols)) symbols = regItem.symbols;
            }

            if (tokens === 0 && fileTokensMap[rawPath]) {
                tokens = fileTokensMap[rawPath];
            }

            if (mtime === 0 && mtimeMap[rawPath]) {
                mtime = mtimeMap[rawPath];
            }

            if (bytes === 0 && tokens > 0) {
                bytes = Math.round(tokens * 3.5);
            } else if (tokens === 0 && bytes > 0) {
                tokens = Math.max(1, Math.ceil(bytes / 3.5));
            }

            const fileName = rawPath.split('/').pop() || rawPath;
            const dirName = rawPath.includes('/') ? rawPath.substring(0, rawPath.lastIndexOf('/')) : '';
            const dedupeKey = rawPath.replace(/^\.?\/+/, '').toLowerCase();

            const existing = normalizedMap.get(dedupeKey);
            if (existing) {
                existing.bytes = Math.max(existing.bytes, bytes);
                existing.tokens = Math.max(existing.tokens, tokens);
                existing.mtime = Math.max(existing.mtime, mtime);
                existing.isMuted = existing.isMuted || isMuted;
                existing.isUnloaded = existing.isUnloaded && isUnloaded;
                if (fileState) existing.state = fileState;
                if (symbols && symbols.length > 0) existing.symbols = symbols;
            } else {
                normalizedMap.set(dedupeKey, { path: rawPath, fileName, dirName, bytes, tokens, mtime, state: fileState, symbols, isMuted, isUnloaded });
            }
        }

        // Efficiently inject unloaded workspace files when toggled ON or when user is actively searching
        const filterQ = (options?.filterQuery || '').trim();
        const includeUnloaded = !!options?.showUnloaded || filterQ.length > 0;
        let truncatedUnloadedCount = 0;
        if (includeUnloaded && Array.isArray(options?.workspaceFiles) && options!.workspaceFiles.length > 0) {
            const MAX_UNLOADED_RENDER = filterQ.length > 0 ? 100 : 150;
            const matcher = filterQ.length > 0 ? createFilePatternMatcher(filterQ) : null;
            let addedUnloaded = 0;
            for (const wp of options!.workspaceFiles) {
                const rawPath = String(wp || '').replace(/\\/g, '/').trim();
                if (!rawPath) continue;
                const dedupeKey = rawPath.replace(/^\.?\/+/, '').toLowerCase();
                if (normalizedMap.has(dedupeKey)) continue;
                const fileName = rawPath.split('/').pop() || rawPath;
                if (matcher && !matcher(rawPath, fileName)) continue;
                if (addedUnloaded >= MAX_UNLOADED_RENDER) {
                    truncatedUnloadedCount++;
                    continue;
                }
                const dirName = rawPath.includes('/') ? rawPath.substring(0, rawPath.lastIndexOf('/')) : '';
                normalizedMap.set(dedupeKey, {
                    path: rawPath,
                    fileName,
                    dirName,
                    bytes: 0,
                    tokens: 0,
                    mtime: 0,
                    state: 'unloaded',
                    isMuted: false,
                    isUnloaded: true
                });
                addedUnloaded++;
            }
        }

        const normalized = Array.from(normalizedMap.values());
        if (normalized.length === 0) return `<div class="empty-context-msg">${emptyMsg}</div>`;

        const showCheckbox = options?.isInlineBulkMode !== undefined ? options.isInlineBulkMode : !!(state as any).isInlineBulkMode;

        const renderFileItemRow = (item: typeof normalized[0], isTree: boolean = false): string => {
            const f = item.path;
            const isUnloaded = item.isUnloaded;
            const isMuted = item.isMuted;
            const isDefOnly = !isUnloaded && (item.state === 'definitions-only' || item.state === 'structure' || item.state === 'definitions');
            const bytes = item.bytes || 0;
            const tokens = item.tokens || (bytes > 0 ? Math.ceil(bytes / 3.5) : 0);
            const mtime = item.mtime || 0;
            const fileName = item.fileName;
            const dirName = item.dirName;

            let formattedBytes = `${bytes} B`;
            if (bytes >= 1024 * 1024) {
                formattedBytes = `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
            } else if (bytes >= 1024) {
                formattedBytes = `${(bytes / 1024).toFixed(1)} KB`;
            }

            const displayTok = tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : `${tokens}`;
            const weightClass = isMuted ? 'weight-muted' : (isDefOnly ? 'weight-medium' : (bytes >= 35000 ? 'weight-heavy' : (bytes >= 10000 ? 'weight-medium' : 'weight-light')));
            const tokenBadge = isUnloaded
                ? `<span class="file-token-badge weight-muted" style="opacity: 0.7; border-style: dashed;" title="Not loaded in context">[UNLOADED]</span>`
                : (isMuted
                ? (sparseMode
                    ? `<span class="file-token-badge weight-muted" title="Sparse Mode: files stay muted (use get_tree / show_file)">${formattedBytes} [MUTED]</span>`
                    : `<span class="file-token-badge weight-muted clickable-unmute-pill" data-path="${f}" title="Click to unmute and activate full content [C]">${formattedBytes} [MUTED]</span>`)
                : (isDefOnly
                    ? `<span class="file-token-badge weight-medium clickable-unmute-pill" data-path="${f}" style="border-color: var(--vscode-charts-blue); color: var(--vscode-charts-blue);" title="Click to upgrade to full code [C]">[STRUCTURE] ${formattedBytes} (~${displayTok} tok)</span>`
                    : `<span class="file-token-badge ${weightClass}" title="Size: ${bytes.toLocaleString()} bytes (~${tokens.toLocaleString()} tokens)">${formattedBytes} (~${displayTok} tok)</span>`));

            const timeStr = formatTimeAgo(mtime);
            const timeBadge = (mtime > 0 && timeStr)
                ? `<span class="file-token-badge file-mtime-badge" style="opacity: 0.75; font-size: 9px;" title="Last Modified: ${new Date(mtime).toLocaleString()}"><i class="codicon codicon-history" style="font-size:9px;"></i> ${timeStr}</span>`
                : '';

            const currentFileState = isUnloaded ? 'unloaded' : (isMuted ? 'muted' : (isDefOnly ? 'definitions-only' : 'included'));
            const stateColor = currentFileState === 'included'
                ? 'var(--vscode-charts-green)'
                : (currentFileState === 'definitions-only'
                    ? 'var(--vscode-charts-blue)'
                    : (currentFileState === 'muted' ? 'var(--vscode-charts-orange)' : 'var(--vscode-descriptionForeground)'));

            return `
            <li class="context-item ${isMuted ? 'file-muted' : ''} ${isDefOnly ? 'file-def-only' : ''} ${isUnloaded ? 'file-unloaded' : ''}" style="flex-direction: column; align-items: stretch; gap: 4px; ${isUnloaded ? 'opacity: 0.72;' : ''}" data-path="${f}" data-unloaded="${isUnloaded ? 'true' : 'false'}" title="${f}">
                <div style="display:flex; align-items:center; width:100%; gap: 4px;" title="${f}">
                    ${showCheckbox ? `<input type="checkbox" class="inline-file-check" data-path="${f}" style="margin: 0 4px 0 0; cursor: pointer; flex-shrink: 0;" title="Select ${fileName} for bulk action">` : ''}
                    ${sparseMode ? `<span class="file-token-badge weight-muted" title="Sparse Mode: files cannot be loaded into context" style="border-style: dashed;"><span class="codicon codicon-eye-closed" style="font-size:11px;"></span> Muted [M]</span>` : `<select class="file-state-select" data-path="${f}" title="Change file context state" style="height: 20px; font-size: 10px; padding: 0 4px; background: var(--vscode-dropdown-background); color: ${stateColor}; border: 1px solid var(--vscode-dropdown-border); border-radius: 3px; cursor: pointer; flex-shrink: 0; font-weight: 600;">
                        <option value="included" ${currentFileState === 'included' ? 'selected' : ''}>Full [C]</option>
                        <option value="definitions-only" ${currentFileState === 'definitions-only' ? 'selected' : ''}>Structure [D]</option>
                        <option value="muted" ${currentFileState === 'muted' ? 'selected' : ''}>Muted [M]</option>
                        <option value="unloaded" ${currentFileState === 'unloaded' ? 'selected' : ''}>Unloaded</option>
                    </select>`}
                    ${currentFileState === 'definitions-only' ? (() => {
                        const hasActiveSymbols = Array.isArray(item.symbols) && item.symbols.length > 0;
                        const symColor = hasActiveSymbols ? 'var(--vscode-charts-green)' : 'var(--vscode-foreground)';
                        const symOpacity = hasActiveSymbols ? '1' : '0.65';
                        const symTitle = hasActiveSymbols
                            ? `Structure Selection Studio (${item.symbols!.length} symbol(s) unmuted)`
                            : 'Structure Selection Studio: Select which symbols to expand vs collapse';
                        return `
                    <button class="edit-file-structure-btn" data-path="${f}" title="${symTitle}" style="background: transparent; border: none; cursor: pointer; padding: 2px 4px; display: inline-flex; align-items: center; gap: 3px; justify-content: center; color: ${symColor}; opacity: ${symOpacity}; transition: all 0.15s ease; flex-shrink: 0;">
                        <span class="codicon codicon-list-filter"></span>${hasActiveSymbols ? `<span style="font-size: 9.5px; font-weight: 700;">${item.symbols!.length}</span>` : ''}
                    </button>`;
                    })() : ''}
                    <div class="file-row-main" data-path="${f}" style="flex: 1; min-width: 0; display: flex; align-items: center; gap: 6px; cursor: pointer;" title="${f}">
                        <span class="codicon ${!isProjectFile(f) ? 'codicon-link' : 'codicon-file'}" style="flex-shrink: 0; ${!isProjectFile(f) ? 'color: var(--vscode-charts-teal, #00b4d8);' : ''}"></span>
                        <span class="path-text file-open-link" style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; font-weight: 600; font-size: 11px;" title="${f}">${fileName}</span>
                        ${(!isTree && dirName) ? `<span class="dir-text" style="font-size: 9px; opacity: 0.55; margin-right: 4px; max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${f}">${dirName}</span>` : ''}
                        ${!isProjectFile(f) ? '<span class="file-token-badge weight-light" style="font-size: 8.5px; padding: 1px 4px; color: var(--vscode-charts-teal, #00b4d8); border-color: rgba(0, 180, 216, 0.4);" title="External reference document (Read-Only)">REF</span>' : ''}
                        ${timeBadge}
                        ${tokenBadge}
                    </div>
                    <div style="display:flex; gap:2px; flex-shrink:0;">
                        ${allowSummarize && !isUnloaded ? `
                        <button class="summarize-context-btn" data-value="${f}" title="Synthesize / Clean / Summarize">
                            <span class="codicon codicon-wand"></span>
                        </button>` : ''}
                        <button class="open-context-btn" data-value="${f}" title="Open File in New Editor Tab">
                            <span class="codicon codicon-edit"></span>
                        </button>
                        ${!isUnloaded ? `
                        <button class="remove-context-btn" data-type="file" data-value="${f}" title="Unload / Remove from context">
                            <span class="codicon codicon-close"></span>
                        </button>` : ''}
                    </div>
                </div>
            </li>`;
        };

        // ── 1. BY FOLDER (TREE VIEW) ──────────────────────────────────────────
        if (sortOrder === 'tree') {
            interface TreeDir {
                name: string;
                fullPath: string;
                subDirs: Map<string, TreeDir>;
                files: typeof normalized;
            }

            const rootDir: TreeDir = {
                name: '',
                fullPath: '',
                subDirs: new Map(),
                files: []
            };

            normalized.forEach(item => {
                const parts = item.path.split('/');
                if (parts.length === 1) {
                    rootDir.files.push(item);
                } else {
                    let curr = rootDir;
                    for (let i = 0; i < parts.length - 1; i++) {
                        const seg = parts[i];
                        if (!curr.subDirs.has(seg)) {
                            curr.subDirs.set(seg, {
                                name: seg,
                                fullPath: parts.slice(0, i + 1).join('/'),
                                subDirs: new Map(),
                                files: []
                            });
                        }
                        curr = curr.subDirs.get(seg)!;
                    }
                    curr.files.push(item);
                }
            });

            const renderTreeDir = (dir: TreeDir): string => {
                let html = '';
                const sortedSubDirs = Array.from(dir.subDirs.values()).sort((a, b) => a.name.localeCompare(b.name));

                sortedSubDirs.forEach(sub => {
                    const countFiles = (d: TreeDir): number => d.files.length + Array.from(d.subDirs.values()).reduce((sum, sd) => sum + countFiles(sd), 0);
                    const countTokens = (d: TreeDir): number => d.files.reduce((sum, f) => sum + f.tokens, 0) + Array.from(d.subDirs.values()).reduce((sum, sd) => sum + countTokens(sd), 0);
                    const totalCount = countFiles(sub);
                    const totalTokens = countTokens(sub);
                    const tokDisplay = totalTokens >= 1000 ? `${(totalTokens / 1000).toFixed(1)}k` : `${totalTokens}`;

                    // Collect all files in this directory subtree
                    const getAllSubFiles = (d: TreeDir): typeof normalized => {
                        return [...d.files, ...Array.from(d.subDirs.values()).flatMap(getAllSubFiles)];
                    };
                    const allSubFiles = getAllSubFiles(sub);
                    const mutedSubCount = allSubFiles.filter(f => f.isMuted).length;
                    const unloadedSubCount = allSubFiles.filter(f => f.isUnloaded).length;
                    const defOnlySubCount = allSubFiles.filter(f => !f.isUnloaded && !f.isMuted && (f.state === 'definitions-only' || f.state === 'structure' || f.state === 'definitions')).length;
                    const fullSubCount = allSubFiles.length - mutedSubCount - unloadedSubCount - defOnlySubCount;

                    const isAllMuted = allSubFiles.length > 0 && mutedSubCount === allSubFiles.length;
                    const isSomeMuted = mutedSubCount > 0 && !isAllMuted;

                    let folderState: 'included' | 'definitions-only' | 'muted' | 'unloaded' | 'mixed' = 'mixed';
                    if (allSubFiles.length > 0) {
                        if (fullSubCount === allSubFiles.length) folderState = 'included';
                        else if (defOnlySubCount === allSubFiles.length) folderState = 'definitions-only';
                        else if (mutedSubCount === allSubFiles.length) folderState = 'muted';
                        else if (unloadedSubCount === allSubFiles.length) folderState = 'unloaded';
                    }

                    const folderStateColor = folderState === 'included'
                        ? 'var(--vscode-charts-green)'
                        : (folderState === 'definitions-only'
                            ? 'var(--vscode-charts-blue)'
                            : (folderState === 'muted' ? 'var(--vscode-charts-orange)' : 'var(--vscode-descriptionForeground)'));

                    const encodedSubPaths = encodeURIComponent(JSON.stringify(allSubFiles.map(f => f.path)));
                    const hasSubfolders = sub.subDirs.size > 0;

                    html += `
                    <details class="context-tree-folder ${isAllMuted ? 'folder-muted' : (isSomeMuted ? 'folder-partially-muted' : '')}" open style="margin-bottom: 4px; border: 1px solid var(--vscode-widget-border); border-radius: 4px; background: rgba(0,0,0,0.06);" data-folder="${sub.fullPath}">
                        <summary style="padding: 3px 6px; cursor: pointer; font-size: 11px; font-weight: 700; display: flex; align-items: center; gap: 6px; user-select: none; background: var(--vscode-editor-inactiveSelectionBackground); border-radius: 3px;">
                            ${showCheckbox ? `<input type="checkbox" class="inline-folder-check" data-paths="${encodedSubPaths}" style="cursor: pointer; margin: 0 2px 0 0;" title="Select/Deselect all files in ${sub.name}">` : ''}
                            ${sparseMode ? `<span class="file-token-badge weight-muted" title="Sparse Mode: files stay muted" style="border-style: dashed;"><span class="codicon codicon-eye-closed" style="font-size:11px;"></span> Muted [M]</span>` : `<select class="folder-state-select" data-folder="${sub.fullPath}" data-paths="${encodedSubPaths}" title="Change context state for all ${allSubFiles.length} file(s) in ${sub.name}" style="height: 20px; font-size: 10px; padding: 0 4px; background: var(--vscode-dropdown-background); color: ${folderStateColor}; border: 1px solid var(--vscode-dropdown-border); border-radius: 3px; cursor: pointer; flex-shrink: 0; font-weight: 600;">
                                ${folderState === 'mixed' ? `<option value="mixed" selected disabled>?? Mixed</option>` : ''}
                                <option value="included" ${folderState === 'included' ? 'selected' : ''}>??? Full [C]</option>
                                <option value="definitions-only" ${folderState === 'definitions-only' ? 'selected' : ''}>?? Structure [D]</option>
                                <option value="muted" ${folderState === 'muted' ? 'selected' : ''}>?? Muted [M]</option>
                                <option value="unloaded" ${folderState === 'unloaded' ? 'selected' : ''}>? Unloaded</option>
                            </select>`}
                            ${hasSubfolders ? `
                            <button type="button" class="collapse-folder-children-btn" data-folder="${sub.fullPath}" title="Collapse/Expand child folders in ${sub.name}" style="background: transparent; border: none; color: var(--vscode-icon-foreground); padding: 1px 3px; border-radius: 3px; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; opacity: 0.75; flex-shrink: 0;">
                                <span class="codicon codicon-collapse-all" style="font-size: 12px;"></span>
                            </button>` : ''}
                            <span class="codicon codicon-folder"></span>
                            <span style="flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; ${isAllMuted ? 'text-decoration: line-through; opacity: 0.75;' : ''}">${sub.name}</span>
                            <span style="font-size: 9px; opacity: 0.6; font-weight: normal;">${totalCount} file${totalCount === 1 ? '' : 's'}${isSomeMuted ? ` (${mutedSubCount} muted)` : ''}</span>
                            <span class="file-token-badge ${isAllMuted ? 'weight-muted' : 'weight-light'} ${isAllMuted || isSomeMuted ? 'clickable-folder-unmute-pill' : ''}" data-paths="${encodedSubPaths}" title="${isAllMuted || isSomeMuted ? 'Left-click to select all muted files in folder for unmuting' : `Active: ~${tokDisplay} tokens`}">${isAllMuted ? `~${tokDisplay} tok [MUTED]` : `~${tokDisplay} tok`}</span>
                        </summary>
                        <div class="context-tree-folder-body" style="padding: 4px 2px 4px 8px; border-left: 1px dashed var(--vscode-tree-indentGuidesStroke, rgba(255,255,255,0.15)); margin-left: 6px;">
                            ${renderTreeDir(sub)}
                            <ul class="context-file-list" style="border:none; background:transparent; padding:0; max-height:none;">
                                ${sub.files.sort((a, b) => a.fileName.localeCompare(b.fileName)).map(fi => renderFileItemRow(fi, true)).join('')}
                            </ul>
                        </div>
                    </details>`;
                });

                return html;
            };

            const rootTreeHtml = renderTreeDir(rootDir);
            const rootFilesHtml = rootDir.files.sort((a, b) => a.fileName.localeCompare(b.fileName)).map(fi => renderFileItemRow(fi, false)).join('');

            return `<div class="context-file-list context-tree-root-container" style="max-height: 380px; overflow-y: auto; padding: 4px;">
                ${rootTreeHtml}
                ${rootFilesHtml ? `<ul class="context-file-list" style="border:none; background:transparent; padding:0; max-height:none;">${rootFilesHtml}</ul>` : ''}
            </div>`;
        }

        // ── 2. FLAT SORTED MODES ──────────────────────────────────────────────
        if (sortOrder === 'modified') {
            normalized.sort((a, b) => (b.mtime - a.mtime) || (b.bytes - a.bytes) || a.path.localeCompare(b.path));
        } else if (sortOrder === 'heavy-to-light') {
            normalized.sort((a, b) => (b.bytes - a.bytes) || (b.tokens - a.tokens) || a.path.localeCompare(b.path));
        } else if (sortOrder === 'light-to-heavy') {
            normalized.sort((a, b) => (a.bytes - b.bytes) || (a.tokens - b.tokens) || a.path.localeCompare(b.path));
        } else if (sortOrder === 'name') {
            normalized.sort((a, b) => a.fileName.localeCompare(b.fileName));
        } else if (sortOrder === 'visible-first') {
            const rank = (it: typeof normalized[0]) => {
                if (it.isUnloaded) return 3;
                if (it.isMuted) return 2;
                if (it.state === 'definitions-only' || it.state === 'structure' || it.state === 'definitions') return 1;
                return 0;
            };
            normalized.sort((a, b) => (rank(a) - rank(b)) || (b.bytes - a.bytes) || a.fileName.localeCompare(b.fileName));
        } else if (sortOrder === 'muted-first') {
            const rank = (it: typeof normalized[0]) => {
                if (it.isUnloaded) return 3;
                if (it.isMuted) return 0;
                if (it.state === 'definitions-only' || it.state === 'structure' || it.state === 'definitions') return 1;
                return 2;
            };
            normalized.sort((a, b) => (rank(a) - rank(b)) || (b.bytes - a.bytes) || a.fileName.localeCompare(b.fileName));
        }

        const truncatedNotice = truncatedUnloadedCount > 0
            ? `<li class="context-item" style="justify-content:center; opacity:0.65; font-size:10px; font-style:italic; padding:6px;">+ ${truncatedUnloadedCount} more unloaded files — type in the filter box above to narrow results</li>`
            : '';

        return `<ul class="context-file-list">
            ${normalized.map(item => renderFileItemRow(item, false)).join('')}
            ${truncatedNotice}
        </ul>`;
    }

    public static renderSkills(skills: any[], mutedSkills: string[] = []): string {
        return skills && skills.length > 0
            ? `<div class="context-skill-list">
                ${skills.map(s => {
                    const isMuted = mutedSkills.includes(s.id);
                    const muteIcon = isMuted ? 'codicon-eye-closed' : 'codicon-eye';
                    const muteClass = isMuted ? 'is-muted' : 'is-active';
                    const muteTitle = isMuted ? 'Reactivate skill for this discussion' : 'Deactivate skill for this discussion (Mute)';

                    return `
                    <div class="context-item skill-item ${isMuted ? 'file-muted' : ''}" style="display: flex; align-items: center; gap: 6px; border-bottom: 1px solid var(--vscode-widget-border); padding: 4px 6px;">
                        <button class="toggle-mute-skill-btn ${muteClass}" data-id="${s.id}" title="${muteTitle}">
                            <span class="codicon ${muteIcon}"></span>
                        </button>
                        <details class="info-collapsible" style="flex: 1; border: none; padding: 0;">
                            <summary style="padding: 2px 0; cursor: pointer; font-size: 11px; font-weight: 600; display:flex; align-items:center; gap:4px;">
                                <span class="path-text">${DOMPurify.sanitize(s.name)}</span>
                                ${isMuted ? '<span class="file-token-badge weight-muted">[MUTED]</span>' : ''}
                            </summary>
                            <div class="skill-content" style="padding: 8px; background: rgba(0,0,0,0.2); border-radius: 4px; margin-top: 4px; font-family: var(--vscode-editor-font-family); font-size: 10px; max-height: 150px; overflow-y: auto;">
                                ${DOMPurify.sanitize(s.content)}
                            </div>
                        </details>
                        <button class="remove-context-btn" data-type="skill" data-value="${s.id}" title="Remove skill from project" style="padding: 2px; opacity: 0.6;">
                            <span class="codicon codicon-close"></span>
                        </button>
                    </div>
                `;}).join('')}
               </div>`
            : '<div class="empty-context-msg">No specialized skills currently active.</div>';
    }

    public static renderFilesPanelHtml(opts: {
        idPrefix: 'hud' | 'wizard';
        filesCount: number;
        filesHtml: string;
        sortOrder: string;
        isInlineBulkMode: boolean;
        filterQuery: string;
        showLibrarianBtn: boolean;
        showUnloaded?: boolean;
        unloadedCount?: number;
    }): string {
        const isHud = opts.idPrefix === 'hud';
        const presetId = isHud ? 'hud-visibility-preset-select' : 'wizard-visibility-preset-select';
        const govBtnId = isHud ? 'governor-filter-btn' : 'wizard-panel-governor-btn';
        const sortSelectId = isHud ? 'sort-files-select' : 'wizard-sort-files-select';
        const sortBtnId = isHud ? 'sort-files-btn' : 'wizard-sort-files-btn';
        const toggleBulkId = isHud ? 'toggle-inline-bulk-btn' : 'wizard-toggle-inline-bulk-btn';
        const bulkToolbarId = isHud ? 'inline-bulk-toolbar' : 'wizard-inline-bulk-toolbar';
        const bulkSelectAllId = isHud ? 'inline-bulk-select-all' : 'wizard-inline-bulk-select-all';
        const bulkCountId = isHud ? 'inline-bulk-count' : 'wizard-inline-bulk-count';
        const bulkMuteId = isHud ? 'inline-bulk-mute-btn' : 'wizard-inline-bulk-mute-btn';
        const bulkUnmuteId = isHud ? 'inline-bulk-unmute-btn' : 'wizard-inline-bulk-unmute-btn';
        const bulkStructId = isHud ? 'inline-bulk-structure-btn' : 'wizard-inline-bulk-structure-btn';
        const bulkRemoveId = isHud ? 'inline-bulk-remove-btn' : 'wizard-inline-bulk-remove-btn';
        const searchInpId = isHud ? 'hud-files-search-input' : 'wizard-files-search-input';
        const searchClearId = isHud ? 'hud-files-search-clear' : 'wizard-files-search-clear';
        const sparseMode = state.capabilities?.sparseMode === true;
        const toggleUnloadedId = isHud ? 'hud-toggle-unloaded-btn' : 'wizard-toggle-unloaded-btn';
        const listClass = isHud ? 'hud-project-files-list' : 'wizard-project-files-list';
        const sortOrder = opts.sortOrder || 'heavy-to-light';
        const sortIconClass = sortOrder === 'tree' ? 'codicon-folder-opened'
            : (sortOrder === 'visible-first' ? 'codicon-eye'
            : (sortOrder === 'muted-first' ? 'codicon-eye-closed'
            : (sortOrder === 'modified' ? 'codicon-history'
            : (sortOrder === 'name' ? 'codicon-sort-alphabetically' : 'codicon-graph-line'))));

        return `
            <div class="fp-panel-root" data-panel-prefix="${opts.idPrefix}">
                <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 4px; margin-bottom: 8px;">
                    <div style="display: flex; gap: 4px; align-items: center; flex-wrap: wrap;">
                        <select id="${presetId}" class="section-bulk-btn fp-preset-select" style="height:20px; font-size:10px; padding: 0 4px; max-width: 130px; cursor: pointer;" title="Quick switch visibility profile / preset">
                            <option value="">📁 Preset...</option>
                        </select>
                        ${opts.showLibrarianBtn ? `<button type="button" id="${govBtnId}" class="section-bulk-btn fp-governor-btn" title="Scout codebase & optimize context files with AI based on prompt"><span class="codicon codicon-library"></span> Context/button>` : ''}
                        <select id="${sortSelectId}" class="section-bulk-btn fp-sort-select" style="height:20px; font-size:10px; padding: 0 4px; cursor: pointer; max-width: 140px;" title="Organize & Sort Files">
                            <option value="tree" ${sortOrder === 'tree' ? 'selected' : ''}>🌳 Folder (Tree)</option>
                            <option value="visible-first" ${sortOrder === 'visible-first' ? 'selected' : ''}>👁️ Visible First</option>
                            <option value="muted-first" ${sortOrder === 'muted-first' ? 'selected' : ''}>🙈 Muted First</option>
                            <option value="heavy-to-light" ${sortOrder === 'heavy-to-light' ? 'selected' : ''}>📊 Size (Heavy → Light)</option>
                            <option value="light-to-heavy" ${sortOrder === 'light-to-heavy' ? 'selected' : ''}>📊 Size (Light → Heavy)</option>
                            <option value="name" ${sortOrder === 'name' ? 'selected' : ''}>🔤 Name (A-Z)</option>
                            <option value="modified" ${sortOrder === 'modified' ? 'selected' : ''}>🕒 Last Modified</option>
                        </select>
                        <button type="button" id="${sortBtnId}" class="section-bulk-btn fp-sort-cycle-btn" title="Cycle Organization Mode" style="padding: 2px 5px;">
                            <span class="codicon ${sortIconClass}"></span>
                        </button>
                        <button type="button" id="${toggleUnloadedId}" class="section-bulk-btn fp-toggle-unloaded-btn ${opts.showUnloaded ? 'active' : ''}" style="${opts.showUnloaded ? 'background: var(--vscode-button-background); color: var(--vscode-button-foreground); font-weight: bold;' : ''}" title="Show unloaded workspace files (or type in filter to search all workspace files)"><span class="codicon codicon-files"></span> Unloaded${typeof opts.unloadedCount === 'number' ? ` (${opts.unloadedCount})` : ''}</button>
                        ${(!sparseMode && opts.filesCount > 0) ? `<button type="button" class="section-bulk-btn fp-mute-all-btn" title="Mute all visible files in this list (0 tokens)"><span class="codicon codicon-eye-closed"></span> Mute All</button><button type="button" class="section-bulk-btn fp-unmute-all-btn" title="Unmute all visible files in this list (Full [C])"><span class="codicon codicon-eye"></span> Unmute All</button>` : ''}
                        ${(!sparseMode && (opts.filesCount > 0 || opts.showUnloaded || opts.filterQuery)) ? `<button type="button" id="${toggleBulkId}" class="section-bulk-btn fp-toggle-bulk-btn ${opts.isInlineBulkMode ? 'active' : ''}" style="${opts.isInlineBulkMode ? 'background: var(--vscode-button-background); color: var(--vscode-button-foreground); font-weight: bold;' : ''}" title="Toggle bulk selection checkboxes in file list"><span class="codicon codicon-checklist"></span> Select</button>` : ''}
                    </div>
                </div>
                ${(!sparseMode && opts.isInlineBulkMode) ? `
                <div id="${bulkToolbarId}" class="fp-bulk-toolbar" style="display: flex; align-items: center; justify-content: space-between; padding: 4px 8px; margin-bottom: 6px; background: var(--vscode-editor-inactiveSelectionBackground); border: 1px solid var(--vscode-widget-border); border-radius: 4px; gap: 6px; flex-wrap: wrap;">
                    <div style="display: flex; align-items: center; gap: 6px;">
                        <input type="checkbox" id="${bulkSelectAllId}" class="fp-bulk-select-all" title="Select / Deselect All Files" style="margin: 0; cursor: pointer;">
                        <label for="${bulkSelectAllId}" style="font-size: 10px; font-weight: 700; cursor: pointer; user-select: none;">All</label>
                        <span id="${bulkCountId}" class="fp-bulk-count" style="font-size: 9.5px; opacity: 0.7;">(0 selected)</span>
                    </div>
                    <div style="display: flex; align-items: center; gap: 4px;">
                        <select class="fp-bulk-state-select" style="height: 20px; font-size: 10px; padding: 0 4px; background: var(--vscode-dropdown-background); color: var(--vscode-dropdown-foreground); border: 1px solid var(--vscode-dropdown-border); border-radius: 3px; cursor: pointer;" title="Target state for selected files">
                            <option value="included">👁️ Full [C]</option>
                            <option value="definitions-only">🧩 Structure [D]</option>
                            <option value="muted">🙈 Muted [M]</option>
                            <option value="unloaded">⬜ Unloaded</option>
                        </select>
                        <button type="button" class="code-action-btn apply-btn fp-bulk-apply-state-btn" style="height: 20px; font-size: 9.5px; padding: 0 8px;" title="Apply selected state to all checked files">Apply</button>
                    </div>
                </div>` : ''}
                <div class="hud-files-search-bar" style="display: flex; align-items: center; gap: 6px; margin: 0 0 8px 0; padding: 2px 8px; background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border); border-radius: 4px;" title="Supports substrings, wildcards (*, **, ?, {a,b}), exclusions (!pattern or -pattern), OR (| or ,), and /regex/">
                    <i class="codicon codicon-search" style="font-size: 11px; opacity: 0.6;"></i>
                    <input type="text" id="${searchInpId}" class="fp-search-input" placeholder="Filter files (e.g. *.ts, src/**, !test, /regex/)..." title="Supports wildcards (*, **, ?, {a,b}), exclusions (! or -), OR (| or ,), and /regex/" value="${opts.filterQuery || ''}" style="background: transparent; border: none; outline: none; font-size: 11px; color: var(--vscode-input-foreground); flex: 1; height: 22px; padding: 0;">
                    <button type="button" id="${searchClearId}" class="icon-btn fp-search-clear" title="Clear filter" style="padding: 0; width: 18px; height: 18px; display: ${opts.filterQuery ? 'inline-flex' : 'none'};"><i class="codicon codicon-close" style="font-size: 11px;"></i></button>
                </div>
                <div class="${listClass} fp-files-list">${opts.filesHtml}</div>
            </div>
        `;
    }

    public static getDashboardHtml(
        themeClass: string,
        isAgentActive: boolean,
        finalSelections: string[],
        finalProjectFilesCount: number,
        finalExternalFilesCount: number,
        finalSkillsCount: number,
        projectFilesHtml: string,
        externalFilesHtml: string,
        finalDiagrams: any[],
        finalTools: any[],
        briefing: string,
        skillsHtml: string,
        briefingHtml: string,
        isExpanded: boolean = false,
        mutedTools: string[] = [],
        mutedDiagrams: string[] = [],
        projectTreeText: string = "",
        governorReportText: string = ""
    ): string {
        const expandIcon = isExpanded ? 'codicon-chevron-up' : 'codicon-chevron-down';
        const expandText = isExpanded ? 'Collapse' : 'Expand';
        const cleanTree = (projectTreeText || "").trim();
        const cleanReport = (governorReportText || "").trim();

        let findingsSummary = "No findings recorded yet.";
        if (cleanReport) {
            const cleanLines = cleanReport.split('\n')
                .map((l: string) => l.replace(/^#+\s*/, '').trim())
                .filter((l: string) => l.length > 0 && !l.startsWith('---') && !l.toLowerCase().includes('architecture guide'));
            findingsSummary = cleanLines.slice(0, 2).join(' · ') || "Architecture findings active.";
            if (findingsSummary.length > 95) {
                findingsSummary = findingsSummary.substring(0, 92) + '...';
            }
        }

        const rawTreeHtml = cleanTree
            ? `<details style="margin-top: 8px; border-top: 1px dashed var(--vscode-widget-border); padding-top: 6px;">
                 <summary style="font-size: 10px; opacity: 0.75; cursor: pointer; display: flex; align-items: center; gap: 4px;">
                     <i class="codicon codicon-list-tree"></i> <span>View File Manifest Tree</span>
                 </summary>
                 <pre style="margin: 6px 0 0 0; padding: 8px 10px; background: var(--vscode-editor-background); border: 1px solid var(--vscode-widget-border); border-radius: 4px; font-family: var(--vscode-editor-font-family, monospace); font-size: 10px; max-height: 180px; overflow: auto; line-height: 1.4; white-space: pre;">${DOMPurify.sanitize(makeTreeInteractive(cleanTree.replace(/^```text\r?\n|^```\r?\n|```$/g, '')))}</pre>
               </details>`
            : '';

        let governorReportDisplayHtml = "";
        if (cleanReport) {
            governorReportDisplayHtml = `
                <div class="governor-report-content markdown-body" style="padding: 10px 14px; font-size: 12px; line-height: 1.5; max-height: 320px; overflow-y: auto; background: var(--vscode-editor-background); border: 1px solid var(--vscode-widget-border); border-radius: 4px;">
                    ${DOMPurify.sanitize((marked as any).parse(cleanReport))}
                </div>
                ${rawTreeHtml}
            `;
        } else {
            governorReportDisplayHtml = `
                <div class="empty-context-msg" style="padding: 10px; display: flex; flex-direction: column; gap: 8px;">
                    <span>No context findings report recorded yet (<code>.lollms/structure.md</code>).</span>
                    ${!isAgentActive ? `
                    <div style="display: flex; gap: 8px;">
                        <button id="hud-launch-governor-btn" class="code-action-btn secondary-btn" style="height: 24px; font-size: 10px; width: auto; border-color: var(--vscode-charts-orange); color: var(--vscode-charts-orange);">
                            <i class="codicon codicon-library"></i> Generate Context Findings
                        </button>
                    </div>` : ''}
                </div>
                ${rawTreeHtml}
            `;
        }

        return `
        <div class="context-message ${themeClass}" id="fused-context-dashboard" data-expanded="${isExpanded ? 'true' : 'false'}">
            <div class="fused-hud-header">
                <!-- TOP ROW: AI Model, Personas, Styles, Mode Selector (Assistant/Agent), & Expand Control -->
                <div class="hud-top-control-bar">
                    <div id="badge-dashboard-panel" class="hud-badges-section">
                        ${isAgentActive 
                            ? `<div class="agent-active-indicator" title="Agent Mode Active">
                                <div class="genie-orb-portal" style="transform: scale(0.55);">
                                    <div class="orb-ring-outer"></div>
                                    <div class="orb-ring-inner"></div>
                                    <div class="orb-core"></div>
                                </div>
                               </div>` 
                            : ''}
                        <div class="active-badges" id="active-badges"></div>
                    </div>

                    <div class="hud-top-actions-cluster">
                        <!-- 🚀 EXPLICIT DEDICATED COLLAPSE / UNCOLLAPSE BUTTON -->
                        <button id="hud-toggle-expand-btn" class="code-action-btn secondary-btn hud-expand-btn" title="${isExpanded ? 'Collapse Context Panel' : 'Expand Context Panel to inspect & configure'}">
                            <i class="codicon ${expandIcon}" id="hud-expand-icon"></i>
                            <span id="hud-expand-label">${expandText}</span>
                        </button>
                    </div>
                </div>

                <!-- SUB-ROW: Git Branch Selector, Graph Studio, Test & Debug, Fork & History Menu, Cross-Project Prompt, and Search Bar -->
                <div class="hud-secondary-search-bar">
                    <div class="hud-secondary-tools-group">
                        <div id="hud-secondary-git-container"></div>
                        <button id="hud-header-kg-studio-btn" class="code-action-btn secondary-btn hud-tool-btn" title="Open Dedicated Architecture &amp; Knowledge Graph Studio Panel">
                            <i class="codicon codicon-graph" style="color: var(--vscode-charts-purple);"></i>
                            <span>Graph Studio</span>
                        </button>
                        <div class="badge-wrapper hud-qa-wrapper" style="position: relative;">
                            <button id="hud-qa-menu-btn" class="code-action-btn secondary-btn hud-qa-trigger hud-tool-btn" title="QA Suite: Run Tests or Start Run/View/Fix Debug Loop">
                                <i class="codicon codicon-beaker" style="color: var(--vscode-charts-green);"></i>
                                <span>Test &amp; Debug</span>
                                <i class="codicon codicon-chevron-down" style="font-size: 9px; opacity: 0.7;"></i>
                            </button>
                            <div id="hud-qa-menu" class="custom-menu hidden" style="min-width: 230px; padding: 4px 0;">
                                <div class="custom-menu-item qa-menu-opt" data-action="test">
                                    <span class="codicon codicon-beaker" style="color:var(--vscode-charts-green)"></span>
                                    <span>Run Tests &amp; Report</span>
                                </div>
                                <div class="custom-menu-item qa-menu-opt" data-action="debug">
                                    <span class="codicon codicon-debug" style="color:var(--vscode-charts-orange)"></span>
                                    <span>Debug Project (Run / View / Fix)</span>
                                </div>
                            </div>
                        </div>
                        <div class="badge-wrapper hud-fork-history-wrapper" style="position: relative;">
                            <button id="hud-fork-history-menu-btn" class="code-action-btn secondary-btn hud-fork-history-trigger hud-tool-btn" title="Discussion Forking &amp; History Compression">
                                <i class="codicon codicon-repo-forked" style="color: var(--vscode-charts-orange);"></i>
                                <span>Fork &amp; History</span>
                                <i class="codicon codicon-chevron-down" style="font-size: 9px; opacity: 0.7;"></i>
                            </button>
                            <div id="hud-fork-history-menu" class="custom-menu hidden" style="min-width: 265px; padding: 4px 0;">
                                <div class="custom-menu-item fork-history-menu-opt" data-action="simple-fork" title="Create a new discussion reusing only the current file selection and mute states (no chat history)">
                                    <span class="codicon codicon-repo-forked" style="color:var(--vscode-charts-purple)"></span>
                                    <span>Simple Fork (Files &amp; Mutings Only)</span>
                                </div>
                                <div class="custom-menu-item fork-history-menu-opt" data-action="fork-compress" title="Fork discussion with the same files and mute states, compressing history into a clean summary">
                                    <span class="codicon codicon-git-pull-request" style="color:var(--vscode-charts-orange)"></span>
                                    <span>Fork &amp; Compress History</span>
                                </div>
                                <div class="custom-menu-item fork-history-menu-opt" data-action="compress-history" title="Compress current discussion history in-place to liberate tokens for code files">
                                    <span class="codicon codicon-fold" style="color:var(--vscode-charts-orange)"></span>
                                    <span>Compress History (In-Place)</span>
                                </div>
                            </div>
                        </div>
                        <button id="hud-header-inter-project-btn" class="code-action-btn secondary-btn hud-tool-btn" title="Generate a prompt &amp; technical handoff guide for an AI agent working in another project">
                            <i class="codicon codicon-references" style="color: var(--vscode-charts-blue);"></i>
                            <span>Cross-Project Prompt</span>
                        </button>
                        <button id="hud-toggle-llm-history-btn" class="code-action-btn ${state.isLlmHistoryView ? 'apply-btn' : 'secondary-btn'} hud-tool-btn" title="Toggle between Discussion History and the actual sanitized/compressed messages seen by the AI">
                            <i class="codicon codicon-eye" style="color: ${state.isLlmHistoryView ? 'white' : 'var(--vscode-charts-green)'};"></i>
                            <span>${state.isLlmHistoryView ? 'AI View (Active)' : 'AI View'}</span>
                        </button>
                    </div>

                    <div class="hud-search-container" id="hud-search-bar">
                        <i class="codicon codicon-search hud-search-icon"></i>
                        <input type="text" id="hud-search-input" placeholder="Search discussion..." />
                        <span id="hud-search-count"></span>
                        <button id="hud-search-code-toggle" class="icon-btn" title="Search Scope: Discussion Text Only (Click to include Code & Files)">
                            <i class="codicon codicon-code"></i>
                        </button>
                        <button id="hud-search-prev" class="icon-btn" title="Previous Match (Shift+Enter)">
                            <i class="codicon codicon-arrow-up"></i>
                        </button>
                        <button id="hud-search-next" class="icon-btn" title="Next Match (Enter)">
                            <i class="codicon codicon-arrow-down"></i>
                        </button>
                        <button id="hud-search-clear" class="icon-btn" title="Clear Search (Escape)" style="display: none;">
                            <i class="codicon codicon-close"></i>
                        </button>
                        <div class="hud-search-divider"></div>
                        <button id="hud-search-all-btn" class="icon-btn" title="Deep Search across ALL discussions...">
                            <i class="codicon codicon-globe"></i>
                        </button>
                    </div>
                </div>

                <div class="token-fused-bar" style="display: flex; flex-direction: column; gap: 4px;">
                    <div style="display: flex; align-items: center; gap: 8px;">
                        <button id="hud-quick-refresh-btn" class="icon-btn" title="Refresh & Recalculate Context Tokens" style="padding: 2px; color: var(--vscode-textLink-foreground); opacity: 0.9; cursor: pointer;">
                            <i class="codicon codicon-refresh" style="font-size: 12px;"></i>
                        </button>
                        <div class="token-progress-container" id="token-progress-container" style="flex: 1; height: 6px; border-radius: 3px; background: rgba(255,255,255,0.06);">
                            <div class="${(state as any).lastTokenMetrics && (state as any).lastTokenMetrics.totalTokens > 0 ? (((state as any).lastTokenMetrics.totalTokens / ((state as any).lastTokenMetrics.contextSize || 128000)) > 0.95 ? 'token-progress-bar range-danger' : (((state as any).lastTokenMetrics.totalTokens / ((state as any).lastTokenMetrics.contextSize || 128000)) > 0.7 ? 'token-progress-bar range-warning' : 'token-progress-bar range-safe')) : 'token-progress-bar'}" id="token-progress-bar" style="width: ${(state as any).lastTokenMetrics && (state as any).lastTokenMetrics.totalTokens > 0 ? Math.min(100, Math.round(((state as any).lastTokenMetrics.totalTokens / ((state as any).lastTokenMetrics.contextSize || 128000)) * 100)) + '%' : (finalProjectFilesCount > 0 ? '15%' : '0%')};"></div>
                        </div>
                        <div id="hud-spinner" class="hud-spinner" style="display: none;" title="Updating context & tokens...">
                            <div class="spinner"></div>
                        </div>
                    </div>
                    <div style="display: flex; justify-content: space-between; align-items: center;">
                        <span id="token-count-label" style="font-size: 9px; opacity: 0.75; font-family: var(--vscode-editor-font-family);">${(state as any).lastTokenMetrics && (state as any).lastTokenMetrics.totalTokens > 0 ? `${(state as any).lastTokenMetrics.isApproximate ? 'Est. ' : ''}Tokens: ${(state as any).lastTokenMetrics.totalTokens.toLocaleString()} / ${((state as any).lastTokenMetrics.contextSize || 128000).toLocaleString()}` : (finalProjectFilesCount > 0 ? `Tokens: Measuring (${finalProjectFilesCount} files)...` : 'Tokens: 0 / 128,000')}</span>
                        <div id="token-bar-legend" class="token-legend" style="display: none; gap: 10px;"></div>
                    </div>
                </div>
            </div>

            <!-- Controlled expandable panel -->
            <div class="hud-body-panel" id="hud-body-panel" style="display: ${isExpanded ? 'flex' : 'none'}; flex-direction: column;">
                <div class="message-header" style="display: flex; justify-content: space-between; align-items: center; width: 100%; margin-bottom: 12px; padding: 0 4px;">
                    <div style="display:flex; align-items:center; gap:8px;">
                        <span class="role-name" style="font-size: 12px;">Intelligence Context Explorer</span>
                    </div>
                    <div style="display: flex; gap: 8px; align-items: center;">
                        <button id="run-tests-context-btn" class="icon-btn" title="Run Project Tests & Report to AI" style="padding: 2px; color: var(--vscode-charts-green);"><i class="codicon codicon-beaker"></i></button>
                        <button id="refresh-context-btn" class="icon-btn" title="Force refresh context & recalculate bar" style="padding: 2px; color: var(--vscode-charts-blue);"><i class="codicon codicon-sync"></i></button>
                        <select id="hud-selections-dropdown" ${finalSelections.length === 0 ? 'disabled' : ''} style="background: var(--vscode-dropdown-background); color: var(--vscode-dropdown-foreground); border: 1px solid var(--vscode-dropdown-border); font-size: 11px; padding: 2px 6px; border-radius: 4px; cursor: ${finalSelections.length === 0 ? 'default' : 'pointer'}; height: 22px; max-width: 150px; outline: none; display: inline-block; opacity: ${finalSelections.length === 0 ? '0.5' : '1'};">
                            <option value="">${finalSelections.length > 0 ? '📁 Select Saved Context...' : '📁 No Saved Contexts'}</option>
                            ${finalSelections.map((s: string) => `<option value="${s}">${s.replace('.lollms-ctx', '')}</option>`).join('')}
                        </select>                        
                        <button id="save-context-btn" class="icon-btn" title="Save file selection" style="padding: 2px;"><i class="codicon codicon-save"></i></button>
                        <button id="load-context-btn" class="icon-btn" title="Load Context (Replace Selection)" style="padding: 2px;"><i class="codicon codicon-folder-opened"></i></button>
                        <button id="add-context-btn" class="icon-btn" title="Add Context (Append to Selection)" style="padding: 2px; color: var(--vscode-charts-green);"><i class="codicon codicon-folder-active"></i></button>
                        <button id="reset-context-bubble-btn" class="icon-btn" title="Full Context Reset" style="padding: 2px; color: var(--vscode-errorForeground);"><i class="codicon codicon-clear-all"></i></button>
                    </div>
                </div>

                <div class="hud-scroll-container">
                    <div class="hud-kg-shortcut-card" style="margin-bottom: 8px; padding: 10px 14px; background: rgba(155, 89, 182, 0.08); border: 1.5px solid var(--vscode-charts-purple); border-radius: 8px; display: flex; justify-content: space-between; align-items: center; gap: 12px; box-shadow: 0 2px 8px rgba(0,0,0,0.15);">
                        <div style="display: flex; align-items: center; gap: 10px; min-width: 0; flex: 1;">
                            <div style="width: 28px; height: 28px; border-radius: 6px; background: rgba(155, 89, 182, 0.2); color: var(--vscode-charts-purple); display: flex; align-items: center; justify-content: center; font-size: 16px; flex-shrink: 0;">
                                <i class="codicon codicon-graph"></i>
                            </div>
                            <div style="min-width: 0; flex: 1;">
                                <div style="font-weight: 700; font-size: 12px; color: var(--vscode-foreground); display: flex; align-items: center; gap: 6px;">
                                    <span>Architecture &amp; Knowledge Graph</span>
                                    <span class="file-token-badge weight-light" style="font-size: 9px; padding: 1px 6px; border-color: rgba(155, 89, 182, 0.4); color: var(--vscode-charts-purple);">knowledge.ttl</span>
                                </div>
                                <div style="font-size: 10.5px; opacity: 0.75; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-top: 1px;">
                                    Interactive Cytoscape Visualizer, SPARQL Studio &amp; AI Architecture Copilot
                                </div>
                            </div>
                        </div>
                        <div style="display: flex; gap: 6px; align-items: center; flex-shrink: 0;">
                            <button id="hud-rebuild-kg-btn" class="code-action-btn secondary-btn" style="height: 24px; font-size: 10.5px; padding: 0 8px;" title="Rebuild ABox assertions in knowledge.ttl">
                                <i class="codicon codicon-sync"></i> Rebuild ABox
                            </button>
                            <button id="hud-open-kg-panel-btn" class="code-action-btn apply-btn" style="height: 24px; font-size: 10.5px; padding: 0 10px; background: var(--vscode-charts-purple) !important; color: white !important; font-weight: bold;" title="Open Dedicated Architecture & Knowledge Graph Studio Panel">
                                <i class="codicon codicon-link-external"></i> Open Studio
                            </button>
                        </div>
                    </div>


                    <details class="info-collapsible briefing-details" style="margin-bottom: 8px; border-left: 4px solid var(--vscode-charts-purple);">
                        <summary>
                            <div style="display: flex; justify-content: space-between; align-items: center; width: calc(100% - 20px);">
                                <span style="display:flex; align-items:center; gap:6px;">
                                    <span>Mission Briefing &amp; Project Memory</span>
                                    ${briefing ? '<span class="file-token-badge weight-light" style="font-size:9px; padding:1px 5px; color:var(--vscode-charts-purple); border-color:rgba(155,89,182,0.45);">Active</span>' : ''}
                                </span>
                                <button id="edit-briefing-btn" class="icon-btn" title="Edit Mission Briefing & Compact Memory" style="color: var(--vscode-charts-purple);"><i class="codicon codicon-shield"></i></button>
                            </div>
                        </summary>
                        <div class="collapsible-content">
                            <div class="briefing-content markdown-body" style="padding: 10px; font-size: 12px; line-height: 1.5; max-height: 300px; overflow-y: auto; color: var(--vscode-editor-foreground);">
                                ${briefingHtml}
                            </div>
                        </div>
                    </details>

                    <details class="info-collapsible files-details" open style="margin-bottom: 8px;">
                        <summary>
                            <div style="display: flex; justify-content: space-between; align-items: center; width: calc(100% - 20px);">
                                <span class="files-count-label">Project Files (${finalProjectFilesCount})</span>
                                <div style="display: flex; gap: 8px; align-items: center;">
                                    <button id="view-usage-context-btn" class="icon-btn" title="Verify File Sizes / Token Usage"><i class="codicon codicon-dashboard"></i></button>
                                    <div style="width: 1px; height: 12px; background: var(--vscode-widget-border);"></div>
                                    ${state.capabilities?.sparseMode === true ? '' : `<button id="add-file-context-btn" class="icon-btn" title="Add Project File"><i class="codicon codicon-add"></i></button>
                                    <button id="search-add-context-btn" class="icon-btn" title="Power Search"><i class="codicon codicon-search"></i></button>`}
                                </div>
                            </div>
                        </summary>
                        <div class="collapsible-content hud-files-container" style="padding-top: 8px;">
                            ${ContextPresenter.renderFilesPanelHtml({
                                idPrefix: 'hud',
                                filesCount: finalProjectFilesCount,
                                filesHtml: projectFilesHtml,
                                sortOrder: state.fileSortOrder || 'heavy-to-light',
                                isInlineBulkMode: !!(state as any).isInlineBulkMode,
                                filterQuery: (state as any).hudFileFilterQuery || '',
                                showLibrarianBtn: !isAgentActive && finalProjectFilesCount > 0,
                                showUnloaded: !!state.showUnloadedFiles,
                                unloadedCount: Array.isArray(state.workspaceFiles) ? state.workspaceFiles.length : undefined
                            })}
                        </div>
                    </details>

                    <!-- 📂 SEPARATE EXTERNAL & RESEARCH SECTION (.lollms/external_files & Live Links) -->
                    <details class="info-collapsible external-details" ${finalExternalFilesCount > 0 ? 'open' : ''} style="margin-bottom: 8px;">
                        <summary>
                            <div style="display: flex; justify-content: space-between; align-items: center; width: calc(100% - 20px);">
                                <span class="external-count-label">External & Research (${finalExternalFilesCount})</span>
                                <div style="display: flex; gap: 8px; align-items: center;">
                                    <button id="add-external-text-btn" class="icon-btn" title="Type or Paste Custom Content (Saved to .lollms/external_files)"><i class="codicon codicon-edit"></i></button>
                                    <button id="add-external-file-btn" class="icon-btn" title="Import Document Copy to .lollms/external_files (PDF, DOCX, TXT, MD, etc.)"><i class="codicon codicon-add"></i></button>
                                    <button id="add-external-link-btn" class="icon-btn" title="Link External File(s) as Live References (Read-Only - Updates on disk are automatically reflected)"><i class="codicon codicon-link"></i></button>
                                    <button id="web-context-btn" class="icon-btn" title="Web Discovery & Research"><i class="codicon codicon-globe"></i></button>
                                    ${finalExternalFilesCount > 0 ? `<button id="bulk-process-external-btn" class="section-bulk-btn" title="Process external files"><span class="codicon codicon-wand"></span> Process</button><button id="bulk-delete-external-btn" class="section-bulk-btn delete" title="Remove external files"><span class="codicon codicon-trash"></span> Remove</button>` : ''}
                                </div>
                            </div>
                        </summary>
                        <div class="collapsible-content hud-external-files-container" style="padding-top: 8px;">
                            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom: 6px; padding: 0 4px;">
                                <span style="font-size: 10px; opacity: 0.65; font-family: var(--vscode-editor-font-family);"><i class="codicon codicon-folder"></i> .lollms/external_files &amp; Live Links</span>
                            </div>
                            <div class="hud-external-files-list">${externalFilesHtml}</div>
                        </div>
                    </details>

                    <details class="info-collapsible diagrams-details" style="margin-bottom: 8px;">
                        <summary>
                            <div style="display: flex; justify-content: space-between; align-items: center; width: calc(100% - 20px);">
                                <span class="diagrams-count-label">Active Diagrams (${(finalDiagrams || []).length})</span>
                                <button id="add-diagram-context-btn" class="icon-btn" title="Add Diagram"><i class="codicon codicon-add"></i></button>
                            </div>
                        </summary>
                        <div class="collapsible-content">
                                ${finalDiagrams && finalDiagrams.length > 0 ? finalDiagrams.map(d => `
                                    <div class="context-item" style="flex-direction:column; align-items:stretch; margin-bottom:12px; background:var(--vscode-editor-background); border:1px solid var(--vscode-widget-border); border-radius:6px; padding:8px;">
                                        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px; border-bottom:1px solid var(--vscode-widget-border); padding-bottom:4px;">
                                            <span style="font-weight:bold; font-size:11px; text-transform:uppercase; color:var(--vscode-textLink-foreground);"><i class="codicon codicon-graph"></i> ${d.type.replace('_', ' ')}</span>
                                            <button class="remove-context-btn" data-type="diagram" data-value="${d.type}" title="Remove diagram from context"><span class="codicon codicon-close"></span></button>
                                        </div>
                                        <div class="hud-diagram-render-container" data-type="${d.type}" style="overflow:auto; max-height:450px;">
                                            <pre class="mermaid" style="background:transparent; border:none; padding:0; margin:0;">${d.mermaid}</pre>
                                        </div>
                                    </div>
                                `).join('') : '<div class="empty-context-msg">No diagrams included. Click the + button above to generate a Call Graph, Inheritance Diagram, or Import Graph.</div>'}
                        </div>
                    </details>

                    <details class="info-collapsible tools-details" style="margin-bottom: 8px;">
                        <summary>
                            <div style="display: flex; justify-content: space-between; align-items: center; width: calc(100% - 20px);">
                                <span class="tools-count-label">Active Tools (${(!state.capabilities?.agentMode && !state.capabilities?.dynamicMode) ? '0 - Disabled in Assistant Mode' : finalTools.length})</span>
                                <div style="display: flex; gap: 8px; align-items: center;">
                                    <button id="add-tool-context-btn" class="icon-btn" title="Equip Tool"><i class="codicon codicon-add"></i></button>
                                    ${(!state.capabilities?.agentMode && !state.capabilities?.dynamicMode) ? '' : (finalTools.length > 0 ? `<button id="bulk-remove-tools-btn" class="section-bulk-btn delete"><span class="codicon codicon-trash"></span> Clear</button>` : '')}
                                </div>
                            </div>
                        </summary>
                        <div class="collapsible-content collapsible-content-inner-tools" style="padding-top: 8px;">
                            <div class="hud-tools-list">
                                ${(!state.capabilities?.agentMode && !state.capabilities?.dynamicMode)
                                    ? '<div class="empty-context-msg">Tools are deactivated in Assistant mode. Switch to <strong>Co-Engineer (🧠)</strong> or <strong>Agent (🤖)</strong> mode to enable tools.</div>'
                                    : (finalTools && finalTools.length > 0
                                        ? `<div class="context-file-list">
                                            ${finalTools.map(t => {
                                                const isMuted = mutedTools.includes(t.name);
                                                const muteIcon = isMuted ? 'codicon-eye-closed' : 'codicon-eye';
                                                const muteClass = isMuted ? 'is-muted' : 'is-active';
                                                const muteTitle = isMuted ? 'Reactivate tool for this discussion' : 'Deactivate tool for this discussion (Mute)';

                                                return `
                                                <div class="context-item ${isMuted ? 'file-muted' : ''}" style="padding: 4px 8px; display:flex; align-items:center; gap:6px;">
                                                    <button class="toggle-mute-tool-btn ${muteClass}" data-name="${t.name}" title="${muteTitle}">
                                                        <span class="codicon ${muteIcon}"></span>
                                                    </button>
                                                    <span class="codicon codicon-wrench" style="color:var(--vscode-charts-orange); opacity:0.8;"></span>
                                                    <span class="context-item-label path-text" title="${t.description}">${t.name}</span>
                                                    ${isMuted ? '<span class="file-token-badge weight-muted">[MUTED]</span>' : ''}
                                                    <button class="remove-context-btn" data-type="tool" data-value="${t.name}" title="Unequip Tool" style="margin-left:auto;">
                                                        <span class="codicon codicon-close"></span>
                                                    </button>
                                                </div>
                                            `;}).join('')}
                                           </div>`
                                        : '<div class="empty-context-msg">No specialized tools equipped. Using defaults only.</div>'
                                    )
                                }
                            </div>
                        </div>
                    </details>

                    <details class="info-collapsible skills-details">
                        <summary>
                            <div style="display: flex; justify-content: space-between; align-items: center; width: calc(100% - 20px);">
                                <span class="skills-count-label">Active Skills (${finalSkillsCount})</span>
                                <div style="display: flex; gap: 8px; align-items: center;">
                                </div>
                            </div>
                        </summary>
                        <div class="collapsible-content collapsible-content-inner-skills" style="padding-top: 8px;">
                            <div class="hud-skills-list">
                                ${skillsHtml}
                            </div>
                        </div>
                    </details>
                </div>
            </div>
        </div>`;
    }
}

// --- presenters/ContextBinder.ts ---
// Dedicated DOM binding system decoupled from HTML templates.
export class ContextBinder {
    public static bindModelMenu(wrapper: HTMLElement, models: any[], currentModel: string, wasVisible: boolean = false) {
        const badge = wrapper.querySelector('#hud-model-badge') as HTMLElement;
        const menu = wrapper.querySelector('#hud-model-menu') as HTMLElement;
        if (!badge || !menu) return;

        let menuHtml = `
            <div class="custom-menu-item refresh-models-item" style="display: flex; align-items: center; justify-content: space-between; padding: 6px 12px; gap: 8px; cursor: pointer;">
                <span style="display: flex; align-items: center; gap: 8px;">
                    <span class="codicon codicon-refresh"></span>
                    <span class="refresh-models-label" style="font-weight: 600;">Refresh models list</span>
                </span>
                <span class="refresh-spinner-indicator" style="display: none;"><span class="spinner" style="width: 10px; height: 10px; border-width: 1.5px;"></span></span>
            </div>
            <div class="custom-menu-item manual-model-item" style="border-bottom: 1px solid var(--vscode-menu-separatorBackground); padding: 6px 12px 8px 12px; margin-bottom: 4px; display: flex; align-items: center; gap: 8px; cursor: pointer;">
                <span class="codicon codicon-edit"></span>
                <span>Enter model name manually...</span>
            </div>`;

        // Group models by server binding
        const serverGroups = new Map<string, any[]>();
        models.forEach(m => {
            const sName = m.server || 'Default Server';
            if (!serverGroups.has(sName)) serverGroups.set(sName, []);
            serverGroups.get(sName)!.push(m);
        });

        if (models.length === 0) {
            menuHtml += `<div style="padding: 10px 14px; opacity: 0.7; font-size: 11px; text-align: center; font-style: italic;">No models discovered. Click 'Refresh models list' above or check your backend server.</div>`;
        }

        serverGroups.forEach((modelsInServer, serverName) => {
            menuHtml += `<div class="custom-menu-group-header" style="padding: 6px 12px 4px 12px; font-size: 10px; font-weight: 800; text-transform: uppercase; color: var(--vscode-charts-blue); opacity: 0.85; background: rgba(0,0,0,0.15); border-top: 1px solid var(--vscode-menu-separatorBackground); display:flex; align-items:center; gap:6px;"><span class="codicon codicon-server-process"></span> <span>${serverName}</span> <span class="ref-badge" style="font-size:9px; background:var(--vscode-badge-background); padding:1px 5px; border-radius:10px; margin-left:auto;">${modelsInServer.length}</span></div>`;
            modelsInServer.forEach((m: any) => {
                const isSel = m.id === currentModel;
                const icon = isSel ? 'codicon-check' : 'codicon-circle-outline';
                const extraStyle = isSel ? 'style="font-weight: bold; color: var(--vscode-textLink-foreground);"' : '';
                const rawName = m.id.includes('::') ? m.id.split('::')[1] : m.id;
                const hasVision = m.hasVision || (m.id && /vision|-vl|_vl|-v|_v|4v|5v|visual|multimodal|llava|bakllava|minicpm|mplug|internvl|cogvlm|pixtral|gpt-4o|gpt-4-turbo|gpt-4-vision|claude-3|gemini|omni/i.test(m.id));
                const eyeBadge = hasVision
                    ? `<span class="codicon codicon-eye" title="Vision Supported" style="color:var(--vscode-charts-green); margin-right: 6px; font-size: 13px; flex-shrink: 0;"></span>`
                    : `<span style="display:inline-block; width: 19px; flex-shrink: 0;"></span>`;
                menuHtml += `<div class="custom-menu-item model-opt-item" data-id="${m.id}" ${extraStyle} style="padding-left: 16px;"><span class="codicon ${icon}"></span> ${eyeBadge}<span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${rawName}</span></div>`;
            });
        });

        menu.innerHTML = menuHtml;

        const manual = menu.querySelector('.manual-model-item') as HTMLElement;
        if (manual) {
            manual.onclick = (e) => {
                e.stopPropagation();
                vscode.postMessage({ 
                    command: 'executeLollmsCommand', 
                    details: { command: 'lollms-vs-coder.selectModel' } 
                });
                menu.classList.remove('visible');
            };
        }

        const refreshItem = menu.querySelector('.refresh-models-item') as HTMLElement;
        if (refreshItem) {
            refreshItem.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                const icon = refreshItem.querySelector('.codicon-refresh');
                const spinner = refreshItem.querySelector('.refresh-spinner-indicator') as HTMLElement;
                const label = refreshItem.querySelector('.refresh-models-label') as HTMLElement;
                if (icon) icon.classList.add('spin');
                if (spinner) spinner.style.display = 'inline-block';
                if (label) label.textContent = 'Refreshing models...';
                vscode.postMessage({ command: 'refreshModels' });
            };
        }

        menu.querySelectorAll('.model-opt-item').forEach((item: any) => {
            item.onclick = (e: MouseEvent) => {
                e.preventDefault();
                e.stopPropagation();
                vscode.postMessage({ command: 'updateDiscussionModel', model: item.dataset.id });
                menu.classList.remove('visible');
            };
        });

        if (wasVisible) {
            menu.classList.add('visible');
            const adjustFn = (window as any).adjustMenuPosition || ((trig: HTMLElement, mn: HTMLElement) => {
                mn.style.top = '100%';
                mn.style.bottom = 'auto';
            });
            adjustFn(badge, menu);
        }

        badge.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            const isOpening = !menu.classList.contains('visible');
            document.querySelectorAll('.custom-menu').forEach(m => m.classList.remove('visible'));
            if (isOpening) {
                const adjustFn = (window as any).adjustMenuPosition || ((trig: HTMLElement, mn: HTMLElement) => {
                    mn.style.top = '100%';
                    mn.style.bottom = 'auto';
                });
                adjustFn(badge, menu);
                menu.classList.add('visible');
            }
        };
    }

    public static bindFilesPanel(
        container: HTMLElement,
        callbacks: {
            filterQuery: string;
            sortOrder: string;
            getMutedFiles: () => string[];
            onFilterChange: (query: string) => void;
            onSortChange: (newOrder: string) => void;
            onToggleInlineBulk: () => void;
            onApplyPreset: (presetName: string) => void;
            onOpenLibrarian?: () => void;
            onToggleUnloaded?: () => void;
            onLoadUnloadedFile?: (filePath: string) => void;
            onToggleMuteFile: (filePath: string, isMutingNow: boolean) => void;
            onBulkMuteFolder: (paths: string[], isUnmuting: boolean) => void;
            onBulkMute: (paths: string[]) => void;
            onBulkUnmute: (paths: string[]) => void;
            onBulkStructure: (paths: string[]) => void;
            onBulkRemove: (paths: string[]) => void;
            onRemoveSingle: (filePath: string, rowEl: HTMLElement | null) => void;
            onToggleStructure: (filePath: string, targetState: string) => void;
        }
    ) {
        container.querySelectorAll('.collapse-folder-children-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                const folderDetails = btn.closest('.context-tree-folder');
                if (!folderDetails) return;
                const childFolderDetails = folderDetails.querySelectorAll('.context-tree-folder-body .context-tree-folder');
                if (childFolderDetails.length === 0) return;

                const anyOpen = Array.from(childFolderDetails).some((d: any) => d.open);
                childFolderDetails.forEach((d: any) => { d.open = !anyOpen; });

                const icon = btn.querySelector('.codicon');
                if (icon) icon.className = `codicon ${anyOpen ? 'codicon-expand-all' : 'codicon-collapse-all'}`;
                (btn as HTMLElement).title = anyOpen
                    ? `Expand all subfolders inside ${btn.getAttribute('data-folder') || 'folder'}`
                    : `Collapse all subfolders inside ${btn.getAttribute('data-folder') || 'folder'}`;
            });
        });

        const searchInp = container.querySelector('.fp-search-input') as HTMLInputElement;
        const searchClear = container.querySelector('.fp-search-clear') as HTMLElement;
        let refreshBulkCheckStatus: (() => void) | undefined;

        const applyFilesFilter = (query: string) => {
            callbacks.onFilterChange(query);
            const trimmedQ = query.trim();
            if (searchClear) searchClear.style.display = trimmedQ ? 'inline-flex' : 'none';

            const matcher = createFilePatternMatcher(trimmedQ);
            const projectList = container.querySelector('.fp-files-list') || container;
            const fileItems = projectList.querySelectorAll('.context-item[data-path]');
            fileItems.forEach((item: any) => {
                const p = item.dataset.path || '';
                const name = item.querySelector('.path-text')?.textContent || '';
                const matches = !trimmedQ || matcher(p, name);
                item.style.display = matches ? '' : 'none';
            });

            const folders = projectList.querySelectorAll('.context-tree-folder');
            Array.from(folders).reverse().forEach((folder: any) => {
                const visibleFiles = folder.querySelectorAll('.context-item[data-path]:not([style*="display: none"])');
                if (!trimmedQ) {
                    folder.style.display = '';
                } else if (visibleFiles.length > 0) {
                    folder.style.display = '';
                    folder.open = true;
                } else {
                    folder.style.display = 'none';
                }
            });

            if (refreshBulkCheckStatus) refreshBulkCheckStatus();
        };

        let filterDebounce: any;
        if (searchInp) {
            searchInp.oninput = () => {
                const val = searchInp.value;
                applyFilesFilter(val);
                if (callbacks.onToggleUnloaded) {
                    clearTimeout(filterDebounce);
                    filterDebounce = setTimeout(() => {
                        callbacks.onFilterChange(val);
                    }, 180);
                }
            };
            searchInp.onkeydown = (e) => {
                if (e.key === 'Escape') {
                    searchInp.value = '';
                    applyFilesFilter('');
                    searchInp.blur();
                }
            };
        }

        if (searchClear) {
            searchClear.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (searchInp) searchInp.value = '';
                applyFilesFilter('');
            };
        }

        if (callbacks.filterQuery) {
            applyFilesFilter(callbacks.filterQuery);
        }

        container.querySelectorAll('.file-row-main').forEach(row => {
            row.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                const p = (row as HTMLElement).dataset.path || (row.closest('.context-item') as HTMLElement)?.dataset.path;
                if (p) vscode.postMessage({ command: 'openFile', path: p });
            });
        });

        container.querySelectorAll('.edit-file-structure-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                const p = (btn as HTMLElement).dataset.path;
                if (p) import('./ui.js').then(ui => ui.openStructureEditorModal(p));
            });
        });

        container.querySelectorAll('.toggle-structure-file-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                const btnEl = btn as HTMLElement;
                const p = btnEl.dataset.path;
                const targetState = btnEl.dataset.state || 'definitions-only';
                if (!p) return;

                const isNowDefOnly = targetState === 'definitions-only';
                btnEl.classList.toggle('is-active', isNowDefOnly);
                btnEl.dataset.state = isNowDefOnly ? 'included' : 'definitions-only';
                btnEl.style.color = isNowDefOnly ? 'var(--vscode-charts-blue)' : 'var(--vscode-foreground)';
                btnEl.style.opacity = isNowDefOnly ? '1' : '0.6';
                btnEl.title = isNowDefOnly
                    ? 'Currently in Structure Only mode (Click to load full content)'
                    : 'Half-Mute: Include Structure / Definitions Only (save tokens)';

                const row = btnEl.closest('.context-item');
                if (row) {
                    row.classList.toggle('file-def-only', isNowDefOnly);
                    const badge = row.querySelector('.file-token-badge:not(.file-mtime-badge)') as HTMLElement;
                    if (badge) {
                        if (isNowDefOnly) {
                            badge.className = 'file-token-badge weight-medium';
                            badge.style.borderColor = 'var(--vscode-charts-blue)';
                            badge.style.color = 'var(--vscode-charts-blue)';
                            if (!badge.textContent?.includes('[STRUCTURE]')) {
                                badge.textContent = `[STRUCTURE] ${badge.textContent}`;
                            }
                        } else {
                            badge.style.borderColor = '';
                            badge.style.color = '';
                            badge.textContent = badge.textContent?.replace(/\[STRUCTURE\]\s*/g, '') || '';
                        }
                    }
                }
                callbacks.onToggleStructure(p, targetState);
            });
        });

        const toggleUnloadedBtn = container.querySelector('.fp-toggle-unloaded-btn') as HTMLElement;
        if (toggleUnloadedBtn && callbacks.onToggleUnloaded) {
            toggleUnloadedBtn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                callbacks.onToggleUnloaded!();
            };
        }

        const inlineShowUnloadedBtn = container.querySelector('.fp-inline-show-unloaded-btn') as HTMLElement;
        if (inlineShowUnloadedBtn && callbacks.onToggleUnloaded) {
            inlineShowUnloadedBtn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                callbacks.onToggleUnloaded!();
            };
        }

        container.querySelectorAll('.load-unloaded-file-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                const p = (btn as HTMLElement).dataset.path;
                if (p && callbacks.onLoadUnloadedFile) {
                    callbacks.onLoadUnloadedFile(p);
                }
            });
        });

        const getVisibleLoadedPaths = (): string[] => {
            const listRoot = container.querySelector('.fp-files-list') || container;
            return Array.from(listRoot.querySelectorAll('.context-item[data-path]:not([data-unloaded="true"])'))
                .filter((el: any) => {
                    if (el.style.display === 'none') return false;
                    const folder = el.closest('.context-tree-folder') as HTMLElement | null;
                    if (folder && folder.style.display === 'none') return false;
                    return true;
                })
                .map((el: any) => el.dataset.path)
                .filter(Boolean);
        };

        const muteAllBtn = container.querySelector('.fp-mute-all-btn') as HTMLElement;
        if (muteAllBtn) {
            muteAllBtn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                const paths = getVisibleLoadedPaths();
                if (paths.length > 0) callbacks.onBulkMute(paths);
            };
        }

        const unmuteAllBtn = container.querySelector('.fp-unmute-all-btn') as HTMLElement;
        if (unmuteAllBtn) {
            unmuteAllBtn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                const paths = getVisibleLoadedPaths();
                if (paths.length > 0) callbacks.onBulkUnmute(paths);
            };
        }

        const toggleBulkBtn = container.querySelector('.fp-toggle-bulk-btn') as HTMLElement;
        if (toggleBulkBtn) {
            toggleBulkBtn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                callbacks.onToggleInlineBulk();
            };
        }

        const inlineBulkToolbar = container.querySelector('.fp-bulk-toolbar');
        if (inlineBulkToolbar) {
            const masterCheck = inlineBulkToolbar.querySelector('.fp-bulk-select-all') as HTMLInputElement;
            const countLabel = inlineBulkToolbar.querySelector('.fp-bulk-count') as HTMLElement;
            const muteBtn = inlineBulkToolbar.querySelector('.fp-bulk-mute-btn') as HTMLElement;
            const unmuteBtn = inlineBulkToolbar.querySelector('.fp-bulk-unmute-btn') as HTMLElement;
            const structBtn = inlineBulkToolbar.querySelector('.fp-bulk-structure-btn') as HTMLElement;
            const removeBtn = inlineBulkToolbar.querySelector('.fp-bulk-remove-btn') as HTMLElement;

            const isFileCheckVisible = (cb: HTMLElement): boolean => {
                const item = cb.closest('.context-item') as HTMLElement;
                if (!item || item.style.display === 'none') return false;
                const folder = item.closest('.context-tree-folder') as HTMLElement;
                if (folder && folder.style.display === 'none') return false;
                return true;
            };

            const getTargetFileChecks = (): HTMLInputElement[] => {
                const allChecks = Array.from(container.querySelectorAll('.inline-file-check')) as HTMLInputElement[];
                const hasSearchFilter = !!(searchInp?.value.trim());
                return hasSearchFilter ? allChecks.filter(isFileCheckVisible) : allChecks;
            };

            const updateCheckedCount = () => {
                const targetChecks = getTargetFileChecks();
                const checked = targetChecks.filter(cb => cb.checked);
                if (countLabel) countLabel.textContent = `(${checked.length} selected)`;
                if (masterCheck) {
                    masterCheck.checked = targetChecks.length > 0 && checked.length === targetChecks.length;
                    masterCheck.indeterminate = checked.length > 0 && checked.length < targetChecks.length;
                }
            };

            refreshBulkCheckStatus = updateCheckedCount;

            if (masterCheck) {
                masterCheck.onchange = () => {
                    const checked = masterCheck.checked;
                    getTargetFileChecks().forEach(cb => { cb.checked = checked; });
                    container.querySelectorAll('.inline-folder-check').forEach((fcb: any) => {
                        const folder = fcb.closest('.context-tree-folder') as HTMLElement;
                        if (folder && folder.style.display !== 'none') {
                            const childChecks = (Array.from(folder.querySelectorAll('.inline-file-check')) as HTMLInputElement[]).filter(isFileCheckVisible);
                            if (childChecks.length > 0) {
                                fcb.checked = childChecks.every(c => c.checked);
                                fcb.indeterminate = childChecks.some(c => c.checked) && !fcb.checked;
                            }
                        }
                    });
                    updateCheckedCount();
                };
            }

            container.querySelectorAll('.inline-file-check').forEach(cb => cb.addEventListener('change', updateCheckedCount));
            container.querySelectorAll('.inline-folder-check').forEach((fcb: any) => {
                fcb.addEventListener('change', () => {
                    const isChecked = fcb.checked;
                    const folder = fcb.closest('.context-tree-folder');
                    if (folder) {
                        (Array.from(folder.querySelectorAll('.inline-file-check')) as HTMLInputElement[])
                            .filter(isFileCheckVisible)
                            .forEach(cb => { cb.checked = isChecked; });
                    }
                    updateCheckedCount();
                });
            });

            const getCheckedPaths = (): string[] => getTargetFileChecks().filter(c => c.checked).map(c => c.dataset.path || '').filter(Boolean);

            const bulkStateSelect = inlineBulkToolbar.querySelector('.fp-bulk-state-select') as HTMLSelectElement | null;
            const bulkApplyStateBtn = inlineBulkToolbar.querySelector('.fp-bulk-apply-state-btn') as HTMLElement | null;
            if (bulkApplyStateBtn && bulkStateSelect) {
                bulkApplyStateBtn.onclick = (e) => {
                    e.preventDefault(); e.stopPropagation();
                    const paths = getCheckedPaths();
                    if (paths.length === 0) { vscode.postMessage({ command: 'showWarning', message: 'No files selected.' }); return; }
                    const targetState = bulkStateSelect.value;
                    if (targetState === 'included') callbacks.onBulkUnmute(paths);
                    else if (targetState === 'definitions-only') callbacks.onBulkStructure(paths);
                    else if (targetState === 'muted') callbacks.onBulkMute(paths);
                    else if (targetState === 'unloaded') callbacks.onBulkRemove(paths);
                };
            }
        }

        const updateFolderMuteDom = (folderDetails: HTMLElement) => {
            const allFileRows = Array.from(folderDetails.querySelectorAll('.context-item[data-path]'));
            if (allFileRows.length === 0) return;
            const mutedCount = allFileRows.filter(r => r.classList.contains('file-muted')).length;
            const visibleCount = allFileRows.length - mutedCount;
            const isAllMuted = mutedCount === allFileRows.length;
            const isSomeMuted = mutedCount > 0 && !isAllMuted;

            folderDetails.classList.toggle('folder-muted', isAllMuted);
            folderDetails.classList.toggle('folder-partially-muted', isSomeMuted);

            const summary = folderDetails.querySelector('summary');
            if (summary) {
                const folderBtn = summary.querySelector('.toggle-mute-folder-btn') as HTMLElement;
                if (folderBtn) {
                    folderBtn.className = `toggle-mute-folder-btn ${isAllMuted ? 'is-muted' : (isSomeMuted ? 'is-partially-muted' : 'is-active')}`;
                    folderBtn.dataset.action = isAllMuted || isSomeMuted ? 'unmute' : 'mute';
                    folderBtn.title = isAllMuted
                        ? `All ${allFileRows.length} file(s) muted (Click to reveal all)`
                        : (isSomeMuted
                            ? `${visibleCount} of ${allFileRows.length} files visible (${mutedCount} muted). Click to reveal all.`
                            : `All ${allFileRows.length} file(s) visible (Click to mute all)`);
                    const icon = folderBtn.querySelector('.codicon');
                    if (icon) icon.className = `codicon ${isAllMuted ? 'codicon-eye-closed' : 'codicon-eye'}`;
                }
                const nameSpan = summary.querySelector('span:nth-of-type(2)') as HTMLElement;
                if (nameSpan) {
                    nameSpan.style.textDecoration = isAllMuted ? 'line-through' : '';
                    nameSpan.style.opacity = isAllMuted ? '0.65' : (isSomeMuted ? '0.85' : '1');
                }
                const countSpan = summary.querySelector('span:nth-of-type(3)') as HTMLElement;
                if (countSpan) {
                    countSpan.textContent = isSomeMuted
                        ? `${allFileRows.length} files (${visibleCount} visible, ${mutedCount} muted)`
                        : `${allFileRows.length} file${allFileRows.length === 1 ? '' : 's'}${isAllMuted ? ' (all muted)' : ''}`;
                }
                const badge = summary.querySelector('.file-token-badge') as HTMLElement;
                if (badge) {
                    badge.className = `file-token-badge ${isAllMuted ? 'weight-muted' : 'weight-light'}`;
                    const curText = badge.textContent || '';
                    const tokMatch = curText.match(/~[\d.]+k?\s*tok/);
                    const tokStr = tokMatch ? tokMatch[0] : '';
                    badge.textContent = isAllMuted ? `${tokStr} [MUTED]` : tokStr;
                }
            }
        };

        const isWizardPanel = container.id === 'wizard-files-panel-host';
        const updateFileMuteDom = (filePath: string, isMuted: boolean) => {
            const normPath = filePath.replace(/\\/g, '/').toLowerCase().trim();
            container.querySelectorAll(`.context-item[data-path]`).forEach((row: any) => {
                const rowPath = row.dataset.path || '';
                if (areFilesMatching(rowPath, filePath)) {
                    row.classList.toggle('file-muted', isMuted);
                    const structBtn = row.querySelector('.toggle-structure-file-btn') as HTMLElement;
                    if (!isMuted && !isWizardPanel) {
                        row.classList.remove('file-def-only');
                        if (structBtn) {
                            structBtn.classList.remove('is-active');
                            structBtn.dataset.state = 'definitions-only';
                            structBtn.style.color = 'var(--vscode-foreground)';
                            structBtn.style.opacity = '0.6';
                            structBtn.title = 'Half-Mute: Include Structure / Definitions Only (save tokens)';
                        }
                    } else if (structBtn) {
                        const isDefOnlyRow = row.classList.contains('file-def-only');
                        structBtn.style.opacity = isMuted ? '0.35' : (isDefOnlyRow ? '1' : '0.6');
                    }
                    const btn = row.querySelector('.toggle-mute-file-btn') as HTMLElement;
                    if (btn) {
                        btn.className = `toggle-mute-file-btn ${isMuted ? 'is-muted' : 'is-active'}`;
                        btn.title = isMuted
                            ? 'Reactivate file content for this discussion (Unmute)'
                            : 'Deactivate file content for this discussion (Mute / Manual Governor)';
                        const icon = btn.querySelector('.codicon');
                        if (icon) icon.className = `codicon ${isMuted ? 'codicon-eye-closed' : 'codicon-eye'}`;
                    }
                    const badge = row.querySelector('.file-token-badge:not(.file-mtime-badge)') as HTMLElement;
                    if (badge) {
                        const itemData = state.lastContextData?.files?.find((fi: any) => {
                            const p = (typeof fi === 'string' ? fi : fi?.path || '').replace(/\\/g, '/').toLowerCase().trim();
                            return p.length > 0 && (p === normPath || p.endsWith('/' + normPath) || normPath.endsWith('/' + p));
                        });
                        let bytes = (typeof itemData === 'object' && itemData) ? ((itemData as any).bytes || 0) : 0;
                        let tokens = (typeof itemData === 'object' && itemData) ? ((itemData as any).tokens || 0) : 0;
                        if (tokens === 0 && state.fileTokensMap?.[filePath]) tokens = state.fileTokensMap[filePath];
                        if (bytes === 0 && tokens > 0) bytes = Math.round(tokens * 3.5);
                        else if (tokens === 0 && bytes > 0) tokens = Math.max(1, Math.ceil(bytes / 3.5));

                        let formattedBytes = `${bytes} B`;
                        if (bytes >= 1024 * 1024) formattedBytes = `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
                        else if (bytes >= 1024) formattedBytes = `${(bytes / 1024).toFixed(1)} KB`;
                        const displayTok = tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : `${tokens}`;

                        if (isMuted) {
                            badge.className = 'file-token-badge weight-muted';
                            badge.title = `Muted: ${bytes.toLocaleString()} bytes (~${tokens.toLocaleString()} tokens liberated / 0 active tokens)`;
                            badge.textContent = `${formattedBytes} [MUTED]`;
                        } else {
                            const weightClass = bytes >= 35000 ? 'weight-heavy' : (bytes >= 10000 ? 'weight-medium' : 'weight-light');
                            badge.className = `file-token-badge ${weightClass}`;
                            badge.title = `Size: ${bytes.toLocaleString()} bytes (~${tokens.toLocaleString()} tokens)`;
                            badge.textContent = `${formattedBytes} (~${displayTok} tok)`;
                        }
                    }
                    const folderDetails = row.closest('.context-tree-folder');
                    if (folderDetails) updateFolderMuteDom(folderDetails as HTMLElement);
                }
            });
        };

        container.querySelectorAll('.file-state-select').forEach(sel => {
            sel.addEventListener('change', (e) => {
                e.stopPropagation();
                const selectEl = sel as HTMLSelectElement;
                const pathVal = selectEl.dataset.path;
                const targetState = selectEl.value;
                if (!pathVal) return;
                if (targetState === 'included') {
                    if (callbacks.onLoadUnloadedFile) callbacks.onLoadUnloadedFile(pathVal);
                    else callbacks.onToggleMuteFile(pathVal, false);
                } else if (targetState === 'definitions-only') {
                    callbacks.onToggleStructure(pathVal, 'definitions-only');
                } else if (targetState === 'muted') {
                    callbacks.onToggleMuteFile(pathVal, true);
                } else if (targetState === 'unloaded') {
                    callbacks.onRemoveSingle(pathVal, selectEl.closest('.context-item') as HTMLElement | null);
                }
            });
        });

        container.querySelectorAll('.folder-state-select').forEach(sel => {
            sel.addEventListener('click', (e) => {
                e.stopPropagation();
            });
            sel.addEventListener('change', (e) => {
                e.stopPropagation();
                const selectEl = sel as HTMLSelectElement;
                const rawPaths = selectEl.dataset.paths;
                const targetState = selectEl.value;
                if (!rawPaths || targetState === 'mixed') return;
                try {
                    const paths: string[] = JSON.parse(decodeURIComponent(rawPaths));
                    if (paths.length === 0) return;
                    if (targetState === 'included') {
                        callbacks.onBulkUnmute(paths);
                    } else if (targetState === 'definitions-only') {
                        callbacks.onBulkStructure(paths);
                    } else if (targetState === 'muted') {
                        callbacks.onBulkMute(paths);
                    } else if (targetState === 'unloaded') {
                        callbacks.onBulkRemove(paths);
                    }
                } catch {}
            });
        });

        container.querySelectorAll('.toggle-mute-folder-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                const btnEl = btn as HTMLElement;
                const rawPaths = btnEl.dataset.paths;
                const action = btnEl.dataset.action;
                if (!rawPaths) return;
                try {
                    const paths: string[] = JSON.parse(decodeURIComponent(rawPaths));
                    if (paths.length > 0) {
                        const isUnmuting = action === 'unmute';
                        paths.forEach(p => updateFileMuteDom(p, !isUnmuting));
                        callbacks.onBulkMuteFolder(paths, isUnmuting);
                    }
                } catch {}
            });
        });

        container.querySelectorAll('.remove-context-btn[data-type="file"]').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const target = e.currentTarget as HTMLElement;
                const value = target.dataset.value;
                if (value) callbacks.onRemoveSingle(value, target.closest('.context-item') as HTMLElement | null);
            });
        });

        container.querySelectorAll('.open-context-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const value = (e.currentTarget as HTMLElement).dataset.value;
                if (value) vscode.postMessage({ command: 'openFile', path: value });
            });
        });

        const govBtn = container.querySelector('.fp-governor-btn') as HTMLElement;
        if (govBtn && callbacks.onOpenLibrarian) {
            govBtn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                callbacks.onOpenLibrarian!();
            };
        }

        const presetSelect = container.querySelector('.fp-preset-select') as HTMLSelectElement;
        if (presetSelect) {
            import('./ui.js').then(ui => ui.refreshVisibilityPresetsDropdowns());
            presetSelect.onchange = (e) => {
                e.stopPropagation();
                if (presetSelect.value) callbacks.onApplyPreset(presetSelect.value);
            };
        }

        const sortSelect = container.querySelector('.fp-sort-select') as HTMLSelectElement;
        if (sortSelect) {
            sortSelect.onchange = (e) => {
                e.stopPropagation();
                callbacks.onSortChange(sortSelect.value);
            };
        }

        const sortBtn = container.querySelector('.fp-sort-cycle-btn') as HTMLElement;
        if (sortBtn) {
            sortBtn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                const orders = ['tree', 'visible-first', 'muted-first', 'heavy-to-light', 'light-to-heavy', 'name', 'modified'];
                const curIdx = orders.indexOf(callbacks.sortOrder);
                const nextOrder = orders[(curIdx + 1) % orders.length];
                callbacks.onSortChange(nextOrder);
            };
        }
    }

    public static bindGestures(dashboard: HTMLElement, files: string[], skills: any[]) {
        // Bind HUD in-discussion search bar events
        const hudSearchInp = dashboard.querySelector('#hud-search-input') as HTMLInputElement;
        const hudCodeToggle = dashboard.querySelector('#hud-search-code-toggle') as HTMLElement;
        const hudPrev = dashboard.querySelector('#hud-search-prev') as HTMLElement;
        const hudNext = dashboard.querySelector('#hud-search-next') as HTMLElement;
        const hudClear = dashboard.querySelector('#hud-search-clear') as HTMLElement;
        const hudAllBtn = dashboard.querySelector('#hud-search-all-btn') as HTMLElement;

        if (hudSearchInp) {
            import('./search.js').then(searchModule => {
                let debounceTimer: any;

                if (hudCodeToggle) {
                    const isCodeActive = (state as any).searchScope === 'all';
                    hudCodeToggle.classList.toggle('active', isCodeActive);
                    hudCodeToggle.style.opacity = isCodeActive ? '1' : '0.5';
                    hudCodeToggle.style.color = isCodeActive ? 'var(--vscode-textLink-foreground)' : '';
                    hudCodeToggle.title = isCodeActive
                        ? "Search Scope: Discussion & Code Files (Click for Discussion Text only)"
                        : "Search Scope: Discussion Text Only (Click to include Code & Files)";

                    hudCodeToggle.onclick = (e: MouseEvent) => {
                        e.preventDefault();
                        e.stopPropagation();
                        (state as any).searchScope = (state as any).searchScope === 'discussion' ? 'all' : 'discussion';
                        const nowActive = (state as any).searchScope === 'all';
                        hudCodeToggle.classList.toggle('active', nowActive);
                        hudCodeToggle.style.opacity = nowActive ? '1' : '0.5';
                        hudCodeToggle.style.color = nowActive ? 'var(--vscode-textLink-foreground)' : '';
                        hudCodeToggle.title = nowActive
                            ? "Search Scope: Discussion & Code Files (Click for Discussion Text only)"
                            : "Search Scope: Discussion Text Only (Click to include Code & Files)";
                        searchModule.performSearch();
                    };
                }

                hudSearchInp.oninput = () => {
                    clearTimeout(debounceTimer);
                    if (hudClear) hudClear.style.display = hudSearchInp.value.length > 0 ? 'inline-flex' : 'none';
                    debounceTimer = setTimeout(() => {
                        searchModule.performSearch();
                    }, 150);
                };

                hudSearchInp.onkeydown = (e: KeyboardEvent) => {
                    if (e.key === 'Enter') {
                        e.preventDefault();
                        if (e.shiftKey) {
                            searchModule.navigateSearch(-1);
                        } else {
                            if (state.searchMatches.length === 0) searchModule.performSearch();
                            else searchModule.navigateSearch(1);
                        }
                    } else if (e.key === 'Escape') {
                        hudSearchInp.value = '';
                        if (hudClear) hudClear.style.display = 'none';
                        searchModule.clearSearch();
                        hudSearchInp.blur();
                    }
                };

                if (hudPrev) hudPrev.onclick = (e) => { e.preventDefault(); e.stopPropagation(); searchModule.navigateSearch(-1); };
                if (hudNext) hudNext.onclick = (e) => { e.preventDefault(); e.stopPropagation(); searchModule.navigateSearch(1); };
                if (hudClear) hudClear.onclick = (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    hudSearchInp.value = '';
                    hudClear.style.display = 'none';
                    searchModule.clearSearch();
                };
                if (hudAllBtn) hudAllBtn.onclick = (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (dom.discussionSearchModal) {
                        dom.discussionSearchModal.classList.add('visible');
                        if (dom.discussionSearchInput) {
                            dom.discussionSearchInput.value = hudSearchInp.value;
                            dom.discussionSearchInput.focus();
                        }
                    }
                };
            });
        }

        // QA Suite (Test & Debug) Menu Binding
        const qaBadge = dashboard.querySelector('#hud-qa-menu-btn') as HTMLElement;
        const qaMenu = dashboard.querySelector('#hud-qa-menu') as HTMLElement;
        if (qaBadge && qaMenu) {
            qaBadge.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                const isOpening = !qaMenu.classList.contains('visible');
                document.querySelectorAll('.custom-menu').forEach(m => m.classList.remove('visible'));
                if (isOpening) {
                    const adjustFn = (window as any).adjustMenuPosition || ((trig: HTMLElement, mn: HTMLElement) => {
                        mn.style.top = '100%';
                        mn.style.bottom = 'auto';
                    });
                    adjustFn(qaBadge, qaMenu);
                    qaMenu.classList.add('visible');
                }
            };

            qaMenu.querySelectorAll('.qa-menu-opt').forEach((item: any) => {
                item.onclick = (e: MouseEvent) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const action = item.dataset.action;
                    qaMenu.classList.remove('visible');
                    if (action === 'test') {
                        vscode.postMessage({ command: 'runTestsAndReport' });
                    } else if (action === 'debug') {
                        vscode.postMessage({ command: 'startDebugLoop' });
                    }
                };
            });
        }

        // Fork & History Compression Menu Binding
        const forkHistoryBadge = dashboard.querySelector('#hud-fork-history-menu-btn') as HTMLElement;
        const forkHistoryMenu = dashboard.querySelector('#hud-fork-history-menu') as HTMLElement;
        if (forkHistoryBadge && forkHistoryMenu) {
            forkHistoryBadge.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                const isOpening = !forkHistoryMenu.classList.contains('visible');
                document.querySelectorAll('.custom-menu').forEach(m => m.classList.remove('visible'));
                if (isOpening) {
                    const adjustFn = (window as any).adjustMenuPosition || ((trig: HTMLElement, mn: HTMLElement) => {
                        mn.style.top = '100%';
                        mn.style.bottom = 'auto';
                    });
                    adjustFn(forkHistoryBadge, forkHistoryMenu);
                    forkHistoryMenu.classList.add('visible');
                }
            };

            forkHistoryMenu.querySelectorAll('.fork-history-menu-opt').forEach((item: any) => {
                item.onclick = (e: MouseEvent) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const action = item.dataset.action;
                    forkHistoryMenu.classList.remove('visible');
                    if (action === 'simple-fork') {
                        vscode.postMessage({ command: 'newDiscussionWithSameContext' });
                    } else if (action === 'fork-compress') {
                        vscode.postMessage({ command: 'forkAndCompressDiscussion' });
                    } else if (action === 'compress-history') {
                        import('./ui.js').then(ui => ui.setCalculatingTokens(true, "Compressing chat history..."));
                        vscode.postMessage({ command: 'compressDiscussionHistory' });
                    }
                };
            });
        }

        const headerInterProjectBtn = dashboard.querySelector('#hud-header-inter-project-btn') as HTMLElement;
        if (headerInterProjectBtn) {
            headerInterProjectBtn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                import('./ui.js').then(ui => ui.openInterProjectPromptModal());
            };
        }

        const toggleLlmHistoryBtn = dashboard.querySelector('#hud-toggle-llm-history-btn') as HTMLElement;
        if (toggleLlmHistoryBtn) {
            toggleLlmHistoryBtn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                state.isLlmHistoryView = !state.isLlmHistoryView;
                vscode.postMessage({
                    command: 'toggleLlmHistoryView',
                    showLlmHistory: state.isLlmHistoryView
                });
            };
        }

        const runTestsContextBtn = dashboard.querySelector('#run-tests-context-btn') as HTMLElement;
        if (runTestsContextBtn) {
            runTestsContextBtn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                vscode.postMessage({ command: 'runTestsAndReport' });
            };
        }

        // Open Dedicated Knowledge Graph & Architecture Studio Panel
        const openKgPanelBtn = dashboard.querySelector('#hud-open-kg-panel-btn') as HTMLElement;
        if (openKgPanelBtn) {
            openKgPanelBtn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                vscode.postMessage({ command: 'openKnowledgeGraphPanel' });
            };
        }

        const headerKgStudioBtn = dashboard.querySelector('#hud-header-kg-studio-btn') as HTMLElement;
        if (headerKgStudioBtn) {
            headerKgStudioBtn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                vscode.postMessage({ command: 'openKnowledgeGraphPanel' });
            };
        }

        // Rebuild Knowledge Graph ABox Button
        const rebuildKgBtn = dashboard.querySelector('#hud-rebuild-kg-btn') as HTMLElement;
        if (rebuildKgBtn) {
            rebuildKgBtn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                rebuildKgBtn.innerHTML = '<i class="codicon codicon-sync spin"></i> <span>Rebuilding...</span>';
                (rebuildKgBtn as HTMLButtonElement).disabled = true;
                vscode.postMessage({ command: 'rebuildKnowledgeGraph' });
                setTimeout(() => {
                    rebuildKgBtn.innerHTML = '<i class="codicon codicon-sync"></i> <span>Rebuild ABox</span>';
                    (rebuildKgBtn as HTMLButtonElement).disabled = false;
                }, 4000);
            };
        }

        // Initialize Knowledge Graph Cytoscape Canvas with Guaranteed Rendering & Resilient Layout
        const kgCyContainer = dashboard.querySelector('#hud-kg-cytoscape') as HTMLElement;
        const kgDetailsAccordion = dashboard.querySelector('.knowledge-graph-details') as HTMLDetailsElement;

        const cyLib = (typeof cytoscape === 'function' ? cytoscape : undefined) || (window as any).cytoscape;

        const renderKgWithCytoscape = (graphElements?: { nodes: any[]; edges: any[] }) => {
            const currentContainer = document.getElementById('hud-kg-cytoscape');
            if (!currentContainer) return;

            if (!cyLib) {
                currentContainer.innerHTML = '<div style="display:flex; align-items:center; justify-content:center; height:100%; opacity:0.6; font-size:11px;">Cytoscape engine initializing...</div>';
                return;
            }

            (window as any)._latestKgElements = graphElements;

            const cyElements: any[] = [];
            const nodeIds = new Set<string>();

            const rawNodes = (graphElements && Array.isArray(graphElements.nodes)) ? graphElements.nodes : [];
            const rawEdges = (graphElements && Array.isArray(graphElements.edges)) ? graphElements.edges : [];

            const sanitizeCyId = (id: string) => id.replace(/^s:/, '').replace(/[^a-zA-Z0-9_]/g, '_');

            rawNodes.forEach(n => {
                if (!n.id) return;
                const safeId = sanitizeCyId(n.id);
                nodeIds.add(safeId);
                nodeIds.add(n.id);
                cyElements.push({
                    group: 'nodes',
                    data: {
                        id: safeId,
                        rawId: n.id,
                        label: n.label || n.id.replace(/^s:/, ''),
                        type: n.type || 'entity',
                        filePath: n.filePath,
                        startLine: n.startLine
                    }
                });
            });

            rawEdges.forEach(e => {
                const sSafe = sanitizeCyId(e.source);
                const tSafe = sanitizeCyId(e.target);
                if (nodeIds.has(sSafe) && nodeIds.has(tSafe)) {
                    cyElements.push({
                        group: 'edges',
                        data: {
                            id: `edge_${sSafe}_${e.label}_${tSafe}`.replace(/[^a-zA-Z0-9_]/g, '_'),
                            source: sSafe,
                            target: tSafe,
                            label: e.label || ''
                        }
                    });
                }
            });

            if (cyElements.length === 0) {
                currentContainer.innerHTML = '<div style="display:flex; flex-direction:column; align-items:center; justify-content:center; height:100%; opacity:0.8; font-size:11px; gap:8px;"><span>Knowledge Graph connections not populated yet.</span><button id="cy-quick-rebuild-btn" class="code-action-btn apply-btn" style="height:24px; font-size:10px;"><i class="codicon codicon-sync"></i> Rebuild ABox Now</button></div>';
                const qb = currentContainer.querySelector('#cy-quick-rebuild-btn') as HTMLElement;
                if (qb) {
                    qb.onclick = (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        qb.innerHTML = '<i class="codicon codicon-sync spin"></i> Building ABox...';
                        (qb as HTMLButtonElement).disabled = true;
                        vscode.postMessage({ command: 'rebuildKnowledgeGraph' });
                    };
                }
                return;
            } else {
                currentContainer.innerHTML = '';
            }

            try {
                if ((window as any)._kgCyInstance) {
                    try { (window as any)._kgCyInstance.destroy(); } catch {}
                }

                const nodeCount = cyElements.filter((el: any) => !el.data.source).length;
                const activeLayout = (window as any)._kgActiveLayoutName || (nodeCount > 60 ? 'dagre' : 'cose');

                const cy = cyLib({
                    container: currentContainer,
                    elements: cyElements,
                    hideEdgesOnViewport: true,
                    textureOnViewport: true,
                    pixelRatio: 1,
                    style: [
                        {
                            selector: 'node',
                            style: {
                                'label': 'data(label)',
                                'color': '#ffffff',
                                'font-family': 'var(--vscode-font-family), monospace',
                                'font-size': '10px',
                                'font-weight': 'bold',
                                'text-valign': 'center',
                                'text-halign': 'center',
                                'background-color': '#2d2d2d',
                                'border-width': '2px',
                                'border-color': '#555555',
                                'shape': 'round-rectangle',
                                'width': 'label',
                                'height': 24,
                                'padding': '6px',
                                'text-max-width': '160px'
                            }
                        },
                        {
                            selector: 'node[type="file"], node[type="sourcefile"]',
                            style: {
                                'background-color': '#1f4e79',
                                'border-color': '#569cd6',
                                'shape': 'round-rectangle',
                                'font-size': '10.5px'
                            }
                        },
                        {
                            selector: 'node[type="component"]',
                            style: {
                                'background-color': '#42b883',
                                'border-color': '#35495e',
                                'shape': 'round-rectangle',
                                'color': '#ffffff',
                                'font-size': '10.5px'
                            }
                        },
                        {
                            selector: 'node[type="script"]',
                            style: {
                                'background-color': '#06b6d4',
                                'border-color': '#0891b2',
                                'shape': 'round-rectangle',
                                'color': '#000000',
                                'font-size': '10px'
                            }
                        },
                        {
                            selector: 'node[type="endpoint"]',
                            style: {
                                'background-color': '#f59e0b',
                                'border-color': '#d97706',
                                'shape': 'hexagon',
                                'color': '#000000',
                                'font-size': '9.5px'
                            }
                        },
                        {
                            selector: 'node[type="store"]',
                            style: {
                                'background-color': '#8b5cf6',
                                'border-color': '#7c3aed',
                                'shape': 'barrel',
                                'color': '#ffffff',
                                'font-size': '9.5px'
                            }
                        },
                        {
                            selector: 'node[type="class"], node[type="classdefinition"]',
                            style: {
                                'background-color': '#1b5e20',
                                'border-color': '#4caf50',
                                'shape': 'ellipse'
                            }
                        },
                        {
                            selector: 'node[type="interface"], node[type="interfacedefinition"]',
                            style: {
                                'background-color': '#006064',
                                'border-color': '#00acc1',
                                'shape': 'ellipse'
                            }
                        },
                        {
                            selector: 'node[type="function"], node[type="functiondefinition"]',
                            style: {
                                'background-color': '#b7791f',
                                'border-color': '#ecc94b',
                                'shape': 'ellipse'
                            }
                        },
                        {
                            selector: 'node[type="method"], node[type="methoddefinition"]',
                            style: {
                                'background-color': '#d97706',
                                'border-color': '#fbbf24',
                                'shape': 'round-rectangle',
                                'font-size': '9.5px'
                            }
                        },
                        {
                            selector: 'node[type="library"], node[type="externallibrary"]',
                            style: {
                                'background-color': '#7c2d12',
                                'border-color': '#ea580c',
                                'shape': 'diamond'
                            }
                        },
                        {
                            selector: 'node[type="insight"], node[type="architecturalinsight"]',
                            style: {
                                'background-color': '#581c87',
                                'border-color': '#a855f7',
                                'shape': 'round-rectangle'
                            }
                        },
                        {
                            selector: 'node[type="topic"], node[type="topictag"]',
                            style: {
                                'background-color': '#9a3412',
                                'border-color': '#f97316',
                                'shape': 'hexagon'
                            }
                        },
                        {
                            selector: 'edge',
                            style: {
                                'width': 1.8,
                                'line-color': '#666666',
                                'target-arrow-color': '#888888',
                                'target-arrow-shape': 'triangle',
                                'curve-style': 'bezier',
                                'arrow-scale': 0.8,
                                'font-size': '8px',
                                'color': '#cccccc',
                                'text-background-opacity': 0.8,
                                'text-background-color': '#1e1e1e',
                                'text-background-padding': '2px',
                                'text-background-shape': 'round-rectangle',
                                'label': 'data(label)'
                            }
                        },
                        {
                            selector: 'edge[label="contains"]',
                            style: {
                                'line-color': '#3b82f6',
                                'target-arrow-color': '#3b82f6',
                                'width': 1.6
                            }
                        },
                        {
                            selector: 'edge[label="imports"]',
                            style: {
                                'line-color': '#a855f7',
                                'target-arrow-color': '#a855f7',
                                'line-style': 'dashed',
                                'width': 1.6
                            }
                        },
                        {
                            selector: 'edge[label="calls"]',
                            style: {
                                'line-color': '#eab308',
                                'target-arrow-color': '#eab308',
                                'line-style': 'dotted',
                                'width': 1.8
                            }
                        },
                        {
                            selector: 'edge[label="inherits"]',
                            style: {
                                'line-color': '#22c55e',
                                'target-arrow-color': '#22c55e',
                                'target-arrow-shape': 'triangle',
                                'width': 2.0
                            }
                        },
                        {
                            selector: 'edge[label="disjointWith"]',
                            style: {
                                'line-color': '#ef4444',
                                'target-arrow-color': '#ef4444',
                                'source-arrow-shape': 'diamond',
                                'target-arrow-shape': 'diamond',
                                'line-style': 'dashed',
                                'width': 1.5
                            }
                        }
                    ],
                    layout: {
                        name: activeLayout,
                        animate: false,
                        randomize: false,
                        componentSpacing: 35,
                        nodeRepulsion: function() { return 4500; },
                        nodeOverlap: 20,
                        idealEdgeLength: function() { return 50; },
                        edgeElasticity: function() { return 35; },
                        nestingFactor: 1.0,
                        gravity: 1.0,
                        numIter: 250,
                        padding: 25
                    }
                });

                (window as any)._kgCyInstance = cy;

                cy.on('dblclick', 'node', function(evt: any) {
                    const nodeData = evt.target.data();
                    if (nodeData) {
                        if (nodeData.filePath) {
                            vscode.postMessage({ 
                                command: 'openFile', 
                                path: nodeData.filePath,
                                line: nodeData.startLine 
                            });
                        }
                        const sparqlInp = document.getElementById('hud-kg-sparql-input') as HTMLInputElement;
                        if (sparqlInp) {
                            const targetSubject = nodeData.id.startsWith('s:') ? nodeData.id : `s:${nodeData.id}`;
                            sparqlInp.value = `SELECT ?prop ?target WHERE { ${targetSubject} ?prop ?target . } LIMIT 25`;
                        }
                    }
                });

                // Immediate and deferred resize/fit guarantees layout matches container width/height
                setTimeout(() => {
                    try {
                        cy.resize();
                        cy.fit(undefined, 25);
                    } catch {}
                }, 100);

            } catch (cyErr) {
                console.error('[KnowledgeGraph] Cytoscape init error:', cyErr);
            }
        };

        (window as any).renderKgWithCytoscape = renderKgWithCytoscape;

        const bindLayoutBtn = (id: string, layoutName: string) => {
            const btn = dashboard.querySelector(id) as HTMLElement;
            if (!btn) return;
            btn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                (window as any)._kgActiveLayoutName = layoutName;
                dashboard.querySelectorAll('#hud-kg-layout-cose-btn, #hud-kg-layout-dagre-btn, #hud-kg-layout-grid-btn').forEach((b: any) => {
                    b.className = 'code-action-btn secondary-btn';
                });
                btn.className = 'code-action-btn applied';
                const cy = (window as any)._kgCyInstance;
                if (cy) {
                    const lOptions = layoutName === 'dagre'
                        ? { name: 'dagre', rankDir: 'TB', nodeSep: 40, rankSep: 60, padding: 20 }
                        : (layoutName === 'grid'
                            ? { name: 'grid', padding: 20 }
                            : { name: 'cose', animate: false, componentSpacing: 35, gravity: 0.9, padding: 20, randomize: false, numIter: 250 });
                    cy.layout(lOptions).run();
                    setTimeout(() => { try { cy.fit(undefined, 25); } catch {} }, 60);
                }
            };
        };

        bindLayoutBtn('#hud-kg-layout-cose-btn', 'cose');
        bindLayoutBtn('#hud-kg-layout-dagre-btn', 'dagre');
        bindLayoutBtn('#hud-kg-layout-grid-btn', 'grid');

        if (kgDetailsAccordion) {
            kgDetailsAccordion.addEventListener('toggle', () => {
                if (kgDetailsAccordion.open) {
                    vscode.postMessage({ command: 'requestKnowledgeGraphData' });
                    setTimeout(() => {
                        const cy = (window as any)._kgCyInstance;
                        if (cy) {
                            try {
                                cy.resize();
                                cy.fit(undefined, 25);
                            } catch {}
                        } else if ((window as any).renderKgWithCytoscape) {
                            (window as any).renderKgWithCytoscape((window as any)._latestKgElements);
                        }
                    }, 120);
                }
            });
        }

        // Lazy on-demand loading: Only render cached graph elements if the knowledge accordion is already open
        if (kgDetailsAccordion?.open && (window as any).renderKgWithCytoscape && (window as any)._latestKgElements) {
            (window as any).renderKgWithCytoscape((window as any)._latestKgElements);
        }

        // Live SPARQL Query Bar & AI Text-to-SPARQL Assistant
        const sparqlInput = dashboard.querySelector('#hud-kg-sparql-input') as HTMLInputElement;
        const sparqlBtn = dashboard.querySelector('#hud-kg-run-sparql-btn') as HTMLElement;
        const sparqlResultsArea = dashboard.querySelector('#hud-kg-sparql-results') as HTMLElement;
        const sparqlPresets = dashboard.querySelector('#hud-kg-sparql-presets') as HTMLSelectElement;
        const presetDesc = dashboard.querySelector('#hud-kg-preset-description') as HTMLElement;

        const modeSparqlBtn = dashboard.querySelector('#hud-kg-mode-sparql-btn') as HTMLElement;
        const modeNlBtn = dashboard.querySelector('#hud-kg-mode-nl-btn') as HTMLElement;
        const sparqlRow = dashboard.querySelector('#hud-kg-sparql-row') as HTMLElement;
        const nlRow = dashboard.querySelector('#hud-kg-nl-row') as HTMLElement;
        const nlInput = dashboard.querySelector('#hud-kg-nl-input') as HTMLInputElement;
        const nlBtn = dashboard.querySelector('#hud-kg-run-nl-btn') as HTMLElement;

        const executeSparqlInDrawer = (customQuery?: string) => {
            const queryText = (customQuery || sparqlInput?.value || '').trim();
            if (!queryText || !sparqlResultsArea) return;
            sparqlResultsArea.style.display = 'block';
            sparqlResultsArea.innerHTML = '<span class="spinner"></span> Executing SPARQL query on knowledge graph...';
            vscode.postMessage({
                command: 'executeLollmsCommand',
                details: {
                    command: 'lollms-vs-coder.runSparqlQueryDirectly',
                    params: {
                        query: queryText,
                        reprompt: false
                    }
                }
            });
        };

        if (sparqlBtn && sparqlInput) {
            sparqlBtn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                executeSparqlInDrawer();
            };

            sparqlInput.onkeydown = (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    executeSparqlInDrawer();
                }
            };
        }

        // Mode Switching (Direct SPARQL vs. Plain English AI Query)
        if (modeSparqlBtn && modeNlBtn && sparqlRow && nlRow) {
            modeSparqlBtn.onclick = (e) => {
                e.preventDefault();
                modeSparqlBtn.className = 'code-action-btn applied';
                modeNlBtn.className = 'code-action-btn secondary-btn';
                sparqlRow.style.display = 'flex';
                nlRow.style.display = 'none';
                sparqlInput?.focus();
            };

            modeNlBtn.onclick = (e) => {
                e.preventDefault();
                modeNlBtn.className = 'code-action-btn applied';
                modeSparqlBtn.className = 'code-action-btn secondary-btn';
                nlRow.style.display = 'flex';
                sparqlRow.style.display = 'none';
                nlInput?.focus();
            };
        }

        // Natural Language Query Translation
        if (nlBtn && nlInput) {
            const executeNlQuery = () => {
                const queryText = nlInput.value.trim();
                if (!queryText || !sparqlResultsArea) return;
                sparqlResultsArea.style.display = 'block';
                sparqlResultsArea.innerHTML = '<span class="spinner"></span> Consulting AI to translate English question into SPARQL-lite query...';
                vscode.postMessage({
                    command: 'translateTextToSparql',
                    query: queryText
                });
            };

            nlBtn.onclick = (e) => {
                e.preventDefault();
                executeNlQuery();
            };

            nlInput.onkeydown = (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    executeNlQuery();
                }
            };
        }

        // Curated SPARQL Blueprints Dropdown
        if (sparqlPresets && sparqlInput) {
            const presetMap: Record<string, string> = {
                functions_files: `SELECT ?func ?file WHERE {\n  ?file s:containsEntity ?func .\n  ?func a s:FunctionDefinition\n} LIMIT 25`,
                classes_methods: `SELECT ?class ?method WHERE {\n  ?class a s:ClassDefinition .\n  ?class s:containsEntity ?method .\n  ?method a s:MethodDefinition\n} LIMIT 25`,
                api_routes: `SELECT ?route ?file WHERE {\n  ?file s:containsEntity ?route .\n  ?route a s:APIRoute\n} LIMIT 25`,
                vue_components: `SELECT ?component ?entity WHERE {\n  ?component a s:VueComponent .\n  ?component s:containsEntity ?entity\n} LIMIT 25`,
                file_imports: `SELECT ?sourceFile ?importedModule WHERE {\n  ?sourceFile a s:SourceFile .\n  ?sourceFile s:importsModule ?importedModule\n} LIMIT 25`,
                class_inheritance: `SELECT ?childClass ?parentClass WHERE {\n  ?childClass s:inheritsFrom ?parentClass\n} LIMIT 25`,
                disjoint_names: `SELECT ?entityA ?entityB WHERE {\n  ?entityA s:disjointWith ?entityB\n} LIMIT 25`,
                scripts_ops: `SELECT ?script ?func WHERE {\n  ?script a s:AutomationScript .\n  ?script s:containsEntity ?func\n} LIMIT 25`
            };

            sparqlPresets.onchange = () => {
                const key = sparqlPresets.value;
                const opt = sparqlPresets.options[sparqlPresets.selectedIndex];
                const desc = opt?.dataset.desc || '';

                if (key && presetMap[key]) {
                    sparqlInput.value = presetMap[key].replace(/\n\s*/g, ' ');
                    if (presetDesc) {
                        presetDesc.style.display = 'block';
                        presetDesc.textContent = `💡 ${desc}`;
                    }
                    if (modeSparqlBtn) modeSparqlBtn.click();
                    executeSparqlInDrawer(presetMap[key]);
                } else if (presetDesc) {
                    presetDesc.style.display = 'none';
                }
            };
        }

        const copyGraphBtn = dashboard.querySelector('#hud-copy-knowledge-graph-btn') as HTMLElement;
        if (copyGraphBtn) {
            copyGraphBtn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                const reportText = (state.lastContextData as any)?.governorReport || "";
                if (reportText) {
                    vscode.postMessage({ command: 'copyToClipboard', text: reportText });
                    copyGraphBtn.innerHTML = '<i class="codicon codicon-check"></i>';
                    setTimeout(() => { copyGraphBtn.innerHTML = '<i class="codicon codicon-copy"></i>'; }, 2000);
                } else {
                    vscode.postMessage({ command: 'showWarning', message: 'Knowledge Graph is currently empty.' });
                }
            };
        }

        const resetGraphBtn = dashboard.querySelector('#hud-reset-knowledge-graph-btn') as HTMLElement;
        if (resetGraphBtn) {
            resetGraphBtn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                vscode.postMessage({ command: 'resetKnowledge' });
            };
        }

        // Explicit Expand/Collapse Button Binding
        const toggleExpandBtn = dashboard.querySelector('#hud-toggle-expand-btn') as HTMLElement;
        const hudBodyPanel = dashboard.querySelector('#hud-body-panel') as HTMLElement;
        const expandIcon = dashboard.querySelector('#hud-expand-icon') as HTMLElement;
        const expandLabel = dashboard.querySelector('#hud-expand-label') as HTMLElement;

        if (toggleExpandBtn && hudBodyPanel) {
            toggleExpandBtn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                state.isHudExpanded = !state.isHudExpanded;
                dashboard.dataset.expanded = state.isHudExpanded ? 'true' : 'false';
                hudBodyPanel.style.display = state.isHudExpanded ? 'flex' : 'none';

                if (expandIcon) {
                    expandIcon.className = `codicon ${state.isHudExpanded ? 'codicon-chevron-up' : 'codicon-chevron-down'}`;
                }
                if (expandLabel) {
                    expandLabel.textContent = state.isHudExpanded ? 'Collapse' : 'Expand';
                }
                toggleExpandBtn.title = state.isHudExpanded ? 'Collapse Context Panel' : 'Expand Context Panel to inspect & configure';

                if (state.isHudExpanded && !hudBodyPanel.hasAttribute('data-hydrated')) {
                    updateContext();
                }
            };
        }

        // Dedicated HUD Quick Refresh Binding
        const quickRefresh = dashboard.querySelector('#hud-quick-refresh-btn');
        if (quickRefresh) {
            (quickRefresh as HTMLElement).onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                const icon = quickRefresh.querySelector('.codicon');
                if (icon) icon.classList.add('spin');
                const label = document.getElementById('token-count-label');
                if (label) label.textContent = 'Rescanning workspace...';
                vscode.postMessage({ command: 'calculateTokens', force: true });
                setTimeout(() => { if (icon) icon.classList.remove('spin'); }, 1200);
            };
        }

        // Multi-file tree unmute state and interactive floating bar binder
        const queuedUnmutePaths: Set<string> = (window as any)._queuedUnmutePaths || new Set<string>();
        (window as any)._queuedUnmutePaths = queuedUnmutePaths;

        const updateFloatingUnmuteBar = () => {
            const bar = document.getElementById('tree-multi-unmute-bar');
            const countEl = document.getElementById('tree-unmute-count');
            const applyBtn = document.getElementById('tree-unmute-apply-btn') as HTMLButtonElement | null;
            if (!bar) return;

            const count = queuedUnmutePaths.size;
            if (count > 0) {
                bar.style.display = 'flex';
                if (countEl) countEl.textContent = `${count} file${count > 1 ? 's' : ''}`;
                if (applyBtn) {
                    applyBtn.innerHTML = `<i class="codicon codicon-check"></i> Unmute Selected (${count})`;
                }
            } else {
                bar.style.display = 'none';
            }

            document.querySelectorAll('.tree-unmute-tag[data-path]').forEach((tag: any) => {
                const p = tag.dataset.path;
                tag.classList.toggle('selected', queuedUnmutePaths.has(p));
            });
            document.querySelectorAll('.context-item[data-path]').forEach((item: any) => {
                const p = item.dataset.path;
                item.classList.toggle('queued-for-unmute', queuedUnmutePaths.has(p));
            });
        };
        (window as any).updateFloatingUnmuteBar = updateFloatingUnmuteBar;

        if (!(window as any)._treeUnmuteDelegationInstalled) {
            (window as any)._treeUnmuteDelegationInstalled = true;

            document.addEventListener('click', (e: MouseEvent) => {
                const target = e.target as HTMLElement;

                // 1. Click on [M] or [D] tag in text tree manifest
                const treeTag = target.closest('.tree-unmute-tag') as HTMLElement;
                if (treeTag) {
                    e.preventDefault();
                    e.stopPropagation();
                    const p = treeTag.dataset.path;
                    if (p) {
                        queuedUnmutePaths.clear();
                        updateFloatingUnmuteBar();
                        vscode.postMessage({ command: 'bulkUnmuteFiles', paths: [p] });
                    }
                    return;
                }

                // 2. Click on [MUTED] token badge in HUD or Wizard tree list
                const mutePill = target.closest('.clickable-unmute-pill') as HTMLElement;
                if (mutePill) {
                    e.preventDefault();
                    e.stopPropagation();
                    const p = mutePill.dataset.path;
                    if (p) {
                        if (mutePill.closest('#wizard-files-panel-host')) {
                            import('./ui.js').then(ui => {
                                ui.setWizardFilesMuted([p], false);
                                ui.renderWizardFileList();
                            });
                            return;
                        }
                        queuedUnmutePaths.clear();
                        updateFloatingUnmuteBar();
                        vscode.postMessage({ command: 'bulkUnmuteFiles', paths: [p] });
                    }
                    return;
                }

                // 3. Click on folder [MUTED] token badge in HUD tree list
                const folderPill = target.closest('.clickable-folder-unmute-pill') as HTMLElement;
                if (folderPill) {
                    e.preventDefault();
                    e.stopPropagation();
                    const rawPaths = folderPill.dataset.paths;
                    if (rawPaths) {
                        try {
                            const paths: string[] = JSON.parse(decodeURIComponent(rawPaths));
                            const currentMuted = state.mutedFiles || [];
                            const mutedInFolder = paths.filter(p => currentMuted.some((m: string) => m.toLowerCase().trim() === p.toLowerCase().trim()));
                            mutedInFolder.forEach(p => queuedUnmutePaths.add(p));
                            updateFloatingUnmuteBar();
                        } catch {}
                    }
                    return;
                }

                // 4. Ctrl/Cmd+click on muted file row in tree
                const mutedRow = target.closest('.context-item.file-muted .file-row-main') as HTMLElement;
                if (mutedRow && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault();
                    e.stopPropagation();
                    const p = mutedRow.dataset.path || (mutedRow.closest('.context-item') as HTMLElement)?.dataset.path;
                    if (p) {
                        if (queuedUnmutePaths.has(p)) queuedUnmutePaths.delete(p);
                        else queuedUnmutePaths.add(p);
                        updateFloatingUnmuteBar();
                    }
                    return;
                }

                // 5. Apply multi-unmute button click
                const applyBtn = target.closest('#tree-unmute-apply-btn');
                if (applyBtn) {
                    e.preventDefault();
                    e.stopPropagation();
                    const paths = Array.from(queuedUnmutePaths);
                    if (paths.length > 0) {
                        vscode.postMessage({ command: 'bulkUnmuteFiles', paths });
                        queuedUnmutePaths.clear();
                        updateFloatingUnmuteBar();
                    }
                    return;
                }

                // 6. Cancel multi-unmute selection button click
                const cancelBtn = target.closest('#tree-unmute-cancel-btn');
                if (cancelBtn) {
                    e.preventDefault();
                    e.stopPropagation();
                    queuedUnmutePaths.clear();
                    updateFloatingUnmuteBar();
                    return;
                }
            });

            // Double click to instantly unmute a single file
            document.addEventListener('dblclick', (e: MouseEvent) => {
                const target = e.target as HTMLElement;
                const quickTarget = target.closest('.tree-unmute-tag, .clickable-unmute-pill') as HTMLElement;
                if (quickTarget) {
                    e.preventDefault();
                    e.stopPropagation();
                    const p = quickTarget.dataset.path;
                    if (p) {
                        queuedUnmutePaths.clear();
                        updateFloatingUnmuteBar();
                        vscode.postMessage({ command: 'bulkUnmuteFiles', paths: [p] });
                    }
                }
            });
        }

        // Helper to retrieve accurate token weight for optimistic HUD recalculations
        const getFileTokenWeight = (filePath: string): number => {
            if (!filePath) return 100;
            const norm = filePath.replace(/\\/g, '/').toLowerCase().trim();
            if (state.fileTokensMap) {
                for (const [k, v] of Object.entries(state.fileTokensMap)) {
                    const cleanK = k.replace(/\\/g, '/').toLowerCase().trim();
                    if (cleanK === norm || cleanK.endsWith('/' + norm) || norm.endsWith('/' + cleanK)) {
                        if (v > 0) return v;
                    }
                }
            }
            const fileEntry = state.lastContextData?.files?.find((f: any) => {
                const p = (typeof f === 'string' ? f : f?.path || '').replace(/\\/g, '/').toLowerCase().trim();
                return p === norm || p.endsWith('/' + norm) || norm.endsWith('/' + p);
            });
            if (fileEntry && typeof fileEntry === 'object') {
                const fe = fileEntry as any;
                if (fe.tokens && fe.tokens > 0) return fe.tokens;
                if (fe.bytes && fe.bytes > 0) return Math.max(1, Math.ceil(fe.bytes / 3.5));
            }
            const row = document.querySelector(`.context-item[data-path="${filePath}"]`);
            if (row) {
                const badge = row.querySelector('.file-token-badge:not(.file-mtime-badge)');
                const match = badge?.textContent?.match(/~?(\d+(?:\.\d+)?k?)\s*tok/i);
                if (match) {
                    const val = match[1].toLowerCase();
                    if (val.endsWith('k')) return Math.round(parseFloat(val) * 1000);
                    return parseInt(val, 10);
                }
            }
            return 100;
        };

        ContextBinder.bindFilesPanel(dashboard, {
            filterQuery: (state as any).hudFileFilterQuery || '',
            sortOrder: state.fileSortOrder || 'heavy-to-light',
            getMutedFiles: () => state.mutedFiles || [],
            onFilterChange: (q) => {
                const prevQ = ((state as any).hudFileFilterQuery || '').trim();
                (state as any).hudFileFilterQuery = q;
                if ((q.trim().length > 0 || prevQ.length > 0) && !state.showUnloadedFiles) {
                    updateContext();
                    const freshInp = document.getElementById('hud-files-search-input') as HTMLInputElement;
                    if (freshInp) {
                        freshInp.focus();
                        freshInp.setSelectionRange(freshInp.value.length, freshInp.value.length);
                    }
                }
            },
            onToggleUnloaded: () => {
                state.showUnloadedFiles = !state.showUnloadedFiles;
                updateContext();
            },
            onLoadUnloadedFile: (filePath) => {
                vscode.postMessage({ command: 'addFilesToContext', files: [filePath] });
            },
            onSortChange: (newOrder) => {
                state.fileSortOrder = newOrder as any;
                try { localStorage.setItem('lollms_file_sort_order', newOrder); } catch {}
                updateContext();
            },
            onToggleInlineBulk: () => {
                (state as any).isInlineBulkMode = !(state as any).isInlineBulkMode;
                updateContext();
            },
            onApplyPreset: (sel) => {
                vscode.postMessage({ command: 'applyVisibilityPreset', name: sel });
            },
            onOpenLibrarian: () => {
                import('./ui.js').then(ui => ui.openGovernorFilterModal());
            },
            onToggleMuteFile: (pathVal, isMutingNow) => {
                if (!state.mutedFiles) state.mutedFiles = [];
                if (isMutingNow) {
                    if (!state.mutedFiles.some(p => areFilesMatching(p, pathVal))) {
                        state.mutedFiles.push(pathVal);
                    }
                } else {
                    state.mutedFiles = state.mutedFiles.filter(p => !areFilesMatching(p, pathVal));
                }
                if (state.lastContextData) state.lastContextData.mutedFiles = [...state.mutedFiles];

                const fileTok = getFileTokenWeight(pathVal);
                if (state.lastTokenMetrics && fileTok > 0) {
                    if (isMutingNow) {
                        state.lastTokenMetrics.totalTokens = Math.max(0, state.lastTokenMetrics.totalTokens - fileTok);
                        if (state.lastTokenMetrics.segments?.files !== undefined) {
                            state.lastTokenMetrics.segments.files = Math.max(0, state.lastTokenMetrics.segments.files - fileTok);
                        }
                    } else {
                        state.lastTokenMetrics.totalTokens += fileTok;
                        if (state.lastTokenMetrics.segments?.files !== undefined) {
                            state.lastTokenMetrics.segments.files += fileTok;
                        }
                    }
                    const barContainer = document.getElementById('token-progress-container');
                    const labelEl = document.getElementById('token-count-label');
                    if (labelEl) {
                        labelEl.textContent = `Tokens: ${state.lastTokenMetrics.totalTokens.toLocaleString()} / ${state.lastTokenMetrics.contextSize.toLocaleString()} (Updating...)`;
                    }
                    updateProgressBar(barContainer, state.lastTokenMetrics.totalTokens, state.lastTokenMetrics.contextSize, state.lastTokenMetrics.segments);
                }
                setCalculatingTokens(true, "Updating tokens...");
                updateContext();
                vscode.postMessage({ command: 'toggleMuteFile', path: pathVal, muted: isMutingNow });
            },
            onBulkMuteFolder: (paths, isUnmuting) => {
                if (!state.mutedFiles) state.mutedFiles = [];
                if (isUnmuting) {
                    state.mutedFiles = state.mutedFiles.filter(m => !paths.some(p => areFilesMatching(m, p)));
                    vscode.postMessage({ command: 'bulkUnmuteFiles', paths });
                } else {
                    paths.forEach(p => {
                        if (!state.mutedFiles.some(m => areFilesMatching(m, p))) {
                            state.mutedFiles.push(p);
                        }
                    });
                    vscode.postMessage({ command: 'bulkMuteFiles', paths });
                }
                if (state.lastContextData) state.lastContextData.mutedFiles = [...state.mutedFiles];

                let totalDelta = 0;
                paths.forEach(p => { totalDelta += (state.fileTokensMap?.[p] || 0); });
                if (state.lastTokenMetrics && totalDelta > 0) {
                    if (!isUnmuting) {
                        const allFiles = (state.lastContextData?.files || []).map((f: any) => typeof f === 'string' ? f : (f?.path || ''));
                        const isAllMuted = allFiles.length > 0 && allFiles.every(p => {
                            const cleanP = p.replace(/\\/g, '/').toLowerCase().trim();
                            return state.mutedFiles.some(m => {
                                const cleanM = m.replace(/\\/g, '/').toLowerCase().trim();
                                return cleanM === cleanP || cleanM.endsWith('/' + cleanP) || cleanP.endsWith('/' + cleanM);
                            });
                        });
                        if (isAllMuted && state.lastTokenMetrics.segments) {
                            const prevFiles = state.lastTokenMetrics.segments.files || 0;
                            state.lastTokenMetrics.totalTokens = Math.max(0, state.lastTokenMetrics.totalTokens - prevFiles);
                            state.lastTokenMetrics.segments.files = 0;
                        } else if (totalDelta > 0) {
                            state.lastTokenMetrics.totalTokens = Math.max(0, state.lastTokenMetrics.totalTokens - totalDelta);
                            if (state.lastTokenMetrics.segments?.files !== undefined) {
                                state.lastTokenMetrics.segments.files = Math.max(0, state.lastTokenMetrics.segments.files - totalDelta);
                            }
                        }
                    } else {
                        state.lastTokenMetrics.totalTokens += totalDelta;
                        if (state.lastTokenMetrics.segments?.files !== undefined) {
                            state.lastTokenMetrics.segments.files += totalDelta;
                        }
                    }
                    const barContainer = document.getElementById('token-progress-container');
                    const labelEl = document.getElementById('token-count-label');
                    if (labelEl) {
                        labelEl.textContent = `Tokens: ${state.lastTokenMetrics.totalTokens.toLocaleString()} / ${state.lastTokenMetrics.contextSize.toLocaleString()}`;
                    }
                    updateProgressBar(barContainer, state.lastTokenMetrics.totalTokens, state.lastTokenMetrics.contextSize, state.lastTokenMetrics.segments);
                }
                setCalculatingTokens(true, "Updating tokens...");
            },
            onBulkMute: (paths) => {
                if (!state.mutedFiles) state.mutedFiles = [];
                paths.forEach(p => {
                    if (!state.mutedFiles.some(m => areFilesMatching(m, p))) {
                        state.mutedFiles.push(p);
                    }
                });
                if (state.lastContextData) state.lastContextData.mutedFiles = [...state.mutedFiles];
                updateContext();
                vscode.postMessage({ command: 'bulkMuteFiles', paths });
            },
            onBulkUnmute: (paths) => vscode.postMessage({ command: 'bulkUnmuteFiles', paths }),
            onBulkStructure: (paths) => vscode.postMessage({ command: 'bulkSetFilesStructure', paths, targetState: 'definitions-only' }),
            onBulkRemove: (paths) => vscode.postMessage({ command: 'bulkRemoveFiles', paths }),
            onRemoveSingle: (value, row) => {
                if (row) {
                    row.style.opacity = '0.3';
                    row.style.pointerEvents = 'none';
                }
                if (state.lastContextData && Array.isArray(state.lastContextData.files)) {
                    state.lastContextData.files = state.lastContextData.files.filter((item: any) => {
                        const p = typeof item === 'string' ? item : (item?.path || '');
                        return p !== value && p.toLowerCase() !== value.toLowerCase();
                    });
                }
                vscode.postMessage({ command: 'removeFileFromContext', path: value });
            },
            onToggleStructure: (p, targetState) => {
                const isNowDefOnly = targetState === 'definitions-only';
                const fileTok = getFileTokenWeight(p);
                const structTok = Math.min(fileTok, Math.max(25, Math.round(fileTok * 0.15)));
                const delta = fileTok - structTok;
                if (state.lastTokenMetrics) {
                    if (isNowDefOnly) {
                        state.lastTokenMetrics.totalTokens = Math.max(0, state.lastTokenMetrics.totalTokens - delta);
                        if (state.lastTokenMetrics.segments?.files !== undefined) {
                            state.lastTokenMetrics.segments.files = Math.max(0, state.lastTokenMetrics.segments.files - delta);
                        }
                    } else {
                        state.lastTokenMetrics.totalTokens += delta;
                        if (state.lastTokenMetrics.segments?.files !== undefined) {
                            state.lastTokenMetrics.segments.files += delta;
                        }
                    }
                    const barContainer = document.getElementById('token-progress-container');
                    const labelEl = document.getElementById('token-count-label');
                    if (labelEl) {
                        labelEl.textContent = `Tokens: ${state.lastTokenMetrics.totalTokens.toLocaleString()} / ${state.lastTokenMetrics.contextSize.toLocaleString()} (Updating...)`;
                    }
                    updateProgressBar(barContainer, state.lastTokenMetrics.totalTokens, state.lastTokenMetrics.contextSize, state.lastTokenMetrics.segments);
                }
                setCalculatingTokens(true, "Updating structure view...");
                const regItem = (window as any).lazyFilesRegistry?.get(p);
                if (regItem && typeof regItem === 'object') regItem.state = targetState;
                const normP = p.replace(/\\/g, '/').toLowerCase();
                const ctxFile = state.lastContextData?.files?.find((fi: any) => {
                    const cf = (typeof fi === 'string' ? fi : fi.path || '').replace(/\\/g, '/').toLowerCase();
                    return cf === normP || cf.endsWith('/' + normP) || normP.endsWith('/' + cf);
                });
                if (ctxFile && typeof ctxFile === 'object') ctxFile.state = targetState;
                vscode.postMessage({ command: 'toggleFileStructure', path: p, targetState });
            }
        });

        dashboard.querySelectorAll('.toggle-mute-tool-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                const nameVal = (btn as HTMLElement).dataset.name;
                if (nameVal) vscode.postMessage({ command: 'toggleMuteTool', toolName: nameVal });
            });
        });

        dashboard.querySelectorAll('.toggle-mute-skill-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                const idVal = (btn as HTMLElement).dataset.id;
                if (idVal) vscode.postMessage({ command: 'toggleMuteSkill', skillId: idVal });
            });
        });

        dashboard.querySelectorAll('.toggle-mute-diagram-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                const typeVal = (btn as HTMLElement).dataset.type;
                if (typeVal) vscode.postMessage({ command: 'toggleMuteDiagram', diagType: typeVal });
            });
        });

        // Bind non-file deletion / removal buttons natively (files are handled by bindFilesPanel)
        dashboard.querySelectorAll('.remove-context-btn').forEach(btn => {
            const type = (btn as HTMLElement).dataset.type;
            if (type === 'file') return;
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const target = e.currentTarget as HTMLElement;
                const value = target.dataset.value;
                if (type === 'skill') {
                    vscode.postMessage({ command: 'removeSkillFromContext', skillId: value });
                } else if (type === 'diagram') {
                    vscode.postMessage({ 
                        command: 'updateDiscussionCapabilitiesPartial', 
                        partial: { removeDiagram: value } 
                    });
                } else if (type === 'tool') {
                    vscode.postMessage({ command: 'removeToolFromContext', toolName: value });
                }
            });
        });

        // Bind Summarizers natively
        dashboard.querySelectorAll('.summarize-context-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const target = e.currentTarget as HTMLElement;
                const value = target.dataset.value;
                if (value) {
                    vscode.postMessage({ command: 'summarizeContextFile', path: value });
                }
            });
        });

        // Helper to extract file path string
        const getFilePath = (item: any) => typeof item === 'string' ? item : (item?.path || '');

        // Bind Add Custom External Content Modal
        const addExternalTextBtn = dashboard.querySelector('#add-external-text-btn') as HTMLElement;
        if (addExternalTextBtn) {
            addExternalTextBtn.onclick = (e: MouseEvent) => {
                e.preventDefault();
                e.stopPropagation();
                const modal = document.getElementById('custom-external-text-modal');
                if (modal) {
                    modal.style.display = 'flex';
                    modal.classList.add('visible');
                    const titleInp = document.getElementById('custom-external-title-input') as HTMLInputElement;
                    if (titleInp) {
                        titleInp.value = '';
                        setTimeout(() => titleInp.focus(), 50);
                    }
                    const contentInp = document.getElementById('custom-external-content-input') as HTMLTextAreaElement;
                    if (contentInp) contentInp.value = '';
                }
            };
        }

        // Bind Add External File (.lollms/external_files)
        const addExternalFileBtn = dashboard.querySelector('#add-external-file-btn') as HTMLElement;
        if (addExternalFileBtn) {
            addExternalFileBtn.onclick = (e: MouseEvent) => {
                e.preventDefault();
                e.stopPropagation();
                vscode.postMessage({ command: 'requestAddExternalFile' });
            };
        }

        // Bind Link External File as Live Reference
        const addExternalLinkBtn = dashboard.querySelector('#add-external-link-btn') as HTMLElement;
        if (addExternalLinkBtn) {
            addExternalLinkBtn.onclick = (e: MouseEvent) => {
                e.preventDefault();
                e.stopPropagation();
                vscode.postMessage({ command: 'requestAddExternalFileLink' });
            };
        }

        // Bind Web Discovery & Research Button
        const webContextBtn = dashboard.querySelector('#web-context-btn') as HTMLElement;
        if (webContextBtn) {
            webContextBtn.onclick = (e: MouseEvent) => {
                e.preventDefault();
                e.stopPropagation();
                const modal = document.getElementById('web-modal');
                if (modal) {
                    modal.style.display = 'flex';
                    modal.classList.add('visible');
                }
            };
        }

        // Bind Project Files Bulk Operations button
        const bulkRemoveProjectBtn = dashboard.querySelector('#bulk-remove-project-btn') as HTMLElement;
        if (bulkRemoveProjectBtn) {
            bulkRemoveProjectBtn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                (state as any).isInlineBulkMode = !(state as any).isInlineBulkMode;
                updateContext();
            };
        }

        // Bind External Files Bulk Process button
        const bulkProcessExternalBtn = dashboard.querySelector('#bulk-process-external-btn') as HTMLElement;
        if (bulkProcessExternalBtn) {
            bulkProcessExternalBtn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                const currentFiles = state.lastContextData?.files || files || [];
                const externalFiles = currentFiles.filter((f: any) => !isProjectFile(f)).map(getFilePath);
                showBulkProcessModal(externalFiles);
            };
        }

        // Bind External Files Bulk Remove/Delete button
        const bulkDeleteExternalBtn = dashboard.querySelector('#bulk-delete-external-btn') as HTMLElement;
        if (bulkDeleteExternalBtn) {
            bulkDeleteExternalBtn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                const currentFiles = state.lastContextData?.files || files || [];
                const externalFiles = currentFiles.filter((f: any) => !isProjectFile(f));
                showBulkDeleteModal(externalFiles);
            };
        }

        // Bind Skills Bulk Remove button
        const bulkDeleteSkillsBtn = dashboard.querySelector('#bulk-delete-skills-btn') as HTMLElement;
        if (bulkDeleteSkillsBtn) {
            bulkDeleteSkillsBtn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                showBulkDeleteSkillsModal(skills);
            };
        }

        // Bind Tools Bulk Clear button
        const bulkRemoveToolsBtn = dashboard.querySelector('#bulk-remove-tools-btn') as HTMLElement;
        if (bulkRemoveToolsBtn) {
            bulkRemoveToolsBtn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                vscode.postMessage({
                    command: 'updateDiscussionCapabilitiesPartial',
                    partial: { importedTools: [], projectTools: [] }
                });
            };
        }

        // Bind Toolbar buttons
        const bindClick = (id: string, action: () => void) => {
            const el = document.getElementById(id);
            if (el) el.onclick = (e) => { e.stopPropagation(); action(); };
        };



        bindClick('refresh-context-btn', () => vscode.postMessage({ command: 'calculateTokens', force: true }));
        bindClick('save-context-btn', () => vscode.postMessage({ command: 'executeLollmsCommand', details: { command: 'saveContext', params: {} } }));
        bindClick('load-context-btn', () => vscode.postMessage({ command: 'executeLollmsCommand', details: { command: 'loadContext', params: {} } }));
        bindClick('add-context-btn', () => vscode.postMessage({ command: 'executeLollmsCommand', details: { command: 'addContext', params: {} } }));
        bindClick('reset-context-bubble-btn', () => vscode.postMessage({ command: 'executeLollmsCommand', details: { command: 'resetContext', params: {} } }));
        bindClick('add-file-context-btn', () => vscode.postMessage({ command: 'requestAddFileToContext' }));
        bindClick('add-skill-context-btn', () => vscode.postMessage({ command: 'importSkills' }));
        bindClick('add-tool-context-btn', () => vscode.postMessage({ command: 'requestToolPicker' }));
        bindClick('edit-briefing-btn', () => vscode.postMessage({ command: 'requestMissionBriefingUI' }));

        bindClick('view-usage-context-btn', () => {
            dom.usageModal.classList.add('visible');
            dom.usageListContainer.innerHTML = '<div style="text-align:center; padding: 20px;"><div class="spinner"></div> Calculating individual file tokens...</div>';
            vscode.postMessage({ command: 'requestContextUsage' });
        });

        const selectionsDropdown = document.getElementById('hud-selections-dropdown') as HTMLSelectElement;
        if (selectionsDropdown) {
            selectionsDropdown.onchange = () => {
                const selectedVal = selectionsDropdown.value;
                if (selectedVal) {
                    vscode.postMessage({
                        command: 'executeLollmsCommand',
                        details: {
                            command: 'lollms-vs-coder.loadContextSelectionDirect',
                            params: [selectedVal]
                        }
                    });
                }
            };
        }

        // Bind Governor Report Actions
        const copyGovReportBtn = dashboard.querySelector('#hud-copy-gov-report-btn') as HTMLElement;
        if (copyGovReportBtn) {
            copyGovReportBtn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                const reportText = (state.lastContextData as any)?.governorReport || "";
                if (reportText) {
                    vscode.postMessage({ command: 'copyToClipboard', text: reportText });
                    copyGovReportBtn.innerHTML = '<i class="codicon codicon-check"></i>';
                    setTimeout(() => { copyGovReportBtn.innerHTML = '<i class="codicon codicon-copy"></i>'; }, 2000);
                } else {
                    vscode.postMessage({ command: 'showWarning', message: 'No Governor report exists yet (.lollms/structure.md).' });
                }
            };
        }

        const editGovReportBtn = dashboard.querySelector('#hud-edit-gov-report-btn') as HTMLElement;
        if (editGovReportBtn) {
            editGovReportBtn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                vscode.postMessage({ command: 'openFile', path: '.lollms/KNOWLEDGE.md' });
            };
        }

        const launchGovBtn = dashboard.querySelector('#hud-launch-governor-btn') as HTMLElement;
        if (launchGovBtn) {
            launchGovBtn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                import('./ui.js').then(ui => ui.openGovernorFilterModal('Analyze the architecture and working of the project'));
            };
        }

        // Bind matrix details
        const matrixBtn = dashboard.querySelector('#hud-matrix-btn');
        if (matrixBtn) {
            matrixBtn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                import('./ui.js').then(ui => {
                    ui.renderWorkspaceMatrix();
                    const modal = document.getElementById('workspace-matrix-modal');
                    if (modal) {
                        modal.style.display = 'flex';
                        modal.classList.add('visible');
                    }
                });
            });
        }
    }
}

export function updateContext(
    contextText?: string, 
    files?: string[], 
    skills?: any[], 
    tools?: any[], 
    diagrams?: any[], 
    briefing?: string, 
    selections?: string[], 
    mutedFiles?: string[],
    mutedTools?: string[],
    mutedSkills?: string[],
    mutedDiagrams?: string[],
    projectTree?: string,
    governorReport?: string
) {
    if(!dom.contextContainer) return;

    // 0. CAPTURE CURRENT EXPANSION STATE & SCROLL POSITIONS (STATIONARY ANCHORING)
    const openStates: Record<string, boolean> = {};
    dom.contextContainer.querySelectorAll('details').forEach((d, i) => {
        const key = d.getAttribute('data-folder') || d.getAttribute('data-path') || d.id || d.querySelector('summary')?.innerText || i.toString();
        openStates[key] = d.open;
    });

    const scrollMap = new Map<string, { top: number, left: number }>();
    const scrollSelectors = [
        '#hud-body-panel',
        '.hud-scroll-container',
        '.hud-files-container',
        '.hud-project-files-list',
        '.context-tree-root-container',
        '.context-file-list',
        '.hud-external-files-list',
        '.hud-tools-list',
        '.hud-skills-list'
    ];
    scrollSelectors.forEach(sel => {
        const el = dom.contextContainer?.querySelector(sel) as HTMLElement;
        if (el && (el.scrollTop > 0 || el.scrollLeft > 0)) {
            scrollMap.set(sel, { top: el.scrollTop, left: el.scrollLeft });
        }
    });

    // 1. MERGE WITH EXISTING STATE (Partial updates)
    const prev = state.lastContextData || { context: "", files: [], skills: [], tools: [], diagrams: [], briefing: "", selections: [], mutedFiles: [], mutedTools: [], mutedSkills: [], mutedDiagrams: [] };

    if (files && Array.isArray(files)) {
        if (!state.fileTokensMap) state.fileTokensMap = {};
        files.forEach((f: any) => {
            if (f && typeof f === 'object' && f.path) {
                if (f.tokens) state.fileTokensMap[f.path] = f.tokens;
                else if (f.bytes) state.fileTokensMap[f.path] = Math.ceil(f.bytes / 3.5);
            }
        });
    }

    if (mutedFiles !== undefined) state.mutedFiles = mutedFiles;
    if (mutedTools !== undefined) state.mutedTools = mutedTools;
    if (mutedSkills !== undefined) state.mutedSkills = mutedSkills;
    if (mutedDiagrams !== undefined) state.mutedDiagrams = mutedDiagrams;

    state.lastContextData = {
        context: contextText !== undefined ? contextText : (prev.context || ""),
        files: files !== undefined ? files : (prev.files || []),
        skills: skills !== undefined ? skills : (prev.skills || []),
        tools: tools !== undefined ? tools : (prev.tools || []),
        diagrams: diagrams !== undefined ? diagrams : (prev.diagrams || []),
        mutedFiles: mutedFiles !== undefined ? mutedFiles : (state.mutedFiles || []),
        mutedTools: mutedTools !== undefined ? mutedTools : (state.mutedTools || []),
        mutedSkills: mutedSkills !== undefined ? mutedSkills : (state.mutedSkills || []),
        mutedDiagrams: mutedDiagrams !== undefined ? mutedDiagrams : (state.mutedDiagrams || []),
        projectTree: projectTree !== undefined ? projectTree : ((prev as any).projectTree || ""),
        briefing: briefing !== undefined ? briefing : (prev.briefing || ""),
        selections: selections !== undefined ? selections : ((prev as any).selections || []),
        governorReport: governorReport !== undefined ? governorReport : ((prev as any).governorReport || "")
    } as any;

    const finalFiles = state.lastContextData.files || [];
    const finalTools = state.lastContextData.tools || [];
    const finalSkills = state.lastContextData.skills || [];
    const finalSelections = (state.lastContextData as any).selections || [];
    const finalDiagrams = state.lastContextData.diagrams || [];
    const finalBriefing = state.lastContextData.briefing || "";

    const getFilePath = (item: any) => typeof item === 'string' ? item : item.path;

    const isProjectFile = (item: any) => {
        const f = getFilePath(item);
        if (!f) return true;
        const norm = f.replace(/\\/g, '/').toLowerCase().trim();
        if (
            norm.includes('.lollms/external_files') || 
            norm.startsWith('.lollms/external_files') ||
            norm.startsWith('external/') || 
            norm.includes('/external/') ||
            norm.startsWith('http://') ||
            norm.startsWith('https://') ||
            norm.includes('.lollms/')
        ) {
            return false;
        }

        const isAbs = /^[a-zA-Z]:[\\/]/.test(norm) || norm.startsWith('/');
        if (isAbs) {
            const wsFolders: any[] = (window as any).workspaceFolders || (state as any).workspaceFolders || [];
            if (wsFolders.length > 0) {
                const isInsideAny = wsFolders.some((wf: any) => {
                    const raw = typeof wf === 'string' ? wf : (wf.fsPath || wf.uri || '');
                    let cleanWf = raw.replace(/\\/g, '/').toLowerCase().trim();
                    try { cleanWf = decodeURIComponent(cleanWf); } catch {}
                    cleanWf = cleanWf.replace(/^file:\/\/\/?/i, '');
                    return cleanWf && (norm === cleanWf || norm.startsWith(cleanWf + '/'));
                });
                if (!isInsideAny) {
                    return false;
                }
            } else {
                return false;
            }
        }

        return true;
    };

    const projectFiles = finalFiles.filter(isProjectFile);
    const externalFiles = finalFiles.filter(f => !isProjectFile(f));

    try {
        const safeProjectFiles = Array.isArray(projectFiles) ? projectFiles : [];
        const safeExternalFiles = Array.isArray(externalFiles) ? externalFiles : [];
        const safeFinalSkills = Array.isArray(finalSkills) ? finalSkills : [];
        const safeFinalDiagrams = Array.isArray(finalDiagrams) ? finalDiagrams : [];
        const safeFinalTools = Array.isArray(finalTools) ? finalTools : [];
        const safeFinalSelections = Array.isArray(finalSelections) ? finalSelections : [];

        const tokenMap = state.fileTokensMap || {};
        const sortOrder = state.fileSortOrder || 'heavy-to-light';
        const currentMutedFiles = state.mutedFiles || state.lastContextData.mutedFiles || [];
        const currentMutedTools = state.mutedTools || state.lastContextData.mutedTools || [];
        const currentMutedSkills = state.mutedSkills || state.lastContextData.mutedSkills || [];
        const currentMutedDiagrams = state.mutedDiagrams || state.lastContextData.mutedDiagrams || [];

        const unloadedTotal = Array.isArray(state.workspaceFiles) ? state.workspaceFiles.length : 0;
        const projectEmptyMsg = unloadedTotal > 0 && !state.showUnloadedFiles
            ? `<div style="display:flex; flex-direction:column; align-items:center; gap:6px; padding:6px 0;">
                <span>No project files selected. Click <strong>Unloaded (${unloadedTotal})</strong> above or type in the filter box to browse workspace files.</span>
                <button type="button" class="code-action-btn secondary-btn fp-inline-show-unloaded-btn" style="height:22px; font-size:10px; padding:0 10px;"><span class="codicon codicon-files"></span> Show Unloaded Files (${unloadedTotal})</button>
               </div>`
            : "No project files selected.";

        // Skip building heavy file-tree/skills/markdown DOM when HUD is collapsed
        const projectFilesHtml = state.isHudExpanded
            ? ContextPresenter.renderFileList(safeProjectFiles, projectEmptyMsg, false, tokenMap, sortOrder, currentMutedFiles, {
                workspaceFiles: state.workspaceFiles || [],
                showUnloaded: !!state.showUnloadedFiles,
                filterQuery: (state as any).hudFileFilterQuery || ''
            })
            : '';
        const externalFilesHtml = state.isHudExpanded
            ? ContextPresenter.renderFileList(safeExternalFiles, "No external documents or links in context.", true, tokenMap, sortOrder, currentMutedFiles)
            : '';
        const skillsHtml = state.isHudExpanded
            ? ContextPresenter.renderSkills(safeFinalSkills, currentMutedSkills)
            : '';
        const briefingHtml = state.isHudExpanded
            ? (finalBriefing ? renderDataBriefing(finalBriefing) : '<div style="font-style:italic; opacity:0.5;">No specific task constraints defined. Click the shield to add instructions.</div>')
            : '';

        const isAgentActive = state.capabilities?.agentMode === true;
        const themeClass = isAgentActive ? 'agent-mode-bubble' : 'standard-mode-bubble';

        const rawTree = (state.lastContextData as any)?.projectTree || "";
        const rawGovReport = (state.lastContextData as any)?.governorReport || "";

        // Update outer HUD presentation content decoupled from binds
        dom.contextContainer.innerHTML = ContextPresenter.getDashboardHtml(
            themeClass,
            isAgentActive,
            safeFinalSelections,
            safeProjectFiles.length,
            safeExternalFiles.length,
            safeFinalSkills.length,
            projectFilesHtml,
            externalFilesHtml,
            safeFinalDiagrams,
            safeFinalTools,
            finalBriefing,
            skillsHtml,
            briefingHtml,
            state.isHudExpanded,
            currentMutedTools,
            currentMutedDiagrams,
            rawTree,
            rawGovReport
        );

        const dashboard = document.getElementById('fused-context-dashboard');
        if (dashboard) {
            if (state.isHudExpanded) {
                dashboard.querySelector('#hud-body-panel')?.setAttribute('data-hydrated', 'true');
            }
            // Run dedicated DOM binding system (Layer 2)
            ContextBinder.bindGestures(dashboard, finalFiles, finalSkills);

            // Re-hydrate token metrics immediately to prevent "Calculating..." flicker
            if (state.lastTokenMetrics) {
                const { totalTokens, contextSize, isApproximate, segments } = state.lastTokenMetrics;
                const normalizedTotal = (typeof totalTokens === 'number' && !isNaN(totalTokens)) ? totalTokens : 0;
                const size = (contextSize > 0) ? contextSize : 128000;
                const finalLabel = `${isApproximate ? 'Est. ' : ''}Tokens: ${normalizedTotal.toLocaleString()} / ${size.toLocaleString()}`;
                const labelEl = document.getElementById('token-count-label');
                if (labelEl) labelEl.textContent = finalLabel;
                const barContainer = document.getElementById('token-progress-container');
                updateProgressBar(barContainer, normalizedTotal, size, segments);
            }

            // Render any active diagrams with Mermaid dynamically
            dashboard.querySelectorAll('.hud-diagram-render-container pre.mermaid').forEach((preEl: any) => {
                if (!preEl.hasAttribute('data-processed')) {
                    const rawCode = preEl.textContent || '';
                    if (rawCode.trim()) {
                        const uniqueId = `mermaid-hud-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
                        try {
                            (window as any).mermaid?.render(uniqueId, preprocessMermaid(rawCode)).then((res: any) => {
                                const svg = typeof res === 'string' ? res : res.svg;
                                const parentContainer = preEl.parentElement;
                                if (parentContainer) {
                                    parentContainer.innerHTML = svg;
                                    enablePanZoom(parentContainer);
                                }
                            }).catch(() => {
                                preEl.setAttribute('data-processed', 'true');
                            });
                        } catch {}
                    }
                }
            });
        }
    } catch (renderError: any) {
        console.error("❌ FAILED HUD PRESENTATION RENDERING:", renderError);

        // Output a highly visible error diagnostic report directly inside the visual container so it never hangs silently!
        dom.contextContainer.innerHTML = `
            <div style="padding: 15px; background: var(--vscode-inputValidation-errorBackground); border: 2px solid var(--vscode-charts-red); border-radius: 8px; color: var(--vscode-errorForeground); font-family: var(--vscode-editor-font-family); font-size: 11px; margin: 10px;">
                <h3 style="margin: 0 0 8px 0; font-size: 13px; font-weight: bold; display: flex; align-items: center; gap: 8px;">
                    <i class="codicon codicon-warning" style="color: var(--vscode-charts-red);"></i> Sovereign HUD Rendering Exception
                </h3>
                <p style="margin: 0 0 10px 0; opacity: 0.9;">The presentation layer failed to construct the intelligence dashboard dynamically.</p>
                <div style="background: rgba(0,0,0,0.3); padding: 8px; border-radius: 4px; border: 1px solid rgba(255,255,255,0.05); font-family: monospace; white-space: pre-wrap; overflow-x: auto;">${renderError.stack || renderError.message || renderError}</div>
                <button onclick="vscode.postMessage({ command: 'calculateTokens' })" style="margin-top: 10px; background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: none; padding: 4px 10px; border-radius: 4px; cursor: pointer;">
                    <i class="codicon codicon-sync"></i> Re-Calculate State
                </button>
            </div>
        `;
    }

    // 2. RESTORE EXPANSION STATE
    dom.contextContainer.querySelectorAll('details').forEach((d, i) => {
        const key = d.getAttribute('data-folder') || d.getAttribute('data-path') || d.id || d.querySelector('summary')?.innerText || i.toString();
        if (openStates[key] !== undefined) {
            d.open = openStates[key];
        }
    });

    // 3. RESTORE SCROLL POSITIONS (SYNCHRONOUS & NEXT FRAME)
    const restoreScrolls = () => {
        scrollMap.forEach((pos, selector) => {
            const el = dom.contextContainer?.querySelector(selector) as HTMLElement;
            if (el) {
                el.scrollTop = pos.top;
                el.scrollLeft = pos.left;
            }
        });
    };
    restoreScrolls();
    requestAnimationFrame(restoreScrolls);

    // Run badge layout UI updates
    import('./ui.js').then(ui => ui.updateBadges());
}


/**
 * Opens a modal to select multiple files for removal from context.
 * Supports sorting by Alphabetical (A-Z / Z-A) and File Size / Tokens (Largest / Smallest).
 */
export function showBulkOperationsModal(files: any[]) {
    const modal = document.getElementById('bulk-delete-modal');
    const list = document.getElementById('bulk-delete-files-list');
    const master = document.getElementById('bulk-delete-select-all') as HTMLInputElement;
    const closeBtn = document.getElementById('bulk-delete-close-btn');
    const removeBtn = document.getElementById('bulk-delete-run-btn') as HTMLButtonElement;
    const muteBtn = document.getElementById('bulk-mute-run-btn') as HTMLButtonElement;
    const unmuteBtn = document.getElementById('bulk-unmute-run-btn') as HTMLButtonElement;
    const summaryLabel = document.getElementById('bulk-delete-summary');

    const searchInput = document.getElementById('bulk-search-input') as HTMLInputElement;
    const searchClearBtn = document.getElementById('bulk-search-clear-btn');
    const organizeSelect = document.getElementById('bulk-organize-select') as HTMLSelectElement;

    const sortTreeBtn = document.getElementById('bulk-sort-tree-btn');
    const sortVisibilityBtn = document.getElementById('bulk-sort-visibility-btn');
    const sortSizeBtn = document.getElementById('bulk-sort-size-btn');
    const sortNameBtn = document.getElementById('bulk-sort-name-btn');
    const sortModifiedBtn = document.getElementById('bulk-sort-modified-btn');
    const sortDirBtn = document.getElementById('bulk-sort-dir-btn');
    const sortDirIcon = document.getElementById('bulk-sort-dir-icon');

    const patternSelect = document.getElementById('bulk-mute-pattern-select') as HTMLSelectElement;
    const savePatternBtn = document.getElementById('bulk-save-pattern-btn');
    const deletePatternBtn = document.getElementById('bulk-delete-pattern-btn');

    if (!modal || !list) return;

    const getFilePath = (item: any) => typeof item === 'string' ? item : (item?.path || '');
    const registry = (window as any).lazyFilesRegistry;
    const mtimeMap = (state as any).fileMtimeMap || {};

    const isPathMuted = (p: string) => {
        const cleanP = p.replace(/\\/g, '/').toLowerCase().trim();
        return (state.mutedFiles || []).some((m: string) => {
            const cleanM = m.replace(/\\/g, '/').toLowerCase().trim();
            return cleanM === cleanP || cleanP.endsWith('/' + cleanM) || cleanM.endsWith('/' + cleanP);
        });
    };

    // Normalize raw file entries
    const normalizedFiles = files.map(item => {
        const rawPath = getFilePath(item);
        const regItem = registry?.get(rawPath);

        let bytes = 0;
        let tokens = 0;
        let mtime = 0;

        if (typeof item === 'object' && item !== null) {
            if (typeof item.bytes === 'number' && item.bytes > 0) bytes = item.bytes;
            if (typeof item.tokens === 'number' && item.tokens > 0) tokens = item.tokens;
            if (typeof (item as any).mtime === 'number') mtime = (item as any).mtime;
        }

        if (regItem && typeof regItem === 'object') {
            if (bytes === 0 && typeof regItem.bytes === 'number' && regItem.bytes > 0) bytes = regItem.bytes;
            if (tokens === 0 && typeof regItem.tokens === 'number' && regItem.tokens > 0) tokens = regItem.tokens;
            if (mtime === 0 && typeof (regItem as any).mtime === 'number') mtime = (regItem as any).mtime;
        }

        if (tokens === 0 && state.fileTokensMap?.[rawPath]) {
            tokens = state.fileTokensMap[rawPath];
        }
        if (mtime === 0 && mtimeMap[rawPath]) {
            mtime = mtimeMap[rawPath];
        }

        if (bytes === 0 && tokens > 0) bytes = Math.round(tokens * 3.5);
        else if (tokens === 0 && bytes > 0) tokens = Math.max(1, Math.ceil(bytes / 3.5));

        const fileName = rawPath.split('/').pop() || rawPath;
        const dirName = rawPath.includes('/') ? rawPath.substring(0, rawPath.lastIndexOf('/')) : '';
        const isMuted = state.capabilities?.sparseMode === true ? true : isPathMuted(rawPath);

        return {
            path: rawPath,
            fileName,
            dirName,
            bytes,
            tokens,
            mtime,
            isMuted
        };
    });

    const selectedPaths = new Set<string>(normalizedFiles.map(f => f.path));

    let currentOrganizeMode: 'tree' | 'heavy-to-light' | 'light-to-heavy' | 'name' | 'modified' | 'visible-first' | 'muted-first' = 
        (state.fileSortOrder as any) || 'heavy-to-light';
    let currentSortDir: 'asc' | 'desc' = 'desc';
    let searchQuery = '';

    if (organizeSelect) {
        organizeSelect.value = currentOrganizeMode;
    }

    if (searchInput) {
        searchInput.value = '';
    }
    if (searchClearBtn) {
        searchClearBtn.style.display = 'none';
    }

    const updateFooterSummary = (filteredCount?: number) => {
        const checkedCount = selectedPaths.size;
        let totalTokens = 0;
        let totalBytes = 0;

        normalizedFiles.forEach(f => {
            if (selectedPaths.has(f.path)) {
                totalTokens += f.tokens;
                totalBytes += f.bytes;
            }
        });

        if (summaryLabel) {
            let sizeFormatted = `${totalBytes} B`;
            if (totalBytes >= 1024 * 1024) sizeFormatted = `${(totalBytes / (1024 * 1024)).toFixed(1)} MB`;
            else if (totalBytes >= 1024) sizeFormatted = `${(totalBytes / 1024).toFixed(1)} KB`;

            const tokDisplay = totalTokens >= 1000 ? `${(totalTokens / 1000).toFixed(1)}k` : `${totalTokens}`;
            const totalBase = filteredCount !== undefined && filteredCount !== normalizedFiles.length
                ? `${checkedCount} of ${normalizedFiles.length} selected (${filteredCount} matching filter)`
                : `${checkedCount} of ${normalizedFiles.length} selected`;

            summaryLabel.textContent = `${totalBase} (${sizeFormatted} / ~${tokDisplay} tok)`;
        }

        const hasSelection = checkedCount > 0;
        const launchBtn = document.getElementById('bulk-launch-discussion-btn') as HTMLButtonElement;
        if (launchBtn) launchBtn.disabled = !hasSelection;
        if (removeBtn) removeBtn.disabled = !hasSelection;
        if (muteBtn) muteBtn.disabled = !hasSelection;
        if (unmuteBtn) unmuteBtn.disabled = !hasSelection;

        if (master) {
            master.checked = checkedCount === normalizedFiles.length && normalizedFiles.length > 0;
            master.indeterminate = checkedCount > 0 && checkedCount < normalizedFiles.length;
        }
    };

    const renderSingleFileRow = (item: typeof normalizedFiles[0]): string => {
        const f = item.path;
        const isChecked = selectedPaths.has(f);
        const bytes = item.bytes;
        const tokens = item.tokens;

        let formattedBytes = `${bytes} B`;
        if (bytes >= 1024 * 1024) formattedBytes = `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
        else if (bytes >= 1024) formattedBytes = `${(bytes / 1024).toFixed(1)} KB`;

        const displayTok = tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : `${tokens}`;
        const weightClass = item.isMuted ? 'weight-muted' : (bytes >= 35000 ? 'weight-heavy' : (bytes >= 10000 ? 'weight-medium' : 'weight-light'));
        const tokenBadge = item.isMuted
            ? `<span class="file-token-badge weight-muted" title="Muted: ${bytes.toLocaleString()} bytes (~${tokens.toLocaleString()} tokens off / 0 active tokens)">${formattedBytes} [MUTED]</span>`
            : `<span class="file-token-badge ${weightClass}" title="Size: ${bytes.toLocaleString()} bytes (~${tokens.toLocaleString()} tokens)">${formattedBytes} (~${displayTok} tok)</span>`;

        const visibilityBadge = item.isMuted
            ? `<span style="font-size: 10px; color: var(--vscode-charts-orange); font-weight: bold; margin-right: 6px;"><i class="codicon codicon-eye-closed"></i> Muted</span>`
            : `<span style="font-size: 10px; color: var(--vscode-charts-green); font-weight: bold; margin-right: 6px;"><i class="codicon codicon-eye"></i> Visible</span>`;

        const sparseMode = state.capabilities?.sparseMode === true;
        const muteActionBtn = sparseMode
            ? ''
            : (item.isMuted
                ? `<button class="code-action-btn secondary-btn bulk-item-unmute-btn" data-path="${f}" style="height: 20px; font-size: 9px; padding: 0 6px;" title="Unmute this file"><i class="codicon codicon-eye"></i> Reveal</button>`
                : `<button class="code-action-btn secondary-btn bulk-item-mute-btn" data-path="${f}" style="height: 20px; font-size: 9px; padding: 0 6px;" title="Mute this file (0 tokens)"><i class="codicon codicon-eye-closed"></i> Mute</button>`);

        return `
        <div class="checkbox-container bulk-delete-item-row ${isChecked ? 'selected' : ''}" style="margin-bottom: 4px; padding: 6px 10px; border-radius: 4px; background: rgba(0,0,0,0.15); display: flex; align-items: center; border: 1px solid var(--vscode-widget-border); transition: background 0.1s;">
            <input type="checkbox" class="bulk-delete-file-check" value="${f}" id="bulk-del-check-${item.path.replace(/[^a-zA-Z0-9]/g, '_')}" ${isChecked ? 'checked' : ''} style="margin: 0 10px 0 0; cursor: pointer;">
            <label for="bulk-del-check-${item.path.replace(/[^a-zA-Z0-9]/g, '_')}" style="font-size: 11px; cursor: pointer; flex: 1; min-width: 0; display: flex; align-items: center; justify-content: space-between; user-select: none;">
                <div style="min-width: 0; overflow: hidden; padding-right: 8px;">
                    <div style="font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; ${item.isMuted ? 'text-decoration: line-through; opacity: 0.7;' : ''}" title="${f}">
                        <i class="codicon codicon-file" style="margin-right: 4px; opacity: 0.7;"></i>${item.fileName}
                    </div>
                    ${item.dirName ? `<div style="font-size: 9px; opacity: 0.5; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${item.dirName}</div>` : ''}
                </div>
                <div style="display: flex; align-items: center; gap: 6px; flex-shrink: 0;">
                    ${visibilityBadge}
                    ${tokenBadge}
                    ${muteActionBtn}
                </div>
            </label>
        </div>`;
    };

    const renderList = () => {
        if (normalizedFiles.length === 0) {
            list.innerHTML = '<div style="padding: 20px; opacity: 0.6; text-align: center; font-size: 11px;">No files currently in context.</div>';
            updateFooterSummary(0);
            return;
        }

        // Apply search query filter (supports grep-style patterns & wildcards)
        const trimmedQ = searchQuery.trim();
        const matcher = createFilePatternMatcher(trimmedQ);
        const filtered = trimmedQ
            ? normalizedFiles.filter(item => matcher(item.path, item.fileName))
            : normalizedFiles;

        if (filtered.length === 0) {
            list.innerHTML = '<div style="padding: 20px; opacity: 0.6; text-align: center; font-size: 11px;"><i class="codicon codicon-search" style="font-size:20px; display:block; margin-bottom:6px;"></i>No files match your search query.</div>';
            updateFooterSummary(0);
            return;
        }

        // ── 1. FOLDER TREE VIEW IN MODAL ──────────────────────────────────────
        if (currentOrganizeMode === 'tree') {
            interface ModalTreeDir {
                name: string;
                fullPath: string;
                subDirs: Map<string, ModalTreeDir>;
                files: typeof normalizedFiles;
            }

            const rootDir: ModalTreeDir = {
                name: '',
                fullPath: '',
                subDirs: new Map(),
                files: []
            };

            filtered.forEach(item => {
                const parts = item.path.split('/');
                if (parts.length === 1) {
                    rootDir.files.push(item);
                } else {
                    let curr = rootDir;
                    for (let i = 0; i < parts.length - 1; i++) {
                        const seg = parts[i];
                        if (!curr.subDirs.has(seg)) {
                            curr.subDirs.set(seg, {
                                name: seg,
                                fullPath: parts.slice(0, i + 1).join('/'),
                                subDirs: new Map(),
                                files: []
                            });
                        }
                        curr = curr.subDirs.get(seg)!;
                    }
                    curr.files.push(item);
                }
            });

            const renderModalTreeDir = (dir: ModalTreeDir): string => {
                let html = '';
                const sortedSubDirs = Array.from(dir.subDirs.values()).sort((a, b) => a.name.localeCompare(b.name));

                sortedSubDirs.forEach(sub => {
                    const getAllSubFiles = (d: ModalTreeDir): typeof normalizedFiles => {
                        return [...d.files, ...Array.from(d.subDirs.values()).flatMap(getAllSubFiles)];
                    };
                    const allSubFiles = getAllSubFiles(sub);
                    const totalTokens = allSubFiles.reduce((sum, f) => sum + f.tokens, 0);
                    const tokDisplay = totalTokens >= 1000 ? `${(totalTokens / 1000).toFixed(1)}k` : `${totalTokens}`;

                    const subPaths = allSubFiles.map(f => f.path);
                    const checkedInSub = subPaths.filter(p => selectedPaths.has(p)).length;
                    const isAllChecked = allSubFiles.length > 0 && checkedInSub === allSubFiles.length;
                    const isSomeChecked = checkedInSub > 0 && !isAllChecked;
                    const hasSubfolders = sub.subDirs.size > 0;

                    const mutedInSub = allSubFiles.filter(f => f.isMuted).length;
                    const isAllMuted = allSubFiles.length > 0 && mutedInSub === allSubFiles.length;

                    const folderMuteClass = isAllMuted ? 'is-muted' : (mutedInSub > 0 ? 'is-partially-muted' : 'is-active');
                    const folderMuteIcon = isAllMuted ? 'codicon-eye-closed' : 'codicon-eye';
                    const folderAction = isAllMuted || mutedInSub > 0 ? 'unmute' : 'mute';
                    const folderMuteTitle = isAllMuted 
                        ? `All ${allSubFiles.length} files muted in "${sub.name}" (Click to reveal all)` 
                        : (mutedInSub > 0 
                            ? `${allSubFiles.length - mutedInSub} visible, ${mutedInSub} muted in "${sub.name}". Click to reveal all.` 
                            : `All ${allSubFiles.length} files visible in "${sub.name}" (Click to mute all)`);
                    const encodedSubPaths = encodeURIComponent(JSON.stringify(subPaths));

                    html += `
                    <details class="context-tree-folder" open style="margin-bottom: 6px; border: 1px solid var(--vscode-widget-border); border-radius: 6px; background: rgba(0,0,0,0.1);">
                        <summary style="padding: 4px 8px; cursor: pointer; font-size: 11px; font-weight: 700; display: flex; align-items: center; gap: 8px; user-select: none; background: var(--vscode-editor-inactiveSelectionBackground); border-radius: 4px;">
                            <input type="checkbox" class="bulk-folder-check" data-paths="${encodedSubPaths}" ${isAllChecked ? 'checked' : ''} ${isSomeChecked ? 'data-indeterminate="true"' : ''} style="cursor: pointer; margin: 0;">
                            <button class="toggle-mute-folder-btn bulk-modal-mute-folder-btn ${folderMuteClass}" data-paths="${encodedSubPaths}" data-action="${folderAction}" title="${folderMuteTitle}" style="background: transparent; border: none; cursor: pointer; padding: 2px 4px; display: inline-flex; align-items: center; justify-content: center;">
                                <span class="codicon ${folderMuteIcon}"></span>
                            </button>
                            ${hasSubfolders ? `
                            <button type="button" class="collapse-folder-children-btn bulk-modal-collapse-folder-btn" data-folder="${sub.fullPath}" title="Collapse/Expand child folders in ${sub.name}" style="background: transparent; border: none; color: var(--vscode-icon-foreground); padding: 1px 3px; border-radius: 3px; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; opacity: 0.75; flex-shrink: 0;">
                                <span class="codicon codicon-collapse-all" style="font-size: 12px;"></span>
                            </button>` : ''}
                            <span class="codicon codicon-folder"></span>
                            <span style="flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; ${isAllMuted ? 'text-decoration: line-through; opacity: 0.75;' : ''}">${sub.name}</span>
                            <span style="font-size: 9px; opacity: 0.6; font-weight: normal;">${allSubFiles.length} file${allSubFiles.length === 1 ? '' : 's'}${mutedInSub > 0 ? ` (${mutedInSub} muted)` : ''}</span>
                            <span class="file-token-badge ${isAllMuted ? 'weight-muted' : 'weight-light'}">${isAllMuted ? '[MUTED / 0 tok]' : `~${tokDisplay} tok`}</span>
                        </summary>
                        <div class="context-tree-folder-body" style="padding: 6px 4px 6px 12px; border-left: 1px dashed var(--vscode-tree-indentGuidesStroke, rgba(255,255,255,0.15)); margin-left: 8px; display: flex; flex-direction: column; gap: 4px;">
                            ${renderModalTreeDir(sub)}
                            ${sub.files.sort((a, b) => a.fileName.localeCompare(b.fileName)).map(fi => renderSingleFileRow(fi)).join('')}
                        </div>
                    </details>`;
                });

                return html;
            };

            const rootTreeHtml = renderModalTreeDir(rootDir);
            const rootFilesHtml = rootDir.files.sort((a, b) => a.fileName.localeCompare(b.fileName)).map(fi => renderSingleFileRow(fi)).join('');

            list.innerHTML = `
                <div style="display: flex; flex-direction: column; gap: 4px;">
                    ${rootTreeHtml}
                    ${rootFilesHtml}
                </div>
            `;

            // Handle indeterminate folder checkboxes
            list.querySelectorAll('.bulk-folder-check').forEach((cb: any) => {
                if (cb.dataset.indeterminate === 'true') {
                    cb.indeterminate = true;
                }
                cb.onchange = () => {
                    const raw = cb.dataset.paths;
                    if (raw) {
                        try {
                            const paths: string[] = JSON.parse(decodeURIComponent(raw));
                            paths.forEach(p => {
                                if (cb.checked) selectedPaths.add(p);
                                else selectedPaths.delete(p);
                            });
                            renderList();
                        } catch {}
                    }
                };
            });

            // Handle collapse children buttons inside modal tree
            list.querySelectorAll('.bulk-modal-collapse-folder-btn').forEach((btn: any) => {
                btn.onclick = (e: MouseEvent) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const folderDetails = btn.closest('.context-tree-folder');
                    if (!folderDetails) return;
                    const childFolders = folderDetails.querySelectorAll('.context-tree-folder-body .context-tree-folder');
                    if (childFolders.length === 0) return;

                    const anyOpen = Array.from(childFolders).some((d: any) => d.open);
                    childFolders.forEach((d: any) => { d.open = !anyOpen; });
                    const icon = btn.querySelector('.codicon');
                    if (icon) icon.className = `codicon ${anyOpen ? 'codicon-expand-all' : 'codicon-collapse-all'}`;
                    btn.title = anyOpen
                        ? `Expand all subfolders inside ${btn.getAttribute('data-folder') || 'folder'}`
                        : `Collapse all subfolders inside ${btn.getAttribute('data-folder') || 'folder'}`;
                };
            });

            // Handle folder mute buttons inside modal tree
            list.querySelectorAll('.bulk-modal-mute-folder-btn').forEach((btn: any) => {
                btn.onclick = (e: MouseEvent) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const raw = btn.dataset.paths;
                    const action = btn.dataset.action;
                    if (raw) {
                        try {
                            const paths: string[] = JSON.parse(decodeURIComponent(raw));
                            if (paths.length > 0) {
                                executeBulkMuteToggle(paths, action === 'unmute');
                            }
                        } catch {}
                    }
                };
            });
        } else {
            // ── 2. FLAT SORTED MODES IN MODAL ─────────────────────────────────
            const sorted = [...filtered].sort((a, b) => {
                const dir = currentSortDir === 'asc' ? 1 : -1;
                if (currentOrganizeMode === 'visible-first') {
                    const diff = Number(a.isMuted) - Number(b.isMuted);
                    return (dir * diff) || (b.bytes - a.bytes) || a.fileName.localeCompare(b.fileName, undefined, { sensitivity: 'base' });
                } else if (currentOrganizeMode === 'muted-first') {
                    const diff = Number(b.isMuted) - Number(a.isMuted);
                    return (dir * diff) || (b.bytes - a.bytes) || a.fileName.localeCompare(b.fileName, undefined, { sensitivity: 'base' });
                } else if (currentOrganizeMode === 'name') {
                    return dir * a.fileName.localeCompare(b.fileName, undefined, { sensitivity: 'base' }) || dir * a.path.localeCompare(b.path);
                } else if (currentOrganizeMode === 'modified') {
                    return dir * ((a.mtime - b.mtime) || (a.bytes - b.bytes) || a.fileName.localeCompare(b.fileName));
                } else if (currentOrganizeMode === 'light-to-heavy') {
                    return dir * ((a.bytes - b.bytes) || (a.tokens - b.tokens) || a.fileName.localeCompare(b.fileName));
                } else {
                    // heavy-to-light
                    return dir * ((b.bytes - a.bytes) || (b.tokens - a.tokens) || a.fileName.localeCompare(b.fileName));
                }
            });

            list.innerHTML = sorted.map(item => renderSingleFileRow(item)).join('');
        }

        // Attach listeners for single-file checkboxes
        list.querySelectorAll('.bulk-delete-file-check').forEach((cb: any) => {
            cb.onchange = () => {
                if (cb.checked) selectedPaths.add(cb.value);
                else selectedPaths.delete(cb.value);
                cb.closest('.bulk-delete-item-row')?.classList.toggle('selected', cb.checked);
                updateFooterSummary(filtered.length);
            };
        });

        // Click row to toggle checkbox
        list.querySelectorAll('.bulk-delete-item-row').forEach((row: any) => {
            row.onclick = (e: MouseEvent) => {
                const target = e.target as HTMLElement;
                if (target.tagName === 'INPUT' || target.tagName === 'BUTTON' || target.closest('button')) return;
                const cb = row.querySelector('.bulk-delete-file-check') as HTMLInputElement;
                if (cb) {
                    cb.checked = !cb.checked;
                    cb.dispatchEvent(new Event('change'));
                }
            };
        });

        // Attach single file inline mute/unmute buttons
        list.querySelectorAll('.bulk-item-mute-btn, .bulk-item-unmute-btn').forEach((btn: any) => {
            btn.onclick = (e: MouseEvent) => {
                e.preventDefault();
                e.stopPropagation();
                const filePath = btn.dataset.path;
                const isUnmute = btn.classList.contains('bulk-item-unmute-btn');
                if (filePath) {
                    executeBulkMuteToggle([filePath], isUnmute);
                }
            };
        });

        // Sync toolbar buttons state
        if (sortTreeBtn) sortTreeBtn.classList.toggle('active', currentOrganizeMode === 'tree');
        if (sortVisibilityBtn) sortVisibilityBtn.classList.toggle('active', currentOrganizeMode === 'visible-first' || currentOrganizeMode === 'muted-first');
        if (sortNameBtn) sortNameBtn.classList.toggle('active', currentOrganizeMode === 'name');
        if (sortSizeBtn) sortSizeBtn.classList.toggle('active', currentOrganizeMode === 'heavy-to-light' || currentOrganizeMode === 'light-to-heavy');
        if (sortModifiedBtn) sortModifiedBtn.classList.toggle('active', currentOrganizeMode === 'modified');
        if (sortDirIcon) sortDirIcon.className = `codicon ${currentSortDir === 'asc' ? 'codicon-arrow-up' : 'codicon-arrow-down'}`;

        updateFooterSummary(filtered.length);
    };

    const executeBulkMuteToggle = (paths: string[], isUnmute: boolean) => {
        if (paths.length === 0) return;
        if (!state.mutedFiles) state.mutedFiles = [];

        if (isUnmute) {
            const targets = new Set(paths.map(p => p.replace(/\\/g, '/').toLowerCase().trim()));
            state.mutedFiles = state.mutedFiles.filter(m => !targets.has(m.replace(/\\/g, '/').toLowerCase().trim()));
            vscode.postMessage({ command: 'bulkUnmuteFiles', paths });
        } else {
            const existing = new Set(state.mutedFiles.map(p => p.replace(/\\/g, '/').toLowerCase().trim()));
            paths.forEach(p => {
                const clean = p.replace(/\\/g, '/').toLowerCase().trim();
                if (!existing.has(clean)) {
                    state.mutedFiles.push(p);
                    existing.add(clean);
                }
            });
            vscode.postMessage({ command: 'bulkMuteFiles', paths });
        }

        if (state.lastContextData) {
            state.lastContextData.mutedFiles = [...state.mutedFiles];
        }

        normalizedFiles.forEach(f => {
            f.isMuted = isPathMuted(f.path);
        });

        // Optimistic token metrics update for HUD progressbar
        if (state.lastTokenMetrics) {
            let totalDelta = 0;
            paths.forEach(p => {
                totalDelta += (state.fileTokensMap?.[p] || 0);
            });

            if (!isUnmute) {
                const allFiles = (state.lastContextData?.files || []).map((f: any) => typeof f === 'string' ? f : (f?.path || ''));
                const isAllMuted = allFiles.length > 0 && allFiles.every(p => {
                    const cleanP = p.replace(/\\/g, '/').toLowerCase().trim();
                    return state.mutedFiles.some(m => {
                        const cleanM = m.replace(/\\/g, '/').toLowerCase().trim();
                        return cleanM === cleanP || cleanM.endsWith('/' + cleanP) || cleanP.endsWith('/' + cleanM);
                    });
                });

                if (isAllMuted && state.lastTokenMetrics.segments) {
                    const prevFiles = state.lastTokenMetrics.segments.files || 0;
                    state.lastTokenMetrics.totalTokens = Math.max(0, state.lastTokenMetrics.totalTokens - prevFiles);
                    state.lastTokenMetrics.segments.files = 0;
                } else if (totalDelta > 0) {
                    state.lastTokenMetrics.totalTokens = Math.max(0, state.lastTokenMetrics.totalTokens - totalDelta);
                    if (state.lastTokenMetrics.segments?.files !== undefined) {
                        state.lastTokenMetrics.segments.files = Math.max(0, state.lastTokenMetrics.segments.files - totalDelta);
                    }
                }
            } else {
                state.lastTokenMetrics.totalTokens += totalDelta;
                if (state.lastTokenMetrics.segments?.files !== undefined) {
                    state.lastTokenMetrics.segments.files += totalDelta;
                }
            }

            const barContainer = document.getElementById('token-progress-container');
            const labelEl = document.getElementById('token-count-label');
            if (labelEl) {
                labelEl.textContent = `Tokens: ${state.lastTokenMetrics.totalTokens.toLocaleString()} / ${state.lastTokenMetrics.contextSize.toLocaleString()}`;
            }
            updateProgressBar(barContainer, state.lastTokenMetrics.totalTokens, state.lastTokenMetrics.contextSize, state.lastTokenMetrics.segments);
        }

        setCalculatingTokens(true, "Updating tokens...");
        renderList();
    };

    // ── SEARCH BAR EVENT HANDLERS ─────────────────────────────────────────────
    if (searchInput) {
        searchInput.oninput = () => {
            searchQuery = searchInput.value;
            if (searchClearBtn) {
                searchClearBtn.style.display = searchQuery ? 'inline-flex' : 'none';
            }
            renderList();
        };

        searchInput.onkeydown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                searchInput.value = '';
                searchQuery = '';
                if (searchClearBtn) searchClearBtn.style.display = 'none';
                renderList();
            }
        };
    }

    if (searchClearBtn) {
        searchClearBtn.onclick = (e: MouseEvent) => {
            e.preventDefault();
            e.stopPropagation();
            if (searchInput) searchInput.value = '';
            searchQuery = '';
            searchClearBtn.style.display = 'none';
            renderList();
        };
    }

    // ── SORT & ORGANIZATION EVENT HANDLERS ────────────────────────────────────
    if (organizeSelect) {
        organizeSelect.onchange = () => {
            currentOrganizeMode = organizeSelect.value as any;
            if (currentOrganizeMode === 'heavy-to-light') currentSortDir = 'desc';
            if (currentOrganizeMode === 'light-to-heavy') currentSortDir = 'asc';
            renderList();
        };
    }

    if (sortTreeBtn) {
        sortTreeBtn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            currentOrganizeMode = 'tree';
            if (organizeSelect) organizeSelect.value = 'tree';
            renderList();
        };
    }

    if (sortVisibilityBtn) {
        sortVisibilityBtn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (currentOrganizeMode === 'visible-first') {
                currentOrganizeMode = 'muted-first';
            } else {
                currentOrganizeMode = 'visible-first';
            }
            if (organizeSelect) organizeSelect.value = currentOrganizeMode;
            renderList();
        };
    }

    if (sortSizeBtn) {
        sortSizeBtn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (currentOrganizeMode === 'heavy-to-light') {
                currentOrganizeMode = 'light-to-heavy';
                currentSortDir = 'asc';
            } else {
                currentOrganizeMode = 'heavy-to-light';
                currentSortDir = 'desc';
            }
            if (organizeSelect) organizeSelect.value = currentOrganizeMode;
            renderList();
        };
    }

    if (sortNameBtn) {
        sortNameBtn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (currentOrganizeMode === 'name') {
                currentSortDir = currentSortDir === 'asc' ? 'desc' : 'asc';
            } else {
                currentOrganizeMode = 'name';
                currentSortDir = 'asc';
            }
            if (organizeSelect) organizeSelect.value = 'name';
            renderList();
        };
    }

    if (sortModifiedBtn) {
        sortModifiedBtn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            currentOrganizeMode = 'modified';
            currentSortDir = 'desc';
            if (organizeSelect) organizeSelect.value = 'modified';
            renderList();
        };
    }

    if (sortDirBtn) {
        sortDirBtn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            currentSortDir = currentSortDir === 'asc' ? 'desc' : 'asc';
            renderList();
        };
    }

    if (master) {
        master.onchange = () => {
            const trimmedQ = searchQuery.trim();
            const matcher = createFilePatternMatcher(trimmedQ);
            const targetFiles = trimmedQ
                ? normalizedFiles.filter(item => matcher(item.path, item.fileName))
                : normalizedFiles;

            if (master.checked) targetFiles.forEach(f => selectedPaths.add(f.path));
            else targetFiles.forEach(f => selectedPaths.delete(f.path));

            list.querySelectorAll('.bulk-delete-file-check').forEach((cb: any) => cb.checked = master.checked);
            list.querySelectorAll('.bulk-delete-item-row').forEach((row: any) => row.classList.toggle('selected', master.checked));
            updateFooterSummary(targetFiles.length);
        };
    }

    // Refresh Patterns Dropdown
    const refreshPatterns = () => {
        if (!patternSelect) return;
        const saved = JSON.parse(localStorage.getItem('lollms_saved_mute_patterns') || '{}');
        patternSelect.innerHTML = '<option value="">-- Apply Saved Pattern --</option>';
        Object.keys(saved).forEach(k => {
            patternSelect.appendChild(new Option(`${k} (${saved[k].length} muted)`, k));
        });
    };
    refreshPatterns();

    if (patternSelect) {
        patternSelect.onchange = () => {
            const patternName = patternSelect.value;
            if (!patternName) return;
            const saved = JSON.parse(localStorage.getItem('lollms_saved_mute_patterns') || '{}');
            const targetMuted = saved[patternName];
            if (Array.isArray(targetMuted)) {
                state.mutedFiles = [...targetMuted];
                vscode.postMessage({
                    command: 'updateDiscussionCapabilitiesPartial',
                    partial: { mutedFiles: state.mutedFiles }
                });
                modal.classList.remove('visible');
                updateContext();
            }
        };
    }

    const bulkSaveInline = document.getElementById('bulk-save-pattern-inline');
    const bulkPatternNameInput = document.getElementById('bulk-pattern-name-input') as HTMLInputElement;
    const bulkPatternConfirmBtn = document.getElementById('bulk-pattern-save-confirm-btn');
    const bulkPatternCancelBtn = document.getElementById('bulk-pattern-save-cancel-btn');

    const executeSaveBulkPattern = () => {
        const cleanName = bulkPatternNameInput ? bulkPatternNameInput.value.trim() : '';
        if (!cleanName) {
            if (bulkPatternNameInput) bulkPatternNameInput.focus();
            return;
        }
        const saved = JSON.parse(localStorage.getItem('lollms_saved_mute_patterns') || '{}');
        saved[cleanName] = state.mutedFiles || [];
        localStorage.setItem('lollms_saved_mute_patterns', JSON.stringify(saved));
        refreshPatterns();

        vscode.postMessage({
            command: 'saveVisibilityPreset',
            name: cleanName,
            mutedFiles: state.mutedFiles || []
        });

        if (bulkSaveInline) bulkSaveInline.style.display = 'none';
    };

    if (savePatternBtn && bulkSaveInline) {
        savePatternBtn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (bulkPatternNameInput) {
                const currentPattern = patternSelect ? patternSelect.value : '';
                bulkPatternNameInput.value = currentPattern || "Debug Focus";
            }
            bulkSaveInline.style.display = 'flex';
            setTimeout(() => {
                bulkPatternNameInput?.focus();
                bulkPatternNameInput?.select();
            }, 50);
        };
    }

    if (bulkPatternConfirmBtn) {
        bulkPatternConfirmBtn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            executeSaveBulkPattern();
        };
    }

    if (bulkPatternCancelBtn && bulkSaveInline) {
        bulkPatternCancelBtn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            bulkSaveInline.style.display = 'none';
        };
    }

    if (bulkPatternNameInput) {
        bulkPatternNameInput.onkeydown = (e: KeyboardEvent) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                executeSaveBulkPattern();
            } else if (e.key === 'Escape') {
                e.preventDefault();
                if (bulkSaveInline) bulkSaveInline.style.display = 'none';
            }
        };
    }

    if (deletePatternBtn) {
        deletePatternBtn.onclick = () => {
            const sel = patternSelect?.value;
            if (!sel) return;
            if (confirm(`Delete pattern '${sel}'?`)) {
                const saved = JSON.parse(localStorage.getItem('lollms_saved_mute_patterns') || '{}');
                delete saved[sel];
                localStorage.setItem('lollms_saved_mute_patterns', JSON.stringify(saved));
                refreshPatterns();
            }
        };
    }

    // Bulk Mute Action
    if (muteBtn) {
        muteBtn.onclick = () => {
            const selected = Array.from(selectedPaths);
            if (selected.length === 0) return;
            executeBulkMuteToggle(selected, false);
            modal.style.display = 'none';
            modal.classList.remove('visible');
            updateContext();
        };
    }

    // Bulk Unmute Action
    if (unmuteBtn) {
        unmuteBtn.onclick = () => {
            const selected = Array.from(selectedPaths);
            if (selected.length === 0) return;
            executeBulkMuteToggle(selected, true);
            modal.style.display = 'none';
            modal.classList.remove('visible');
            updateContext();
        };
    }

    // Bulk Remove from Context Action
    if (removeBtn) {
        removeBtn.onclick = () => {
            const selected = Array.from(selectedPaths);
            if (selected.length === 0) return;
            vscode.postMessage({ command: 'bulkRemoveFiles', paths: selected });
            close();
        };
    }

    // Launch Discussion with Selected Files (Fast Mode)
    const launchDiscBtn = document.getElementById('bulk-launch-discussion-btn') as HTMLButtonElement;
    if (launchDiscBtn) {
        launchDiscBtn.onclick = () => {
            const selected = Array.from(selectedPaths);
            if (selected.length === 0) return;
            vscode.postMessage({
                command: 'launchDiscussionWithSelectedFiles',
                paths: selected
            });
            close();
        };
    }

    renderList();
    modal.style.display = 'flex';
    modal.classList.add('visible');

    const close = () => {
        modal.style.display = 'none';
        modal.classList.remove('visible');
    };
    if (closeBtn) closeBtn.onclick = close;
    modal.onclick = (e) => {
        if (e.target === modal) close();
    };
}

(window as any).showBulkOperationsModal = showBulkOperationsModal;
(window as any).showBulkDeleteModal = showBulkOperationsModal;

function showBulkDeleteSkillsModal(skills: any[]) {
    const modal = document.getElementById('bulk-delete-skills-modal');
    const list = document.getElementById('bulk-delete-skills-list');
    const master = document.getElementById('bulk-skills-select-all') as HTMLInputElement;
    const closeBtn = document.getElementById('bulk-delete-skills-close-btn');
    const runBtn = document.getElementById('bulk-delete-skills-run-btn');

    if (!modal || !list) return;

    list.innerHTML = skills.map(s => `
        <div class="checkbox-container" style="margin-bottom: 4px;">
            <input type="checkbox" class="bulk-skill-check" value="${s.id}" id="bulk-skill-check-${s.id}" checked>
            <label for="bulk-skill-check-${s.id}" style="font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer;">${s.name}</label>
        </div>
    `).join('');

    if (master) {
        master.checked = true;
        master.onchange = () => {
            list.querySelectorAll('.bulk-skill-check').forEach((cb: any) => cb.checked = master.checked);
        };
    }

    modal.classList.add('visible');

    const close = () => modal.classList.remove('visible');
    closeBtn!.onclick = close;

    runBtn!.onclick = () => {
        const selected = Array.from(document.querySelectorAll('.bulk-skill-check:checked')).map((el: any) => el.value);
        if (selected.length > 0) {
            vscode.postMessage({ command: 'bulkRemoveSkills', skillIds: selected });
            close();
        }
    };
}

function showBulkProcessModal(files: string[]) {
    const modal = document.getElementById('bulk-process-modal');
    const list = document.getElementById('bulk-files-list');
    const master = document.getElementById('bulk-process-select-all') as HTMLInputElement;
    const promptArea = document.getElementById('bulk-process-prompt') as HTMLTextAreaElement;
    const closeBtn = document.getElementById('bulk-process-close-btn');
    const runBtn = document.getElementById('bulk-process-run-btn');

    if (!modal || !list || !promptArea) return;

    list.innerHTML = files.map(f => `
        <div class="checkbox-container" style="margin-bottom: 4px;">
            <input type="checkbox" class="bulk-file-check" value="${f}" id="bulk-check-${f}" checked>
            <label for="bulk-check-${f}" style="font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer;">${f}</label>
        </div>
    `).join('');

    if (master) {
        master.checked = true;
        master.onchange = () => {
            list.querySelectorAll('.bulk-file-check').forEach((cb: any) => cb.checked = master.checked);
        };
    }

    promptArea.value = "Summarize this document and extract key insights.";
    modal.classList.add('visible');

    const close = () => modal.classList.remove('visible');
    closeBtn!.onclick = close;

    runBtn!.onclick = () => {
        const selected = Array.from(document.querySelectorAll('.bulk-file-check:checked')).map((el: any) => el.value);
        const instruction = promptArea.value.trim();
        if (selected.length > 0 && instruction) {
            vscode.postMessage({ command: 'bulkSummarizeContextFiles', files: selected, instruction });
            close();
        }
    };
}
/**
 * Renders tool parameters as a structured form instead of raw JSON.
 */
function renderFormFields(params: any): string {
    if (!params || typeof params !== 'object') return '';

    let html = '<div class="task-form">';
    for (const [key, value] of Object.entries(params)) {
        // Skip internal or empty metadata
        if (key.startsWith('_')) continue;

        const label = key.replace(/_/g, ' ').toUpperCase();
        let displayValue = '';

        if (Array.isArray(value)) {
            displayValue = value.map(v => `<div style="margin-bottom:2px;">• ${sanitizer.sanitize(String(v))}</div>`).join('');
        } else if (typeof value === 'object' && value !== null) {
            displayValue = `<pre style="margin:0; font-size:11px;">${sanitizer.sanitize(JSON.stringify(value, null, 2))}</pre>`;
        } else {
            displayValue = sanitizer.sanitize(String(value));
        }

        html += `
            <div class="task-form-row">
                <div class="task-form-label">${label}</div>
                <div class="task-form-value">${displayValue}</div>
            </div>
        `;
    }
    html += '</div>';
    return html;
}

function getStatusIcon(status: string) {
    switch(status) {
        case 'pending': return '<span class="codicon codicon-circle-large"></span>';
        case 'in_progress': return '<span class="codicon codicon-sync spin"></span>';
        case 'completed': return '<span class="codicon codicon-check" style="color:var(--vscode-charts-green)"></span>';
        case 'failed': return '<span class="codicon codicon-error" style="color:var(--vscode-charts-red)"></span>';
        default: return '<span class="codicon codicon-circle-slash"></span>';
    }
}

function renderPlanAttempt(plan: any, isPrevious: boolean = false) {
    let investigationHtml = '';
    if (plan.investigation && plan.investigation.length > 0) {
        const invItems = plan.investigation.map((item: any) => {
            let statusIcon = '';
            if (item.status === 'completed') statusIcon = '<span class="codicon codicon-check" style="color:var(--vscode-charts-green)"></span>';
            else if (item.status === 'failed') statusIcon = '<span class="codicon codicon-error" style="color:var(--vscode-charts-red)"></span>';
            else statusIcon = '<span class="codicon codicon-sync spin" style="color:var(--vscode-charts-yellow)"></span>';
            
            let detailsHtml = '';
            if (item.action === 'thought') {
                detailsHtml = `<div style="padding-top:6px; opacity: 0.9; white-space: pre-wrap; font-family: var(--vscode-editor-font-family);">${sanitizer.sanitize(item.result)}</div>`;
            } else {
                detailsHtml = `
                <details style="margin-top:4px;" ${item.status === 'in_progress' ? 'open' : ''}>
                    <summary style="opacity:0.7; cursor:pointer; font-size: 10px;">Details</summary>
                    <div style="background:var(--vscode-textCodeBlock-background); padding:6px; margin-top:4px; border-radius:4px; overflow-x:auto; font-family:var(--vscode-editor-font-family); border: 1px solid var(--vscode-widget-border);">
                        <div style="margin-bottom:4px;"><strong style="color:var(--vscode-descriptionForeground)">Parameters:</strong><pre style="margin: 4px 0 0 0; font-size: 11px; white-space: pre-wrap;">${sanitizer.sanitize(JSON.stringify(item.parameters, null, 2))}</pre></div>
                        ${item.result ? `<div><strong style="color:var(--vscode-descriptionForeground)">Result:</strong><pre style="margin: 4px 0 0 0; font-size: 11px; white-space: pre-wrap;">${sanitizer.sanitize(item.result.substring(0, 1500))}${item.result.length > 1500 ? '\n...[truncated]' : ''}</pre></div>` : ''}
                    </div>
                </details>`;
            }

            return `
            <div class="investigation-item" style="padding: 8px; border-bottom: 1px solid var(--vscode-widget-border); font-size: 12px;">
                <div style="display:flex; justify-content:space-between; align-items:center; font-weight:600;">
                    <span>${statusIcon} ${item.action === 'thought' ? 'Architect Thought' : item.action}</span>
                </div>
                ${detailsHtml}
            </div>`;
        }).join('');

        investigationHtml = `
        <div class="plan-scratchpad" style="margin-top:10px; border-left: 4px solid var(--vscode-charts-blue);">
            <details ${isPrevious ? '' : 'open'}>
                <summary class="scratchpad-header"><span class="codicon codicon-search"></span> Architect Investigation Steps</summary>
                <div class="scratchpad-content" style="padding:0;">${invItems}</div>
            </details>
        </div>`;
    }

    let scratchpadHtml = '';
    if (plan.observations && plan.observations.length > 0) {
        const obsItems = plan.observations.map((obs: string) => {
            const safe = sanitizer.sanitize(obs) || '';
            const text = safe.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
            const hasMore = text.length > 90;
            const headline = hasMore ? text.slice(0, 90).trim() + '...' : text;
            const body = hasMore
                ? `<details class="observation-detail" style="margin: 2px 0 0 18px;">
                       <summary style="cursor:pointer; opacity:0.65; font-size:10px;">Show full finding</summary>
                       <div style="margin-top:4px; white-space:pre-wrap; line-height:1.45; opacity:0.85;">${safe}</div>
                   </details>`
                : '';
            return `<div class="observation-step" style="padding: 5px 0; border-bottom: 1px solid rgba(255,255,255,0.05); font-size: 11px;">
                <span class="codicon codicon-eye" style="font-size:10px; margin-right:8px; opacity:0.6;"></span>
                <span style="opacity:0.9;">${sanitizer.sanitize(headline)}</span>${body}
            </div>`;
        }).join('');

        scratchpadHtml = `
            <div class="plan-scratchpad" style="margin-top:10px; border-left: 3px solid var(--vscode-charts-orange);">
                <details ${isPrevious ? '' : 'open'}>
                    <summary class="scratchpad-header"><span class="codicon codicon-history"></span> Technical Remarks (${plan.observations.length})</summary>
                    <div class="scratchpad-content" style="max-height: 300px; overflow-y: auto;">${obsItems}</div>
                </details>
            </div>`;

    } else if (plan.scratchpad) {
        scratchpadHtml = `
            <div class="plan-scratchpad" style="margin-top:10px; border-left: 3px solid var(--vscode-charts-orange);">
                <details ${isPrevious ? '' : 'open'}>
                    <summary class="scratchpad-header"><span class="codicon codicon-history"></span> Architect Notes</summary>
                    <div class="scratchpad-content" style="padding: 8px 12px; font-size: 11px;">${sanitizer.sanitize(plan.scratchpad)}</div>
                </details>
            </div>`;
    }

    let subGoalHtml = plan.current_sub_goal ? `
        <div style="margin: 12px 12px 0 12px; padding: 10px; background: rgba(0, 122, 204, 0.1); border: 1px solid var(--vscode-charts-blue); border-radius: 6px;">
            <div style="font-size: 9px; font-weight: 900; opacity: 0.6; text-transform: uppercase; margin-bottom: 4px;">🎯 Next Objective</div>
            <div style="font-size: 12px; font-weight: 600;">${sanitizer.sanitize(plan.current_sub_goal)}</div>
        </div>` : '';

    function getStatusIcon(status: string) {
        switch(status) {
            case 'pending': return '<span class="codicon codicon-circle-large"></span>';
            case 'in_progress': return '<span class="codicon codicon-sync spin"></span>';
            case 'completed': return '<span class="codicon codicon-check"></span>';
            case 'failed': return '<span class="codicon codicon-error"></span>';
            default: return '<span class="codicon codicon-circle-slash"></span>';
        }
    }

    let tasksHtml = '';
    if (plan.tasks && plan.tasks.length > 0) {
        tasksHtml = plan.tasks.map((task: any) => {
            let statusClass = `status-${task.status}`;
            let icon = getStatusIcon(task.status);
            let toolBadge = task.action ? `<span class="tool-badge"><span class="codicon codicon-tools"></span> ${task.action}</span>` : '';
            
            let retryButtonHtml = '';
            if (task.status === 'failed' && task.can_retry && !isPrevious) {
                retryButtonHtml = `<button class="retry-btn" data-task-id="${task.id}" title="Retry this task"><span class="codicon codicon-debug-restart"></span> Retry</button>`;
            }

            let approvalButtonHtml = '';
            if ((task as any).needsApproval && task.status === 'pending' && !isPrevious) {
                approvalButtonHtml = `
                <div style="margin-bottom: 8px; background: rgba(0,0,0,0.2); padding: 10px; border-radius: 6px; border: 1px dashed var(--vscode-charts-orange);">
                    <div style="font-size: 11px; margin-bottom: 8px; font-weight: bold; color: var(--vscode-charts-orange);">
                        <i class="codicon codicon-shield"></i> Action Requires Approval
                    </div>
                    <button class="code-action-btn apply-btn approve-task-btn" data-task-id="${task.id}" style="width:100%; justify-content:center; margin-bottom:8px; border: 2px solid var(--vscode-charts-green);"><span class="codicon codicon-play"></span> Run Task & Continue</button>
                    <div class="checkbox-container" style="margin-top:0; padding:0; background:transparent;">
                        <input type="checkbox" id="always-allow-${task.id}" class="always-allow-check">
                        <label for="always-allow-${task.id}" style="font-size:10px; opacity:0.8;">Always allow <b>${task.action}</b> in this session</label>
                    </div>
                </div>`;
            }
            
            let resultHtml = '';

            // 1. Render Associated Artifacts (Milestones/Learnings)
            let artifactsHtml = '';
            if (task.artifacts && task.artifacts.length > 0) {
                artifactsHtml = task.artifacts.map((art: string) => {
                    // Reuse the existing tag-to-card parsing logic
                    const { processedContent } = (window as any).processThinkTags(art);
                    const milestoneRegex = /<milestone\s+([^>]*?)\s*\/>/gi;
                    const pMemRegex = /<project_memory\s+([^>]*?)>([\s\S]*?)<\/project_memory>/gi;

                    let out = art;
                    out = out.replace(milestoneRegex, (match, attrStr) => {
                        const attrs: any = {};
                        attrStr.replace(/(\w+)=["']([^"']*)["']/g, (m:any, k:any, v:any) => attrs[k] = v);
                        return renderMilestoneCard(attrs);
                    });
                    out = out.replace(pMemRegex, (match, attrStr, content) => {
                        const attrs: any = {};
                        attrStr.replace(/(\w+)=["']([^"']*)["']/g, (m:any, k:any, v:any) => attrs[k] = v);
                        return renderMemoryTag(attrs.action || 'add', attrs.id, attrs.title, content.trim());
                    });
                    return out;
                }).join('');
            }

            // Show Parameters for all tasks to allow inspection and editing
            if (task.parameters) {
                let editHtml = '';
                let formHtml = '';
                const isDebuggable = ['execute_command', 'run_file', 'execute_python_script', 'read_file', 'read_files', 'scrape_website', 'search_web'].includes(task.action);
                const hasForm = !!task.parameters.lollms_form;

                // Interactive forms are rendered exclusively in the main discussion stream to avoid duplication
                if (hasForm) {
                    formHtml = `<div style="margin-top: 8px; padding: 6px 10px; border-radius: 4px; border: 1px solid var(--vscode-widget-border); background: rgba(0, 122, 204, 0.08); font-size: 11px;"><i class="codicon codicon-comment-discussion"></i> Awaiting decision in the main discussion.</div>`;
                }

                if (task.status === 'failed' || (task.status === 'pending' && !hasForm)) {
                    editHtml = `
                    <div class="task-edit-zone" style="margin-top: 8px; border-top: 1px solid var(--vscode-widget-border); padding-top: 8px;">
                        <div style="display:flex; gap: 4px; margin-bottom: 4px;">
                            <button class="code-action-btn edit-params-btn" data-task-id="${task.id}" style="flex:1;">
                                <span class="codicon codicon-edit"></span> Edit Params
                            </button>
                            ${isDebuggable ? `
                            <button class="code-action-btn secondary-btn view-full-log-btn" data-task-id="${task.id}" style="flex:1;">
                                <span class="codicon codicon-output"></span> System Log
                            </button>` : ''}
                        </div>
                        <div id="edit-params-container-${task.id}" style="display: none; flex-direction: column; gap: 6px; margin-top: 4px;">
                            <label style="font-size: 10px; font-weight: bold; color: var(--vscode-descriptionForeground);">Edit JSON Parameters:</label>
                            <textarea id="edit-params-text-${task.id}" style="width: 100%; height: 120px; font-family: monospace; background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border); padding: 8px; border-radius: 4px;">${sanitizer.sanitize(JSON.stringify(task.parameters, null, 2))}</textarea>
                            <button class="code-action-btn apply-btn save-retry-params-btn" data-task-id="${task.id}" style="align-self: flex-start;">
                                <span class="codicon codicon-play"></span> Save & Run
                            </button>
                        </div>
                    </div>`;
                }

                resultHtml += `
                    <div class="task-result" style="margin-bottom: 4px;">
                        <details ${task.status === 'in_progress' || task.status === 'failed' || hasForm ? 'open' : ''}>
                            <summary class="task-result-summary" style="opacity:0.7;">${hasForm ? '🛡️ SAFETY ACTION REQUIRED' : 'Task Details & Parameters'}</summary>
                            <div class="task-result-box" style="border-style: dashed; opacity: 0.9; padding: 12px;">
                                ${task.model || (task.agent_skills && task.agent_skills.length > 0) ? `
                                <div style="display:flex; gap:8px; margin-bottom: 10px; opacity: 0.7;">
                                    ${task.model ? `<span class="tool-badge">🤖 ${sanitizer.sanitize(task.model)}</span>` : ''}
                                    ${task.agent_skills && task.agent_skills.length > 0 ? `<span class="tool-badge">💡 ${task.agent_skills.length} Skills</span>` : ''}
                                </div>` : ''}

                                ${task.parameters.lollms_form ? formHtml : renderFormFields(task.parameters)}

                                ${editHtml}
                            </div>
                            </details>
                    </div>`;
            }

            if (task.result) {
                const resultText = String(task.result);

                // 🛡️ REFINED ERROR DETECTION
                // We only render as a 'Failure' if the backend explicitly set the status to 'failed'.
                // Keyword detection (like 'error') is now a fallback ONLY for 'failed' tasks
                // to avoid misclassifying successful analyses of faulty assets.
                const isFailure = task.status === 'failed';

                const label = isFailure ? 'Failure Details' : 'Output';
                const resultBoxClass = isFailure ? 'failure' : 'success';
                const summaryClass = isFailure ? 'failure-text' : 'success-text';

                resultHtml += `
                    <div class="task-result">
                        <details ${isFailure ? 'open' : ''}>
                            <summary class="task-result-summary ${summaryClass}">${label}</summary>
                            <div class="task-result-box ${resultBoxClass}">${sanitizer.sanitize(resultText)}</div>
                        </details>
                    </div>`;
            }

            let metaTabsHtml = '';
            if (task.model) metaTabsHtml += `<div class="agent-meta-tab" title="Assigned Model"><span class="codicon codicon-hubot"></span> ${sanitizer.sanitize(task.model)}</div>`;

            // Calculate Mini Brain Bar Segments
            const hasThoughts = !!task.memory_delta?.thought;
            const hasVariables = Object.keys(task.memory_delta?.variables || {}).length > 0;
            const hasDiscoveries = (task.memory_delta?.discoveries || []).length > 0;
            const hasOutput = !!task.result;

            let memoryBarHtml = '';
            if (task.status === 'completed' || task.status === 'failed') {
                memoryBarHtml = `
                    <div class="task-memory-bar" title="Click a segment to inspect step data">
                        <div class="brain-segment segment-scratchpad" style="width: ${hasThoughts ? '25' : '0'}%" data-type="thoughts" title="Reasoning: View internal thoughts for this step"></div>
                        <div class="brain-segment segment-memory" style="width: ${(hasVariables || hasDiscoveries) ? '50' : '0'}%" data-type="memory" title="Memory: View variables and facts discovered"></div>
                        <div class="brain-segment segment-history" style="width: ${hasOutput ? '25' : '0'}%" data-type="history" title="Output: View raw tool return data"></div>
                    </div>
                    <div id="task-mem-render-${task.id}" class="task-memory-render-area">
                        <div class="task-memory-header">
                            <span class="mem-title">Memory Content</span>
                            <span class="codicon codicon-close" style="cursor:pointer" onclick="this.parentElement.parentElement.classList.remove('visible')"></span>
                        </div>
                        <div class="task-memory-body markdown-body"></div>
                    </div>
                `;
            }
            if (task.agent_persona) metaTabsHtml += `<div class="agent-meta-tab" title="Persona"><span class="codicon codicon-organization"></span> Persona Set</div>`;
            if (task.agent_skills && task.agent_skills.length > 0) metaTabsHtml += `<div class="agent-meta-tab" title="Skills"><span class="codicon codicon-lightbulb"></span> ${task.agent_skills.length} Skills</div>`;
            if (task.agent_files && task.agent_files.length > 0) metaTabsHtml += `<div class="agent-meta-tab" title="Files Context"><span class="codicon codicon-file-code"></span> ${task.agent_files.length} Files</div>`;
            if (task.dependencies && task.dependencies.length > 0) metaTabsHtml += `<div class="agent-meta-tab" title="Waiting for Tasks"><span class="codicon codicon-git-merge"></span> Dep: [${task.dependencies.join(', ')}]</div>`;

            const isActive = task.status === 'in_progress';

            // --- SUBSTEP PROGRESS BAR ---
            let progressHtml = '';
            if (isActive && (task.progress !== undefined || task.current_substep)) {
                const pct = task.progress || 0;
                progressHtml = `
                    <div class="task-progress-container">
                        <div class="task-substep-text">
                            <span>${sanitizer.sanitize(task.current_substep || 'Processing...')}</span>
                            <span>${pct}%</span>
                        </div>
                        <div class="task-progress-bar">
                            <div class="task-progress-fill" style="width: ${pct}%"></div>
                        </div>
                    </div>
                `;
            }

            // 1. Standalone Reasoning Card
            const thoughtHtml = task.description ? `
                <div class="agent-thought-step">
                    <span class="thought-label">Reasoning for Step ${task.id}</span>
                    ${sanitizer.sanitize(task.description)}
                </div>` : '';

            // Two-Tiered Worker Scope Badge & Target Pill
            let workerBadgeHtml = '';
            if (task.worker_scope) {
                const role = task.worker_scope.role;
                const roleLabel = role === 'scout' ? '🔍 Scout' :
                                  role === 'coder' ? '🛠️ Coder' :
                                  role === 'tester' ? '🧪 Tester' : '🛡️ Auditor';
                const filesPill = task.worker_scope.targetFiles && task.worker_scope.targetFiles.length > 0
                    ? `<span class="worker-scope-pill" title="Target files: ${task.worker_scope.targetFiles.join(', ')}"><i class="codicon codicon-files"></i> ${task.worker_scope.targetFiles.length} file${task.worker_scope.targetFiles.length > 1 ? 's' : ''}</span>`
                    : '';
                workerBadgeHtml = `
                    <div class="worker-tier-indicator worker-${role}">
                        <span class="worker-role-badge">${roleLabel}</span>
                        <span class="worker-focus-text">${sanitizer.sanitize(task.worker_scope.focus)}</span>
                        ${filesPill}
                    </div>
                `;
            }

            // 2. Simplified Execution Card
            const cardHtml = `
                <li class="agent-card status-${task.status} ${isActive ? 'active-task' : ''}" data-task-id="${task.id}" style="margin-top: 15px;">
                    <div class="agent-card-header">
                        <div style="display:flex; align-items:center; gap:8px;">
                            <div class="${statusClass}">${icon}</div>
                            <span style="font-weight:bold;">Task ${task.id}</span>
                        </div>
                        <div style="display:flex; gap:8px; align-items:center;">
                            ${toolBadge}
                            ${retryButtonHtml}
                        </div>
                    </div>
                    <div class="agent-card-body" style="padding-top: 8px;">
                        ${workerBadgeHtml}
                        ${approvalButtonHtml}
                        ${progressHtml}
                        ${metaTabsHtml}
                        ${memoryBarHtml}
                        ${resultHtml}
                        ${artifactsHtml}
                        </div>
                </li>`;

            return thoughtHtml + cardHtml;
        }).join('');
    }

    const attemptDiv = document.createElement('div');
    attemptDiv.className = `plan-block ${isPrevious ? 'stale' : 'active'}`;
    
    attemptDiv.innerHTML = `
        <details class="plan-details" ${isPrevious ? '' : 'open'}>
            <summary class="plan-header">
                <span class="codicon ${isPrevious ? 'codicon-history' : 'codicon-list-ordered'}"></span>
                <span>${isPrevious ? 'Previous Attempt' : 'Active Plan'}</span>
            </summary>
            <div class="plan-content">
                <div class="plan-objective"><strong>Objective:</strong> ${sanitizer.sanitize(plan.objective)}</div>
                ${investigationHtml}
                ${scratchpadHtml}
                <ul class="plan-tasks">${tasksHtml}</ul>
            </div>
        </details>`;

    attemptDiv.querySelectorAll('.retry-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation(); 
            vscode.postMessage({ command: 'retryAgentTask', taskId: (btn as HTMLElement).dataset.taskId });
        });
    });

    return attemptDiv;
}

let lastPlanRenderTime = 0;
const RENDER_THROTTLE = 150; // ms
let lastTaskCount = 0;
let lastTaskStates = "";

export function displayPlan(plan: any) {
    if (!dom.agentPlanZone) return;

    // Toggle active plan visibility on body so sidebar only appears when a plan exists
    if (!plan || (Array.isArray(plan.tasks) && plan.tasks.length === 0 && !plan.objective && !plan.scratchpad)) {
        dom.agentPlanZone.innerHTML = '';
        document.body.classList.remove('has-active-plan');
        return;
    }
    document.body.classList.add('has-active-plan');

    const oldScroll = dom.agentPlanZone.scrollTop;
    (window as any).lastPlan = plan;

    let displayThought = plan.scratchpad || "Standing by...";
    try {
        const jsonMatch = displayThought.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
            const parsed = JSON.parse(jsonMatch[0]);
            displayThought = parsed.new_remark || parsed.thought || parsed.reasoning || "Planning next steps...";
        }
    } catch (e) {}

    let brainBarHtml = '';
    if (plan.metrics) {
        const m = plan.metrics;
        const total = Math.max(m.total, 1);
        const pScratch = (m.scratchpad / total) * 100;
        const pMem = (m.memory / total) * 100;
        const pHist = (m.history / total) * 100;

        brainBarHtml = `
            <div class="brain-bar-container">
                <div class="brain-bar-label">
                    <span>Agent Cognitive Load</span>
                    <span>${(m.total / 1024).toFixed(1)} KB</span>
                </div>
                <div class="brain-bar">
                    <div class="brain-segment segment-scratchpad" data-type="scratchpad" style="width: ${pScratch}%" title="Thoughts: ${m.scratchpad} chars"></div>
                    <div class="brain-segment segment-memory" data-type="memory" style="width: ${pMem}%" title="Working Memory: ${m.memory} chars"></div>
                    <div class="brain-segment segment-history" data-type="history" style="width: ${pHist}%" title="Mission History: ${m.history} chars"></div>
                </div>
                <div class="brain-legend">
                    <div class="legend-item" data-type="scratchpad">
                        <div class="dot segment-scratchpad"></div> Thoughts
                    </div>
                    <div class="legend-item" data-type="memory">
                        <div class="dot segment-memory"></div> Memory
                    </div>
                    <div class="legend-item" data-type="history">
                        <div class="dot segment-history"></div> History
                    </div>
                </div>
            </div>
        `;
    }

    let milestonesHtml = '';
    if (plan.milestones && plan.milestones.length > 0) {
        milestonesHtml = `
            <div class="agent-progress-tracker">
                ${plan.milestones.map((m: any) => {
                    const icon = m.status === 'completed' ? 'pass-filled' : (m.status === 'active' ? 'play' : 'circle-outline');
                    return `
                        <div class="milestone-item ${m.status}">
                            <span class="milestone-icon"><i class="codicon codicon-${icon}"></i></span>
                            <span class="milestone-label">${m.label}</span>
                        </div>
                    `;
                }).join('')}
            </div>
        `;
    }

    let globalActionsHtml = `
        <div class="plan-global-actions" style="gap: 8px;">
            <button class="code-action-btn copy-log-btn" id="copy-log-btn-panel" style="flex: 1;">
                <span class="codicon codicon-copy"></span> <span class="btn-text">Copy Experience Log</span>
            </button>
        </div>
    `;

    // Construct the overall sidebar inner content
    let sidebarHtml = `
        <div class="plan-block active">
            <div class="plan-header" style="background: var(--vscode-sideBarSectionHeader-background); padding: 12px; font-weight: bold; font-size: 13px;">
                <span class="codicon codicon-target" style="margin-right: 8px; color: var(--vscode-charts-orange);"></span>
                <span>MISSION: ${sanitizer.sanitize(plan.objective)}</span>
            </div>
            <div class="plan-content" style="padding: 12px;">
                <div class="live-thought-box" style="margin-bottom: 15px; font-style: italic; color: var(--vscode-descriptionForeground); line-height: 1.5;">
                    ${sanitizer.sanitize(displayThought)}
                </div>
            </div>
        </div>
        ${brainBarHtml}
        ${milestonesHtml}
        ${globalActionsHtml}
        <div class="plan-wrapper">
    `;

    if (plan.attempts && plan.attempts.length > 0) {
        plan.attempts.forEach((oldPlan: any) => {
            sidebarHtml += renderPlanAttempt(oldPlan, true).outerHTML;
        });
    }

    const tempDiv = renderPlanAttempt(plan, false);
    sidebarHtml += tempDiv.outerHTML;
    sidebarHtml += `</div>`;

    dom.agentPlanZone.innerHTML = sidebarHtml;

    // Attach Log Copy listener dynamically inside the panel
    const copyBtn = document.getElementById('copy-log-btn-panel');
    if (copyBtn) {
        copyBtn.onclick = () => {
            const text = formatPlanForCopy(plan);
            vscode.postMessage({ command: 'copyToClipboard', text: text });
            copyBtn.innerHTML = '<span class="codicon codicon-check"></span> <span class="btn-text">Copied!</span>';
            setTimeout(() => {
                copyBtn.innerHTML = '<span class="codicon codicon-copy"></span> <span class="btn-text">Copy Experience Log</span>';
            }, 2000);
        };
    }

    // Restore scroll position safely
    requestAnimationFrame(() => {
        if (dom.agentPlanZone) dom.agentPlanZone.scrollTop = oldScroll;
    });
}

export function insertNewMessageEditor(role: 'user' | 'assistant') {
    if(!dom.chatMessagesContainer) return;
    const existingEditor = document.querySelector('.new-message-editor-wrapper');
    if (existingEditor) existingEditor.remove();

    const editorWrapper = document.createElement('div');
    editorWrapper.className = 'message-wrapper new-message-editor-wrapper';
    editorWrapper.innerHTML = `
        <div class="message ${role}-message" style="border: 1px dashed var(--vscode-focusBorder);">
            <div class="message-avatar">
                <span class="codicon ${role === 'user' ? 'codicon-account' : 'codicon-hubot'}"></span>
            </div>
            <div class="message-body">
                <div class="message-header">${role === 'user' ? 'You' : 'Lollms'} (New)</div>
                <div class="edit-overlay">
                    <textarea class="edit-textarea" placeholder="Enter content..."></textarea>
                    <div class="edit-buttons">
                        <button class="edit-cancel-btn">Cancel</button>
                        <button class="edit-save-btn">Save</button>
                    </div>
                </div>
            </div>
        </div>
    `;
    
    const controls = dom.chatMessagesContainer.querySelector('#message-insertion-controls');
    if (controls) {
        dom.chatMessagesContainer.insertBefore(editorWrapper, controls);
    } else {
        dom.chatMessagesContainer.appendChild(editorWrapper);
    }

    const textarea = editorWrapper.querySelector('.edit-textarea') as HTMLTextAreaElement;
    if(textarea) textarea.focus();

    const saveBtn = editorWrapper.querySelector('.edit-save-btn');
    if(saveBtn) {
        (saveBtn as HTMLElement).addEventListener('click', () => {
            if(textarea) {
                const newContent = textarea.value;
                if (!newContent.trim()) return;
                const lastMessage = [...document.querySelectorAll('.message-wrapper:not(.new-message-editor-wrapper)')].pop() as HTMLElement;
                vscode.postMessage({
                    command: 'insertMessage',
                    afterMessageId: lastMessage?.dataset.messageId || null,
                    role: role,
                    content: newContent,
                    isPastedAsAi: role === 'assistant'
                });
            }
            editorWrapper.remove();
        });
    }

    if (role === 'assistant' && textarea) {
        textarea.placeholder = "Paste AI response / code here. It will be treated as Coder output with full patch application support...";
    }

    const cancelBtn = editorWrapper.querySelector('.edit-cancel-btn');
    if(cancelBtn) {
        (cancelBtn as HTMLElement).addEventListener('click', () => editorWrapper.remove());
    }
}

export function syncResultsListRows(messageId: string) {
    if (!messageId) return;
    const wrapper = document.querySelector(`.message-wrapper[data-message-id='${messageId}']`);
    if (!wrapper) return;

    const resList = wrapper.querySelector('.apply-results-list') || document.getElementById(`results-${messageId}`);
    if (!resList) return;

    const patches = getPatchesForMessage(messageId);
    if (patches.length === 0) return;

    if (!state.excludedPatches) state.excludedPatches = {};
    if (!state.excludedPatches[messageId]) state.excludedPatches[messageId] = new Set<string>();
    const excludedSet = state.excludedPatches[messageId];
    const failedMap = state.failedPatches?.[messageId] || {};

    resList.style.display = 'flex';
    resList.style.flexDirection = 'column';
    resList.style.gap = '4px';

    const renderRowHtml = (p: PatchItem) => {
        const isDone = p.isApplied;
        const isExcluded = p.isExcluded || excludedSet.has(p.id);
        const failedInfo = !isDone ? (failedMap[p.id] || (p.hunkIndex !== undefined ? failedMap[`${p.blockIndex}-full`] : undefined)) : undefined;
        const isFailed = !!failedInfo;

        let iconHtml = '';
        if (isDone) {
            iconHtml = '<span class="status-icon"><i class="codicon codicon-check" style="color:var(--vscode-charts-green)"></i></span>';
        } else if (isFailed) {
            iconHtml = '<span class="status-icon" title="' + escapeHtml(failedInfo.error) + '"><i class="codicon codicon-error" style="color:var(--vscode-charts-red)"></i></span>';
        } else {
            iconHtml = `
                <input type="checkbox" 
                       class="row-include-check" 
                       data-patch-id="${p.id}" 
                       data-block-index="${p.blockIndex}"
                       ${p.hunkIndex !== undefined ? `data-hunk-index="${p.hunkIndex}"` : ''}
                       ${isExcluded ? '' : 'checked'} 
                       title="${isExcluded ? 'Check to include in Apply All' : 'Uncheck to exclude from Apply All'}"
                       style="cursor:pointer; margin:0 2px 0 0; width:14px; height:14px; accent-color:var(--vscode-charts-blue); flex-shrink:0;">
            `;
        }

        let badgeHtml = '';
        if (isDone) {
            badgeHtml = '<span class="validated-badge" style="margin-left:auto; font-size:10px; color:var(--vscode-charts-green); font-weight:bold; display:flex; align-items:center; gap:4px;"><i class="codicon codicon-pass-filled"></i> Validated</span>';
        } else if (isFailed) {
            badgeHtml = `<span class="failed-badge" title="${escapeHtml(failedInfo.error)}" style="margin-left:auto; font-size:10px; color:var(--vscode-charts-red); font-weight:bold; display:flex; align-items:center; gap:4px;">Failed</span>`;
        } else if (isExcluded) {
            badgeHtml = '<span class="excluded-badge" style="margin-left:auto; font-size:10px; color:var(--vscode-descriptionForeground); font-style:italic; opacity:0.7;">Excluded</span>';
        } else {
            badgeHtml = '<span class="pending-badge" style="margin-left:auto; font-size:10px; opacity:0.6;">Pending</span>';
        }

        const jumpToBtn = `
            <button class="icon-btn row-jump-btn" 
                    data-block-id="${p.blockId}"
                    data-hunk-index="${p.hunkIndex !== undefined ? p.hunkIndex : ''}"
                    title="Scroll directly to this hunk's code block in chat"
                    style="width:20px; height:20px; padding:0; margin-left:4px; opacity:0.75; flex-shrink:0;">
                <i class="codicon codicon-link-external" style="font-size:11px; color:var(--vscode-textLink-foreground);"></i>
            </button>
        `;

        const isDeleteRow = p.type === 'delete_code';
        const singleApplyBtn = !isDone ? `
            <button class="code-action-btn ${isDeleteRow ? 'delete-btn' : 'secondary-btn'} row-single-apply-btn" 
                    data-patch-id="${p.id}"
                    data-block-index="${p.blockIndex}"
                    ${p.hunkIndex !== undefined ? `data-hunk-index="${p.hunkIndex}"` : ''}
                    title="${isDeleteRow ? 'Delete only this code block individually' : 'Apply only this change individually'}"
                    style="height:20px; font-size:9px; padding:0 6px; margin-left:4px; display:inline-flex; align-items:center; gap:3px;">
                <i class="codicon ${isDeleteRow ? 'codicon-trash' : 'codicon-play'}"></i> ${isDeleteRow ? 'Delete' : 'Apply'}
            </button>
        ` : `
            <button class="code-action-btn secondary-btn row-single-redo-btn" 
                    data-patch-id="${p.id}"
                    data-block-index="${p.blockIndex}"
                    ${p.hunkIndex !== undefined ? `data-hunk-index="${p.hunkIndex}"` : ''}
                    title="Redo / Re-apply this change"
                    style="height:20px; font-size:9px; padding:0 6px; margin-left:4px; display:inline-flex; align-items:center; gap:3px;">
                <i class="codicon codicon-redo"></i> Redo
            </button>
        `;

        const rowStateClass = isDone ? 'status-success' : (isFailed ? 'status-failed' : (isExcluded ? 'status-excluded' : 'status-pending'));
        const rowOpacity = isExcluded ? 'opacity: 0.55;' : '';

        return `
            <div class="apply-row ${rowStateClass}" 
                 data-patch-id="${p.id}"
                 data-block-index="${p.blockIndex}" 
                 ${p.hunkIndex !== undefined ? `data-hunk-index="${p.hunkIndex}"` : ''}
                 title="${isFailed ? escapeHtml(failedInfo.error) : ''}"
                 style="display:flex; align-items:center; gap:8px; padding:6px 10px; border-radius:4px; border:1px solid var(--vscode-widget-border); ${rowOpacity}">
                ${iconHtml}
                <span class="row-path clickable" title="Click to open file in editor" onclick="vscode.postMessage({command:'openFile', path:'${p.path}'})" style="${isExcluded ? 'text-decoration: line-through; opacity: 0.7;' : ''}">${p.label}</span>
                ${jumpToBtn}
                ${badgeHtml}
                ${singleApplyBtn}
                <div class="row-actions" style="display:none"></div>
            </div>`;
    };

    resList.innerHTML = patches.map(renderRowHtml).join('');

    // Attach click listeners to jump directly to the hunk code block and switch tab
    resList.querySelectorAll('.row-jump-btn').forEach((btn: any) => {
        btn.addEventListener('click', (e: MouseEvent) => {
            e.stopPropagation();
            const blockId = btn.dataset.blockId;
            const hunkIdxStr = btn.dataset.hunkIndex;
            const blockEl = blockId ? document.getElementById(blockId) as HTMLDetailsElement : null;

            if (blockEl) {
                blockEl.open = true;
                if (hunkIdxStr !== undefined && hunkIdxStr !== '') {
                    const tab = blockEl.querySelector(`.hunk-tab-${hunkIdxStr}`) as HTMLElement;
                    if (tab) tab.click();
                }
                blockEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
                blockEl.classList.add('flash-highlight');
                setTimeout(() => blockEl.classList.remove('flash-highlight'), 1200);
            }
        });
    });

    // Attach listeners to row checkboxes for toggling exclusion
    resList.querySelectorAll('.row-include-check').forEach((cb: any) => {
        cb.addEventListener('change', (e: Event) => {
            e.stopPropagation();
            const patchId = cb.dataset.patchId;
            if (!patchId) return;

            if (cb.checked) {
                excludedSet.delete(patchId);
            } else {
                excludedSet.add(patchId);
            }

            // Sync visual row state and update master Apply button label
            syncResultsListRows(messageId);
            checkAndSyncMessageAppliedState(messageId);
        });
    });

    // Attach listeners to single apply & redo buttons
    resList.querySelectorAll('.row-single-apply-btn, .row-single-redo-btn').forEach((btn: any) => {
        btn.addEventListener('click', (e: MouseEvent) => {
            e.stopPropagation();
            if (btn.dataset.applying === 'true') {
                delete btn.dataset.applying;
                btn.classList.remove('stop-btn-red');
                btn.style.removeProperty('background-color');
                btn.style.removeProperty('color');
                if (btn.dataset.prevHtml) btn.innerHTML = btn.dataset.prevHtml;
                vscode.postMessage({ command: 'stopGeneration' });
                return;
            }
            const patchId = btn.dataset.patchId;
            const patch = patches.find(p => p.id === patchId);
            if (!patch) return;

            btn.dataset.applying = 'true';
            btn.dataset.prevHtml = btn.innerHTML;
            btn.classList.add('stop-btn-red');
            btn.style.setProperty('background-color', 'var(--vscode-charts-red, #e51400)', 'important');
            btn.style.setProperty('color', '#ffffff', 'important');
            btn.title = 'Applying... Click to stop';
            btn.innerHTML = '<div class="spinner" style="width:10px; height:10px; border-width:1.5px; border-color: rgba(255,255,255,0.35); border-top-color: #ffffff;"></div> Stop';

            if (patch.type === 'delete_code') {
                vscode.postMessage({
                    command: 'deleteCodeBlock',
                    filePath: patch.path,
                    content: patch.content,
                    messageId: messageId,
                    blockIndex: patch.blockIndex,
                    blockId: patch.blockId,
                    options: { silent: false, autoSave: false, blockId: patch.blockId, blockIndex: patch.blockIndex }
                });
            } else if (patch.type === 'file') {
                vscode.postMessage({
                    command: 'applyFileContent',
                    filePath: patch.path,
                    content: patch.content,
                    messageId: messageId,
                    blockIndex: patch.blockIndex,
                    blockId: patch.blockId,
                    options: { silent: false, autoSave: true }
                });
            } else {
                vscode.postMessage({
                    command: 'replaceCode',
                    filePath: patch.path,
                    content: patch.content,
                    messageId: messageId,
                    blockIndex: patch.blockIndex,
                    hunkIndex: patch.hunkIndex,
                    blockId: patch.blockId,
                    options: { silent: false, autoSave: true, blockId: patch.blockId, blockIndex: patch.blockIndex, hunkIndex: patch.hunkIndex }
                });
            }
        });
    });

    const totalPatches = patches.length;
    const validatedPatches = patches.filter(p => p.isApplied).length;
    if (totalPatches > 0) {
        const progressContainer = document.getElementById(`progress-container-${messageId}`) || wrapper.querySelector('.apply-progress-container') as HTMLElement;
        const bar = document.getElementById(`progress-bar-${messageId}`) as HTMLElement;
        if (progressContainer) progressContainer.style.display = 'block';
        if (bar) {
            const pct = Math.round((validatedPatches / totalPatches) * 100);
            bar.style.width = `${pct}%`;
            bar.style.background = pct === 100 ? 'var(--vscode-charts-green)' : 'var(--vscode-charts-blue)';
        }
    }
}

export function checkAndSyncMessageAppliedState(messageId: string) {
    if (!messageId) return;
    const wrapper = document.querySelector(`.message-wrapper[data-message-id='${messageId}']`);
    if (!wrapper) return;

    const applyAllBtn = wrapper.querySelector('.apply-all-btn') as HTMLButtonElement;
    if (!applyAllBtn) return;

    const patches = getPatchesForMessage(messageId);
    const totalCount = patches.length;
    if (totalCount === 0) return;

    const excludedSet = state.excludedPatches?.[messageId] || new Set<string>();
    const validatedCount = patches.filter(p => p.isApplied).length;
    const pendingPatches = patches.filter(p => !p.isApplied);
    const includedPending = pendingPatches.filter(p => !excludedSet.has(p.id));
    const excludedPendingCount = pendingPatches.filter(p => excludedSet.has(p.id)).length;
    const fileWord = totalCount === 1 ? 'file' : 'files';

    if (pendingPatches.length > 0) {
        applyAllBtn.classList.remove('applied', 'undo-all-btn', 'stop-btn-red', 'sequential-applying');
        applyAllBtn.style.removeProperty('background-color');
        applyAllBtn.style.removeProperty('color');

        if (includedPending.length === 0) {
            applyAllBtn.disabled = true;
            applyAllBtn.innerHTML = `<span class="codicon codicon-circle-slash"></span> All Pending Changes Excluded (${excludedPendingCount})`;
        } else {
            applyAllBtn.disabled = false;
            if (excludedPendingCount > 0) {
                applyAllBtn.innerHTML = `<span class="codicon codicon-check"></span> Apply Selected Changes (${includedPending.length} of ${pendingPatches.length})`;
            } else if (validatedCount > 0) {
                applyAllBtn.innerHTML = `<span class="codicon codicon-check-all"></span> Apply Remaining Changes (${includedPending.length} of ${totalCount})`;
            } else {
                applyAllBtn.innerHTML = `<span class="codicon codicon-check-all"></span> Apply ${totalCount === 1 ? 'Changes' : 'All Changes'} (${totalCount} ${fileWord})`;
            }
        }
    } else {
        applyAllBtn.classList.remove('sequential-applying', 'stop-btn-red');
        applyAllBtn.classList.add('undo-all-btn');
        applyAllBtn.disabled = false;
        applyAllBtn.style.removeProperty('background-color');
        applyAllBtn.style.removeProperty('color');
        applyAllBtn.innerHTML = `<span class="codicon codicon-discard"></span> Undo ${totalCount === 1 ? 'Changes' : 'All Changes'} (${totalCount} ${fileWord})`;
    }

    const failedMap = state.failedPatches?.[messageId] || {};
    const failedPatchesList = patches.filter(p => !p.isApplied && (failedMap[p.id] || (p.hunkIndex !== undefined && failedMap[`${p.blockIndex}-full`])));
    const existingFixBtn = document.getElementById(`try-fix-failed-${messageId}`) as HTMLButtonElement | null;

    if (failedPatchesList.length > 0) {
        let fixBtn = existingFixBtn;
        if (!fixBtn) {
            fixBtn = document.createElement('button');
            fixBtn.id = `try-fix-failed-${messageId}`;
            fixBtn.className = 'code-action-btn apply-btn try-fix-failed-btn';
            fixBtn.style.cssText = 'height: 34px; padding: 0 14px; font-size: 11.5px; font-weight: 700; background: var(--vscode-charts-purple, #8e44ad) !important; color: #ffffff !important; display: inline-flex; align-items: center; gap: 6px; margin-top: 16px;';
            applyAllBtn.insertAdjacentElement('afterend', fixBtn);
        }
        fixBtn.disabled = false;
        const hunkWord = failedPatchesList.length === 1 ? 'Hunk' : 'Hunks';
        fixBtn.innerHTML = `<span class="codicon codicon-sparkle"></span> Try to Fix (${failedPatchesList.length} Failed ${hunkWord})`;
        fixBtn.title = 'Send a new user message asking the AI to fix the failed hunk(s) against current files on disk';
        fixBtn.onclick = (e: MouseEvent) => {
            e.preventDefault();
            e.stopPropagation();
            if (fixBtn!.dataset.requesting === 'true') return;
            const currentFailed = getPatchesForMessage(messageId).filter(p => !p.isApplied && (failedMap[p.id] || (p.hunkIndex !== undefined && failedMap[`${p.blockIndex}-full`])));
            if (currentFailed.length === 0) return;

            fixBtn!.dataset.requesting = 'true';
            fixBtn!.disabled = true;
            fixBtn!.innerHTML = '<div class="spinner" style="border-color: rgba(255,255,255,0.35); border-top-color: #ffffff;"></div> Requesting Fix...';

            const prevTimer = (fixBtn as any)._fixTimeoutId;
            if (prevTimer) clearTimeout(prevTimer);
            (fixBtn as any)._fixTimeoutId = setTimeout(() => {
                if (fixBtn && fixBtn.dataset.requesting === 'true') {
                    delete fixBtn.dataset.requesting;
                    (fixBtn as any)._fixTimeoutId = undefined;
                    checkAndSyncMessageAppliedState(messageId);
                }
            }, 15000);

            vscode.postMessage({
                command: 'requestFixFailedHunks',
                messageId,
                failedHunks: currentFailed.map(p => {
                    const info = failedMap[p.id] || failedMap[`${p.blockIndex}-full`];
                    return {
                        filePath: p.path,
                        label: p.label,
                        blockIndex: p.blockIndex,
                        hunkIndex: p.hunkIndex,
                        type: p.type,
                        content: p.content,
                        error: info?.error || 'Search block mismatch or patch failed to apply.'
                    };
                })
            });
        };
    } else if (existingFixBtn) {
        existingFixBtn.remove();
    }
}


/**
 * Removes orphaned closing-tag sequences (`</div>`, `</details>`, `</summary>`,
 * etc.) that leaked into rendered TEXT nodes. These arise when a Markdown code
 * fence is malformed (e.g. a closing fence fused with card closers), causing the
 * parser to emit the closers as literal text instead of structural HTML.
 *
 * Only text nodes are touched — real structural tags live in the DOM tree, not
 * in text nodes, so valid markup is never affected.
 */
function scrubLeakedClosers(root: Node): void {
    // A maximal run of nothing but closing tags (optionally whitespace-separated).
    const ONLY_CLOSERS = /^(?:\s*<\/(?:div|details|summary|span|code|pre|p|ul|ol|li)>)+\s*$/i;
    const CLOSER_RUN = /(?:<\/(?:div|details|summary|span|code|pre|p|ul|ol|li)>\s*)+/gi;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const victims: Text[] = [];
    let node: Node | null;
    while ((node = walker.nextNode())) {
        const text = node.nodeValue || '';
        if (text.indexOf('</') === -1) continue;
        const trimmed = text.trim();
        // Whole node is stray closers -> drop it entirely.
        if (ONLY_CLOSERS.test(trimmed)) {
            victims.push(node as Text);
            continue;
        }
        // Node ends with a stray closer run after real content -> trim the tail.
        // replace() (global) is stateless-safe; avoids .test() lastIndex drift.
        const cleaned = trimmed.replace(CLOSER_RUN, '').trim();
        if (cleaned.length > 0 && cleaned !== trimmed) node.nodeValue = cleaned;
    }
    for (const v of victims) {
        v.parentNode?.removeChild(v);
    }
}

function escapeHtml(str: string): string {
    return (str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

// ─── Applied Patch History Helpers ───────────────────────────────────────────
// These power the "Applied Patches" tab in the harness stats panel:
//  * jumpToPatchInChat(path) → scrolls to (and flashes) the patch block matching a file path.
//  * findLastAppliedPatch()  → locates the most-recently-applied block in the DOM.
//  * triggerPatchUndo(target) → reverts that block, preferring its built-in undo button.
function _normalizeFilePathForMatch(s: string): string {
    return (s || '').replace(/\\/g, '/').toLowerCase().trim();
}

function _pathMatches(a: string, b: string): boolean {
    const na = _normalizeFilePathForMatch(a);
    const nb = _normalizeFilePathForMatch(b);
    if (!na || !nb) return false;
    if (na === nb) return true;
    return na.endsWith('/' + nb) || nb.endsWith('/' + na);
}

function _revealBlock(block: HTMLElement): void {
    if (block.tagName && block.tagName.toLowerCase() === 'details') {
        (block as HTMLDetailsElement).open = true;
    }
    block.scrollIntoView({ behavior: 'smooth', block: 'center' });
    block.classList.add('flash-highlight');
    setTimeout(() => block.classList.remove('flash-highlight'), 1500);
}

export function jumpToPatchInChat(path: string): boolean {
    if (!path) return false;
    const wrappers = Array.from(document.querySelectorAll('.message-wrapper[data-message-id]')) as HTMLElement[];
    let fallback: HTMLElement | null = null;
    for (let i = wrappers.length - 1; i >= 0; i--) {
        const wrapper = wrappers[i];
        const blocks = Array.from(wrapper.querySelectorAll('details.code-collapsible, .file-mutation-card')) as HTMLElement[];
        for (const block of blocks) {
            const pathInput = block.querySelector('.path-editor-input') as HTMLInputElement | null;
            const candidatePath = (pathInput ? pathInput.value.trim() : '') || block.dataset.path || '';
            if (!_pathMatches(candidatePath, path)) continue;
            const isApplied = !!block.querySelector('.apply-btn.applied') || block.classList.contains('applied');
            if (isApplied) {
                _revealBlock(block);
                return true;
            }
            if (!fallback) fallback = block;
        }
    }
    if (fallback) {
        _revealBlock(fallback);
        return true;
    }
    return false;
}

export function findLastAppliedPatch(): { messageId: string; block: HTMLElement } | null {
    const wrappers = Array.from(document.querySelectorAll('.message-wrapper[data-message-id]')) as HTMLElement[];
    for (let i = wrappers.length - 1; i >= 0; i--) {
        const wrapper = wrappers[i];
        const mid = wrapper.dataset.messageId || '';
        const blocks = Array.from(wrapper.querySelectorAll('details.code-collapsible, .file-mutation-card')) as HTMLElement[];
        for (let j = blocks.length - 1; j >= 0; j--) {
            const block = blocks[j];
            const hasUndoBtn = block.querySelector('.undo-block-btn, .undo-hunk-btn, .undo-mutation-btn') !== null;
            const hasAppliedClass = block.querySelector('.apply-btn.applied') !== null;
            const blockIdx = parseInt(block.dataset.blockIndex || '', 10);
            const appliedStateForMsg = (state.appliedState as any)?.[mid] || {};
            const appliedInState = !isNaN(blockIdx) && Array.isArray(appliedStateForMsg[blockIdx]) && appliedStateForMsg[blockIdx].length > 0;
            if (hasUndoBtn || hasAppliedClass || appliedInState) {
                return { messageId: mid, block };
            }
        }
    }
    return null;
}

/**
 * Locates the most recent APPLIED patch block whose target path matches `path`.
 * Used by the Patch Ledger's per-entry undo buttons to resolve a concrete DOM block to revert.
 */
export function findAppliedPatchBlockForPath(path: string): { messageId: string; block: HTMLElement } | null {
    if (!path) return null;
    const wrappers = Array.from(document.querySelectorAll('.message-wrapper[data-message-id]')) as HTMLElement[];
    for (let i = wrappers.length - 1; i >= 0; i--) {
        const wrapper = wrappers[i];
        const mid = wrapper.dataset.messageId || '';
        const blocks = Array.from(wrapper.querySelectorAll('details.code-collapsible, .file-mutation-card')) as HTMLElement[];
        for (let j = blocks.length - 1; j >= 0; j--) {
            const block = blocks[j];
            const pathInput = block.querySelector('.path-editor-input') as HTMLInputElement | null;
            const candidatePath = (pathInput ? pathInput.value.trim() : '') || block.dataset.path || '';
            if (!_pathMatches(candidatePath, path)) continue;
            const hasUndoBtn = block.querySelector('.undo-block-btn, .undo-hunk-btn, .undo-mutation-btn') !== null;
            const hasAppliedClass = block.querySelector('.apply-btn.applied') !== null;
            const blockIdx = parseInt(block.dataset.blockIndex || '', 10);
            const appliedStateForMsg = (state.appliedState as any)?.[mid] || {};
            const appliedInState = !isNaN(blockIdx) && Array.isArray(appliedStateForMsg[blockIdx]) && appliedStateForMsg[blockIdx].length > 0;
            if (hasUndoBtn || hasAppliedClass || appliedInState) {
                return { messageId: mid, block };
            }
        }
    }
    return null;
}

export function triggerPatchUndo(target: { messageId: string; block: HTMLElement }): boolean {
    const block = target.block;
    const undoBtns = Array.from(block.querySelectorAll('.undo-block-btn, .undo-hunk-btn, .undo-mutation-btn')) as HTMLElement[];
    if (undoBtns.length > 0) {
        undoBtns[undoBtns.length - 1].click();
        return true;
    }
    const blockIdxAttr = block.dataset.blockIndex || '';
    let blockIndex = parseInt(blockIdxAttr, 10);
    if (isNaN(blockIndex)) blockIndex = 0;
    const pathInput = block.querySelector('.path-editor-input') as HTMLInputElement | null;
    const finalPath = (pathInput ? pathInput.value.trim() : '') || block.dataset.path || '';
    const codeText = block.dataset.rawCode || block.querySelector('pre code')?.textContent || '';
    const isAider = (codeText || '').includes('<<<<<<< SEARCH') || block.querySelector('.hunk-tabs-nav') !== null;
    const isDiff = block.classList.contains('aider-diff-container');
    const command = isAider ? 'replaceCode' : (isDiff ? 'applyPatchContent' : 'applyFileContent');
    vscode.postMessage({
        command,
        filePath: finalPath,
        content: codeText,
        messageId: target.messageId,
        blockIndex,
        blockId: block.id,
        options: { undo: true }
    });
    return true;
}

export function openMessageActionPanel(messageId: string, panelType: 'patches' | 'scouting' | 'exec' | 'alerts') {
    const modal = document.getElementById('message-action-panel-modal');
    const titleEl = document.getElementById('msg-action-panel-title');
    const bodyEl = document.getElementById('msg-action-panel-body');
    const footerEl = document.getElementById('msg-action-panel-footer');
    const closeBtn = document.getElementById('msg-action-panel-close');
    if (!modal || !titleEl || !bodyEl || !footerEl) return;

    const close = () => {
        modal.style.display = 'none';
        modal.classList.remove('visible');
    };
    if (closeBtn) closeBtn.onclick = close;
    modal.onclick = (e) => { if (e.target === modal) close(); };

    if (panelType === 'patches') {
        const patches = getPatchesForMessage(messageId);
        const failedMap = state.failedPatches?.[messageId] || {};
        if (!state.excludedPatches) state.excludedPatches = {};
        if (!state.excludedPatches[messageId]) state.excludedPatches[messageId] = new Set<string>();
        const excludedSet = state.excludedPatches[messageId];

        titleEl.innerHTML = `<i class="codicon codicon-diff-modified" style="color:var(--vscode-charts-blue);"></i> <span>Apply All Patches (${patches.length})</span>`;

        const renderPatchesBody = () => {
            const currentPatches = getPatchesForMessage(messageId);
            bodyEl.innerHTML = currentPatches.map(p => {
                const isDone = p.isApplied;
                const isExcluded = excludedSet.has(p.id);
                const failedInfo = !isDone ? (failedMap[p.id] || (p.hunkIndex !== undefined ? failedMap[`${p.blockIndex}-full`] : undefined)) : undefined;
                const statusBadge = isDone
                    ? `<span style="color:var(--vscode-charts-green); font-size:10px; font-weight:bold;"><i class="codicon codicon-check"></i> Applied</span>`
                    : (failedInfo
                        ? `<span style="color:var(--vscode-charts-red); font-size:10px; font-weight:bold;" title="${escapeHtml(failedInfo.error)}"><i class="codicon codicon-error"></i> Failed</span>`
                        : `<span style="opacity:0.65; font-size:10px;">Pending</span>`);
                const cleanFilePath = p.path.includes(':') && !/^[a-zA-Z]:[\\/]/.test(p.path) ? p.path.split(':')[0] : p.path;
                return `
                <div style="display:flex; flex-direction:column; gap:4px; padding:8px 10px; border:1px solid var(--vscode-widget-border); border-radius:6px; background:var(--vscode-editor-background);">
                    <div style="display:flex; align-items:center; gap:8px;">
                        <input type="checkbox" class="panel-patch-check" data-patch-id="${p.id}" ${isDone || !isExcluded ? 'checked' : ''} ${isDone ? 'disabled' : ''} style="margin:0; cursor:pointer;">
                        <span style="font-weight:600; font-size:11.5px; color:var(--vscode-textLink-foreground); flex:1; cursor:pointer;" onclick="vscode.postMessage({command:'openFile', path:'${cleanFilePath}'})">${escapeHtml(p.label)}</span>
                        <button type="button" class="icon-btn panel-copy-path-btn" data-path="${escapeHtml(cleanFilePath)}" title="Copy file path" style="width:22px; height:22px; padding:0; opacity:0.8;"><i class="codicon codicon-copy" style="font-size:12px;"></i></button>
                        <button type="button" class="icon-btn panel-jump-patch-btn" data-block-id="${escapeHtml(p.blockId)}" data-hunk-index="${p.hunkIndex !== undefined ? p.hunkIndex : ''}" title="Jump to patch in message" style="width:22px; height:22px; padding:0; opacity:0.8;"><i class="codicon codicon-link-external" style="font-size:12px; color:var(--vscode-textLink-foreground);"></i></button>
                        ${statusBadge}
                    </div>
                    ${failedInfo ? `<div style="font-size:10.5px; color:var(--vscode-charts-red); padding-left:22px;">${escapeHtml(failedInfo.error)}</div>` : ''}
                </div>`;
            }).join('') || '<div style="opacity:0.6; text-align:center; padding:20px;">No patches found.</div>';

            bodyEl.querySelectorAll('.panel-copy-path-btn').forEach((btn: any) => {
                btn.onclick = (e: MouseEvent) => {
                    e.stopPropagation();
                    const fp = btn.dataset.path;
                    if (fp) {
                        vscode.postMessage({ command: 'copyToClipboard', text: fp });
                        btn.innerHTML = '<i class="codicon codicon-check" style="font-size:12px; color:var(--vscode-charts-green);"></i>';
                        setTimeout(() => { btn.innerHTML = '<i class="codicon codicon-copy" style="font-size:12px;"></i>'; }, 1500);
                    }
                };
            });

            bodyEl.querySelectorAll('.panel-jump-patch-btn').forEach((btn: any) => {
                btn.onclick = (e: MouseEvent) => {
                    e.stopPropagation();
                    const blockId = btn.dataset.blockId;
                    const hunkIdxStr = btn.dataset.hunkIndex;
                    const blockEl = blockId ? document.getElementById(blockId) as HTMLDetailsElement | null : null;
                    close();
                    if (blockEl) {
                        blockEl.open = true;
                        if (hunkIdxStr !== undefined && hunkIdxStr !== '') {
                            const tab = blockEl.querySelector(`.hunk-tab-${hunkIdxStr}`) as HTMLElement | null;
                            if (tab) tab.click();
                        }
                        blockEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        blockEl.classList.add('flash-highlight');
                        setTimeout(() => blockEl.classList.remove('flash-highlight'), 1200);
                    }
                };
            });

            bodyEl.querySelectorAll('.panel-patch-check').forEach((cb: any) => {
                cb.onchange = () => {
                    const pid = cb.dataset.patchId;
                    if (cb.checked) excludedSet.delete(pid);
                    else excludedSet.add(pid);
                };
            });

            const pending = currentPatches.filter(p => !p.isApplied && !excludedSet.has(p.id));
            const failedList = currentPatches.filter(p => !p.isApplied && (failedMap[p.id] || (p.hunkIndex !== undefined && failedMap[`${p.blockIndex}-full`])));

            footerEl.innerHTML = `
                <span style="font-size:11px; opacity:0.75;">${pending.length} pending, ${failedList.length} failed</span>
                <div style="display:flex; gap:8px;">
                    ${failedList.length > 0 ? `<button type="button" id="panel-fix-failed-btn" class="code-action-btn apply-btn" style="background:var(--vscode-charts-purple) !important; color:white !important; height:28px; padding:0 12px;"><i class="codicon codicon-sparkle"></i> Fix All Failed (${failedList.length})</button>` : ''}
                    <button type="button" id="panel-apply-all-patches-btn" class="code-action-btn apply-btn" style="height:28px; padding:0 14px;" ${pending.length === 0 ? 'disabled' : ''}><i class="codicon codicon-check-all"></i> Apply All (${pending.length})</button>
                </div>`;

            const applyBtn = footerEl.querySelector('#panel-apply-all-patches-btn') as HTMLButtonElement | null;
            if (applyBtn) {
                applyBtn.onclick = () => {
                    const changes = gatherChangesFromBlocks(messageId, false);
                    if (changes.length > 0) {
                        vscode.postMessage({ command: 'applyAllChanges', changes, messageId, undo: false });
                        close();
                    }
                };
            }
            const fixBtn = footerEl.querySelector('#panel-fix-failed-btn') as HTMLButtonElement | null;
            if (fixBtn) {
                fixBtn.onclick = () => {
                    vscode.postMessage({
                        command: 'requestFixFailedHunks',
                        messageId,
                        failedHunks: failedList.map(p => {
                            const info = failedMap[p.id] || failedMap[`${p.blockIndex}-full`];
                            return { filePath: p.path, label: p.label, blockIndex: p.blockIndex, hunkIndex: p.hunkIndex, type: p.type, content: p.content, error: info?.error || 'Patch failed.' };
                        })
                    });
                    close();
                };
            }
        };
        renderPatchesBody();
    } else if (panelType === 'scouting') {
        const actions = getExecutableActionsForMessage(messageId);
        const copyableTypes = new Set(['get_tree', 'show_file', 'add_context', 'unmute', 'read_full_file', 'show_symbol', 'load_structure', 'manage_symbols', 'peek', 'read_external_file', 'grep', 'sparql', 'unpack_directory', 'load_knowledge', 'mute', 'remove_context']);
        const copyableActions = actions.filter(a => copyableTypes.has(a.type));

        titleEl.innerHTML = `<i class="codicon codicon-search" style="color:var(--vscode-charts-purple);"></i> <span>Execute All Scouting Tasks (${actions.length})</span>`;
        bodyEl.innerHTML = actions.map(act => `
            <div style="display:flex; align-items:center; gap:8px; padding:7px 10px; border:1px solid var(--vscode-widget-border); border-radius:6px; background:var(--vscode-editor-background);">
                <i class="codicon ${act.icon}" style="color:${act.color};"></i>
                <span style="font-weight:600; font-size:11.5px;">${escapeHtml(act.name)}</span>
                <span style="font-size:10.5px; opacity:0.75; flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-family:var(--vscode-editor-font-family);">${escapeHtml(act.detail)}</span>
                <span style="font-size:10px; color:${act.isExecuted ? 'var(--vscode-charts-green)' : 'var(--vscode-descriptionForeground)'};">${act.isExecuted ? 'Done' : 'Pending'}</span>
            </div>`).join('') || '<div style="opacity:0.6; text-align:center; padding:20px;">No scouting tasks found.</div>';

        footerEl.innerHTML = `
            <span style="font-size:11px; opacity:0.75;">${actions.length} scouting task(s)</span>
            <div style="display:flex; gap:8px;">
                ${copyableActions.length > 0 ? `<button type="button" id="panel-copy-scouting-btn" class="code-action-btn secondary-btn" style="height:28px; padding:0 12px;"><i class="codicon codicon-copy"></i> Copy All (${copyableActions.length})</button>` : ''}
                <button type="button" id="panel-scout-all-btn" class="code-action-btn apply-btn" style="height:28px; padding:0 14px; background:var(--vscode-charts-purple) !important; color:white !important;" ${actions.length === 0 ? 'disabled' : ''}><i class="codicon codicon-play"></i> Scout All &amp; Reprompt (${actions.length})</button>
            </div>`;

        const scoutBtn = footerEl.querySelector('#panel-scout-all-btn') as HTMLButtonElement | null;
        if (scoutBtn) {
            scoutBtn.onclick = () => {
                vscode.postMessage({
                    command: 'executeAllMessageActions',
                    messageId,
                    reprompt: true,
                    actions: actions.map(a => ({ id: a.id, index: a.index, type: a.type, name: a.name, payload: a.payload, blockId: a.blockId }))
                });
                close();
            };
        }
        const copyBtn = footerEl.querySelector('#panel-copy-scouting-btn') as HTMLButtonElement | null;
        if (copyBtn) {
            copyBtn.onclick = () => {
                vscode.postMessage({
                    command: 'copyAllMessageActions',
                    actions: copyableActions.map(a => ({ type: a.type, name: a.name, payload: a.payload }))
                });
            };
        }
    } else if (panelType === 'exec') {
        const wrapper = document.querySelector(`.message-wrapper[data-message-id='${messageId}']`);
        const cards = wrapper ? Array.from(wrapper.querySelectorAll('.execute-code-card')) as HTMLElement[] : [];
        const items = cards.map((card, idx) => {
            const lang = card.getAttribute('data-lang') || 'bash';
            const code = card.querySelector('pre code')?.textContent || card.getAttribute('data-code') || '';
            return { idx, lang, code };
        });

        titleEl.innerHTML = `<i class="codicon codicon-terminal" style="color:var(--vscode-charts-green);"></i> <span>Execute All Codes (${items.length})</span>`;
        bodyEl.innerHTML = items.map(it => `
            <div style="display:flex; flex-direction:column; gap:4px; padding:8px 10px; border:1px solid var(--vscode-widget-border); border-radius:6px; background:var(--vscode-editor-background);">
                <div style="display:flex; justify-content:space-between; font-size:10.5px; font-weight:700; opacity:0.85;">
                    <span>#${it.idx + 1} · ${escapeHtml(it.lang)}</span>
                </div>
                <pre style="margin:0; padding:6px 8px; background:rgba(0,0,0,0.2); border-radius:4px; font-size:11px; max-height:110px; overflow:auto;">${escapeHtml(it.code)}</pre>
            </div>`).join('') || '<div style="opacity:0.6; text-align:center; padding:20px;">No executable code blocks found.</div>';

        footerEl.innerHTML = `
            <span style="font-size:11px; opacity:0.75;">${items.length} script(s)</span>
            <div style="display:flex; gap:8px;">
                <button type="button" id="panel-copy-exec-btn" class="code-action-btn secondary-btn" style="height:28px; padding:0 12px;" ${items.length === 0 ? 'disabled' : ''}><i class="codicon codicon-copy"></i> Copy All</button>
                <button type="button" id="panel-run-exec-all-btn" class="code-action-btn apply-btn" style="height:28px; padding:0 14px;" ${items.length === 0 ? 'disabled' : ''}><i class="codicon codicon-play"></i> Execute All (${items.length})</button>
            </div>`;

        const copyExecBtn = footerEl.querySelector('#panel-copy-exec-btn') as HTMLButtonElement | null;
        if (copyExecBtn) {
            copyExecBtn.onclick = () => {
                const combined = items.map(it => `# --- ${it.lang} ---\n${it.code}`).join('\n\n');
                vscode.postMessage({ command: 'copyToClipboard', text: combined });
            };
        }
        const runAllBtn = footerEl.querySelector('#panel-run-exec-all-btn') as HTMLButtonElement | null;
        if (runAllBtn) {
            runAllBtn.onclick = () => {
                items.forEach(it => {
                    vscode.postMessage({ command: 'runScript', code: it.code, language: it.lang, reprompt: false });
                });
                close();
            };
        }
    } else if (panelType === 'alerts') {
        const alerts = ((state as any).messageAlerts?.[messageId] || []) as Array<{ level: string; title: string; detail: string; timestamp: number }>;
        titleEl.innerHTML = `<i class="codicon codicon-shield" style="color:var(--vscode-charts-orange);"></i> <span>Round Alerts &amp; Events (${alerts.length})</span>`;
        bodyEl.innerHTML = alerts.map(a => {
            const color = a.level === 'error' ? 'var(--vscode-charts-red)' : (a.level === 'success' ? 'var(--vscode-charts-green)' : (a.level === 'warn' ? 'var(--vscode-charts-orange)' : 'var(--vscode-charts-blue)'));
            const time = new Date(a.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
            return `
            <div style="display:flex; flex-direction:column; gap:3px; padding:8px 10px; border:1px solid var(--vscode-widget-border); border-left:3px solid ${color}; border-radius:6px; background:var(--vscode-editor-background);">
                <div style="display:flex; justify-content:space-between; font-size:11px; font-weight:700; color:${color};">
                    <span>${escapeHtml(a.title)}</span>
                    <span style="opacity:0.6; font-weight:normal;">${time}</span>
                </div>
                <div style="font-size:11px; opacity:0.85;">${escapeHtml(a.detail)}</div>
            </div>`;
        }).join('') || '<div style="opacity:0.6; text-align:center; padding:20px;">No alerts recorded for this round.</div>';
        footerEl.innerHTML = `<span style="font-size:11px; opacity:0.75;">${alerts.length} event(s)</span><button type="button" class="code-action-btn secondary-btn" id="panel-alerts-close-btn" style="height:28px; padding:0 14px;">Close</button>`;
        const cBtn = footerEl.querySelector('#panel-alerts-close-btn') as HTMLButtonElement | null;
        if (cBtn) cBtn.onclick = close;
    }

    modal.style.display = 'flex';
    modal.classList.add('visible');
}

export interface DetectedStep {
    number: number;
    title: string;
    files: string[];
}

export interface MultiStepsDetectionResult {
    isMultiSteps: boolean;
    steps: DetectedStep[];
}

/**
 * Robustly detects multi-step updates across an assistant response.
 * Identifies XML tags (<step>, <MultiSteps_TASK>) and Markdown step headers (### Step 1, Step 2, Phase 1, Part 1, etc.).
 */
export function detectMultiStepsInContent(content: string): MultiStepsDetectionResult {
    if (!content || typeof content !== 'string') {
        return { isMultiSteps: false, steps: [] };
    }

    const stepsMap = new Map<number, { number: number; title: string; files: string[] }>();

    // 1. Detect XML <step number="N"> or <step> blocks
    const xmlStepRegex = /<step\b([^>]*)>([\s\S]*?)<\/step>/gi;
    let sMatch: RegExpExecArray | null;
    let stepCounter = 1;

    while ((sMatch = xmlStepRegex.exec(content)) !== null) {
        const attrStr = sMatch[1] || "";
        const body = sMatch[2] || "";

        const numMatch = attrStr.match(/number=["']?(\d+)["']?/i) || body.match(/<number>(\d+)<\/number>/i);
        const stepNum = numMatch ? parseInt(numMatch[1], 10) : stepCounter++;

        const titleMatch = attrStr.match(/(?:title|name)=["']([^"']+)["']/i) || body.match(/<(?:title|name|summary)>([^<]+)<\//i);
        let title = titleMatch ? titleMatch[1].trim() : "";
        if (!title) {
            const instMatch = body.match(/<instructions>([\s\S]*?)<\/instructions>/i);
            if (instMatch) {
                title = instMatch[1].trim().split('\n')[0].replace(/<[^>]+>/g, '').trim().slice(0, 60);
            }
        }
        if (!title) {
            const firstLine = body.split('\n').map(l => l.replace(/<[^>]+>/g, '').trim()).find(l => l.length > 2);
            title = firstLine ? firstLine.slice(0, 60) : `Step ${stepNum}`;
        }

        // Collect files inside this step
        const files: string[] = [];
        const filesMatch = body.match(/<(?:target_files|edit_files|files)>([\s\S]*?)<\/(?:target_files|edit_files|files)>/i);
        if (filesMatch) {
            filesMatch[1].split(/[\r\n,]+/).map(f => f.trim().replace(/^['"`]|['"`]$/g, '')).filter(Boolean).forEach(f => {
                if (!files.includes(f) && isValidFilePath(f)) files.push(f);
            });
        }
        const fileTags = body.match(/<file\s+([^>]*?)>/gi) || [];
        fileTags.forEach(ft => {
            const attrs = parseFileTagAttributes(ft);
            if (attrs?.path && !files.includes(attrs.path)) files.push(attrs.path);
        });

        stepsMap.set(stepNum, { number: stepNum, title, files });
    }

    // 2. Detect Markdown Step / Phase / Task / Stage / Part headers or numbered sections
    if (stepsMap.size < 2) {
        const headerRegex = /(?:^|\n)[ \t]*(?:(?:#{1,4}\s+|\*{2}|\b)(?:(?:\d+[\.\)]\s+)?(?:Step|Phase|Part|Subtask|Task|Stage|Étape|Etape|Paso|Schritt|Fase|Tâche|Tache|Tarea|Aufgabe)\s*(\d+)(?:\/\d+)?[:\.\s\-–—*]*([^\n\r]*)|(?:#{1,4}\s+)(\d+)[\.\)]\s+([^\n\r]+)))/gi;
        let hMatch: RegExpExecArray | null;
        const matches: { number: number; title: string; index: number }[] = [];

        while ((hMatch = headerRegex.exec(content)) !== null) {
            const num = parseInt(hMatch[1] || hMatch[3], 10);
            let rawTitle = (hMatch[2] || hMatch[4] || '').trim();
            let title = rawTitle.replace(/^[*_`:\s\-–—]+|[*_`:\s\-–—]+$/g, '').trim();
            if (!title) title = `Step ${num}`;
            matches.push({ number: num, title, index: hMatch.index });
        }

        if (matches.length >= 2) {
            stepsMap.clear();
            for (let i = 0; i < matches.length; i++) {
                const cur = matches[i];
                const next = matches[i + 1];
                const sectionText = content.substring(cur.index, next ? next.index : content.length);

                const files: string[] = [];
                const fileBlocks = extractFileBlocks(normalizePseudoFileBlocks(sectionText));
                fileBlocks.forEach(fb => {
                    const attrs = parseFileTagAttributes(fb.attrStr, fb.rawContent);
                    if (attrs?.path && !files.includes(attrs.path)) {
                        files.push(attrs.path);
                    }
                });

                const fenceMatches = sectionText.match(/```(?:language:|lang:)?(?:\w+)?:([^\n\r\s]+)/g) || [];
                fenceMatches.forEach(fm => {
                    const p = fm.split(':').pop()?.trim();
                    if (p && isValidFilePath(p) && !files.includes(p)) files.push(p);
                });

                const backticked = [...sectionText.matchAll(/`([a-zA-Z0-9_\-\.\/]+\.[a-zA-Z0-9_\-]+)`/g)].map(m => m[1].trim());
                backticked.forEach(bp => {
                    if (isValidFilePath(bp) && !files.includes(bp) && (sectionText.includes('<<<<<<<') || sectionText.includes('```') || sectionText.includes('<file'))) {
                        files.push(bp);
                    }
                });

                stepsMap.set(cur.number, { number: cur.number, title: cur.title, files });
            }
        }
    }

    // 3. Fallback: Check for <MultiSteps_TASK nb_steps="N"> containing step blocks
    if (stepsMap.size < 2) {
        const multiTaskMatch = content.match(/<MultiSteps_TASK\b[^>]*nb_steps=["']?(\d+)["']?[^>]*>([\s\S]*?)<\/MultiSteps_TASK>/i);
        if (multiTaskMatch) {
            const inner = multiTaskMatch[2];
            const subRegex = /<step\b[^>]*number=["']?(\d+)["']?[^>]*>([\s\S]*?)<\/step>/gi;
            let sm;
            while ((sm = subRegex.exec(inner)) !== null) {
                const num = parseInt(sm[1], 10);
                const body = sm[2];
                const filesMatch = body.match(/<(?:target_files|edit_files)>([\s\S]*?)<\/(?:target_files|edit_files)>/i);
                const files = filesMatch ? filesMatch[1].split(/[\r\n,]+/).map(f => f.trim().replace(/^['"`]|['"`]$/g, '')).filter(Boolean) : [];
                const instMatch = body.match(/<instructions>([\s\S]*?)<\/instructions>/i);
                const title = instMatch ? instMatch[1].trim().split('\n')[0].slice(0, 60) : `Step ${num}`;
                stepsMap.set(num, { number: num, title, files });
            }
        }
    }

    if (stepsMap.size < 2) {
        return { isMultiSteps: false, steps: [] };
    }

    const sortedSteps = Array.from(stepsMap.values()).sort((a, b) => a.number - b.number);

    // If step files were missing, populate from all file mutation tags in the document distributed across steps
    const allDiscoveredFiles: string[] = [];
    const allBlocks = extractFileBlocks(normalizePseudoFileBlocks(content));
    allBlocks.forEach(b => {
        const attrs = parseFileTagAttributes(b.attrStr, b.rawContent);
        if (attrs?.path && !allDiscoveredFiles.includes(attrs.path)) {
            allDiscoveredFiles.push(attrs.path);
        }
    });

    const anyStepHasFiles = sortedSteps.some(s => s.files.length > 0);
    if (!anyStepHasFiles && allDiscoveredFiles.length > 0) {
        // Distribute files across steps or associate with matching step names
        allDiscoveredFiles.forEach((f, idx) => {
            const targetStep = sortedSteps[idx % sortedSteps.length];
            targetStep.files.push(f);
        });
    }

    return {
        isMultiSteps: true,
        steps: sortedSteps
    };
}

export function collapseAllLibrarianMessages() {
    const wrappers = Array.from(document.querySelectorAll('.message-wrapper')) as HTMLElement[];
    wrappers.forEach((wrapper: any) => {
        // Find all internal librarian zones inside the message
        const librarianZones = wrapper.querySelectorAll(
            'details.librarian-plan-card, details.librarian-compressed-directive, details.plan-findings-block, details.plan-phase-block'
        );

        if (librarianZones.length > 0) {
            // Only collapse the librarian zone(s) themselves
            librarianZones.forEach((zone: any) => {
                zone.open = false;
            });

            // Keep the full message wrapper completely uncollapsed so all code, text, and tools remain visible
            wrapper.classList.remove('collapsed-message');
            const collapseBtn = wrapper.querySelector('.msg-collapse-btn') as HTMLElement;
            if (collapseBtn) {
                collapseBtn.innerHTML = '<i class="codicon codicon-chevron-down"></i>';
            }
            const previewPill = wrapper.querySelector('.collapsed-msg-preview') as HTMLElement;
            if (previewPill) {
                previewPill.style.display = 'none';
            }
        }
    });
}
(window as any).collapseAllLibrarianMessages = collapseAllLibrarianMessages;

function formatPlanForCopy(plan: any): string {
    let log = `# AGENT EXPERIENCE LOG\n\n`;
    log += `**OBJECTIVE:** ${plan.objective}\n\n`;

    const allAttempts = [...(plan.attempts || []), plan];

    allAttempts.forEach((attempt: any, index: number) => {
        const isCurrent = index === allAttempts.length - 1;
        log += `## ATTEMPT ${index + 1} ${isCurrent ? '(CURRENT)' : '(ARCHIVED)'}\n`;
        log += `> ${attempt.scratchpad}\n\n`;

        if (attempt.investigation && attempt.investigation.length > 0) {
            log += `### Investigation Steps\n`;
            attempt.investigation.forEach((inv: any) => {
                log += `- **${inv.action}** [${inv.status}]\n`;
                log += `  - Params: ${JSON.stringify(inv.parameters)}\n`;
                if (inv.result) log += `  - Result: ${inv.result}\n`;
            });
            log += `\n`;
        }

        if (attempt.tasks && attempt.tasks.length > 0) {
            log += `### Task Execution\n`;
            attempt.tasks.forEach((task: any) => {
                log += `#### Task ${task.id}: ${task.description}\n`;
                log += `- Action: \`${task.action}\` | Status: **${task.status}**\n`;
                if (task.parameters) log += `- Parameters: \`${JSON.stringify(task.parameters)}\` \n`;
                if (task.result) {
                    log += `\`\`\`\n${task.result}\n\`\`\`\n`;
                }
                log += `\n`;
            });
        }
        log += `--- \n\n`;
    });

    return log;
}

// ─── EMBEDDED AGENT MODE: inline question card + state chip + inbound mini-listener ───

/** CSS-attribute-safe escape for selector values (CSS.escape fallback). */
function agentSafeAttrValue(v: string): string {
    return String(v ?? '').replace(/["\\\[\](){}:>#~,.\s]/g, c => '\\' + c);
}

/**
 * Renders the agent question card INLINE inside the same answer bubble (composer stays in HUD).
 * Idempotent: skipped if a card for this messageId already exists (Phase-4 double-wire safe).
 */
export function renderAgentQuestionCard(messageId: string, question: string, options: string[], isAgentZone: boolean): void {
    try {
        if (!messageId) return;
        const wrapper = document.querySelector(`.message-wrapper[data-message-id='${agentSafeAttrValue(messageId)}']`) as HTMLElement;
        if (!wrapper) return;
        const contentDiv = wrapper.querySelector('.message-content') as HTMLElement;
        if (!contentDiv) return;
        if (contentDiv.querySelector(`[data-agent-question-for='${agentSafeAttrValue(messageId)}']`)) return; // idempotency guard

        const card = document.createElement('div');
        card.className = 'agent-question-card';
        card.setAttribute('data-agent-question-for', messageId);
        card.style.cssText = 'margin: 10px 0; padding: 10px 14px; border: 1.5px solid var(--vscode-charts-blue); border-radius: 8px; background: rgba(0,122,204,0.08);';

        const header = document.createElement('div');
        header.style.cssText = 'font-weight:700; font-size:12px; margin-bottom:8px; display:flex; align-items:center; gap:6px; color:var(--vscode-charts-blue);';
        header.innerHTML = `<span class="codicon codicon-lightbulb"></span> <span>Agent Question${isAgentZone ? '' : ''}</span>`;
        card.appendChild(header);

        const questionEl = document.createElement('div');
        questionEl.style.cssText = 'font-size:12px; margin-bottom:10px;';
        questionEl.textContent = question || '';
        card.appendChild(questionEl);

        const controls = document.createElement('div');
        controls.style.cssText = 'display:flex; flex-direction:column; gap:6px;';
        card.appendChild(controls);

        const lockCard = (answer: string) => {
            card.setAttribute('data-agent-answered', 'true');
            controls.innerHTML = '';
            const answeredEl = document.createElement('div');
            answeredEl.style.cssText = 'font-size:11.5px; color:var(--vscode-charts-green); display:flex; align-items:center; gap:6px;';
            answeredEl.innerHTML = `<span class="codicon codicon-check"></span> <span></span>`;
            (answeredEl.querySelector('span:last-child') as HTMLElement).textContent = answer;
            controls.appendChild(answeredEl);
        };

        const submitAnswer = (answer: string) => {
            const trimmed = (answer || '').trim();
            if (!trimmed) return;
            vscode.postMessage({ command: 'answerAgentQuestion', messageId, answer: trimmed });
            lockCard(trimmed);
        };

        (options || []).forEach(opt => {
            const btn = document.createElement('button');
            btn.className = 'code-action-btn apply-btn agent-question-option-btn';
            btn.style.cssText = 'justify-content:flex-start; height:28px; font-size:11.5px;';
            btn.textContent = opt;
            btn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                submitAnswer(opt);
            };
            controls.appendChild(btn);
        });

        const inputRow = document.createElement('div');
        inputRow.style.cssText = 'display:flex; gap:8px;';
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'agent-question-input';
        input.placeholder = 'Type your answer...';
        input.style.cssText = 'flex:1; background:var(--vscode-input-background); color:var(--vscode-input-foreground); border:1px solid var(--vscode-input-border); border-radius:4px; padding:6px 10px; font-size:11.5px; outline:none;';
        const sendBtn = document.createElement('button');
        sendBtn.className = 'code-action-btn apply-btn agent-question-send-btn';
        sendBtn.innerHTML = '<span class="codicon codicon-send"></span> Send';
        sendBtn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            submitAnswer(input.value);
        };
        input.onkeydown = (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                submitAnswer(input.value);
            }
        };
        inputRow.appendChild(input);
        inputRow.appendChild(sendBtn);
        controls.appendChild(inputRow);

        contentDiv.appendChild(card);
        setTimeout(() => input.focus(), 50);
        card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch (e) {
        console.warn('[agentQuestion] failed to render inline card:', e);
    }
}
(window as any).renderAgentQuestionCard = renderAgentQuestionCard;

/** Non-fatal agent-mode chip sync: flags containers so Phase-4 chip/CSS can react. */
export function syncAgentModeChip(isActive: boolean): void {
    try {
        if (document.body) {
            document.body.classList.toggle('agent-mode-active', isActive === true);
            document.body.setAttribute('data-agent-active', isActive ? 'true' : 'false');
        }
        const container = document.getElementById('chat-messages-container');
        if (container) {
            container.setAttribute('data-agent-active', isActive ? 'true' : 'false');
        }
        const chip = document.getElementById('agent-mode-chip');
        if (chip) {
            chip.setAttribute('data-agent-active', isActive ? 'true' : 'false');
        }
    } catch {
        // Chip sync must never break rendering.
    }
}
(window as any).syncAgentModeChip = syncAgentModeChip;

/** Once-guarded inbound mini-listener (Phase-4 double-wire safe) + round toggle overrides. */
let __agentUiListenerInstalled = false;
function installAgentUiListener(): void {
    if (__agentUiListenerInstalled) return;
    __agentUiListenerInstalled = true;

    window.addEventListener('message', (event) => {
        const msg = (event as any)?.data;
        if (!msg || typeof msg !== 'object') return;
        if (msg.command === 'agentQuestion') {
            renderAgentQuestionCard(msg.messageId, msg.question, msg.options || [], !!msg.isAgentZone);
        } else if (msg.command === 'setAgentMode') {
            if (state?.capabilities) state.capabilities.agentMode = !!msg.isActive;
            syncAgentModeChip(!!msg.isActive);
        } else if (msg.command === 'agentQuestionCanceled') {
            // Host aborted the question: lock any rendered card as canceled.
            try {
                const card = document.querySelector(`[data-agent-question-for='${agentSafeAttrValue(String(msg.messageId || ''))}']`) as HTMLElement;
                if (card && !card.hasAttribute('data-agent-answered')) {
                    card.setAttribute('data-agent-answered', 'true');
                    const controls = card.querySelector('.agent-question-card > div:last-child') as HTMLElement;
                    if (controls) {
                        controls.innerHTML = '<div style="font-size:11px; opacity:0.7; font-style:italic;">Question canceled.</div>';
                    }
                }
            } catch {}
        }
    });

    // Record explicit user toggles of agent-round collapsibles so re-renders honor them
    document.addEventListener('toggle', (event) => {
        const target = event.target as HTMLElement;
        if (!target || !target.classList || !target.classList.contains('agent-round')) return;
        const key = target.getAttribute('data-agent-round-key');
        if (!key) return;
        agentRoundUserToggles.set(key, target.hasAttribute('open'));
    }, true);

    // Tab switching for the multi-agent tabs-style collapsible (delegated; survives re-renders).
    document.addEventListener('click', (event) => {
        const target = event.target as HTMLElement;
        const btn = target && target.closest ? target.closest('.agent-tab') as HTMLElement | null : null;
        if (!btn) return;
        const group = btn.closest('.agent-tabs-group');
        if (!group) return;
        const idx = btn.getAttribute('data-agent-tab');
        group.querySelectorAll('.agent-tab').forEach((b, i) => {
            const active = String(i) === idx;
            (b as HTMLElement).style.borderBottomColor = active ? 'var(--vscode-charts-blue)' : 'transparent';
            (b as HTMLElement).style.background = active ? 'var(--vscode-editor-background)' : 'transparent';
            (b as HTMLElement).style.opacity = active ? '1' : '0.7';
        });
        group.querySelectorAll('.agent-tab-panel').forEach((p, i) => {
            (p as HTMLElement).style.display = String(i) === idx ? 'block' : 'none';
        });
    }, true);
}
