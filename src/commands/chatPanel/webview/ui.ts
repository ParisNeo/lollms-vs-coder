import { dom, state, vscode } from "./dom.js";
import { isScrolledToBottom, applySearchReplace, normalizeAiderContent, parseAiderHunks, createFilePatternMatcher } from "./utils.js";
import { processThinkTags } from "./messageRenderer.js";
import DOMPurify from 'dompurify';
import { resolveStatusPhase } from './statusPhase.js';

const sanitizer = typeof DOMPurify === 'function' ? (DOMPurify as any)(window) : DOMPurify;

function getStatusEmoji(text: string): string {
    const lower = text.toLowerCase();
    if (lower.includes('search') || lower.includes('research')) return '🌍';
    if (lower.includes('title')) return '🏷️';
    if (lower.includes('skill')) return '💡';
    if (lower.includes('context') || lower.includes('file')) return '🧠';
    if (lower.includes('agent')) return '🤖';
    if (lower.includes('analyz')) return '🔬';
    return '✍️';
}

// ─── HUD ACTIVITY PULSE (generating=red, internal=green) ───
let hudPulseStylesInjected = false;
function ensureHudPulseStyles(): void {
    if (hudPulseStylesInjected) return;
    if (document.getElementById('hud-pulse-styles')) { hudPulseStylesInjected = true; return; }
    hudPulseStylesInjected = true;
    const style = document.createElement('style');
    style.id = 'hud-pulse-styles';
    style.textContent = `
        @keyframes hudPulseRed {
            0%, 100% { box-shadow: 0 0 0 1px rgba(229,20,0,0.28); border-color: rgba(229,20,0,0.38); }
            50% { box-shadow: 0 0 4px 0 rgba(229,20,0,0.55); border-color: rgba(229,20,0,0.72); }
        }
        @keyframes hudPulseGreen {
            0%, 100% { box-shadow: 0 0 0 1px rgba(46,204,113,0.28); border-color: rgba(46,204,113,0.38); }
            50% { box-shadow: 0 0 4px 0 rgba(46,204,113,0.55); border-color: rgba(46,204,113,0.72); }
        }
        #context-container.hud-activity-generating { animation: hudPulseRed 1.6s ease-in-out infinite !important; }
        #context-container.hud-activity-internal { animation: hudPulseGreen 1.6s ease-in-out infinite !important; }
        @media (prefers-reduced-motion: reduce) {
            #context-container.hud-activity-generating,
            #context-container.hud-activity-internal { animation: none !important; }
        }
    `;
    document.head.appendChild(style);
}

export type HudActivityMode = 'idle' | 'generating' | 'internal';

function classifyHudActivity(statusText?: string): HudActivityMode {
    if (!statusText) return 'generating';
    const lower = statusText.toLowerCase();
    const internalKeywords = [
        'execut', 'run ', 'running', 'grep', 'search', 'scout', 'tool',
        'command', 'script', 'index', 'read', 'applying', 'apply ', 'scan',
        'analy', 'extract', 'research', 'fetch', 'sparql',
        'structure', 'symbol', 'context', 'skill', 'batch', 'repair', 'test',
        'debug', 'verif', 'building', 'graph'
    ];
    return internalKeywords.some(k => lower.includes(k)) ? 'internal' : 'generating';
}

let hudStatusObserverInstalled = false;
let hudStatusObserver: MutationObserver | null = null;
let hudStatusObserverTarget: HTMLElement | null = null;

function installHudStatusObserver(): void {
    const el = document.getElementById('generating-status-text');
    if (!el) return;

    // If the status text element was replaced by a re-render, drop the stale
    // observer and re-attach to the new node.
    if (hudStatusObserverInstalled && hudStatusObserverTarget === el) return;
    if (hudStatusObserver) {
        try { hudStatusObserver.disconnect(); } catch {}
        hudStatusObserver = null;
    }

    hudStatusObserverInstalled = true;
    hudStatusObserverTarget = el;

    const observer = new MutationObserver(() => {
        if (!state.isGenerating) {
            if (hudActivityMode !== 'idle') setHudActivityState('idle');
            return;
        }
        // Bidirectional: any status change re-classifies. Text that no longer
        // looks like internal work (streaming tokens, "thinking", etc.) flips
        // the pulse back to red, so it always tracks the *live* activity.
        const statusText = el.textContent || '';
        const nextMode = classifyHudActivity(statusText);
        if (hudActivityMode !== nextMode) {
            setHudActivityState(nextMode);
        }
    });
    hudStatusObserver = observer;
    observer.observe(el, { childList: true, characterData: true, subtree: true });
}

let hudActivityMode: HudActivityMode = 'idle';
let generationStartedAt: number = 0;

function playCompletionChime(): void {
    try {
        const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = new AudioCtx();
        const now = ctx.currentTime;

        const playTone = (freq: number, startTime: number, duration: number, gainVal: number) => {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(freq, startTime);
            gain.gain.setValueAtTime(0.001, startTime);
            gain.gain.exponentialRampToValueAtTime(gainVal, startTime + 0.02);
            gain.gain.exponentialRampToValueAtTime(0.001, startTime + duration);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start(startTime);
            osc.stop(startTime + duration);
        };

        playTone(587.33, now, 0.18, 0.12);       // D5
        playTone(880.00, now + 0.12, 0.28, 0.12); // A5
        setTimeout(() => {
            try { ctx.close(); } catch {}
        }, 600);
    } catch {
        // Ignore audio errors if blocked by browser policy
    }
}

export function setHudActivityState(mode: HudActivityMode): void {
    ensureHudPulseStyles();
    hudActivityMode = mode;
    const hud = document.getElementById('context-container');
    if (hud) {
        hud.classList.remove('hud-activity-generating', 'hud-activity-internal');
        if (mode === 'generating') hud.classList.add('hud-activity-generating');
        else if (mode === 'internal') hud.classList.add('hud-activity-internal');
        hud.dataset.activityMode = mode;
    }
    const statusEl = document.getElementById('generating-status-text');
    if (statusEl) {
        statusEl.style.transition = 'color 0.25s ease';
        statusEl.style.color =
            mode === 'generating' ? 'var(--vscode-charts-red, #e51400)' :
            mode === 'internal' ? 'var(--vscode-charts-green, #2ecc71)' : '';
    }
    installHudStatusObserver();
}

/**
 * Explicit event hook for the streaming pipeline. Call this whenever a
 * new token/chunk is received so the pulse turns red the instant the model
 * actually starts emitting content (not just when generation was requested).
 */
export function notifyStreamActivity(): void {
    if (!state.isGenerating) return;
    if (hudActivityMode !== 'generating') {
        setHudActivityState('generating');
    }
}

/**
 * Explicit event hook for tool/command/scout/analysis work. Call this when a
 * tool call starts executing so the pulse turns green while the extension host
 * is doing local work (shell, grep, file reads, SPARQL, web fetch, ...).
 */
export function notifyToolActivity(): void {
    if (!state.isGenerating) return;
    if (hudActivityMode !== 'internal') {
        setHudActivityState('internal');
    }
}
(window as any).setHudActivityState = setHudActivityState;
(window as any).notifyStreamActivity = notifyStreamActivity;
(window as any).notifyToolActivity = notifyToolActivity;

let imageZoomEscHandler: ((e: KeyboardEvent) => void) | null = null;

/**
 * Opens a full-screen high-fidelity zoom of the clicked image.
 */
export function openImageZoom(src: string) {
    const overlay = document.getElementById('image-zoom-overlay');
    const displayImg = document.getElementById('zoomed-image-display') as HTMLImageElement;
    
    if (overlay && displayImg) {
        displayImg.src = src;
        overlay.classList.add('active');
        
        // Add ESC listener (idempotent: drop any prior handler to avoid accumulation across opens)
        if (imageZoomEscHandler) {
            document.removeEventListener('keydown', imageZoomEscHandler);
        }
        const escListener = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                closeImageZoom();
                if (imageZoomEscHandler) {
                    document.removeEventListener('keydown', imageZoomEscHandler);
                    imageZoomEscHandler = null;
                }
            }
        };
        imageZoomEscHandler = escListener;
        document.addEventListener('keydown', escListener);
    }
}

/**
 * Closes the zoom overlay.
 */
export function closeImageZoom() {
    const overlay = document.getElementById('image-zoom-overlay');
    if (overlay) {
        overlay.classList.remove('active');
    }
}

export function renderPendingImages() {
    if (!dom.attachmentPreviewArea) return;
    dom.attachmentPreviewArea.innerHTML = '';

    if (!state.pendingImages || state.pendingImages.length === 0) {
        dom.attachmentPreviewArea.style.display = 'none';
        return;
    }

    dom.attachmentPreviewArea.style.display = 'flex';

    state.pendingImages.forEach((img: { name: string; data: string }, idx: number) => {
        if (!img.data) return; // Skip invalid entries
        const card = document.createElement('div');
        card.className = 'staged-image-card';

        const imageEl = document.createElement('img');
        imageEl.src = img.data;
        imageEl.alt = img.name || 'Attached image';
        imageEl.style.cssText = 'width: 100%; height: 100%; object-fit: cover; border-radius: 4px; display: block;';
        card.appendChild(imageEl);

        const edit = document.createElement('div');
        edit.className = 'edit-btn';
        edit.innerHTML = '<span class="codicon codicon-edit"></span>';
        edit.title = 'Edit and annotate drawing';
        edit.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            openImageEditor(idx);
        };

        const remove = document.createElement('div');
        remove.className = 'remove-btn';
        remove.innerHTML = '<span class="codicon codicon-close"></span>';
        remove.title = 'Remove attached image';
        remove.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            state.pendingImages.splice(idx, 1);
            renderPendingImages();
        };

        card.appendChild(edit);
        card.appendChild(remove);
        dom.attachmentPreviewArea.appendChild(card);
    });
}


let canvasCtx: CanvasRenderingContext2D | null = null;
let currentEditingIdx: number | null = null;
let isDrawing = false;
let isPanning = false;
let currentTool = 'select'; // Default to select mode (PPTX Style)
let textInputPos = { x: 0, y: 0, w: 0, h: 0 };
let startPos = { x: 0, y: 0 };
let currentDragPos = { x: 0, y: 0 }; // Track real-time drag coordinates
let lastPanPos = { x: 0, y: 0 };
let webcamStream: MediaStream | null = null;

// Zoom & Pan State
let viewState = {
    scale: 1,
    offsetX: 0,
    offsetY: 0
};

// Layered Vector Shapes (PPTX Style)
interface VectorShape {
    id: string;
    type: 'arrow' | 'rect' | 'oval' | 'text' | 'brush' | 'spline';
    x: number;
    y: number;
    w: number;
    h: number;
    text?: string;
    color: string;
    width: number;
    arrowType?: 'single' | 'dual';
    cx?: number; // Control point X for splines
    cy?: number; // Control point Y for splines
    points?: {x: number, y: number}[]; // For brush
}

let annotationShapes: VectorShape[] = [];
let selectedShape: VectorShape | null = null;
let isDraggingShape = false;
let isResizingShape = false;
let resizeHandle: string | null = null; // 'nw', 'ne', 'se', 'sw', 'n', 's', 'e', 'w', 'control'
let dragOffset = { x: 0, y: 0 };
let baseImage: HTMLImageElement | null = null;

const HANDLE_SIZE = 8;
const SNAP_THRESHOLD = 15; // Snapping threshold in pixels

// Helper to convert screen mouse coords to internal canvas coords
function getTransformedPoint(x: number, y: number) {
    return {
        x: (x - viewState.offsetX) / viewState.scale,
        y: (y - viewState.offsetY) / viewState.scale
    };
}

// Undo/Redo System for Vector Layers
let undoStack: string[] = []; // JSON strings of annotationShapes
let redoStack: string[] = [];

function saveState() {
    undoStack.push(JSON.stringify(annotationShapes));
    redoStack = []; 
    if (undoStack.length > 50) undoStack.shift();
}

function loadState(stateJson: string) {
    try { annotationShapes = JSON.parse(stateJson); } catch { annotationShapes = []; }
    redrawCanvas();
}

function undo() {
    if (undoStack.length < 2) return; 
    const current = undoStack.pop()!;
    redoStack.push(current);
    const prev = undoStack[undoStack.length - 1];
    annotationShapes = JSON.parse(prev);
    redrawCanvas();
}

function redo() {
    if (redoStack.length === 0) return;
    const next = redoStack.pop()!;
    undoStack.push(next);
    annotationShapes = JSON.parse(next);
    redrawCanvas();
}

function drawArrow(ctx: CanvasRenderingContext2D, fromx: number, fromy: number, tox: number, toy: number, color: string, width: number, arrowType: 'single' | 'dual' = 'single') {
    const headlen = 15; 
    const angle = Math.atan2(toy - fromy, tox - fromx);

    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';

    // Draw main line
    ctx.beginPath();
    ctx.moveTo(fromx, fromy);
    ctx.lineTo(tox, toy);
    ctx.stroke();

    // Draw target arrow head
    ctx.beginPath();
    ctx.moveTo(tox, toy);
    ctx.lineTo(tox - headlen * Math.cos(angle - Math.PI / 6), toy - headlen * Math.sin(angle - Math.PI / 6));
    ctx.lineTo(tox - headlen * Math.cos(angle + Math.PI / 6), toy - headlen * Math.sin(angle + Math.PI / 6));
    ctx.closePath();
    ctx.fill();

    // Draw source arrow head if dual
    if (arrowType === 'dual') {
        ctx.beginPath();
        ctx.moveTo(fromx, fromy);
        ctx.lineTo(fromx + headlen * Math.cos(angle - Math.PI / 6), fromy + headlen * Math.sin(angle - Math.PI / 6));
        ctx.lineTo(fromx + headlen * Math.cos(angle + Math.PI / 6), fromy + headlen * Math.sin(angle + Math.PI / 6));
        ctx.closePath();
        ctx.fill();
    }
}

function drawSplineArrow(ctx: CanvasRenderingContext2D, fromx: number, fromy: number, cx: number, cy: number, tox: number, toy: number, color: string, width: number, arrowType: 'single' | 'dual' = 'single') {
    const headlen = 15;

    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';

    // Draw quadratic Bezier curve
    ctx.beginPath();
    ctx.moveTo(fromx, fromy);
    ctx.quadraticCurveTo(cx, cy, tox, toy);
    ctx.stroke();

    // Calculate tangents for arrow heads at end-points of Bezier curve
    // Derivative of Q(t) = (1-t)^2*P0 + 2(1-t)t*P1 + t^2*P2 is:
    // Q'(t) = 2(1-t)(P1 - P0) + 2t(P2 - P1)

    // At t = 1 (target end)
    const angleEnd = Math.atan2(toy - cy, tox - cx);
    ctx.beginPath();
    ctx.moveTo(tox, toy);
    ctx.lineTo(tox - headlen * Math.cos(angleEnd - Math.PI / 6), toy - headlen * Math.sin(angleEnd - Math.PI / 6));
    ctx.lineTo(tox - headlen * Math.cos(angleEnd + Math.PI / 6), toy - headlen * Math.sin(angleEnd + Math.PI / 6));
    ctx.closePath();
    ctx.fill();

    // At t = 0 (source end) if dual
    if (arrowType === 'dual') {
        const angleStart = Math.atan2(cy - fromy, cx - fromx);
        ctx.beginPath();
        ctx.moveTo(fromx, fromy);
        ctx.lineTo(fromx + headlen * Math.cos(angleStart - Math.PI / 6), fromy + headlen * Math.sin(angleStart - Math.PI / 6));
        ctx.lineTo(fromx + headlen * Math.cos(angleStart + Math.PI / 6), fromy + headlen * Math.sin(angleStart + Math.PI / 6));
        ctx.closePath();
        ctx.fill();
    }
}

function getSelectionHandles(shape: VectorShape) {
    const x = shape.x;
    const y = shape.y;
    const w = shape.w;
    const h = shape.h;

    // Normalize bounding box dimensions to support negative widths/heights
    const x1 = w < 0 ? x + w : x;
    const x2 = w < 0 ? x : x + w;
    const y1 = h < 0 ? y + h : y;
    const y2 = h < 0 ? y : y + h;
    const midX = x1 + (x2 - x1) / 2;
    const midY = y1 + (y2 - y1) / 2;

    const baseHandles: any = {
        nw: { x: x1, y: y1 },
        n:  { x: midX, y: y1 },
        ne: { x: x2, y: y1 },
        e:  { x: x2, y: midY },
        se: { x: x2, y: y2 },
        s:  { x: midX, y: y2 },
        sw: { x: x1, y: y2 },
        w:  { x: x1, y: midY }
    };

    // If it's a spline, we also expose its control point handle
    if (shape.type === 'spline' && shape.cx !== undefined && shape.cy !== undefined) {
        baseHandles.control = { x: shape.cx, y: shape.cy };
    }

    return baseHandles;
}

/**
 * Iterates through all other shapes to find if the active coordinate is close to any of their selection handles.
 * If a match is found within SNAP_THRESHOLD, returns the snapped coordinates; otherwise returns original.
 */
function getSnappedPoint(pt: { x: number, y: number }, excludeId?: string): { x: number, y: number, snapped: boolean } {
    for (const shape of annotationShapes) {
        if (excludeId && shape.id === excludeId) continue;

        // Grab all handles of the candidate shape
        const handles = getSelectionHandles(shape);
        for (const key in handles) {
            const h = handles[key];
            const dist = Math.sqrt((pt.x - h.x) ** 2 + (pt.y - h.y) ** 2);
            if (dist <= SNAP_THRESHOLD) {
                return { x: h.x, y: h.y, snapped: true };
            }
        }
    }
    return { x: pt.x, y: pt.y, snapped: false };
}

function redrawCanvas() {
    if (!canvasCtx || !dom.editorCanvas) return;

    // 1. Reset transform and clear
    canvasCtx.setTransform(1, 0, 0, 1, 0, 0);
    canvasCtx.fillStyle = '#1e1e1e'; // Background gap color
    canvasCtx.fillRect(0, 0, dom.editorCanvas.width, dom.editorCanvas.height);

    // 2. Set current zoom/pan transform
    canvasCtx.setTransform(viewState.scale, 0, 0, viewState.scale, viewState.offsetX, viewState.offsetY);

    // 3. Draw Base Image
    if (baseImage && baseImage.complete) {
        canvasCtx.drawImage(baseImage, 0, 0);
    }

    // 4. Draw Vector Layers (Shapes)
    annotationShapes.forEach(shape => {
        canvasCtx!.save();

        const x1 = shape.w < 0 ? shape.x + shape.w : shape.x;
        const y1 = shape.h < 0 ? shape.y + shape.h : shape.y;
        const absW = Math.abs(shape.w);
        const absH = Math.abs(shape.h);

        if (shape === selectedShape) {
            // Highlight selected shape (PPTX Style)
            canvasCtx!.strokeStyle = 'var(--vscode-charts-orange)';
            canvasCtx!.lineWidth = 1.5 / viewState.scale;
            canvasCtx!.setLineDash([4 / viewState.scale, 4 / viewState.scale]);
            canvasCtx!.strokeRect(x1 - 4, y1 - 4, absW + 8, absH + 8);
            canvasCtx!.setLineDash([]);

            // Draw bounding handles for resizing
            const handles = getSelectionHandles(shape);
            canvasCtx!.fillStyle = '#ffffff';
            canvasCtx!.strokeStyle = 'var(--vscode-charts-orange)';
            canvasCtx!.lineWidth = 1 / viewState.scale;

            const halfHandle = (HANDLE_SIZE / 2) / viewState.scale;
            const sideHandle = HANDLE_SIZE / viewState.scale;

            for (const key in handles) {
                const h = (handles as any)[key];
                canvasCtx!.fillRect(h.x - halfHandle, h.y - halfHandle, sideHandle, sideHandle);
                canvasCtx!.strokeRect(h.x - halfHandle, h.y - halfHandle, sideHandle, sideHandle);
            }
        }

        canvasCtx!.strokeStyle = shape.color;
        canvasCtx!.fillStyle = shape.color;
        canvasCtx!.lineWidth = shape.width;

        if (shape.type === 'rect') {
            canvasCtx!.strokeRect(shape.x, shape.y, shape.w, shape.h);
        } else if (shape.type === 'oval') {
            canvasCtx!.beginPath();
            const cx = shape.x + shape.w / 2;
            const cy = shape.y + shape.h / 2;
            const rx = Math.abs(shape.w) / 2;
            const ry = Math.abs(shape.h) / 2;
            canvasCtx!.ellipse(cx, cy, rx, ry, 0, 0, 2 * Math.PI);
            canvasCtx!.stroke();
        } else if (shape.type === 'arrow') {
            drawArrow(canvasCtx!, shape.x, shape.y, shape.x + shape.w, shape.y + shape.h, shape.color, shape.width, shape.arrowType || 'single');
        } else if (shape.type === 'spline') {
            const ctrlX = shape.cx !== undefined ? shape.cx : (shape.x + shape.w / 2);
            const ctrlY = shape.cy !== undefined ? shape.cy : (shape.y + shape.h / 2 - 40);
            drawSplineArrow(canvasCtx!, shape.x, shape.y, ctrlX, ctrlY, shape.x + shape.w, shape.y + shape.h, shape.color, shape.width, shape.arrowType || 'single');
        } else if (shape.type === 'text' && shape.text) {
            canvasCtx!.font = `${shape.width * 5}px sans-serif`;
            canvasCtx!.textBaseline = 'top';

            // Text Wrapping within vector boundary width
            const words = shape.text.split(' ');
            let line = '';
            let lineY = shape.y;
            const lineHeight = shape.width * 5.8;
            const maxW = Math.abs(shape.w);

            for (let n = 0; n < words.length; n++) {
                const testLine = line + words[n] + ' ';
                const metrics = canvasCtx!.measureText(testLine);
                if (metrics.width > maxW && n > 0) {
                    canvasCtx!.fillText(line, shape.x, lineY);
                    line = words[n] + ' ';
                    lineY += lineHeight;
                } else {
                    line = testLine;
                }
            }
            canvasCtx!.fillText(line, shape.x, lineY);
        } else if (shape.type === 'brush' && shape.points) {
            canvasCtx!.beginPath();
            canvasCtx!.lineCap = 'round';
            canvasCtx!.lineJoin = 'round';
            shape.points.forEach((p, idx) => {
                if (idx === 0) canvasCtx!.moveTo(p.x, p.y);
                else canvasCtx!.lineTo(p.x, p.y);
            });
            canvasCtx!.stroke();
        }

        canvasCtx!.restore();
    });

    // 5. Draw Real-time Dashed Preview of the active shape being dragged
    if (isDrawing && ['rect', 'oval', 'arrow', 'dual_arrow', 'spline_arrow', 'spline_dual_arrow', 'text'].includes(currentTool)) {
        canvasCtx!.save();
        const activeColor = (document.getElementById('editor-color') as HTMLInputElement).value;
        const activeWidth = parseInt((document.getElementById('editor-width') as HTMLInputElement).value) / viewState.scale;

        canvasCtx!.strokeStyle = activeColor;
        canvasCtx!.lineWidth = activeWidth;
        canvasCtx!.setLineDash([6 / viewState.scale, 4 / viewState.scale]); // Dashed line styling

        const w = currentDragPos.x - startPos.x;
        const h = currentDragPos.y - startPos.y;

        if (currentTool === 'rect' || currentTool === 'text') {
            canvasCtx!.strokeRect(startPos.x, startPos.y, w, h);
        } else if (currentTool === 'oval') {
            canvasCtx!.beginPath();
            const cx = startPos.x + w / 2;
            const cy = startPos.y + h / 2;
            const rx = Math.abs(w) / 2;
            const ry = Math.abs(h) / 2;
            canvasCtx!.ellipse(cx, cy, rx, ry, 0, 0, 2 * Math.PI);
            canvasCtx!.stroke();
        } else if (['arrow', 'dual_arrow'].includes(currentTool)) {
            // Apply real-time snapping to other handles while drawing
            const snapRes = getSnappedPoint(currentDragPos, undefined);
            const finalW = snapRes.x - startPos.x;
            const finalH = snapRes.y - startPos.y;

            drawArrow(canvasCtx!, startPos.x, startPos.y, startPos.x + finalW, startPos.y + finalH, activeColor, activeWidth, currentTool === 'dual_arrow' ? 'dual' : 'single');

            // Draw a tiny visual indicator at snap site if snapped
            if (snapRes.snapped) {
                canvasCtx!.fillStyle = 'var(--vscode-charts-green)';
                canvasCtx!.beginPath();
                canvasCtx!.arc(snapRes.x, snapRes.y, 5 / viewState.scale, 0, 2 * Math.PI);
                canvasCtx!.fill();
            }
        } else if (['spline_arrow', 'spline_dual_arrow'].includes(currentTool)) {
            const snapRes = getSnappedPoint(currentDragPos, undefined);
            const finalW = snapRes.x - startPos.x;
            const finalH = snapRes.y - startPos.y;

            // Generate an automatic arched control point
            const midX = startPos.x + finalW / 2;
            const midY = startPos.y + finalH / 2 - 40;

            drawSplineArrow(canvasCtx!, startPos.x, startPos.y, midX, midY, startPos.x + finalW, startPos.y + finalH, activeColor, activeWidth, currentTool === 'spline_dual_arrow' ? 'dual' : 'single');

            if (snapRes.snapped) {
                canvasCtx!.fillStyle = 'var(--vscode-charts-green)';
                canvasCtx!.beginPath();
                canvasCtx!.arc(snapRes.x, snapRes.y, 5 / viewState.scale, 0, 2 * Math.PI);
                canvasCtx!.fill();
            }
        }

        canvasCtx!.restore();
    }

    // Update Delete button visibility
    const delBtn = document.getElementById('editor-delete-shape');
    if (delBtn) {
        delBtn.style.display = selectedShape ? 'inline-flex' : 'none';
    }
}

let isCanvasEventsInitialized = false;

/**
 * Launches the visual editor for a specific data URI (e.g. from a generated block or zoom modal)
 */
(window as any).openImageEditorFromData = (dataUrl: string, filename: string) => {
    const modal = dom.editorModal;
    const canvas = dom.editorCanvas;
    if (!modal || !canvas) {
        console.error("Image editor modal or canvas element not found.");
        return;
    }

    modal.style.setProperty('display', 'flex', 'important');
    canvasCtx = canvas.getContext('2d');

    currentEditingIdx = null; 

    undoStack = [];
    redoStack = [];
    annotationShapes = [];
    selectedShape = null;

    const img = new Image();
    img.onload = () => {
        baseImage = img;
        canvas.width = img.width;
        canvas.height = img.height;
        viewState = { scale: 1, offsetX: 0, offsetY: 0 };
        saveState();
        fitImageToScreen();
        redrawCanvas();
    };
    img.src = dataUrl;
    initCanvasEvents();
};

export function openImageEditor(index: number | null = null): void {
    currentEditingIdx = index;
    const modal = dom.editorModal;
    const canvas = dom.editorCanvas;
    if (!modal || !canvas) {
        console.error("Image editor modal or canvas element not found.");
        return;
    }

    modal.style.setProperty('display', 'flex', 'important');
    canvasCtx = canvas.getContext('2d');

    undoStack = [];
    redoStack = [];
    annotationShapes = [];
    selectedShape = null;

    const onImageLoaded = (img: HTMLImageElement) => {
        baseImage = img;
        canvas.width = img.width;
        canvas.height = img.height;
        viewState = { scale: 1, offsetX: 0, offsetY: 0 };
        saveState(); // Initial empty state
        fitImageToScreen();
        redrawCanvas();
    };

    if (index !== null && state.pendingImages[index] && state.pendingImages[index].data) {
        const img = new Image();
        img.onload = () => onImageLoaded(img);
        img.src = state.pendingImages[index].data;
    } else {
        // Create blank white canvas
        const img = new Image();
        const tempCanvas = document.createElement('canvas');
        tempCanvas.width = 800;
        tempCanvas.height = 600;
        const tempCtx = tempCanvas.getContext('2d')!;
        tempCtx.fillStyle = 'white';
        tempCtx.fillRect(0, 0, 800, 600);

        img.onload = () => onImageLoaded(img);
        img.src = tempCanvas.toDataURL();
    }

    initCanvasEvents();
}


export function fitImageToScreen(): void {
    if (!baseImage || !dom.editorCanvas) return;
    const canvas = dom.editorCanvas;

    // Fit scale with a 5% margin
    const scaleX = canvas.width / baseImage.width;
    const scaleY = canvas.height / baseImage.height;
    const scale = Math.min(scaleX, scaleY) * 0.95;

    // Centering offsets
    const offsetX = (canvas.width - baseImage.width * scale) / 2;
    const offsetY = (canvas.height - baseImage.height * scale) / 2;

    viewState = { scale, offsetX, offsetY };
    redrawCanvas();
}

export function zoomCanvas(zoomIn: boolean): void {
    if (!dom.editorCanvas) return;
    const canvas = dom.editorCanvas;
    const factor = zoomIn ? 1.2 : 0.8;
    const newScale = Math.min(Math.max(viewState.scale * factor, 0.1), 10);

    // Zoom relative to the center of the canvas
    const centerX = canvas.width / 2;
    const centerY = canvas.height / 2;

    viewState.offsetX = centerX - (centerX - viewState.offsetX) * (newScale / viewState.scale);
    viewState.offsetY = centerY - (centerY - viewState.offsetY) * (newScale / viewState.scale);
    viewState.scale = newScale;

    redrawCanvas();
}

async function startWebcam() {
    try {
        // Standard browser prompt for camera access
        webcamStream = await navigator.mediaDevices.getUserMedia({ 
            video: { 
                width: { ideal: 1280 }, 
                height: { ideal: 720 },
                facingMode: "user" 
            }, 
            audio: false 
        });
        
        dom.webcamFeed.srcObject = webcamStream;
        dom.webcamContainer.style.display = 'flex';
        
    } catch (err: any) {
        stopWebcam();
        if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
            vscode.postMessage({ command: 'updateStatus', status: 'Webcam Blocked', type: 'error' });
            
            dom.webcamContainer.style.display = 'flex';
            dom.webcamContainer.innerHTML = ''; // Clear previous

            const wrapper = document.createElement('div');
            wrapper.style.cssText = "padding: 20px; text-align: center; color: white; display: flex; flex-direction: column; align-items: center; gap: 10px;";
            
            const icon = document.createElement('i');
            icon.className = 'codicon codicon-error';
            icon.style.cssText = "font-size: 30px; color: var(--vscode-charts-red);";
            
            const title = document.createElement('p');
            title.innerHTML = '<strong>Camera Access Blocked</strong>';
            
            const text = document.createElement('p');
            text.style.fontSize = '11px';
            text.style.opacity = '0.8';
            text.textContent = 'VS Code permission denied. You must reload the window to reset the permission prompt.';

            const reloadBtn = document.createElement('button');
            reloadBtn.className = 'code-action-btn apply-btn';
            reloadBtn.style.width = '100%';
            reloadBtn.textContent = 'Reload Window (Force Prompt)';
            reloadBtn.onclick = () => {
                vscode.postMessage({
                    command: 'executeLollmsCommand', 
                    details: { command: 'workbench.action.reloadWindow', params: {} }
                });
            };

            const cancelBtn = document.createElement('button');
            cancelBtn.className = 'code-action-btn';
            cancelBtn.style.width = '100%';
            cancelBtn.textContent = 'Cancel';
            cancelBtn.onclick = () => { dom.webcamContainer.style.display = 'none'; };

            wrapper.append(icon, title, text, reloadBtn, cancelBtn);
            dom.webcamContainer.appendChild(wrapper);
        } else {
            vscode.postMessage({ command: 'showError', message: 'Webcam Error: ' + err.message });
        }
    }
}

function stopWebcam() {
    if (webcamStream) {
        webcamStream.getTracks().forEach(track => track.stop());
        webcamStream = null;
    }
    dom.webcamFeed.srcObject = null;
    dom.webcamContainer.style.display = 'none';
}

function captureWebcam() {
    const video = dom.webcamFeed;
    const canvas = dom.editorCanvas;

    if (video.videoWidth === 0) return; // Video not ready
    
    // 1. Setup Canvas dimensions
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    
    // 2. Clear canvas first
    canvasCtx!.fillStyle = "white";
    canvasCtx!.fillRect(0, 0, canvas.width, canvas.height);

    // 3. Draw video frame (mirrored to match preview)
    canvasCtx?.save();
    canvasCtx?.translate(canvas.width, 0);
    canvasCtx?.scale(-1, 1);
    canvasCtx?.drawImage(video, 0, 0, canvas.width, canvas.height);
    canvasCtx?.restore();
    
    // 4. Close the feed
    stopWebcam();
    
    // 5. Notify the user they can now draw or save
    vscode.postMessage({ command: 'updateStatus', status: 'Photo Captured. You can now draw on it or Save.', type: 'info' });
}

function initCanvasEvents() {
    const canvas = dom.editorCanvas;
    if (!canvas || !canvasCtx) return;

    if (isCanvasEventsInitialized) {
        return;
    }
    isCanvasEventsInitialized = true;


    // --- ZOOM LOGIC ---
    canvas.addEventListener('wheel', (e: WheelEvent) => {
        if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
        }
        const delta = -e.deltaY;
        const factor = Math.pow(1.1, delta / 100);
        const newScale = Math.min(Math.max(viewState.scale * factor, 0.1), 10);

        const mouse = { x: e.offsetX, y: e.offsetY };
        viewState.offsetX = mouse.x - (mouse.x - viewState.offsetX) * (newScale / viewState.scale);
        viewState.offsetY = mouse.y - (mouse.y - viewState.offsetY) * (newScale / viewState.scale);
        viewState.scale = newScale;

        redrawCanvas();
    }, { passive: false });

    canvas.onmousedown = (e) => {
        // Space+Left click, Middle click, or Pan Tool triggers Pan
        if (e.button === 1 || (e.button === 0 && (currentTool === 'pan' || (window as any).isSpaceDown))) {
            isPanning = true;
            lastPanPos = { x: e.clientX, y: e.clientY };
            canvas.style.cursor = 'grabbing';
            return;
        }

        if (dom.editorTextInput.style.display === 'block') {
            commitTextToCanvas();
        }

        const pt = getTransformedPoint(e.offsetX, e.offsetY);

        // Apply snap-to-handle mechanics when initiating a line/arrow to wire nodes together
        let activeStartPos = pt;
        if (['arrow', 'dual_arrow', 'spline_arrow', 'spline_dual_arrow'].includes(currentTool)) {
            const snapRes = getSnappedPoint(pt, undefined);
            if (snapRes.snapped) {
                activeStartPos = { x: snapRes.x, y: snapRes.y };
            }
        }
        startPos = activeStartPos;

        // 1. SELECT/MOVE/RESIZE MODE (PowerPoint Style)
        if (currentTool === 'select') {
            if (selectedShape) {
                // Check if we clicked on any resize handles of the currently selected shape first
                const handles = getSelectionHandles(selectedShape);
                const clickRadius = (HANDLE_SIZE * 1.5) / viewState.scale;

                for (const key in handles) {
                    const h = (handles as any)[key];
                    const dist = Math.sqrt((pt.x - h.x) ** 2 + (pt.y - h.y) ** 2);
                    if (dist <= clickRadius) {
                        isResizingShape = true;
                        resizeHandle = key;
                        redrawCanvas();
                        return;
                    }
                }
            }

            // Find if clicked inside any shape bounding box (reverse order for top-most)
            const clicked = [...annotationShapes].reverse().find(shape => {
                const x1 = shape.w < 0 ? shape.x + shape.w : shape.x;
                const x2 = shape.w < 0 ? shape.x : shape.x + shape.w;
                const y1 = shape.h < 0 ? shape.y + shape.h : shape.y;
                const y2 = shape.h < 0 ? shape.y : shape.y + shape.h;

                // For splines, expand selection bounds to cover the control point
                if (shape.type === 'spline' && shape.cx !== undefined && shape.cy !== undefined) {
                    const minX = Math.min(x1, shape.cx);
                    const maxX = Math.max(x2, shape.cx);
                    const minY = Math.min(y1, shape.cy);
                    const maxY = Math.max(y2, shape.cy);
                    return pt.x >= minX && pt.x <= maxX && pt.y >= minY && pt.y <= maxY;
                }

                return pt.x >= x1 && pt.x <= x2 && pt.y >= y1 && pt.y <= y2;
            });

            if (clicked) {
                selectedShape = clicked;
                isDraggingShape = true;
                dragOffset.x = pt.x - clicked.x;
                dragOffset.y = pt.y - clicked.y;
            } else {
                selectedShape = null; // Clicked on background
            }
            redrawCanvas();
            return;
        }

        // 2. CREATION MODES
        isDrawing = true;
        if (currentTool === 'brush') {
            const brushShape: VectorShape = {
                id: `shape_${Date.now()}`,
                type: 'brush',
                x: pt.x,
                y: pt.y,
                w: 0,
                h: 0,
                color: (document.getElementById('editor-color') as HTMLInputElement).value,
                width: parseInt((document.getElementById('editor-width') as HTMLInputElement).value) / viewState.scale,
                points: [pt]
            };
            annotationShapes.push(brushShape);
            selectedShape = brushShape;
        }
    };

    canvas.onmousemove = (e) => {
        const pt = getTransformedPoint(e.offsetX, e.offsetY);
        currentDragPos = pt; // Always update real-time cursor coordinate

        if (isPanning) {
            const dx = e.clientX - lastPanPos.x;
            const dy = e.clientY - lastPanPos.y;
            viewState.offsetX += dx;
            viewState.offsetY += dy;
            lastPanPos = { x: e.clientX, y: e.clientY };
            redrawCanvas();
            return;
        }

        if (isDraggingShape && selectedShape) {
            selectedShape.x = pt.x - dragOffset.x;
            selectedShape.y = pt.y - dragOffset.y;
            redrawCanvas();
            return;
        }

        if (isResizingShape && selectedShape) {
            // Apply real-time snapping when resizing arrow or spline terminal points
            const isLineLike = ['arrow', 'spline'].includes(selectedShape.type);
            const snapRes = isLineLike ? getSnappedPoint(pt, selectedShape.id) : { x: pt.x, y: pt.y };

            const x = selectedShape.x;
            const y = selectedShape.y;
            const w = selectedShape.w;
            const h = selectedShape.h;

            if (resizeHandle === 'control' && selectedShape.type === 'spline') {
                selectedShape.cx = pt.x;
                selectedShape.cy = pt.y;
            } else if (resizeHandle === 'se') {
                selectedShape.w = snapRes.x - x;
                selectedShape.h = snapRes.y - y;
            } else if (resizeHandle === 'nw') {
                selectedShape.x = snapRes.x;
                selectedShape.y = snapRes.y;
                selectedShape.w = (x + w) - snapRes.x;
                selectedShape.h = (y + h) - snapRes.y;
            } else if (resizeHandle === 'ne') {
                selectedShape.y = snapRes.y;
                selectedShape.w = snapRes.x - x;
                selectedShape.h = (y + h) - snapRes.y;
            } else if (resizeHandle === 'sw') {
                selectedShape.x = snapRes.x;
                selectedShape.w = (x + w) - snapRes.x;
                selectedShape.h = snapRes.y - y;
            } else if (resizeHandle === 'e') {
                selectedShape.w = snapRes.x - x;
            } else if (resizeHandle === 'w') {
                selectedShape.x = snapRes.x;
                selectedShape.w = (x + w) - snapRes.x;
            } else if (resizeHandle === 's') {
                selectedShape.h = snapRes.y - y;
            } else if (resizeHandle === 'n') {
                selectedShape.y = snapRes.y;
                selectedShape.h = (y + h) - snapRes.y;
            }
            redrawCanvas();
            return;
        }

        if (!isDrawing) return;

        if (currentTool === 'brush' && selectedShape && selectedShape.points) {
            selectedShape.points.push(pt);
            redrawCanvas();
        } else if (['rect', 'oval', 'arrow'].includes(currentTool)) {
            // Re-render canvas to draw the real-time dashed preview
            redrawCanvas();
        }
    };

    canvas.onmouseup = (e) => {
        if (isPanning) {
            isPanning = false;
            canvas.style.cursor = currentTool === 'pan' ? 'grab' : 'crosshair';
            return;
        }

        if (isDraggingShape) {
            isDraggingShape = false;
            saveState();
            return;
        }

        if (isResizingShape) {
            isResizingShape = false;
            resizeHandle = null;
            saveState();
            return;
        }

        if (!isDrawing) return;
        isDrawing = false;

        const pt = getTransformedPoint(e.offsetX, e.offsetY);

        if (currentTool === 'brush') {
            saveState();
        } else if (['rect', 'oval', 'arrow', 'dual_arrow', 'spline_arrow', 'spline_dual_arrow'].includes(currentTool)) {
            // Apply final snap logic to terminal point
            const isLineLike = ['arrow', 'dual_arrow', 'spline_arrow', 'spline_dual_arrow'].includes(currentTool);
            const snapRes = isLineLike ? getSnappedPoint(pt, undefined) : { x: pt.x, y: pt.y };

            const w = snapRes.x - startPos.x;
            const h = snapRes.y - startPos.y;

            if (Math.abs(w) > 4 || Math.abs(h) > 4) {
                const isSpline = currentTool.startsWith('spline');
                const isDual = currentTool.includes('dual');
                const shapeType = isSpline ? 'spline' : (currentTool.includes('arrow') ? 'arrow' : currentTool);

                const shape: VectorShape = {
                    id: `shape_${Date.now()}`,
                    // @ts-ignore
                    type: shapeType,
                    x: startPos.x,
                    y: startPos.y,
                    w,
                    h,
                    color: (document.getElementById('editor-color') as HTMLInputElement).value,
                    width: parseInt((document.getElementById('editor-width') as HTMLInputElement).value) / viewState.scale
                };

                if (isLineLike) {
                    shape.arrowType = isDual ? 'dual' : 'single';
                }

                if (isSpline) {
                    // Set an arched control point halfway along the line as default
                    shape.cx = startPos.x + w / 2;
                    shape.cy = startPos.y + h / 2 - 45;
                }

                annotationShapes.push(shape);
                selectedShape = shape;
                saveState();
            }
            redrawCanvas();
        } else if (currentTool === 'text') {
            const width = Math.abs(pt.x - startPos.x);
            const height = Math.abs(pt.y - startPos.y);
            const x = Math.min(startPos.x, pt.x);
            const y = Math.min(startPos.y, pt.y);

            if (width > 5 && height > 5) {
                const screenPos = {
                    x: x * viewState.scale + viewState.offsetX,
                    y: y * viewState.scale + viewState.offsetY,
                    w: width * viewState.scale,
                    h: height * viewState.scale
                };
                showTextInput(x, y, width, height, screenPos);
            }
        }
    };

    // --- TOOLBAR CLICKS (PPTX STYLING) ---
    const bindTool = (id: string, tool: string) => {
        const el = document.getElementById(id);
        if (el) {
            el.onclick = (e) => {
                e.preventDefault();
                currentTool = tool;
                selectedShape = null;
                document.querySelectorAll('#vector-tools .code-action-btn').forEach(b => b.classList.remove('active'));
                el.classList.add('active');

                if (tool === 'pan') {
                    canvas.style.cursor = 'grab';
                } else if (tool === 'select') {
                    canvas.style.cursor = 'default';
                } else {
                    canvas.style.cursor = 'crosshair';
                }
                redrawCanvas();
            };
        }
    };

    bindTool('tool-select', 'select');
    bindTool('tool-pan', 'pan');
    bindTool('tool-brush', 'brush');
    bindTool('tool-text', 'text');
    bindTool('tool-rect', 'rect');
    bindTool('tool-oval', 'oval');
    bindTool('tool-arrow', 'arrow');
    bindTool('tool-dual-arrow', 'dual_arrow');
    bindTool('tool-spline-arrow', 'spline_arrow');
    bindTool('tool-spline-dual-arrow', 'spline_dual_arrow');

    // Default to active brush tool on init
    const brushBtn = document.getElementById('tool-brush');
    if (brushBtn) brushBtn.classList.add('active');

    // ⌨️ GLOBAL KEYBOARD UNDO/REDO LISTENERS
    const handleShortcuts = (e: KeyboardEvent) => {
        if (dom.editorModal.style.display === 'flex') {
            // Bypass if user is actively writing text inside the canvas textarea
            if (document.activeElement === dom.editorTextInput) {
                return;
            }
            if (e.ctrlKey || e.metaKey) {
                if (e.key === 'z' || e.key === 'Z') {
                    e.preventDefault();
                    e.stopPropagation();
                    undo();
                } else if (e.key === 'y' || e.key === 'Y') {
                    e.preventDefault();
                    e.stopPropagation();
                    redo();
                }
            }
        }
    };
    window.removeEventListener('keydown', handleShortcuts);
    window.addEventListener('keydown', handleShortcuts);

    // Zoom Buttons
    const zoomInBtn = document.getElementById('editor-zoom-in');
    if (zoomInBtn) zoomInBtn.onclick = () => zoomCanvas(true);

    const zoomOutBtn = document.getElementById('editor-zoom-out');
    if (zoomOutBtn) zoomOutBtn.onclick = () => zoomCanvas(false);

    const zoomFitBtn = document.getElementById('editor-zoom-fit');
    if (zoomFitBtn) zoomFitBtn.onclick = () => fitImageToScreen();

    const undoBtn = document.getElementById('editor-undo');
    if (undoBtn) undoBtn.onclick = undo;

    const redoBtn = document.getElementById('editor-redo');
    if (redoBtn) redoBtn.onclick = redo;

    const delBtn = document.getElementById('editor-delete-shape');
    if (delBtn) {
        delBtn.onclick = () => {
            if (selectedShape) {
                annotationShapes = annotationShapes.filter(s => s.id !== selectedShape!.id);
                selectedShape = null;
                saveState();
                redrawCanvas();
            }
        };
    }

    if (dom.toolWebcam) {
        dom.toolWebcam.onclick = (e) => {
            e.preventDefault();
            startWebcam();
        };
    }

    if (dom.webcamCaptureBtn) {
        dom.webcamCaptureBtn.onclick = captureWebcam;
    }

    if (dom.webcamCancelBtn) {
        dom.webcamCancelBtn.onclick = stopWebcam;
    }
    
    dom.editorClearBtn.onclick = () => {
        canvasCtx!.fillStyle = 'white';
        canvasCtx!.fillRect(0, 0, canvas.width, canvas.height);
    };

    dom.editorCancelBtn.onclick = () => {
        stopWebcam();
        dom.editorModal.style.display = 'none';
    };

    dom.editorSaveBtn.onclick = () => {
        // Ensure any active text is drawn before capturing the data URL
        commitTextToCanvas();
        stopWebcam();

        // Temporarily clear selection highlights before raster flattening
        const previousSelection = selectedShape;
        selectedShape = null;
        redrawCanvas();

        const dataUrl = canvas.toDataURL('image/png');

        // Restore highlights for continuation
        selectedShape = previousSelection;
        redrawCanvas();

        if (currentEditingIdx !== null) {
            state.pendingImages[currentEditingIdx].data = dataUrl;
        } else {
            state.pendingImages.push({ name: `drawing_${Date.now()}.png`, data: dataUrl });
        }
        dom.editorModal.style.display = 'none';
        renderPendingImages();
    };
}

function commitTextToCanvas() {
    const input = dom.editorTextInput;
    if (input.style.display === 'block' && input.value.trim() !== '') {
        const fontSize = parseInt(input.style.fontSize);

        const shape: VectorShape = {
            id: `shape_${Date.now()}`,
            type: 'text',
            x: textInputPos.x,
            y: textInputPos.y,
            w: textInputPos.w,
            h: textInputPos.h,
            text: input.value,
            color: input.style.color,
            width: fontSize / 5 // Scale factor
        };

        annotationShapes.push(shape);
        selectedShape = null; // Clear target boundary immediately after committing text
        saveState();
        redrawCanvas();
    }
    input.style.display = 'none';
}

function wrapTextToCanvas(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, maxWidth: number, lineHeight: number) {
    const words = text.split(' ');
    let line = '';

    for (let n = 0; n < words.length; n++) {
        const testLine = line + words[n] + ' ';
        const metrics = ctx.measureText(testLine);
        const testWidth = metrics.width;
        if (testWidth > maxWidth && n > 0) {
            ctx.fillText(line, x, y);
            line = words[n] + ' ';
            y += lineHeight;
        } else {
            line = testLine;
        }
    }
    ctx.fillText(line, x, y);
}

function showTextInput(x: number, y: number, w: number, h: number, screenPos: any) {
    const input = dom.editorTextInput;
    textInputPos = { x, y, w, h };
    
    input.style.display = 'block';
    input.style.left = `${dom.editorCanvas.offsetLeft + screenPos.x}px`;
    input.style.top = `${dom.editorCanvas.offsetTop + screenPos.y}px`;
    input.style.width = `${screenPos.w}px`;
    input.style.height = `${screenPos.h}px`;
    
    input.style.color = (document.getElementById('editor-color') as HTMLInputElement).value;
    input.style.fontSize = `${(document.getElementById('editor-font-size') as HTMLInputElement).value}px`;
    input.value = '';
    
    // Switch tool UI back to brush immediately so next click validates
    currentTool = 'brush'; 
    
    setTimeout(() => input.focus(), 10);

    input.onkeydown = (e) => {
        if (e.key === 'Enter' && e.ctrlKey) {
            commitTextToCanvas();
        } else if (e.key === 'Escape') {
            input.style.display = 'none';
            annotationShapes = JSON.parse(undoStack[undoStack.length - 1] || '[]'); // Clean up the preview box
            redrawCanvas();
        }
    };
}

export function showProjectLoader(projectName: string) {
    // Hide standard generating overlay if it's up
    if (dom.generatingOverlay) dom.generatingOverlay.style.display = 'none';

    let loader = document.getElementById('project-loader');
    if (!loader) {
        loader = document.createElement('div');
        loader.id = 'project-loader';
        loader.className = 'project-loader-overlay';
        loader.innerHTML = `
            <div class="loader-blueprint">
                <div class="loader-grid"></div>
                <div class="loader-scan-line"></div>
            </div>
            <div class="loader-content">
                <div class="loader-title">Indexing <strong>${projectName}</strong></div>
                <div class="loader-status" id="loader-status-text">INITIALIZING QUANTUM HUB...</div>
                <div class="loader-stats">
                    <div class="stat-box">
                        <span class="stat-label">FILES DISCOVERED</span>
                        <span class="stat-value" id="loader-stat-files">---</span>
                    </div>
                    <div class="stat-box">
                        <span class="stat-label">CONTEXT LOAD</span>
                        <span class="stat-value" id="loader-stat-tokens">---</span>
                    </div>
                </div>
            </div>
        `;
        document.body.appendChild(loader);
    }
}

export function hideProjectLoader() {
    const loader = document.getElementById('project-loader');
    if (loader) {
        loader.style.opacity = '0';
        setTimeout(() => loader.remove(), 300);
    }
}

export function updateLoaderStatus(status: string, stats?: { files?: number, tokens?: number }) {
    const statusEl = document.getElementById('loader-status-text');
    if (statusEl) {
        statusEl.textContent = status;
        // Add a slight "glitch" effect to the text when it updates to match the blueprint theme
        statusEl.style.opacity = '0.5';
        setTimeout(() => { statusEl.style.opacity = '1'; }, 50);
    }

    if (stats) {
        if (stats.files !== undefined) {
            const el = document.getElementById('loader-stat-files');
            if (el) el.textContent = stats.files > 0 ? stats.files.toString() : '---';
        }
        if (stats.tokens !== undefined) {
            const el = document.getElementById('loader-stat-tokens');
            if (el) {
                if (stats.tokens === -1) {
                    el.textContent = 'Counting...';
                    el.style.fontSize = '10px';
                } else {
                    el.textContent = `${(stats.tokens / 1000).toFixed(1)}k`;
                    el.style.fontSize = '';
                }
            }
        }
    }
}
export function setCalculatingTokens(isCalculating: boolean, text?: string) {
    const label = document.getElementById('token-count-label');
    const quickRefreshIcon = document.querySelector('#hud-quick-refresh-btn .codicon');
    const hudSpinner = document.getElementById('hud-spinner');

    if (isCalculating) {
        if (hudSpinner) hudSpinner.style.display = 'inline-flex';
        if (label) {
            if (state.lastTokenMetrics && state.lastTokenMetrics.totalTokens > 0) {
                const prevTotal = state.lastTokenMetrics.totalTokens.toLocaleString();
                const prevSize = state.lastTokenMetrics.contextSize.toLocaleString();
                label.textContent = `Tokens: ${prevTotal} / ${prevSize} (${text || 'Updating...'})`;
            } else {
                label.textContent = text || 'Tokens: Measuring context...';
            }
        }
        if (quickRefreshIcon) quickRefreshIcon.classList.add('spin');
    } else {
        if (hudSpinner) hudSpinner.style.display = 'none';
        if (quickRefreshIcon) quickRefreshIcon.classList.remove('spin');
        if (label && state.lastTokenMetrics && state.lastTokenMetrics.totalTokens > 0) {
            const isApprox = state.lastTokenMetrics.isApproximate ? 'Est. ' : '';
            label.textContent = `${isApprox}Tokens: ${state.lastTokenMetrics.totalTokens.toLocaleString()} / ${state.lastTokenMetrics.contextSize.toLocaleString()}`;
        }
    }
}
(window as any).setCalculatingTokens = setCalculatingTokens;


export function setGeneratingState(isGenerating: boolean, statusText?: string, showRaiseHand: boolean = false, buttonLabel?: string) {
    const wasGenerating = state.isGenerating;
    state.isGenerating = isGenerating;
    if (isGenerating && !wasGenerating) {
        generationStartedAt = Date.now();
    }
    if (!isGenerating) {
        if (wasGenerating && generationStartedAt > 0 && (Date.now() - generationStartedAt) >= 3000) {
            playCompletionChime();
        }
        generationStartedAt = 0;
        setHudActivityState('idle');
    } else {
        // Default to generating (red pulse) the instant generation starts, so
        // the HUD is never stuck idle while the model is actually responding.
        // The observer upgrades to internal (green) only while an internal-work
        // status is showing; the stream/tool handlers can also bump explicitly.
        const initialMode: HudActivityMode = (statusText && classifyHudActivity(statusText) === 'internal')
            ? 'internal'
            : 'generating';
        setHudActivityState(initialMode);
    }
    // Ensure project loader is cleared if we are starting a real generation
    if (isGenerating) hideProjectLoader();

    const overlay = document.getElementById('generating-overlay') || dom.generatingOverlay;
    if (overlay) {
        overlay.style.setProperty('display', isGenerating ? 'flex' : 'none', 'important');

        const statusEl = document.getElementById('generating-status-text');
        const raiseHandBtn = document.getElementById('raiseHandButton');
        const stopBtn = document.getElementById('stopButton');
        const appendPipeBtn = document.getElementById('appendToPipelineButton');
        const addToCurrentTurnBtn = document.getElementById('addToCurrentTurnButton');

        if (raiseHandBtn) {
            raiseHandBtn.style.setProperty('display', (isGenerating && showRaiseHand) ? 'inline-flex' : 'none', 'important');
        }
        if (appendPipeBtn) {
            appendPipeBtn.style.setProperty('display', isGenerating ? 'inline-flex' : 'none', 'important');
        }
        if (addToCurrentTurnBtn) {
            addToCurrentTurnBtn.style.setProperty('display', isGenerating ? 'inline-flex' : 'none', 'important');
        }

        if (stopBtn) {
            stopBtn.style.setProperty('display', isGenerating ? 'inline-flex' : 'none', 'important');
            const btnLabel = stopBtn.querySelector('span');
            if (btnLabel) {
                if (buttonLabel) {
                    btnLabel.textContent = buttonLabel;
                } else if (statusText && (statusText.toLowerCase().includes('batch') || statusText.toLowerCase().includes('applying batch'))) {
                    btnLabel.textContent = "Stop Batch Application";
                } else {
                    btnLabel.textContent = state.capabilities?.agentMode ? "Stop Agent" : "Stop Generation";
                }
            }
        }

        if (!isGenerating) {
            const barContainer = document.getElementById('fused-scout-loader-bar');
            if (barContainer) barContainer.style.display = 'none';
        }

        const iconEl = document.getElementById('generating-status-icon');
        if (statusText) {
            const info = resolveStatusPhase(statusText);
            if (overlay) {
                overlay.style.setProperty('border-left-color', info.color, 'important');
                overlay.style.setProperty('box-shadow', `0 4px 16px rgba(0,0,0,0.35), -2px 0 10px -2px ${info.color}`, 'important');
            }
            if (iconEl) {
                iconEl.innerHTML = info.svg;
                iconEl.style.color = info.color;
            }
            if (statusEl) {
                statusEl.textContent = statusText;
                statusEl.style.color = info.color;
            }
        }
    }

    // Transform Send Button into a Stop Button whenever generating
    if (dom.sendButton) {
        if (isGenerating) {
            dom.sendButton.innerHTML = '<i class="codicon codicon-primitive-square" style="color: var(--vscode-charts-red, #e51400); font-size: 16px;"></i>';
            dom.sendButton.title = 'Stop Generation (Esc)';
            dom.sendButton.classList.add('is-stopping');
            dom.sendButton.style.opacity = '1';
            dom.sendButton.style.cursor = 'pointer';
        } else {
            dom.sendButton.innerHTML = '<i class="codicon codicon-send"></i>';
            dom.sendButton.title = 'Send Message (Enter)';
            dom.sendButton.classList.remove('is-stopping');
            dom.sendButton.style.opacity = '';
            dom.sendButton.style.cursor = '';
        }
    }

    if (!isGenerating) {
        if (overlay) overlay.style.setProperty('display', 'none', 'important');
        if (dom.inputAreaWrapper) {
            dom.inputAreaWrapper.style.display = 'block';
            dom.inputAreaWrapper.style.pointerEvents = 'auto';
            dom.inputAreaWrapper.style.opacity = '1';
        }
        if (dom.inputArea) dom.inputArea.classList.remove('disabled');

        if (dom.messagesDiv && !isScrolledToBottom(dom.messagesDiv)) {
            dom.scrollToBottomBtn.style.display = 'flex';
        } else {
            dom.scrollToBottomBtn.style.display = 'none';
        }

        if (dom.messageInput) {
            dom.messageInput.disabled = false;
        }
    } else {
        dom.scrollToBottomBtn.style.display = 'none';
        if (dom.inputArea) dom.inputArea.classList.remove('disabled');
    }
}

/**
 * Detects if the menu will go off-screen and flips it if necessary.
 * Optimized for Sovereign HUD placement at the top of the viewport.
 */
export function adjustMenuPosition(trigger: HTMLElement, menu: HTMLElement) {
    // Reset classes first
    menu.classList.remove('open-up');

    // Temporarily show to measure
    menu.style.display = 'flex';
    menu.style.visibility = 'hidden';

    const menuRect = menu.getBoundingClientRect();
    const triggerRect = trigger.getBoundingClientRect();
    const viewportHeight = window.innerHeight;

    // Logic: Since HUD is at top, priority is to open DOWN.
    // Flip UP only if we are at the bottom of the screen.
    const spaceBelow = viewportHeight - triggerRect.bottom;
    const needsFlip = spaceBelow < menuRect.height && triggerRect.top > menuRect.height;

    if (needsFlip) {
        menu.classList.add('open-up');
        // If HUD is sticky, we might need to manually set top to avoid clipping
        menu.style.top = 'auto';
        menu.style.bottom = '100%';
    } else {
        menu.style.top = '100%';
        menu.style.bottom = 'auto';
    }

    // Restore state
    menu.style.display = '';
    menu.style.visibility = '';
}
(window as any).adjustMenuPosition = adjustMenuPosition;

function createToggleBadge(
    text: string, 
    activeClass: string, 
    isVisible: boolean, 
    isActive: boolean, 
    onToggle: () => void,
    onExecute?: () => void
): HTMLElement | null {
    if (!isVisible && !isActive) return null;

    const span = document.createElement('span');
    span.className = `mode-badge ${activeClass} ${isActive ? 'active' : 'inactive'} clickable`;
    
    if (onExecute) {
        span.title = isActive 
            ? `${text} Mode Active.\nClick the badge to Execute manually.\nClick the circle to Deactivate.`
            : `${text} Mode Inactive.\nClick to Enable and Execute.`;
    } else {
        span.title = isActive ? `${text} Mode Active (Click to disable)` : `${text} Mode Inactive (Click to enable)`;
    }
    
    const toggle = document.createElement('span');
    toggle.className = `badge-toggle-btn codicon ${isActive ? 'codicon-pass-filled' : 'codicon-circle-large-outline'}`;
    
    toggle.onclick = (e) => {
        e.stopPropagation();
        onToggle();
    };

    // Standard Left Click: Execute if available, else Toggle
    span.onclick = (e) => {
        e.preventDefault(); // BLOCK <details> toggle
        e.stopPropagation();
        if (onExecute) {
            if (!isActive) {
                onToggle();
            }
            setTimeout(onExecute, isActive ? 0 : 50);
        } else {
            onToggle();
        }
    };

    // Right Click: Execute Shortcut (Fallback)
    if (onExecute) {
        span.oncontextmenu = (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (!isActive) {
                onToggle();
            }
            setTimeout(onExecute, isActive ? 0 : 50);
        };
    }

    const label = document.createElement('span');
    label.className = 'badge-label';
    label.textContent = text;

    span.appendChild(toggle);
    span.appendChild(label);
    
    return span;
}

/**
 * Renders the list of Response Profiles inside the Discussion Settings modal.
 */
export function renderProfilesInModal() {
    const container = document.getElementById('modal-profiles-container');
    const selector = document.getElementById('modal-default-profile-select') as HTMLSelectElement;
    if (!selector || !state.profiles) return;

    // Clear and repopulate the dropdown seen in your screenshot
    selector.innerHTML = '';

    const currentProfileId = state.capabilities?.responseProfileId || 'balanced';

    state.profiles.forEach((p, idx) => {
        // 1. Update Selector (Dropdown)
        const opt = document.createElement('option');
        opt.value = p.id;
        opt.textContent = p.name + (p.id === currentProfileId ? " (Active)" : "");
        opt.selected = p.id === currentProfileId;
        selector.appendChild(opt);

        // 2. Create Profile Management Row (List)
        if (container) {
            if (idx === 0) container.innerHTML = ''; // Clear only on first item

            const item = document.createElement('div');
            item.className = 'profile-list-item';
            item.style.cssText = "display: flex; align-items: center; gap: 8px; padding: 6px 10px; background: var(--vscode-list-hoverBackground); border-radius: 4px; border: 1px solid var(--vscode-widget-border); margin-bottom: 4px;";
            
            item.innerHTML = `
                <div style="flex:1; min-width:0;">
                    <div style="font-weight: 600; font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${p.name}</div>
                    <div style="font-size: 10px; opacity: 0.7; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${p.description}</div>
                </div>
                <button class="icon-btn edit-p-btn" data-idx="${idx}" title="Edit"><i class="codicon codicon-edit"></i></button>
                <button class="icon-btn remove-p-btn" data-idx="${idx}" title="Delete" style="color: var(--vscode-errorForeground);"><i class="codicon codicon-trash"></i></button>
            `;
            container.appendChild(item);
        }
    });

    // Delegate Events
    if (!container) return;
    container.querySelectorAll('.edit-p-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const idx = parseInt((btn as HTMLElement).dataset.idx || '0', 10);
            openProfileEditor(idx);
        });
    });

    container.querySelectorAll('.remove-p-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const idx = parseInt((btn as HTMLElement).dataset.idx || '0', 10);
            if (state.profiles[idx].id === 'balanced') {
                 vscode.postMessage({ command: 'showError', message: 'Cannot delete the base balanced profile.' });
                 return;
            }
            state.profiles.splice(idx, 1);
            renderProfilesInModal();
        });
    });
}

let currentEditingProfileIdx = -1;

function openProfileEditor(idx: number = -1) {
    const editor = document.getElementById('modal-profile-editor');
    const container = document.getElementById('modal-profiles-container');
    if (!editor || !container) return;

    currentEditingProfileIdx = idx;
    const p = idx === -1 ? { name: '', description: '', systemPrompt: '', prefix: '' } : state.profiles[idx];

    (document.getElementById('modal-p-name') as HTMLInputElement).value = p.name;
    (document.getElementById('modal-p-desc') as HTMLInputElement).value = p.description;
    (document.getElementById('modal-p-prefix') as HTMLInputElement).value = p.prefix || '';
    (document.getElementById('modal-p-prompt') as HTMLTextAreaElement).value = p.systemPrompt;

    editor.style.display = 'block';
    container.style.display = 'none';
}

/**
 * Reactively updates all Context Expansion blocks in the chat history
 * based on the latest global state. Fixes the "Always Blue" bug.
 */
export function syncExpansionBlocks() {
    const globalState = (window as any).state;
    const globalFiles = globalState?.lastContextData?.files || [];
    const currentMuted = (state as any)?.mutedFiles || (window as any).state?.mutedFiles || globalState?.lastContextData?.mutedFiles || [];

    // Helper for robust path matching supporting strings and object descriptors
    const isPathMatch = (pathA: any, pathB: any): boolean => {
        const strA = typeof pathA === 'string' ? pathA : (pathA?.path || '');
        const strB = typeof pathB === 'string' ? pathB : (pathB?.path || '');
        if (!strA || !strB) return false;
        const cleanA = strA.replace(/\\/g, '/').replace(/^\.?\//, '').toLowerCase().trim();
        const cleanB = strB.replace(/\\/g, '/').replace(/^\.?\//, '').toLowerCase().trim();
        return cleanA === cleanB || cleanA.endsWith('/' + cleanB) || cleanB.endsWith('/' + cleanA);
    };

    const isMuted = (p: string): boolean => {
        return currentMuted.some((m: string) => isPathMatch(m, p));
    };

    // 1. Synchronize local items against active context files and muted files
    const items = document.querySelectorAll('.expansion-file-item');
    items.forEach((item: any) => {
        const pathAttr = item.getAttribute('data-path');
        if (!pathAttr) return;

        let badge = item.querySelector('.muted-badge');

        if (isMuted(pathAttr)) {
            item.classList.remove('status-in-context', 'status-not-in-context', 'status-not-exist');
            item.classList.add('status-muted');
            item.style.color = 'var(--vscode-charts-orange, #ff9800)';
            item.style.borderColor = 'var(--vscode-charts-orange, #ff9800)';
            item.style.borderLeft = '4px solid var(--vscode-charts-orange, #ff9800)';
            item.style.background = 'rgba(255, 152, 0, 0.1)';
            const icon = item.querySelector('.codicon');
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
            return;
        }

        if (badge) {
            badge.remove();
        }

        const isIncluded = globalFiles.some((cf: any) => isPathMatch(cf, pathAttr));
        if (isIncluded) {
            item.classList.remove('status-not-in-context', 'status-not-exist', 'status-muted');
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
        }
    });

    // 1.5. Synchronize master button labels and states in expansion blocks
    document.querySelectorAll('.context-expansion-block').forEach((block: any) => {
        try {
            const files: string[] = JSON.parse(block.dataset.files || '[]');
            if (files.length > 0) {
                const anyMuted = files.some(f => isMuted(f));
                const allIncludedAndNotMuted = files.every(f => globalFiles.some((cf: any) => isPathMatch(cf, f)) && !isMuted(f));
                const addBtn = block.querySelector('.add-btn') as HTMLButtonElement;
                if (addBtn) {
                    if (allIncludedAndNotMuted) {
                        addBtn.innerHTML = '<span class="codicon codicon-check"></span> Added to Context';
                        addBtn.className = 'code-action-btn applied add-btn';
                        addBtn.disabled = true;
                    } else {
                        const btnText = anyMuted ? 'Unmute & Add to Context' : 'Add all to Context';
                        const btnIcon = anyMuted ? 'codicon-eye' : 'codicon-add';
                        addBtn.innerHTML = `<span class="codicon ${btnIcon}"></span> ${btnText}`;
                        addBtn.className = 'code-action-btn apply-btn add-btn';
                        addBtn.disabled = false;
                    }
                }
            }
        } catch (e) {}
    });

    // 2. Synchronize .unmute-files-block status
    document.querySelectorAll('.unmute-files-block').forEach((block: any) => {
        let allFullyActive = true;
        let hasStructureOnly = false;
        const fnGetStatus = (window as any).getFileContextStatus;

        block.querySelectorAll('.expansion-file-item').forEach((item: any) => {
            const p = item.dataset.path;
            if (!p) return;
            const status = typeof fnGetStatus === 'function' ? fnGetStatus(p) : 'not_in_context';

            item.classList.remove('status-in-context', 'status-not-in-context', 'status-structure-only');
            const icon = item.querySelector('.codicon');
            const badge = item.querySelector('.file-token-badge');

            if (status === 'structure_only') {
                allFullyActive = false;
                hasStructureOnly = true;
                item.classList.add('status-structure-only');
                item.style.background = 'rgba(0, 122, 204, 0.1)';
                item.style.borderLeft = '4px solid var(--vscode-charts-blue, #007acc)';
                item.style.borderColor = 'rgba(0, 122, 204, 0.35)';
                if (icon) {
                    icon.className = 'codicon codicon-symbol-class';
                    icon.style.color = 'var(--vscode-charts-blue, #007acc)';
                }
                if (badge) {
                    badge.className = 'file-token-badge weight-medium';
                    badge.style.borderColor = 'var(--vscode-charts-blue)';
                    badge.style.color = 'var(--vscode-charts-blue)';
                    badge.style.background = 'rgba(0, 122, 204, 0.15)';
                    badge.textContent = '[STRUCTURE ONLY - [D]]';
                }
            } else if (status === 'muted') {
                allFullyActive = false;
                item.classList.add('status-not-in-context');
                item.style.background = 'rgba(255, 152, 0, 0.08)';
                item.style.borderLeft = '4px solid var(--vscode-charts-orange, #ff9800)';
                if (icon) {
                    icon.className = 'codicon codicon-eye-closed';
                    icon.style.color = 'var(--vscode-charts-orange, #ff9800)';
                }
                if (badge) {
                    badge.className = 'file-token-badge weight-muted';
                    badge.style.borderColor = 'var(--vscode-charts-orange)';
                    badge.style.color = 'var(--vscode-charts-orange)';
                    badge.style.background = 'rgba(255, 152, 0, 0.1)';
                    badge.textContent = '[MUTED]';
                }
            } else if (status === 'not_in_context') {
                allFullyActive = false;
                item.classList.add('status-not-in-context');
                item.style.background = '';
                item.style.borderLeft = '4px solid var(--vscode-charts-orange, #ff9800)';
                if (icon) {
                    icon.className = 'codicon codicon-file-add';
                    icon.style.color = 'var(--vscode-charts-orange, #ff9800)';
                }
                if (badge) {
                    badge.className = 'file-token-badge weight-light';
                    badge.style.borderColor = 'var(--vscode-charts-orange)';
                    badge.style.color = 'var(--vscode-charts-orange)';
                    badge.style.background = '';
                    badge.textContent = '[NOT IN CONTEXT]';
                }
            } else {
                item.classList.add('status-in-context');
                item.style.background = 'rgba(15, 157, 88, 0.08)';
                item.style.borderLeft = '4px solid var(--vscode-charts-green, #4caf50)';
                if (icon) {
                    icon.className = 'codicon codicon-check';
                    icon.style.color = 'var(--vscode-charts-green, #4caf50)';
                }
                if (badge) {
                    badge.className = 'file-token-badge weight-light';
                    badge.style.borderColor = 'var(--vscode-charts-green)';
                    badge.style.color = 'var(--vscode-charts-green)';
                    badge.style.background = '';
                    badge.textContent = '[FULL CONTENT - [C]]';
                }
            }
        });

        const unmuteBtn = block.querySelector('.unmute-btn') as HTMLButtonElement;
        const repromptBtn = block.querySelector('.unmute-reprompt-btn') as HTMLButtonElement;
        if (unmuteBtn) {
            unmuteBtn.disabled = allFullyActive;
            unmuteBtn.classList.toggle('applied', allFullyActive);
            unmuteBtn.classList.toggle('apply-btn', !allFullyActive);
            const labelText = allFullyActive 
                ? 'Full Content Active [C]' 
                : (hasStructureOnly ? 'Upgrade to Full Content [C]' : 'Activate Full Content');
            unmuteBtn.innerHTML = `<span class="codicon ${allFullyActive ? 'codicon-check' : 'codicon-eye'}"></span> ${labelText}`;
        }
        if (repromptBtn) {
            repromptBtn.disabled = allFullyActive;
            repromptBtn.style.opacity = allFullyActive ? '0.6' : '1';
        }
    });

    // 3. Query extension host to check both on-disk existence and context inclusion (only when not streaming)
    // Only query unverified blocks to eliminate redundant IPC message bursts across conversation history
    if (!state.isGenerating) {
        document.querySelectorAll('.context-expansion-block:not([data-checked="true"])').forEach((block: any) => {
            try {
                const files = JSON.parse(block.dataset.files || '[]');
                if (files.length > 0 && block.id) {
                    block.setAttribute('data-checked', 'true');
                    vscode.postMessage({
                        command: 'checkFilesStatus',
                        files,
                        blockId: block.id
                    });
                }
            } catch (e) {}
        });
    }
}

let sovereignZoomEscHandler: ((e: KeyboardEvent) => void) | null = null;

/**
 * Global internal image viewer to bypass browser popup blockers.
 */
export function openSovereignZoom(dataUri: string) {
    if (!dataUri) return;
    const overlay = document.getElementById('image-zoom-overlay');
    const display = document.getElementById('zoomed-image-display') as HTMLImageElement;
    if (!overlay || !display) return;

    display.src = dataUri;
    overlay.classList.add('active'); 

    const close = (e?: Event) => {
        if (e) e.stopPropagation();
        closeSovereignZoom();
    };

    overlay.onclick = (e) => {
        if (e.target === overlay) {
            close(e);
        }
    };

    const closeBtn = document.getElementById('zoom-close-btn');
    if (closeBtn) closeBtn.onclick = close;

    const editBtn = document.getElementById('zoom-edit-btn');
    if (editBtn) {
        editBtn.onclick = (e) => {
            e.stopPropagation();
            closeSovereignZoom();
            if (typeof (window as any).openImageEditorFromData === 'function') {
                (window as any).openImageEditorFromData(dataUri, 'annotated_image.png');
            }
        };
    }

    const copyBtn = document.getElementById('zoom-copy-btn');
    if (copyBtn) {
        copyBtn.onclick = (e) => {
            e.stopPropagation();
            vscode.postMessage({ command: 'copyToClipboard', text: dataUri });
            copyBtn.innerHTML = '<i class="codicon codicon-check"></i> Copied Data';
            setTimeout(() => { copyBtn.innerHTML = '<i class="codicon codicon-copy"></i>'; }, 2000);
        };
    }

    // Capture Escape key to close the overlay (idempotent: drop any prior handler to avoid accumulation)
    if (sovereignZoomEscHandler) {
        window.removeEventListener('keydown', sovereignZoomEscHandler);
    }
    const handleEsc = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
            closeSovereignZoom();
            if (sovereignZoomEscHandler) {
                window.removeEventListener('keydown', sovereignZoomEscHandler);
                sovereignZoomEscHandler = null;
            }
        }
    };
    sovereignZoomEscHandler = handleEsc;
    window.addEventListener('keydown', handleEsc);
}

/**
 * Closes the sovereign zoom overlay and resets its state.
 */
export function closeSovereignZoom() {
    const overlay = document.getElementById('image-zoom-overlay');
    if (overlay) {
        overlay.classList.remove('active');
    }
}

// Ensure functions are available globally in the webview runtime
(window as any).openSovereignZoom = openSovereignZoom;
(window as any).openImageZoom = openSovereignZoom;
(window as any).closeSovereignZoom = closeSovereignZoom;

// Single source of truth for HUD icons: lightweight inline stroke SVGs (no emoji, no font glyphs).
export const HUD_OPT_ICON_PATHS: Record<string, string> = {
            fastModeOff:          '<path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/>',
            allowCodeExecution:   '<polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/>',
            __default:            '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
            autoExecuteTools:     '<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/>',
            nativeToolCallingExplicit: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2-2 2.5-2.5z"/><path d="M18 3l3 3"/>',
            sparseMode:           '<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>',
            sparqlEnabled:        '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.6" y1="13.5" x2="15.4" y2="17.5"/><line x1="15.4" y1="6.5" x2="8.6" y2="10.5"/>',
            grepEnabled:          '<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>',
            peekEnabled:          '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>',
            webSearch:            '<circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>',
            projectMemoryEnabled: '<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><line x1="9" y1="1" x2="9" y2="4"/><line x1="15" y1="1" x2="15" y2="4"/><line x1="9" y1="20" x2="9" y2="23"/><line x1="15" y1="20" x2="15" y2="23"/><line x1="20" y1="9" x2="23" y2="9"/><line x1="20" y1="14" x2="23" y2="14"/><line x1="1" y1="9" x2="4" y2="9"/><line x1="1" y1="14" x2="4" y2="14"/>',
            autoSkillMode:        '<path d="M9 18h6"/><path d="M10 22h4"/><path d="M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.2 1 2V18h6v-1.3c0-.8.4-1.5 1-2A7 7 0 0 0 12 2z"/>',
            debugMode:            '<rect x="8" y="6" width="8" height="14" rx="4"/><path d="M12 6V3"/><line x1="3" y1="13" x2="8" y2="13"/><line x1="16" y1="13" x2="21" y2="13"/><line x1="3" y1="9" x2="8" y2="9"/><line x1="16" y1="9" x2="21" y2="9"/>',
            verifierMode:         '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
            testMode:             '<path d="M9 2v6l-5 9a2 2 0 0 0 2 3h12a2 2 0 0 0 2-3l-5-9V2"/><line x1="7" y1="2" x2="17" y2="2"/>',
            documentationMode:    '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>',
            gitAutoWorkflow:      '<line x1="6" y1="3" x2="6" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>',
            multiAgentMode:       '<circle cx="12" cy="5" r="3"/><circle cx="5" cy="19" r="3"/><circle cx="19" cy="19" r="3"/><line x1="12" y1="8" x2="12" y2="14"/><line x1="12" y1="14" x2="5" y2="16"/><line x1="12" y1="14" x2="19" y2="16"/>',
            herdMode:             '<circle cx="12" cy="5" r="3"/><circle cx="5" cy="19" r="3"/><circle cx="19" cy="19" r="3"/><line x1="12" y1="8" x2="12" y2="14"/><line x1="12" y1="14" x2="5" y2="16"/><line x1="12" y1="14" x2="19" y2="16"/>',
            autoApply:            '<path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>',
            autoExecuteScouting: '<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>',
            autoExecuteCode:     '<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/>',
            autoApplyDoctrine:   '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
            autoApplyMemories:   '<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/>',
            requireExplicitEndTag:'<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/>',
            maxRounds:           '<polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>',
            securityStrict:      '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
            securityGuarded:     '<path d="M12 3v18"/><path d="M3 7h18"/><path d="M6 7l-3 6a3 3 0 0 0 6 0z"/><path d="M18 7l-3 6a3 3 0 0 0 6 0z"/>',
            securityRelaxed:     '<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/>',
            securityAllowAll:    '<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
            gitBadge:            '<line x1="6" y1="3" x2="6" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>',
};


export const renderHudOptIcon = (key: string, size: number = 14): string =>
    `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${HUD_OPT_ICON_PATHS[key] || HUD_OPT_ICON_PATHS.__default}</svg>`;

// --- presenters/BadgesPresenter.ts ---
// Presentation templates decoupled from direct DOM bindings and layout managers.
export class BadgesPresenter {
    public static renderModelBadge(model: string): string {
        return `<span class="mode-badge model clickable" title="Current Model (Click to change)"><span class="codicon codicon-hubot"></span> <span class="badge-label">${model}</span></span>`;
    }

    public static renderPersonalityBadge(currentPName: string, icon?: string): string {
        const iconHtml = (icon && icon.startsWith('data:image/'))
            ? `<img src="${icon}" style="width:13px; height:13px; border-radius:2px; object-fit:contain; margin-right:4px;" alt="Avatar" />`
            : `<span class="codicon codicon-account" style="color:var(--vscode-charts-orange); margin-right:4px;"></span>`;

        return `
        <div class="badge-wrapper" style="position: relative;">
            <span id="personality-badge" class="mode-badge personality clickable" title="Active Personality: ${currentPName}. Click to select from Personality Zoo &amp; Library.">
                ${iconHtml}
                <span class="badge-label">${currentPName}</span>
                <span class="codicon codicon-chevron-down" style="font-size: 9px; opacity: 0.8; margin-left: 3px;"></span>
            </span>
            <div id="personality-menu" class="custom-menu hidden" style="min-width: 280px; max-height: 420px; display: none; flex-direction: column;"></div>
        </div>`;
    }

    public static renderResponseProfileBadge(profileName: string, profileDesc: string): string {
        return `
        <div class="badge-wrapper">
            <span class="mode-badge active clickable response-profile-trigger profile-badge-style" title="Current Mode: ${profileName}\n${profileDesc}">
                <span class="codicon codicon-settings" style="opacity:0.8;"></span>
                <span class="badge-label">${profileName}</span>
            </span>
            <div id="profile-menu" class="custom-menu hidden"></div>
        </div>`;
    }

    public static renderOptionsHubBadge(iconsKeys: string[]): string {
        return `
        <div class="badge-wrapper hud-options-parent">
            <span class="mode-badge active clickable hud-options-trigger options-hub-badge" title="Sovereign Protocols & Options (Click to toggle)">
                <span class="hud-badge-leading" style="display:inline-flex;align-items:center;">${renderHudOptIcon('__default', 13)}</span> 
                <span class="badge-label" style="display:inline-flex;align-items:center;gap:3px;">${iconsKeys.map((k: string) => `<span style="display:inline-flex;align-items:center;opacity:0.9;">${renderHudOptIcon(k, 12)}</span>`).join('')}</span>
            </span>
            <div id="hud-options-menu" class="custom-menu hidden" style="min-width: 260px; padding: 8px 10px; gap: 6px;"></div>
        </div>`;
    }



    public static renderAgentSecurityBadge(
        level: 'strict' | 'guarded' | 'relaxed',
        mutationCount: number = 0,
        allowAll: boolean = false,
        authorizedCount: number = 0
    ): string {
        const meta: Record<string, { label: string; color: string; title: string }> = {
            strict: {
                label: 'Strict Guard',
                color: 'var(--vscode-charts-purple, #9b59b6)',
                title: 'Agent Security: STRICT'
            },
            guarded: {
                label: 'Guarded',
                color: 'var(--vscode-charts-green, #2ea043)',
                title: 'Agent Security: GUARDED'
            },
            relaxed: {
                label: 'Relaxed',
                color: 'var(--vscode-charts-orange, #d67a0d)',
                title: 'Agent Security: RELAXED'
            }
        };
        const cur = meta[level] || meta.guarded;
        const badgeColor = allowAll ? 'var(--vscode-charts-red, #e51400)' : cur.color;
        const label = allowAll
            ? 'FULL ACCESS'
            : `${cur.label}${authorizedCount > 0 ? ` (+${authorizedCount})` : ''}${mutationCount > 0 ? ` · ${mutationCount}` : ''}`;
        const title = allowAll
            ? 'DANGER ZONE: Allow All is ON — LLM has full control of the machine without asking!'
            : `${cur.title}. Click to configure guard families & authorizations.`;
        return `
        <div class="badge-wrapper" style="position: relative;">
            <span id="hud-agent-security-badge" class="mode-badge active clickable" style="background-color: ${badgeColor}; color: white; border-color: ${badgeColor};" title="${title}">
                <span style="display:inline-flex; align-items:center;">${renderHudOptIcon(allowAll ? 'securityAllowAll' : (level === 'strict' ? 'securityStrict' : level === 'relaxed' ? 'securityRelaxed' : 'securityGuarded'), 13)}</span>
                <span class="badge-label">${label}</span>
                <span class="codicon codicon-chevron-down" style="font-size: 9px; opacity: 0.85; margin-left: 2px;"></span>
            </span>
            <div id="agent-security-menu" class="custom-menu hidden" style="min-width: 300px; max-height: 480px; overflow-y: auto;"></div>
        </div>`;
    }

    public static renderGitBadge(branchName: string): string {
        return `
        <div class="badge-group">
            <div class="badge-wrapper" style="position: relative;">
                <span class="mode-badge active clickable git-badge-trigger" style="background-color: var(--vscode-gitDecoration-modifiedResourceForeground); color: white;" title="Git Management (Click to switch branch/commit)">
                    <span style="display:inline-flex; align-items:center; margin-right:4px;">${renderHudOptIcon('gitBadge', 13)}</span>
                    <span class="badge-label">${branchName}</span>
                </span>
                <div id="git-badge-menu" class="custom-menu hidden"></div>
            </div>
        </div>`;
    }
}

// --- presenters/BadgesBinder.ts ---
// Decoupled Controller binding system for custom HUD menu gestures.
export class BadgesBinder {
    public static bindPersonalityMenu(wrapper: HTMLElement, personalities: any[], currentId: string) {
        const badge = wrapper.querySelector('#personality-badge') as HTMLElement;
        const menu = wrapper.querySelector('#personality-menu') as HTMLElement;
        if (!badge || !menu) return;

        const FALLBACK_PERSONALITIES = [
            { id: 'default_coder', name: 'Lollms Coder (Default)', category: 'Software Engineering', description: 'Elite Software Engineer & Architect' },
            { id: 'senior_architect', name: 'Senior Architect', category: 'Architecture & Design', description: 'Focuses on system design and modularity' },
            { id: 'minimalist_coder', name: 'Minimalist Coder', category: 'Software Engineering', description: 'Code-first solutions with minimal prose' }
        ];

        // Resolve the persona list LIVE at render time. The badge may bind BEFORE the
        // 'updatePersonalities' message arrives; capturing the list once would freeze the
        // fallback entries and permanently hide every personality loaded from disk.
        const resolvePersonalities = (): any[] => {
            const live = (state as any).personalities;
            if (Array.isArray(live) && live.length > 0) return live;
            if (personalities && personalities.length > 0) return personalities;
            return FALLBACK_PERSONALITIES;
        };

        const renderMenu = (filter: string = '') => {
            const liveCurrentId = (state as any).currentPersonalityId || currentId;
            const effectivePersonalities = resolvePersonalities();
            const cleanFilter = filter.toLowerCase().trim();
            const filtered = cleanFilter
                ? effectivePersonalities.filter(p => (p.name || '').toLowerCase().includes(cleanFilter) || (p.category || '').toLowerCase().includes(cleanFilter) || (p.description || '').toLowerCase().includes(cleanFilter))
                : effectivePersonalities;

            // Group by category
            const categories = new Map<string, any[]>();
            filtered.forEach(p => {
                const cat = p.category || 'General';
                if (!categories.has(cat)) categories.set(cat, []);
                categories.get(cat)!.push(p);
            });

            let itemsHtml = `
                <div style="padding: 6px 10px; border-bottom: 1px solid var(--vscode-menu-separatorBackground); position: sticky; top: 0; background: var(--vscode-menu-background, #252526); z-index: 5;">
                    <input type="text" id="hud-p-search" placeholder="Search personalities..." value="${filter}" style="width: 100%; box-sizing: border-box; background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border); border-radius: 4px; padding: 3px 6px; font-size: 11px; outline: none;">
                </div>
                <div class="hud-p-list" style="overflow-y: auto; max-height: 320px; display: flex; flex-direction: column;">
            `;

            if (filtered.length === 0) {
                itemsHtml += `<div style="padding: 16px; opacity: 0.6; text-align: center; font-size: 11px;">No personalities match "${filter}"</div>`;
            } else {
                categories.forEach((list, catName) => {
                    itemsHtml += `<div style="padding: 6px 12px 3px 12px; font-size: 9.5px; font-weight: 800; text-transform: uppercase; color: var(--vscode-charts-orange); opacity: 0.85; background: rgba(0,0,0,0.15); display: flex; justify-content: space-between;"><span>${catName}</span><span style="opacity:0.6;">${list.length}</span></div>`;
                    list.forEach(p => {
                        const isSel = p.id === liveCurrentId;
                        const iconHtml = (p.icon && p.icon.startsWith('data:image/'))
                            ? `<img src="${p.icon}" style="width: 14px; height: 14px; border-radius: 2px; object-fit: contain; flex-shrink: 0;" />`
                            : `<span class="codicon ${isSel ? 'codicon-check' : 'codicon-account'}" style="color: ${isSel ? 'var(--vscode-charts-green)' : 'var(--vscode-charts-orange)'}; flex-shrink: 0;"></span>`;
                        const authorTag = p.author ? `<span style="opacity: 0.5; font-size: 9px; margin-left: 4px;">by ${p.author}</span>` : '';

                        itemsHtml += `
                            <div class="custom-menu-item p-menu-item" data-pid="${p.id}" style="padding: 5px 12px; display: flex; align-items: flex-start; gap: 8px; cursor: pointer; ${isSel ? 'font-weight: bold; background: var(--vscode-list-activeSelectionBackground);' : ''}">
                                ${iconHtml}
                                <div style="flex: 1; min-width: 0;">
                                    <div style="font-size: 11.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--vscode-foreground);">${p.name}${authorTag}</div>
                                    ${p.description ? `<div style="font-size: 10px; opacity: 0.65; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; line-height: 1.3;">${p.description}</div>` : ''}
                                </div>
                            </div>
                        `;
                    });
                });
            }

            itemsHtml += `</div>
                <div class="custom-menu-item manage-p-item" style="border-top: 1px solid var(--vscode-menu-separatorBackground); padding: 8px 12px; display: flex; align-items: center; gap: 8px; font-weight: 600; font-size: 11px; cursor: pointer;">
                    <span class="codicon codicon-add"></span> <span>Create / Customize Personality...</span>
                </div>
            `;

            menu.innerHTML = itemsHtml;

            // Wire search input
            const searchInput = menu.querySelector('#hud-p-search') as HTMLInputElement;
            if (searchInput) {
                searchInput.oninput = (e: Event) => {
                    e.stopPropagation();
                    renderMenu(searchInput.value);
                    const freshInput = menu.querySelector('#hud-p-search') as HTMLInputElement;
                    if (freshInput) {
                        freshInput.focus();
                        freshInput.setSelectionRange(freshInput.value.length, freshInput.value.length);
                    }
                };
                searchInput.onclick = (e: MouseEvent) => e.stopPropagation();
                searchInput.onkeydown = (e: KeyboardEvent) => e.stopPropagation();
            }

            // Wire item clicks
            menu.querySelectorAll('.p-menu-item').forEach((item: any) => {
                item.onclick = (e: MouseEvent) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const newPid = item.dataset.pid;
                    if (!newPid) return;
                    state.currentPersonalityId = newPid;
                    if (dom.personalitySelector) {
                        dom.personalitySelector.value = newPid;
                    }
                    vscode.postMessage({ command: 'updateDiscussionPersonality', personalityId: newPid });
                    menu.classList.remove('visible');
                    updateBadges();
                };
            });

            // Wire customize / builder item
            const manageItem = menu.querySelector('.manage-p-item') as HTMLElement;
            if (manageItem) {
                manageItem.onclick = (e: MouseEvent) => {
                    e.preventDefault();
                    e.stopPropagation();
                    menu.classList.remove('visible');
                    vscode.postMessage({
                        command: 'executeLollmsCommand',
                        details: { command: 'lollms-vs-coder.createPersonality' }
                    });
                };
            }
        };

        renderMenu();

        badge.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            const isOpening = !menu.classList.contains('visible');
            document.querySelectorAll('.custom-menu').forEach(m => m.classList.remove('visible'));
            if (isOpening) {
                renderMenu('');
                const adjustFn = (window as any).adjustMenuPosition || ((trig: HTMLElement, mn: HTMLElement) => {
                    mn.style.top = '100%';
                    mn.style.bottom = 'auto';
                });
                adjustFn(badge, menu);
                menu.classList.add('visible');
                setTimeout(() => {
                    (menu.querySelector('#hud-p-search') as HTMLInputElement)?.focus();
                }, 50);
            }
        };
    }

    public static bindResponseProfileMenu(wrapper: HTMLElement, profiles: any[], currentId: string) {
        const badge = wrapper.querySelector('.response-profile-trigger') as HTMLElement;
        const menu = wrapper.querySelector('#profile-menu') as HTMLElement;
        if (!badge || !menu) return;

        let menuHtml = profiles.map(p => {
            const isSel = p.id === currentId;
            const icon = isSel ? 'codicon-check' : 'codicon-circle-outline';
            return `<div class="custom-menu-item profile-sel-item" data-id="${p.id}"><span class="codicon ${icon}"></span> ${p.name}</div>`;
        }).join('');

        menuHtml += `
            <div class="custom-menu-item configure-styles-item" style="border-top: 1px solid var(--vscode-menu-separatorBackground); margin-top: 4px; padding-top: 8px;">
                <span class="codicon codicon-settings"></span> Configure Styles...
            </div>`;

        menu.innerHTML = menuHtml;

        // Bind Actions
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

        menu.querySelectorAll('.profile-sel-item').forEach((item: any) => {
            item.onclick = (e: MouseEvent) => {
                e.preventDefault();
                e.stopPropagation();
                vscode.postMessage({ 
                    command: 'updateDiscussionCapabilitiesPartial', 
                    partial: { responseProfileId: item.dataset.id } 
                });
                menu.classList.remove('visible');
            };
        });

        const config = menu.querySelector('.configure-styles-item') as HTMLElement;
        if (config) {
            config.onclick = (e) => {
                e.stopPropagation();
                if (dom.discussionToolsModal) {
                    dom.discussionToolsModal.classList.add('visible');
                    renderProfilesInModal();
                }
                menu.classList.remove('visible');
            };
        }

        badge.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            const isOpening = !menu.classList.contains('visible');
            document.querySelectorAll('.custom-menu').forEach(m => m.classList.remove('visible'));
            if (isOpening) {
                adjustMenuPosition(badge, menu);
                menu.classList.add('visible');
            }
        };
    }

    public static bindOptionsHubMenu(group: HTMLElement, caps: any, wasVisible: boolean = false) {
        const badge = group.querySelector('.hud-options-trigger') as HTMLElement;
        const menu = group.querySelector('#hud-options-menu') as HTMLElement;
        if (!badge || !menu) return;

        const isAgent = caps.agentMode === true;
        const toolsList = [
            { label: 'Auto Mode', key: 'autoExecuteTools', assistantOnly: true },
            { label: 'Sparse Mode (KV Cache)', key: 'sparseMode', assistantOnly: false },
            { label: 'SPARQL Engine', key: 'sparqlEnabled', assistantOnly: false },
            { label: 'GREP Indexer', key: 'grepEnabled', assistantOnly: false },
            { label: 'Peek Files', key: 'peekEnabled', assistantOnly: false },
            { label: 'Web Research', key: 'webSearch', assistantOnly: false },
            { label: 'Memory Tiers', key: 'projectMemoryEnabled', assistantOnly: false },
            { label: 'Skills Library', key: 'autoSkillMode', assistantOnly: false }
        ].filter(o => !isAgent || !o.assistantOnly);

        const protocolsList = [
            { label: 'Debug Protocol', key: 'debugMode', assistantOnly: false },
            { label: 'Verifier Protocol', key: 'verifierMode', assistantOnly: false },
            { label: 'Test Protocol', key: 'testMode', assistantOnly: false },
            { label: 'Docs Protocol', key: 'documentationMode', assistantOnly: false },
            { label: 'Git Integration', key: 'gitAutoWorkflow', assistantOnly: false },
            { label: 'Native Tool Calling', key: 'nativeToolCallingExplicit', assistantOnly: false },
            { label: 'Multi-Agent (Herd)', key: 'herdMode', assistantOnly: true }
        ].filter(o => !isAgent || !o.assistantOnly);

        const renderOptRow = (opt: { label: string; key: string }) => {
            const checked =                             opt.key === 'autoExecuteTools' ? caps.autoExecuteTools === true :
                            opt.key === 'sparseMode' ? caps.sparseMode === true :
                            opt.key === 'sparqlEnabled' ? caps.sparqlEnabled !== false :
                            opt.key === 'grepEnabled' ? caps.grepEnabled !== false :
                            opt.key === 'peekEnabled' ? caps.peekEnabled === true :
                            opt.key === 'projectMemoryEnabled' ? caps.projectMemoryEnabled !== false :
                            // Tri-state: shows the *effective* format until the user explicitly overrides it.
                            opt.key === 'nativeToolCallingExplicit' ? (caps.nativeToolCallingExplicit === undefined ? caps.nativeToolCalling === true : caps.nativeToolCallingExplicit === true) :
                            !!(caps as any)[opt.key];

            return `
            <div class="hud-opt-row" style="display: flex; align-items: center; justify-content: space-between; gap: 15px; padding: 4px 6px; border-radius: 4px; font-size: 12px; cursor: pointer;">
                <div style="display: flex; align-items: center; gap: 8px; opacity: 0.9; user-select: none;">
                    <span class="hud-opt-icon" style="display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;flex-shrink:0;opacity:0.9;">${renderHudOptIcon(opt.key)}</span>
                    <span>${opt.label}</span>
                </div>
                <label class="switch" style="width: 28px; height: 16px; margin: 0; flex-shrink: 0; cursor: pointer;">
                    <input type="checkbox" data-key="${opt.key}" ${checked ? 'checked' : ''} style="margin: 0; cursor: pointer;">
                    <span class="slider" style="border-radius: 16px;"></span>
                </label>
            </div>`;
        };


        menu.innerHTML = `
            <div style="font-size: 10px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.5px; opacity: 0.6; padding: 2px 6px;">Tools</div>
            ${toolsList.map(renderOptRow).join('')}
            <div style="height: 1px; background: var(--vscode-menu-separatorBackground); margin: 4px 0;"></div>
            <div style="font-size: 10px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.5px; opacity: 0.6; padding: 2px 6px;">Protocols</div>
            ${protocolsList.map(renderOptRow).join('')}
        `;

        // Clicking the whole row toggles the checkbox
        menu.querySelectorAll('.hud-opt-row').forEach((row: any) => {
            row.onclick = (e: MouseEvent) => {
                const target = e.target as HTMLElement;
                if (target.tagName === 'INPUT') return;
                e.preventDefault();
                e.stopPropagation();
                const cb = row.querySelector('input[type="checkbox"]') as HTMLInputElement;
                if (cb) {
                    cb.checked = !cb.checked;
                    cb.dispatchEvent(new Event('change', { bubbles: true }));
                }
            };
        });

        // Bind direct change handlers sending the exact isChecked boolean state
        menu.querySelectorAll('input[type="checkbox"]').forEach((cb: any) => {
            cb.onchange = (e: Event) => {
                e.stopPropagation();
                const key = cb.dataset.key;
                const isChecked = cb.checked;


                if (key === 'autoExecuteTools') {
                    if (state.capabilities) {
                        state.capabilities.autoExecuteTools = isChecked;
                        state.capabilities.autoApply = isChecked;
                        (state.capabilities as any).autoMode = isChecked;
                    }
                    vscode.postMessage({
                        command: 'updateDiscussionCapabilitiesPartial',
                        partial: { autoExecuteTools: isChecked, autoApply: isChecked, autoMode: isChecked }
                    });
                    const capInput = document.getElementById('cap-autoExecuteTools') as HTMLInputElement;
                    if (capInput) capInput.checked = isChecked;
                    const capApply = document.getElementById('cap-autoApply') as HTMLInputElement;
                    if (capApply) capApply.checked = isChecked;
                    updateBadges();
                    return;
                }

                const partialUpdate: any = { [key]: isChecked };
                if (state.capabilities) {
                    (state.capabilities as any)[key] = isChecked;
                    if (key === 'verifierMode' && isChecked) {
                        state.capabilities.allowCodeExecution = true;
                        partialUpdate.allowCodeExecution = true;
                    }
                    if (key === 'allowCodeExecution' && !isChecked) {
                        state.capabilities.autoExecuteCode = false;
                        partialUpdate.autoExecuteCode = false;
                        const anyAutoTools = !!(state.capabilities.autoExecuteScouting || state.capabilities.autoExecuteCode);
                        state.capabilities.autoExecuteTools = anyAutoTools;
                        (state.capabilities as any).autoMode = anyAutoTools || !!state.capabilities.autoApply || !!state.capabilities.requireExplicitEndTag;
                        partialUpdate.autoExecuteTools = state.capabilities.autoExecuteTools;
                        partialUpdate.autoMode = (state.capabilities as any).autoMode;
                    }
                } else if (key === 'allowCodeExecution' && !isChecked) {
                    partialUpdate.autoExecuteCode = false;
                }

                vscode.postMessage({
                    command: 'updateDiscussionCapabilitiesPartial',
                    partial: partialUpdate
                });
                if (key === 'sparseMode' || key === 'allowCodeExecution' || key === 'verifierMode' || key === 'multiAgentMode' || key === 'nativeToolCallingExplicit') {
                    updateBadges();
                }
            };
        });


        menu.onclick = (e) => {
            e.stopPropagation();
        };

        if (wasVisible) {
            menu.classList.add('visible');
        }

        badge.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            const isOpening = !menu.classList.contains('visible');
            document.querySelectorAll('.custom-menu').forEach(m => m.classList.remove('visible'));
            if (isOpening) {
                adjustMenuPosition(badge, menu);
                menu.classList.add('visible');
            }
        };
    }



    public static bindAgentSecurityMenu(wrapper: HTMLElement, currentLevel: 'strict' | 'guarded' | 'relaxed', mutationCount: number) {
        const badge = wrapper.querySelector('#hud-agent-security-badge') as HTMLElement;
        const menu = wrapper.querySelector('#agent-security-menu') as HTMLElement;
        if (!badge || !menu) return;

        const caps: any = state.capabilities || {};
        const allowAll = caps.agentAllowAll === true;
        const unauthorizedAction: 'ask' | 'refuse' = caps.agentUnauthorizedAction === 'refuse' ? 'refuse' : 'ask';
        const authorizedFamilies: string[] = Array.isArray(caps.agentAuthorizedFamilies) ? caps.agentAuthorizedFamilies : [];

        const families: Array<{ id: string; label: string; desc: string }> = [
            { id: 'workspace_escape', label: 'Workspace Escape', desc: 'Paths outside workspace (.., ~, $HOME)' },
            { id: 'network_access', label: 'Network & Web', desc: 'External HTTP/socket, curl, wget, installs' },
            { id: 'destructive_fs', label: 'Destructive FS', desc: 'rm, del, rmdir, shutil.rmtree, unlink' },
            { id: 'git_destructive', label: 'Git Destructive', desc: 'push -f, reset --hard, clean -fd, .git/' },
            { id: 'process_spawn', label: 'Process Spawn', desc: 'Subprocesses from scripts (subprocess, exec)' },
            { id: 'secrets_env', label: 'Secrets & Env', desc: 'Reading .env, SSH/AWS keys, os.environ' },
            { id: 'dynamic_obfuscated', label: 'Dynamic / Obfuscated', desc: 'Base64 decode+exec, iex, new Function()' },
            { id: 'system_admin', label: 'System & Internal', desc: 'Disk format, fork bombs, .lollms state' }
        ];

        const levels: Array<{ id: 'strict' | 'guarded' | 'relaxed'; label: string; desc: string }> = [
            { id: 'strict', label: 'Strict Guard', desc: 'Confirm commands, deletes, moves & overwrites' },
            { id: 'guarded', label: 'Guarded (Recommended)', desc: 'Block destruction, snapshot writes, confirm shrinks' },
            { id: 'relaxed', label: 'Relaxed (Git-Isolated)', desc: 'Hard-blocks & snapshots only' }
        ];

        menu.innerHTML = `
            <div style="padding: 6px 12px; font-size: 9.5px; font-weight: 800; text-transform: uppercase; opacity: 0.7; border-bottom: 1px solid var(--vscode-menu-separatorBackground);">
                Execution &amp; Security Guards
            </div>
            <div class="custom-menu-item sec-allow-all-row" style="justify-content: space-between; gap: 10px; background: ${allowAll ? 'rgba(229, 20, 0, 0.2)' : 'transparent'}; border-bottom: 1px solid var(--vscode-menu-separatorBackground);">
                <div style="display:flex; flex-direction:column; gap:1px;">
                    <span style="font-weight: 800; color: ${allowAll ? 'var(--vscode-charts-red, #e51400)' : 'inherit'};">Allow All (Danger Zone)</span>
                    <span style="font-size: 9.5px; opacity: 0.75;">Full machine control without asking</span>
                </div>
                <label class="switch" style="width:28px; height:16px; margin:0; flex-shrink:0;">
                    <input type="checkbox" id="sec-allow-all-toggle" ${allowAll ? 'checked' : ''}>
                    <span class="slider" style="border-radius:16px;"></span>
                </label>
            </div>
            <div class="custom-menu-item sec-unauth-policy-row" style="justify-content: space-between; gap: 10px; border-bottom: 1px solid var(--vscode-menu-separatorBackground);">
                <div style="display:flex; flex-direction:column; gap:1px;">
                    <span style="font-weight: 700;">Non-Authorized Families</span>
                    <span style="font-size: 9.5px; opacity: 0.75;">${unauthorizedAction === 'refuse' ? 'Refuse automatically' : 'Ask user for confirmation'}</span>
                </div>
                <button type="button" id="sec-unauth-policy-btn" class="code-action-btn secondary-btn" style="height:22px; font-size:10px; padding:0 8px;">
                    ${unauthorizedAction === 'refuse' ? 'Refuse Auto' : 'Ask User'}
                </button>
            </div>
            <div style="padding: 5px 12px 2px 12px; font-size: 9.5px; font-weight: 800; text-transform: uppercase; opacity: 0.65;">
                Authorized Families (No Prompt)
            </div>
            ${families.map(f => {
                const checked = allowAll || authorizedFamilies.includes(f.id);
                return `
                <div class="custom-menu-item sec-family-row" data-family="${f.id}" style="justify-content: space-between; gap: 8px; padding: 4px 12px; ${allowAll ? 'opacity:0.65;' : ''}">
                    <div style="display:flex; flex-direction:column; min-width:0;">
                        <span style="font-size: 11px; font-weight: 600;">${f.label}</span>
                        <span style="font-size: 9px; opacity: 0.65; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${f.desc}</span>
                    </div>
                    <input type="checkbox" class="sec-family-check" data-family="${f.id}" ${checked ? 'checked' : ''} ${allowAll ? 'disabled' : ''} style="margin:0; cursor:pointer;">
                </div>`;
            }).join('')}
            <div style="height: 1px; background: var(--vscode-menu-separatorBackground); margin: 4px 0;"></div>
            ${levels.map(l => `
                <div class="custom-menu-item sec-level-opt" data-level="${l.id}" style="flex-direction: column; align-items: flex-start; gap: 2px; ${l.id === currentLevel ? 'font-weight:bold; background: var(--vscode-list-activeSelectionBackground);' : ''}">
                    <div style="display:flex; align-items:center; gap:6px; width:100%;">
                        <span class="codicon ${l.id === currentLevel ? 'codicon-check' : 'codicon-circle-outline'}"></span>
                        <span>${l.label}</span>
                    </div>
                </div>
            `).join('')}
            <div style="height: 1px; background: var(--vscode-menu-separatorBackground); margin: 4px 0;"></div>
            <div class="custom-menu-item sec-action-opt" data-action="checkpoint">
                <span class="codicon codicon-git-commit" style="color: var(--vscode-charts-blue);"></span>
                <span>Create Git Checkpoint Now</span>
            </div>
            <div class="custom-menu-item sec-action-opt" data-action="rollback" data-scope="last" style="${mutationCount === 0 ? 'opacity:0.45; pointer-events:none;' : ''}">
                <span class="codicon codicon-discard" style="color: var(--vscode-charts-orange);"></span>
                <span>Revert Last Mutation</span>
            </div>
            <div class="custom-menu-item sec-action-opt" data-action="rollback" data-scope="all" style="${mutationCount === 0 ? 'opacity:0.45; pointer-events:none;' : ''}">
                <span class="codicon codicon-history" style="color: var(--vscode-charts-red);"></span>
                <span>Rollback All Agent Mutations (${mutationCount})</span>
            </div>
            <div class="custom-menu-item sec-action-opt" data-action="view_log">
                <span class="codicon codicon-output"></span>
                <span>View Security Audit Log</span>
            </div>
        `;

        menu.onclick = (e) => e.stopPropagation();

        const allowAllCb = menu.querySelector('#sec-allow-all-toggle') as HTMLInputElement | null;
        if (allowAllCb) {
            allowAllCb.onchange = (e) => {
                e.stopPropagation();
                const nextAllowAll = allowAllCb.checked;
                if (state.capabilities) state.capabilities.agentAllowAll = nextAllowAll;
                vscode.postMessage({
                    command: 'updateDiscussionCapabilitiesPartial',
                    partial: { agentAllowAll: nextAllowAll }
                });
                updateBadges();
            };
        }

        const unauthBtn = menu.querySelector('#sec-unauth-policy-btn') as HTMLElement | null;
        if (unauthBtn) {
            unauthBtn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                const nextPolicy = unauthorizedAction === 'refuse' ? 'ask' : 'refuse';
                if (state.capabilities) state.capabilities.agentUnauthorizedAction = nextPolicy;
                vscode.postMessage({
                    command: 'updateDiscussionCapabilitiesPartial',
                    partial: { agentUnauthorizedAction: nextPolicy }
                });
                updateBadges();
            };
        }

        menu.querySelectorAll('.sec-family-row').forEach((row: any) => {
            row.onclick = (e: MouseEvent) => {
                if ((e.target as HTMLElement).tagName === 'INPUT') return;
                e.preventDefault();
                e.stopPropagation();
                const cb = row.querySelector('.sec-family-check') as HTMLInputElement | null;
                if (cb && !cb.disabled) {
                    cb.checked = !cb.checked;
                    cb.dispatchEvent(new Event('change', { bubbles: true }));
                }
            };
        });

        menu.querySelectorAll('.sec-family-check').forEach((cb: any) => {
            cb.onchange = (e: Event) => {
                e.stopPropagation();
                const fam = cb.dataset.family;
                if (!fam) return;
                const current = new Set<string>(Array.isArray(state.capabilities?.agentAuthorizedFamilies) ? state.capabilities!.agentAuthorizedFamilies! : []);
                if (cb.checked) current.add(fam);
                else current.delete(fam);
                const nextList = Array.from(current);
                if (state.capabilities) state.capabilities.agentAuthorizedFamilies = nextList;
                vscode.postMessage({
                    command: 'updateDiscussionCapabilitiesPartial',
                    partial: { agentAuthorizedFamilies: nextList }
                });
                updateBadges();
            };
        });

        menu.querySelectorAll('.sec-level-opt').forEach((item: any) => {
            item.onclick = (e: MouseEvent) => {
                e.preventDefault();
                e.stopPropagation();
                const level = item.dataset.level as 'strict' | 'guarded' | 'relaxed';
                if (state.capabilities) {
                    state.capabilities.agentSecurityLevel = level;
                }
                vscode.postMessage({ command: 'agentSecurityAction', action: 'set_level', level });
                menu.classList.remove('visible');
                updateBadges();
            };
        });

        menu.querySelectorAll('.sec-action-opt').forEach((item: any) => {
            item.onclick = (e: MouseEvent) => {
                e.preventDefault();
                e.stopPropagation();
                vscode.postMessage({
                    command: 'agentSecurityAction',
                    action: item.dataset.action,
                    scope: item.dataset.scope
                });
                menu.classList.remove('visible');
            };
        });

        badge.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            const isOpening = !menu.classList.contains('visible');
            document.querySelectorAll('.custom-menu').forEach(m => m.classList.remove('visible'));
            if (isOpening) {
                adjustMenuPosition(badge, menu);
                menu.classList.add('visible');
            }
        };
    }

    public static bindGitMenu(group: HTMLElement) {
        const badge = group.querySelector('.git-badge-trigger') as HTMLElement;
        const menu = group.querySelector('#git-badge-menu') as HTMLElement;
        if (!badge || !menu) return;

        menu.innerHTML = `
            <div class="custom-menu-item git-opt" data-action="branch"><span class="codicon codicon-git-branch"></span> New Branch</div>
            <div class="custom-menu-item git-opt" data-action="switch"><span class="codicon codicon-arrow-swap"></span> Switch Branch</div>
            <div class="custom-menu-item git-opt" data-action="commit"><span class="codicon codicon-check"></span> Commit</div>
            <div class="custom-menu-item git-opt" data-action="merge"><span class="codicon codicon-git-merge"></span> Fuse Branch</div>
            <div class="custom-menu-item git-opt" data-action="revert"><span class="codicon codicon-history"></span> Revert / Motion</div>
        `;

        if (state.lastCommitHash) {
            const last = state.lastCommitHash;
            const copy = document.createElement('div');
            copy.className = 'custom-menu-item';
            copy.style.borderTop = '1px solid var(--vscode-menu-separatorBackground)';
            copy.innerHTML = `<span class="codicon codicon-copy"></span> Copy Last Hash (${last.substring(0,7)})`;
            copy.onclick = () => {
                vscode.postMessage({ command: 'copyToClipboard', text: last });
            };
            menu.appendChild(copy);
        }

        menu.querySelectorAll('.git-opt').forEach((item: any) => {
            item.onclick = (e: MouseEvent) => {
                e.stopPropagation();
                const act = item.dataset.action;
                if (act === 'commit') vscode.postMessage({ command: 'requestCommitStaging' });
                else if (act === 'revert') vscode.postMessage({ command: 'requestGitHistory' });
                else if (act === 'branch') vscode.postMessage({ command: 'executeLollmsCommand', details: { command: 'lollms-vs-coder.createGitBranch', params: {} } });
                else if (act === 'switch') vscode.postMessage({ command: 'openGitWorkflowMenu' });
                else if (act === 'merge') vscode.postMessage({ command: 'executeLollmsCommand', details: { command: 'lollms-vs-coder.mergeGitBranch', params: {} } });
                menu.classList.remove('visible');
            };
        });

        badge.onclick = (e) => {
            e.stopPropagation();
            const isOpening = !menu.classList.contains('visible');
            document.querySelectorAll('.custom-menu').forEach(m => m.classList.remove('visible'));
            if (isOpening) {
                adjustMenuPosition(badge, menu);
                menu.classList.add('visible');
            }
        };
    }
}

export function updateBadges() {
    const container = document.getElementById('active-badges');

    if (!container) {
        console.log("[Lollms Debug] updateBadges deferred: active-badges container not yet present in DOM.");
        // Bound the retry loop so a disposed/unmounted panel cannot spin forever
        const retries = ((window as any)._badgeRetryCount || 0) + 1;
        (window as any)._badgeRetryCount = retries;
        if (retries <= 50 && !(window as any)._badgeRetryTimeout) {
            (window as any)._badgeRetryTimeout = setTimeout(() => {
                (window as any)._badgeRetryTimeout = null;
                updateBadges();
            }, 100);
        } else if (retries > 50) {
            console.warn("[Lollms Debug] updateBadges stopped retrying: active-badges container never appeared.");
        }
        return;
    }
    (window as any)._badgeRetryCount = 0;

    // Defensive Guard: If capabilities are not ready yet, supply fallback defaults instead of returning early and hanging
    if (!state.capabilities) {
        console.log("[Lollms Debug] updateBadges: using fallback empty capabilities for early rendering.");
        state.capabilities = {
            generationFormats: { fullFile: true, diff: true, aider: true },
            autoApply: false,
            autoFix: false,
            autoBranch: false,
            maxFixRetries: 3,
            autoSkillMode: false,
            autoToolMode: false,
            disableProjectContext: false,
            thinkingMode: false,
            forceFullCode: false,
            allowedFormats: { fullFile: true, insert: true, replace: true, delete: true },
            responseProfileId: 'balanced',
            language: 'auto',
            voice: '',
            explainCode: false,
            addPedagogicalInstruction: false,
            forceFullCodePath: false,
            fileRename: false,
            fileDelete: false,
            fileSelect: false,
            fileReset: false,
            imageGen: false,
            enableImages: false,
            enableTTS: false,
            enableSTT: false,
            useImageModeForDocs: false,
            webSearch: false,
            distillWebResults: false,
            antiPromptInjection: false,
            searchInCacheFirst: false,
            clipboardInsertRole: 'user',
            searchSources: { google: false, arxiv: false, wikipedia: false, stackoverflow: false, youtube: false, github: false },
            gitWorkflow: false,
            herdMode: false,
            herdParallelGeneration: false,
            herdPreAnswerCount: 1,
            herdPostAnswerCount: 1,
            agentMode: false,
            debugMode: false,
            verifierMode: false,
            testMode: false,

            maxDebugSteps: 10,
            contextAggression: 'respect',
            tokenEconomyMode: false,
            projectMemoryEnabled: true,
            enableMaxTokens: false,
            maxTokens: 4096,
            ttftTimeout: 180000,
            interTokenTimeout: 10000,
            contextGovernorThreshold: 95,
            contextGovernorTargetThreshold: 70,
            contextGovernorMaxRounds: 10
        };
    }

    const caps: any = state.capabilities;
    const wasModelMenuOpen = document.getElementById('hud-model-menu')?.classList.contains('visible') || false;
    const wasOptionsMenuOpen = document.getElementById('hud-options-menu')?.classList.contains('visible') || false;
    const wasAutoMenuOpen = document.getElementById('hud-auto-menu')?.classList.contains('visible') || false;
    const badgeRenderSeq = ((window as any).__hudBadgeRenderSeq = ((window as any).__hudBadgeRenderSeq || 0) + 1);

    container.innerHTML = '';

    document.body.classList.remove('agent-mode-active');
    document.body.classList.toggle('agent-danger-zone', caps.agentAllowAll === true);

    // EMBEDDED AGENT MODE: the HUD is NEVER hidden in any mode.
    // Agent mode is a behavioral capability flag only — the fused context dashboard,
    // composer, and all HUD chrome stay visible and identical.
    const chatHud = document.getElementById('fused-context-dashboard');
    if (chatHud) {
        chatHud.style.display = 'block';
    }

    // --- INFRASTRUCTURE BADGE GROUP ---
    const infraGroup = document.createElement('div');
    infraGroup.className = 'badge-group';
    container.appendChild(infraGroup);

    // Render & Bind Model Selector Badge (Directly in HUD)
    const currentModelName = state.currentModelName || (dom.modelSelector ? dom.modelSelector.value : '') || 'Default Model';
    const modelsList = ((state as any).models && (state as any).models.length > 0)
        ? (state as any).models
        : Array.from(dom.modelSelector ? dom.modelSelector.options : []).map((opt: any) => ({
            id: opt.value,
            hasVision: opt.dataset?.hasVision === 'true'
        })).filter(m => m.id);

    const modelSlot = document.createElement('div');
    modelSlot.style.display = 'contents';
    infraGroup.appendChild(modelSlot);

    import('./messageRenderer.js').then(module => {
        if (badgeRenderSeq !== (window as any).__hudBadgeRenderSeq || !modelSlot.isConnected) return;
        const tempDiv = document.createElement('div');
        tempDiv.innerHTML = module.ContextPresenter.renderModelSelectorBadge(currentModelName, modelsList);
        const badgeWrapper = tempDiv.firstElementChild as HTMLElement;
        module.ContextBinder.bindModelMenu(badgeWrapper, modelsList, currentModelName, wasModelMenuOpen);
        modelSlot.replaceChildren(badgeWrapper);
    });

    // Render & Bind Personality (GUARANTEED VISIBILITY in top HUD bar)
    const personaList = (state.personalities && state.personalities.length > 0)
        ? state.personalities
        : [
            { id: 'default_coder', name: 'Lollms Coder (Default)', category: 'Software Engineering', description: 'Elite Software Engineer & Architect' },
            { id: 'senior_architect', name: 'Senior Architect', category: 'Architecture & Design', description: 'Focuses on system design and modularity' },
            { id: 'minimalist_coder', name: 'Minimalist Coder', category: 'Software Engineering', description: 'Code-first solutions with minimal prose' }
          ];

    const currentPId = state.currentPersonalityId || 'default_coder';
    const currentP = personaList.find(p => p && p.id === currentPId) || personaList[0];

    if (currentP) {
        const div = document.createElement('div');
        div.innerHTML = BadgesPresenter.renderPersonalityBadge(currentP.name, currentP.icon);
        const badgeWrapper = div.firstElementChild as HTMLElement;
        BadgesBinder.bindPersonalityMenu(badgeWrapper, personaList, currentPId);
        infraGroup.appendChild(badgeWrapper);
    }



    const isAgent = false;

    // --- ⚡ COMPOSABLE AUTOMATION & CODE ISSUING ---
    {
        const allowCodeExecution = caps.allowCodeExecution === true;
        const autoApply = caps.autoApply === true;
        const autoApplyDoctrine = caps.autoApplyDoctrine === true || (caps.autoApplyDoctrine !== false && autoApply);
        const allowRequestMoreRounds = caps.allowRequestMoreRounds !== false;
        const requestMoreRoundsCap = Math.max(1, Number(caps.maxRequestMoreRoundsCap) || 3);
        const autoApplyMemories = caps.autoApplyMemories !== false;
        const autoScouting = caps.autoExecuteScouting === true;
        const autoCode = allowCodeExecution && caps.autoExecuteCode === true;
        if (!allowCodeExecution && caps.autoExecuteCode === true) {
            caps.autoExecuteCode = false;
        }
        const requireEndTag = caps.requireExplicitEndTag === true;
        const maxRounds = Math.max(1, Number(caps.autoMaxRounds) || 12);

        const multiAgentActive = caps.multiAgentMode === true;
        const activeCount = [autoApply, autoScouting, autoCode, requireEndTag, multiAgentActive, allowRequestMoreRounds, autoApplyDoctrine || autoApplyMemories].filter(Boolean).length;
        const hasAnyAuto = activeCount > 0;
        const badgeLabel = hasAnyAuto ? `Auto (${activeCount}/6)` : 'Manual Mode';

        const multiAgentSubHtml = multiAgentActive ? `
            <div style="margin: 2px 6px 4px 20px; padding: 6px 8px; border-left: 2px solid var(--vscode-charts-blue); background: rgba(0,0,0,0.12); border-radius: 4px; display: flex; flex-direction: column; gap: 6px; font-size: 11px;">
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
                    <label for="hud-multi-agent-rounds" style="margin: 0; opacity: 0.85;">Sub-Agent Max Rounds</label>
                    <input type="number" id="hud-multi-agent-rounds" min="1" max="20" value="${caps.multiAgentMaxRounds || 5}" style="width: 48px; height: 20px; text-align: center; background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border); border-radius: 4px; font-size: 11px;">
                </div>
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
                    <label for="hud-multi-agent-parallel" style="margin: 0; opacity: 0.85;">Max Parallel Agents</label>
                    <input type="number" id="hud-multi-agent-parallel" min="1" max="8" value="${caps.multiAgentMaxParallel || 3}" style="width: 48px; height: 20px; text-align: center; background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border); border-radius: 4px; font-size: 11px;">
                </div>
                <div class="hud-opt-row" style="display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 2px 0; cursor: pointer;">
                    <span style="opacity: 0.85;">Build Persona On-Site</span>
                    <label class="switch" style="width: 26px; height: 14px; margin: 0; flex-shrink: 0; cursor: pointer;">
                        <input type="checkbox" id="hud-multi-agent-build" ${caps.multiAgentBuildOnSite === true ? 'checked' : ''} style="margin: 0; cursor: pointer;">
                        <span class="slider" style="border-radius: 14px;"></span>
                    </label>
                </div>
            </div>
        ` : '';

        const autoWrapper = document.createElement('div');
        autoWrapper.className = 'badge-wrapper';
        autoWrapper.style.position = 'relative';
        autoWrapper.innerHTML = `
            <span id="hud-auto-menu-badge" class="mode-badge ${hasAnyAuto ? 'active auto-tools' : 'inactive'} clickable" style="${hasAnyAuto ? 'background-color: var(--vscode-charts-green); color: white; border-color: var(--vscode-charts-green);' : ''}" title="Composable Automation Options (${activeCount}/5 active). Click to configure.">
                <span style="display:inline-flex; align-items:center; margin-right:4px;">${renderHudOptIcon(hasAnyAuto ? 'autoExecuteCode' : '__default', 13)}</span>
                <span class="badge-label">${badgeLabel}</span>
                <span class="codicon codicon-chevron-down" style="font-size: 9px; opacity: 0.85; margin-left: 3px;"></span>
            </span>
            <div id="hud-auto-menu" class="custom-menu ${wasAutoMenuOpen ? 'visible' : ''}" style="min-width: 295px; padding: 8px 10px; gap: 6px;">
                <div style="display:flex; justify-content:space-between; align-items:center; padding-bottom:6px; border-bottom:1px solid var(--vscode-menu-separatorBackground); margin-bottom:2px;">
                    <span style="font-size:10px; font-weight:800; text-transform:uppercase; opacity:0.75;">Composable Automation</span>
                    <div style="display:flex; gap:6px;">
                        <button type="button" id="hud-auto-all-on" style="background:none; border:none; color:var(--vscode-textLink-foreground); font-size:10px; font-weight:700; cursor:pointer; padding:0;">All On</button>
                        <span style="opacity:0.3;">|</span>
                        <button type="button" id="hud-auto-all-off" style="background:none; border:none; color:var(--vscode-errorForeground); font-size:10px; font-weight:700; cursor:pointer; padding:0;">All Off</button>
                    </div>
                </div>
                <div class="hud-opt-row hud-auto-opt-row" data-key="autoApply" style="display:flex; align-items:center; justify-content:space-between; gap:12px; padding:4px 6px; border-radius:4px; font-size:12px; cursor:pointer;" title="Automatically apply & fix generated <file> patches">
                    <span style="display:flex;align-items:center;gap:8px;opacity:0.9;"><span style="display:inline-flex;align-items:center;width:14px;height:14px;flex-shrink:0;">${renderHudOptIcon('autoApply')}</span><span>Auto-Apply Patches</span></span>
                    <label class="switch" style="width:28px; height:16px; margin:0; flex-shrink:0; cursor:pointer;">
                        <input type="checkbox" data-auto-key="autoApply" ${autoApply ? 'checked' : ''} style="margin:0; cursor:pointer;">
                        <span class="slider" style="border-radius:16px;"></span>
                    </label>
                </div>
                <div class="hud-opt-row hud-auto-opt-row" data-key="autoExecuteScouting" style="display:flex; align-items:center; justify-content:space-between; gap:12px; padding:4px 6px; border-radius:4px; font-size:12px; cursor:pointer;" title="Automatically execute grep, show_symbol, load_structure, unmute_files, sparql">
                    <span style="display:flex;align-items:center;gap:8px;opacity:0.9;"><span style="display:inline-flex;align-items:center;width:14px;height:14px;flex-shrink:0;">${renderHudOptIcon('autoExecuteScouting')}</span><span>Auto-Execute Scouting</span></span>
                    <label class="switch" style="width:28px; height:16px; margin:0; flex-shrink:0; cursor:pointer;">
                        <input type="checkbox" data-auto-key="autoExecuteScouting" ${autoScouting ? 'checked' : ''} style="margin:0; cursor:pointer;">
                        <span class="slider" style="border-radius:16px;"></span>
                    </label>
                </div>
                <div class="hud-opt-row hud-auto-opt-row" data-key="allowCodeExecution" style="display:flex; align-items:center; justify-content:space-between; gap:12px; padding:4px 6px; border-radius:4px; font-size:12px; cursor:pointer;" title="Activate system prompts telling the LLM how to issue <execute_code> blocks">
                    <span style="display:flex;align-items:center;gap:8px;opacity:0.9;"><span style="display:inline-flex;align-items:center;width:14px;height:14px;flex-shrink:0;">${renderHudOptIcon('allowCodeExecution')}</span><span>Allow Code Issuing</span></span>
                    <label class="switch" style="width:28px; height:16px; margin:0; flex-shrink:0; cursor:pointer;">
                        <input type="checkbox" data-auto-key="allowCodeExecution" ${allowCodeExecution ? 'checked' : ''} style="margin:0; cursor:pointer;">
                        <span class="slider" style="border-radius:16px;"></span>
                    </label>
                </div>
                <div class="hud-opt-row hud-auto-opt-row" data-key="autoExecuteCode" style="display:flex; align-items:center; justify-content:space-between; gap:12px; padding:4px 6px 4px 18px; border-radius:4px; font-size:12px; cursor:${allowCodeExecution ? 'pointer' : 'not-allowed'}; opacity:${allowCodeExecution ? '1' : '0.45'};" title="${allowCodeExecution ? 'Auto-run <execute_code> blocks and feed stdout/stderr back to AI' : 'Disabled: turn on Allow Code Issuing first'}">
                    <span style="display:flex;align-items:center;gap:8px;opacity:0.9;"><span style="display:inline-flex;align-items:center;width:14px;height:14px;flex-shrink:0;">${renderHudOptIcon('autoExecuteCode')}</span><span>Auto-Execute Code</span></span>
                    <label class="switch" style="width:28px; height:16px; margin:0; flex-shrink:0; cursor:${allowCodeExecution ? 'pointer' : 'not-allowed'};">
                        <input type="checkbox" data-auto-key="autoExecuteCode" ${autoCode ? 'checked' : ''} ${allowCodeExecution ? '' : 'disabled'} style="margin:0; cursor:${allowCodeExecution ? 'pointer' : 'not-allowed'};">
                        <span class="slider" style="border-radius:16px;"></span>
                    </label>
                </div>
                <div class="hud-opt-row hud-auto-opt-row" data-key="autoApplyDoctrine" style="display:flex; align-items:center; justify-content:space-between; gap:12px; padding:4px 6px; border-radius:4px; font-size:12px; cursor:pointer;" title="Automatically apply &lt;mission_briefing&gt; doctrine updates">
                    <span style="display:flex;align-items:center;gap:8px;opacity:0.9;"><span style="display:inline-flex;align-items:center;width:14px;height:14px;flex-shrink:0;">${renderHudOptIcon('autoApplyDoctrine')}</span><span>Auto-Apply Doctrine</span></span>
                    <label class="switch" style="width:28px; height:16px; margin:0; flex-shrink:0; cursor:pointer;">
                        <input type="checkbox" data-auto-key="autoApplyDoctrine" ${autoApplyDoctrine ? 'checked' : ''} style="margin:0; cursor:pointer;">
                        <span class="slider" style="border-radius:16px;"></span>
                    </label>
                </div>
                <div class="hud-opt-row hud-auto-opt-row" data-key="autoApplyMemories" style="display:flex; align-items:center; justify-content:space-between; gap:12px; padding:4px 6px; border-radius:4px; font-size:12px; cursor:pointer;" title="Automatically persist &lt;project_memory&gt; tags">
                    <span style="display:flex;align-items:center;gap:8px;opacity:0.9;"><span style="display:inline-flex;align-items:center;width:14px;height:14px;flex-shrink:0;">${renderHudOptIcon('autoApplyMemories')}</span><span>Auto-Apply Memories</span></span>
                    <label class="switch" style="width:28px; height:16px; margin:0; flex-shrink:0; cursor:pointer;">
                        <input type="checkbox" data-auto-key="autoApplyMemories" ${autoApplyMemories ? 'checked' : ''} style="margin:0; cursor:pointer;">
                        <span class="slider" style="border-radius:16px;"></span>
                    </label>
                </div>
                <div class="hud-opt-row hud-auto-opt-row" data-key="requireExplicitEndTag" style="display:flex; align-items:center; justify-content:space-between; gap:12px; padding:4px 6px; border-radius:4px; font-size:12px; cursor:pointer;" title="Continue reprompting until AI explicitly returns </end> or </done> (up to Max Rounds)">
                    <span style="display:flex;align-items:center;gap:8px;opacity:0.9;"><span style="display:inline-flex;align-items:center;width:14px;height:14px;flex-shrink:0;">${renderHudOptIcon('requireExplicitEndTag')}</span><span>Require Explicit End Tag</span></span>
                    <label class="switch" style="width:28px; height:16px; margin:0; flex-shrink:0; cursor:pointer;">
                        <input type="checkbox" data-auto-key="requireExplicitEndTag" ${requireEndTag ? 'checked' : ''} style="margin:0; cursor:pointer;">
                        <span class="slider" style="border-radius:16px;"></span>
                    </label>
                </div>
                <div class="hud-opt-row hud-auto-opt-row" data-key="multiAgentMode" style="display:flex; align-items:center; justify-content:space-between; gap:12px; padding:4px 6px; border-radius:4px; font-size:12px; cursor:pointer;" title="Enable delegation: the main agent plans and summons narrow-context sub-agents (scout/writer) that report back">
                    <span style="display:flex;align-items:center;gap:8px;opacity:0.9;"><span style="display:inline-flex;align-items:center;width:14px;height:14px;flex-shrink:0;">${renderHudOptIcon('multiAgentMode')}</span><span>Multi-Agents (Delegation)</span></span>
                    <label class="switch" style="width:28px; height:16px; margin:0; flex-shrink:0; cursor:pointer;">
                        <input type="checkbox" data-auto-key="multiAgentMode" ${caps.multiAgentMode === true ? 'checked' : ''} style="margin:0; cursor:pointer;">
                        <span class="slider" style="border-radius:16px;"></span>
                    </label>
                </div>
                ${multiAgentSubHtml}
                <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; padding:6px 6px 2px 6px; border-top:1px solid var(--vscode-menu-separatorBackground); margin-top:2px; font-size:11px;">
                    <label for="hud-auto-max-rounds" style="margin:0; font-weight:600; opacity:0.85; display:inline-flex; align-items:center; gap:6px;"><span style="display:inline-flex;align-items:center;width:13px;height:13px;">${renderHudOptIcon('maxRounds', 13)}</span><span>Max Rounds</span></label>
                    <input type="number" id="hud-auto-max-rounds" min="1" max="100" value="${maxRounds}" style="width:48px; height:20px; text-align:center; background:var(--vscode-input-background); color:var(--vscode-input-foreground); border:1px solid var(--vscode-input-border); border-radius:4px; font-size:11px;">
                </div>
                <div class="hud-opt-row hud-auto-opt-row" data-key="allowRequestMoreRounds" style="display:flex; align-items:center; justify-content:space-between; gap:12px; padding:4px 6px; border-radius:4px; font-size:12px; cursor:pointer;" title="Allow the model to ask for extra auto-mode rounds via the  marker">
                    <span style="display:flex;align-items:center;gap:8px;opacity:0.9;"><span style="display:inline-flex;align-items:center;width:14px;height:14px;flex-shrink:0;">${renderHudOptIcon('maxRounds')}</span><span>Request More Rounds</span></span>
                    <label class="switch" style="width:28px; height:16px; margin:0; flex-shrink:0; cursor:pointer;">
                        <input type="checkbox" data-auto-key="allowRequestMoreRounds" ${allowRequestMoreRounds ? 'checked' : ''} style="margin:0; cursor:pointer;">
                        <span class="slider" style="border-radius:16px;"></span>
                    </label>
                </div>
                <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; padding:2px 6px 4px 6px; font-size:11px;">
                    <label for="hud-request-more-rounds-cap" style="margin:0; font-weight:600; opacity:0.85; display:inline-flex; align-items:center; gap:6px;"><span style="display:inline-flex;align-items:center;width:13px;height:13px;">${renderHudOptIcon('maxRounds', 13)}</span><span>Max Extra Rounds</span></label>
                    <input type="number" id="hud-request-more-rounds-cap" min="1" max="30" value="${requestMoreRoundsCap}" style="width:48px; height:20px; text-align:center; background:var(--vscode-input-background); color:var(--vscode-input-foreground); border:1px solid var(--vscode-input-border); border-radius:4px; font-size:11px;">
                </div>
            </div>
        `;

        const autoBadge = autoWrapper.querySelector('#hud-auto-menu-badge') as HTMLElement;
        const autoMenu = autoWrapper.querySelector('#hud-auto-menu') as HTMLElement;

        if (wasAutoMenuOpen && autoBadge && autoMenu) {
            adjustMenuPosition(autoBadge, autoMenu);
        }

        if (autoBadge && autoMenu) {
            autoBadge.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                const isOpening = !autoMenu.classList.contains('visible');
                document.querySelectorAll('.custom-menu').forEach(m => m.classList.remove('visible'));
                if (isOpening) {
                    adjustMenuPosition(autoBadge, autoMenu);
                    autoMenu.classList.add('visible');
                }
            };
        }

        if (autoMenu) {
            autoMenu.onclick = (e) => e.stopPropagation();

            const syncLegacyAutoFlags = (nextCaps: any) => {
                const anyAutoTools = !!(nextCaps.autoExecuteScouting || nextCaps.autoExecuteCode);
                nextCaps.autoExecuteTools = anyAutoTools;
                (nextCaps as any).autoMode = anyAutoTools || !!nextCaps.autoApply || !!nextCaps.requireExplicitEndTag || !!nextCaps.multiAgentMode;
            };

            autoMenu.querySelectorAll('.hud-auto-opt-row').forEach((row: any) => {
                row.onclick = (e: MouseEvent) => {
                    const target = e.target as HTMLElement;
                    if (target.tagName === 'INPUT') return;
                    e.preventDefault();
                    e.stopPropagation();
                    const cb = row.querySelector('input[type="checkbox"]') as HTMLInputElement;
                    if (cb && !cb.disabled) {
                        cb.checked = !cb.checked;
                        cb.dispatchEvent(new Event('change', { bubbles: true }));
                    }
                };
            });

            autoMenu.querySelectorAll('input[type="checkbox"][data-auto-key]').forEach((cb: any) => {
                cb.onchange = (e: Event) => {
                    e.stopPropagation();
                    const key = cb.dataset.autoKey;
                    const checked = cb.checked;
                    const partial: any = {};

                    if (key === 'allowCodeExecution') {
                        partial.allowCodeExecution = checked;
                        if (!checked) {
                            partial.autoExecuteCode = false;
                        }
                        if (state.capabilities) {
                            state.capabilities.allowCodeExecution = checked;
                            if (!checked) {
                                state.capabilities.autoExecuteCode = false;
                            }
                            syncLegacyAutoFlags(state.capabilities);
                            partial.autoExecuteTools = state.capabilities.autoExecuteTools;
                            partial.autoMode = (state.capabilities as any).autoMode;
                        }
                    } else if (key === 'autoExecuteCode') {
                        if (checked && state.capabilities?.allowCodeExecution !== true) {
                            cb.checked = false;
                            return;
                        }
                        partial.autoExecuteCode = checked;
                        if (state.capabilities) {
                            state.capabilities.autoExecuteCode = checked;
                            syncLegacyAutoFlags(state.capabilities);
                            partial.autoExecuteTools = state.capabilities.autoExecuteTools;
                            partial.autoMode = (state.capabilities as any).autoMode;
                        }
                    } else if (key === 'allowRequestMoreRounds') {
                        partial.allowRequestMoreRounds = checked;
                        if (state.capabilities) state.capabilities.allowRequestMoreRounds = checked;
                    } else if (key === 'requireExplicitEndTag') {
                        partial.requireExplicitEndTag = checked;
                        if (checked) {
                            partial.autoApply = true;
                            partial.autoExecuteScouting = true;
                        }
                        if (state.capabilities) {
                            state.capabilities.requireExplicitEndTag = checked;
                            if (checked) {
                                state.capabilities.autoApply = true;
                                state.capabilities.autoExecuteScouting = true;
                            }
                            syncLegacyAutoFlags(state.capabilities);
                            partial.autoExecuteTools = state.capabilities.autoExecuteTools;
                            partial.autoMode = (state.capabilities as any).autoMode;
                        }
                        if (checked) {
                            const capApply = document.getElementById('cap-autoApply') as HTMLInputElement;
                            if (capApply) capApply.checked = true;
                            const capAutoTools = document.getElementById('cap-autoExecuteTools') as HTMLInputElement;
                            if (capAutoTools) capAutoTools.checked = true;
                        }
                    } else {
                        partial[key] = checked;
                        if (state.capabilities) {
                            (state.capabilities as any)[key] = checked;
                            syncLegacyAutoFlags(state.capabilities);
                            partial.autoExecuteTools = state.capabilities.autoExecuteTools;
                            partial.autoMode = (state.capabilities as any).autoMode;
                        }
                    }

                    vscode.postMessage({
                        command: 'updateDiscussionCapabilitiesPartial',
                        partial
                    });
                    updateBadges();
                };
            });

            const maRoundsInp = autoMenu.querySelector('#hud-multi-agent-rounds') as HTMLInputElement | null;
            if (maRoundsInp) {
                maRoundsInp.onclick = (e) => e.stopPropagation();
                maRoundsInp.onchange = (e) => {
                    e.stopPropagation();
                    const val = Math.max(1, Math.min(20, parseInt(maRoundsInp.value, 10) || 5));
                    maRoundsInp.value = String(val);
                    if (state.capabilities) state.capabilities.multiAgentMaxRounds = val;
                    vscode.postMessage({ command: 'updateDiscussionCapabilitiesPartial', partial: { multiAgentMaxRounds: val } });
                };
            }
            const rmrCapInp = autoMenu.querySelector('#hud-request-more-rounds-cap') as HTMLInputElement | null;
            if (rmrCapInp) {
                rmrCapInp.onclick = (e) => e.stopPropagation();
                rmrCapInp.onchange = (e) => {
                    e.stopPropagation();
                    const val = Math.max(1, Math.min(20, parseInt(rmrCapInp.value, 10) || 3));
                    rmrCapInp.value = String(val);
                    if (state.capabilities) state.capabilities.maxRequestMoreRoundsCap = val;
                    vscode.postMessage({ command: 'updateDiscussionCapabilitiesPartial', partial: { maxRequestMoreRoundsCap: val } });
                };
            }

            const maParallelInp = autoMenu.querySelector('#hud-multi-agent-parallel') as HTMLInputElement | null;
            if (maParallelInp) {
                maParallelInp.onclick = (e) => e.stopPropagation();
                maParallelInp.onchange = (e) => {
                    e.stopPropagation();
                    const val = Math.max(1, Math.min(8, parseInt(maParallelInp.value, 10) || 3));
                    maParallelInp.value = String(val);
                    if (state.capabilities) state.capabilities.multiAgentMaxParallel = val;
                    vscode.postMessage({ command: 'updateDiscussionCapabilitiesPartial', partial: { multiAgentMaxParallel: val } });
                };
            }
            const maBuildCb = autoMenu.querySelector('#hud-multi-agent-build') as HTMLInputElement | null;
            if (maBuildCb) {
                maBuildCb.onchange = (e) => {
                    e.stopPropagation();
                    const checked = maBuildCb.checked;
                    if (state.capabilities) state.capabilities.multiAgentBuildOnSite = checked;
                    vscode.postMessage({ command: 'updateDiscussionCapabilitiesPartial', partial: { multiAgentBuildOnSite: checked } });
                };
            }

            const maxRoundsInput = autoMenu.querySelector('#hud-auto-max-rounds') as HTMLInputElement;
            if (maxRoundsInput) {
                maxRoundsInput.onclick = (e) => e.stopPropagation();
                maxRoundsInput.onchange = (e) => {
                    e.stopPropagation();
                    const val = Math.max(1, Math.min(100, parseInt(maxRoundsInput.value, 10) || 12));
                    maxRoundsInput.value = String(val);
                    if (state.capabilities) {
                        state.capabilities.autoMaxRounds = val;
                    }
                    vscode.postMessage({
                        command: 'updateDiscussionCapabilitiesPartial',
                        partial: { autoMaxRounds: val }
                    });
                };
            }

            const setAllAuto = (enable: boolean) => {
                const partial: any = {
                    allowCodeExecution: enable,
                    autoApply: enable,
                    autoApplyDoctrine: enable,
                    autoApplyMemories: enable,
                    autoExecuteScouting: enable,
                    autoExecuteCode: enable,
                    requireExplicitEndTag: enable,
                    autoExecuteTools: enable,
                    multiAgentMode: enable,
                    autoMode: enable
                };
                if (enable) partial.contextGovernorEnabled = true;
                if (state.capabilities) {
                    Object.assign(state.capabilities, partial);
                }
                vscode.postMessage({
                    command: 'updateDiscussionCapabilitiesPartial',
                    partial
                });
                updateBadges();
            };

            const allOnBtn = autoMenu.querySelector('#hud-auto-all-on') as HTMLElement;
            const allOffBtn = autoMenu.querySelector('#hud-auto-all-off') as HTMLElement;
            if (allOnBtn) allOnBtn.onclick = (e) => { e.preventDefault(); e.stopPropagation(); setAllAuto(true); };
            if (allOffBtn) allOffBtn.onclick = (e) => { e.preventDefault(); e.stopPropagation(); setAllAuto(false); };
        }

        infraGroup.appendChild(autoWrapper);
    }

    if (caps.allowCodeExecution === true || caps.agentAllowAll === true) {
        const secLevel: 'strict' | 'guarded' | 'relaxed' = caps.agentSecurityLevel || 'guarded';
        const mutationCount: number = Number(caps.agentMutationCount ?? (state as any).agentMutationCount ?? 0) || 0;
        const allowAll = caps.agentAllowAll === true;
        const authCount = Array.isArray(caps.agentAuthorizedFamilies) ? caps.agentAuthorizedFamilies.length : 0;
        const secDiv = document.createElement('div');
        secDiv.innerHTML = BadgesPresenter.renderAgentSecurityBadge(secLevel, mutationCount, allowAll, authCount);
        const secWrapper = secDiv.firstElementChild as HTMLElement;
        BadgesBinder.bindAgentSecurityMenu(secWrapper, secLevel, mutationCount);
        container.appendChild(secWrapper);
    }

    // --- Auxiliary HUD Options Dropdown Hub (⚙️ 📊 🔍) ---

    const activeIcons: string[] = [];
    if (!isAgent && caps.fastMode === false) activeIcons.push('fastModeOff');
    if (!isAgent && caps.allowCodeExecution === true) activeIcons.push('allowCodeExecution');
    if (!isAgent && (caps.autoExecuteTools === true || (caps as any).autoMode === true)) activeIcons.push('autoExecuteTools');
    if (caps.sparseMode === true) activeIcons.push('sparseMode');
    if (caps.sparqlEnabled !== false) activeIcons.push('sparqlEnabled');
    if (caps.grepEnabled !== false) activeIcons.push('grepEnabled');
    if (caps.peekEnabled === true) activeIcons.push('peekEnabled');
    if (caps.webSearch === true) activeIcons.push('webSearch');
    if (caps.projectMemoryEnabled !== false) activeIcons.push('projectMemoryEnabled');
    if (caps.autoSkillMode === true) activeIcons.push('autoSkillMode');
    if (caps.debugMode === true) activeIcons.push('debugMode');
    if (caps.verifierMode === true) activeIcons.push('verifierMode');
    if (caps.testMode === true) activeIcons.push('testMode');
    if (caps.documentationMode === true) activeIcons.push('documentationMode');
    if (caps.gitAutoWorkflow !== false) activeIcons.push('gitAutoWorkflow');
    if (caps.multiAgentMode === true) activeIcons.push('multiAgentMode');
    if (!isAgent && caps.herdMode === true) activeIcons.push('herdMode');

    const optDiv = document.createElement('div');
    optDiv.innerHTML = BadgesPresenter.renderOptionsHubBadge(activeIcons);
    const optionsParentGroup = optDiv.firstElementChild as HTMLElement;
    BadgesBinder.bindOptionsHubMenu(optionsParentGroup, caps, wasOptionsMenuOpen);
    container.appendChild(optionsParentGroup);

    // --- GIT FLOW DETAILS (Rendered in the Second Line Container alongside Search) ---
    const secondaryGitContainer = document.getElementById('hud-secondary-git-container');
    if (secondaryGitContainer) {
        secondaryGitContainer.innerHTML = '';
        if (caps.gitWorkflow && state.currentBranch) {
            const gitDiv = document.createElement('div');
            gitDiv.innerHTML = BadgesPresenter.renderGitBadge(state.currentBranch);
            const gitWrapper = gitDiv.firstElementChild as HTMLElement;
            BadgesBinder.bindGitMenu(gitWrapper);
            secondaryGitContainer.appendChild(gitWrapper);
        }
    }

    // Initialize capability bindings
    if (dom.capHerdMode) dom.capHerdMode.checked = caps.herdMode || false;
    if (dom.capHerdParallelGeneration) dom.capHerdParallelGeneration.checked = !!caps.herdParallelGeneration;
    if (dom.capHerdRounds) dom.capHerdRounds.value = caps.herdRounds?.toString() || '2';
    if (dom.capProjectMemory) dom.capProjectMemory.checked = caps.projectMemoryEnabled !== false;

    const autoToolsCapCheck = document.getElementById('cap-autoExecuteTools') as HTMLInputElement;
    if (autoToolsCapCheck) autoToolsCapCheck.checked = caps.autoExecuteTools === true;
}

export function syncAgentModeUI(_isActive: boolean): void {
    if (document.body) {
        document.body.classList.remove('agent-mode-active');
    }
    if (state.capabilities) {
        state.capabilities.agentMode = false;
    }
    updateBadges();
    if (state.lastContextData) {
        import('./messageRenderer.js').then(m => {
            m.updateContext();
        }).catch(() => {});
    }
}
(window as any).syncAgentModeUI = syncAgentModeUI;
// Global exposure for events.ts
(window as any).closeProfileEditor = () => {
    const editor = document.getElementById('modal-profile-editor');
    const container = document.getElementById('modal-profiles-container');
    if (editor && container) {
        editor.style.display = 'none';
        container.style.display = 'flex';
    }
};

(window as any).saveProfileFromModal = () => {
    const name = (document.getElementById('modal-p-name') as HTMLInputElement).value;
    const desc = (document.getElementById('modal-p-desc') as HTMLInputElement).value;
    const prefix = (document.getElementById('modal-p-prefix') as HTMLInputElement).value;
    const prompt = (document.getElementById('modal-p-prompt') as HTMLTextAreaElement).value;

    if (!name || !prompt) {
        vscode.postMessage({ command: 'showError', message: 'Name and System Instructions are required.' });
        return;
    }

    const newProfile: any = {
        id: currentEditingProfileIdx === -1 ? `custom_${Date.now()}` : state.profiles[currentEditingProfileIdx].id,
        name,
        description: desc,
        prefix,
        systemPrompt: prompt
    };

    if (currentEditingProfileIdx === -1) {
        state.profiles.push(newProfile);
    } else {
        state.profiles[currentEditingProfileIdx] = newProfile;
    }

    (window as any).closeProfileEditor();
    renderProfilesInModal();
};

/**
 * Renders matched files hierarchy into a tree.
 */
export function renderFileSearchResults(container: HTMLElement, results: any[], query: string) {
    if (!results || results.length === 0) {
        container.innerHTML = '<div style="opacity:0.6; text-align:center; padding: 40px;"><i class="codicon codicon-search-stop" style="font-size:24px; display:block; margin-bottom:10px;"></i>No matches found.</div>';
        return;
    }

    // Prepare highlight terms (AND logic)
    const highlightQuery = query.replace(/ext:\w+/g, '').replace(/[-|]/g, ' ').trim();
    const terms = highlightQuery.split(/\s+/).filter(t => t.length > 1);

    container.innerHTML = results.map(res => {
        let hPath = sanitizer.sanitize(res.path);
        let hSnippet = sanitizer.sanitize(res.snippet);
        
        terms.forEach(t => {
            if (!t) return;
            const escaped = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const reg = new RegExp(`(${escaped})`, 'gi');
            hPath = hPath.replace(reg, '<mark class="search-highlight">$1</mark>');
            hSnippet = hSnippet.replace(reg, '<mark class="search-highlight">$1</mark>');
        });

        const isIncluded = res.isAlreadyIncluded;
        const lineBadge = res.line ? `<span style="opacity:0.5; font-family:monospace; margin-right:8px;">${res.line}:</span>` : '';

        return `
            <div class="search-result-item file-search-item ${isIncluded ? 'already-in-context' : ''}" 
                 data-path="${res.path}" data-was-included="${isIncluded}">
                <div class="search-result-title" style="display:flex; align-items:center; justify-content:space-between;">
                    <div style="display:flex; align-items:center; gap:8px; flex:1; min-width:0;">
                        <input type="checkbox" value="${res.path}" class="file-search-check" 
                            ${isIncluded ? 'checked' : ''} 
                            onclick="event.stopPropagation()">
                        <span class="codicon codicon-file-code" style="color:var(--vscode-symbolIcon-fileForeground);"></span>
                        <span class="title-text" style="overflow:hidden; text-overflow:ellipsis; font-weight:600; font-size: 12px;">${hPath}</span>
                    </div>
                    <div style="display:flex; gap:8px;">
                         ${isIncluded ? '<span class="already-included-badge"><i class="codicon codicon-check"></i> ACTIVE</span>' : `
                            <button class="code-action-btn quick-add-def" title="Add Definitions Only (Save Tokens)" data-path="${res.path}" style="height:18px; font-size:9px; padding:0 5px;">
                                <i class="codicon codicon-symbol-class"></i> DEFS ONLY
                            </button>
                         `}
                    </div>
                </div>
                <div class="search-result-snippet" style="
                    margin: 6px 0 0 24px; 
                    padding: 6px 10px; 
                    background: var(--vscode-textCodeBlock-background); 
                    border-radius: 4px; 
                    font-family: var(--vscode-editor-font-family);
                    font-size: 11px;
                    border: 1px solid var(--vscode-widget-border);
                    white-space: pre-wrap;
                    display: flex;
                ">${lineBadge}<div style="flex:1;">${hSnippet}</div></div>
            </div>
        `;
    }).join('');

    // Logic for the quick "DEFS ONLY" button
    container.querySelectorAll('.quick-add-def').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const path = (btn as HTMLElement).dataset.path;
            // Send command with empty first arg (uri) and path in the array arg (uris)
            vscode.postMessage({ command: 'executeLollmsCommand', details: { command: 'lollms-vs-coder.setContextDefinitionsOnly', params: [null, [{ path: path, scheme: 'file' }]] }});
            btn.innerHTML = '<i class="codicon codicon-check"></i> ADDED';
            btn.classList.add('applied');
        });
    });

    // Toggle checkboxes on row click
    container.querySelectorAll('.file-search-item').forEach(item => {
        item.addEventListener('click', (e) => {
            if ((e.target as HTMLElement).tagName === 'INPUT' || (e.target as HTMLElement).closest('button')) return;
            const cb = item.querySelector('.file-search-check') as HTMLInputElement;
            cb.checked = !cb.checked;
            item.classList.toggle('selected', cb.checked);
        });
    });
}
/** @deprecated Use renderFileSearchResults for list view */
export function renderFileSearchTree(container: HTMLElement, files: string[]) {
    if (!files || files.length === 0) {
        container.innerHTML = '<div style="opacity:0.6; text-align:center; padding: 20px;">No files match your query.</div>';
        return;
    }

    // Build the nested tree object
    const root: any = { children: {} };
    files.forEach(f => {
        const parts = f.split(/[\\/]/);
        let current = root;
        parts.forEach((part, i) => {
            if (!current.children[part]) {
                current.children[part] = { 
                    name: part, 
                    path: parts.slice(0, i + 1).join('/'),
                    children: {}, 
                    isFile: i === parts.length - 1 
                };
            }
            current = current.children[part];
        });
    });

    const renderNode = (node: any, parentElement: HTMLElement) => {
        const sortedKeys = Object.keys(node.children).sort((a, b) => {
            const nodeA = node.children[a];
            const nodeB = node.children[b];
            if (nodeA.isFile !== nodeB.isFile) return nodeA.isFile ? 1 : -1;
            return a.localeCompare(b);
        });

        const ul = document.createElement('ul');
        ul.className = 'skills-tree-list'; // Reuse existing tree styles
        ul.style.paddingLeft = '16px';

        sortedKeys.forEach(key => {
            const child = node.children[key];
            const li = document.createElement('li');
            li.className = 'skills-tree-item';
            li.style.listStyle = 'none';

            if (child.isFile) {
                li.innerHTML = `
                    <div class="skill-node">
                        <input type="checkbox" value="${child.path}" class="file-search-check" id="search-f-${child.path}">
                        <label for="search-f-${child.path}" style="font-size: 12px; cursor: pointer;">
                            <span class="codicon codicon-file"></span> ${child.name}
                        </label>
                    </div>`;
            } else {
                const details = document.createElement('details');
                details.open = true;
                const summary = document.createElement('summary');
                summary.className = 'skill-summary';
                
                const checkbox = document.createElement('input');
                checkbox.type = 'checkbox';
                checkbox.className = 'folder-search-check';
                checkbox.addEventListener('change', (e) => {
                    const checked = (e.target as HTMLInputElement).checked;
                    li.querySelectorAll('.file-search-check, .folder-search-check').forEach((cb: any) => cb.checked = checked);
                });

                const label = document.createElement('span');
                label.className = 'skill-folder-label';
                label.innerHTML = `<span class="codicon codicon-folder"></span> ${child.name}`;

                summary.appendChild(document.createElement('span')).className = 'folder-handle codicon';
                summary.appendChild(checkbox);
                summary.appendChild(label);
                details.appendChild(summary);

                const childrenContainer = document.createElement('div');
                renderNode(child, childrenContainer);
                details.appendChild(childrenContainer);
                li.appendChild(details);
            }
            ul.appendChild(li);
        });
        parentElement.appendChild(ul);
    };

    container.innerHTML = '';
    renderNode(root, container);
}
/**
 * Filters the skills tree based on a search query.
 */
export function filterSkillsTree(
    query: string,
    targetContainer?: HTMLElement | null,
    caseInputEl?: HTMLInputElement | null,
    regexInputEl?: HTMLInputElement | null
) {
    const container = targetContainer || dom.skillsTreeContainer;
    if (!container) return;

    const useRegex = (regexInputEl ?? (document.getElementById('skills-search-regex') as HTMLInputElement))?.checked;
    const matchCase = (caseInputEl ?? (document.getElementById('skills-search-case') as HTMLInputElement))?.checked;
    const searchTerm = query.trim();

    const items = container.querySelectorAll('.skills-tree-item');

    if (!searchTerm) {
        items.forEach((item: any) => {
            item.style.display = '';
            const details = item.querySelector('details');
            if (details) details.open = false;
        });
        return;
    }

    // 1. Prepare Matcher
    let matcher: (text: string) => boolean;
    try {
        if (useRegex) {
            const regex = new RegExp(searchTerm, matchCase ? '' : 'i');
            matcher = (text) => regex.test(text);
        } else {
            const lowerTerm = matchCase ? searchTerm : searchTerm.toLowerCase();
            matcher = (text) => (matchCase ? text : text.toLowerCase()).includes(lowerTerm);
        }
    } catch (e) {
        console.warn("Invalid regex in skills search");
        return;
    }

    // 2. Hide everything initially
    items.forEach((item: any) => {
        item.style.display = 'none';
        const details = item.querySelector('details');
        if (details) details.open = false;
    });

    // 3. Perform Deep Search
    items.forEach((item: any) => {
        // We only check the label text, not the entire subtree text to avoid "coding" matching everything
        const labelEl = item.querySelector('.skill-node label, .skill-folder-label');
        const textToMatch = labelEl?.textContent || "";

        if (matcher(textToMatch)) {
            // Show this item
            item.style.display = 'block';

            // If the matched item is a folder, show and expand all of its children
            const details = item.querySelector('details');
            if (details) {
                details.open = true;
                const descendants = item.querySelectorAll('.skills-tree-item');
                descendants.forEach((desc: any) => {
                    desc.style.display = 'block';
                    const descDetails = desc.querySelector('details');
                    if (descDetails) descDetails.open = true;
                });
            }

            // Walk up parents to show the path
            let parent = item.parentElement;
            while (parent && parent !== container) {
                if (parent.classList.contains('skills-tree-item')) {
                    parent.style.display = 'block';
                    const parentDetails = parent.querySelector('details');
                    if (parentDetails) parentDetails.open = true;
                }
                parent = parent.parentElement;
            }
        }
    });
}

/** Recursively counts selectable skill leaves below a tree node. */
function countSkillLeaves(node: any): number {
    if (!node || !node.children) return 0;
    return node.children.reduce((sum: number, child: any) => {
        if (child.isSkill) return sum + 1;
        return sum + countSkillLeaves(child);
    }, 0);
}

export function renderSkillsTree(container: HTMLElement, node: any, discussionSkills: string[] = [], projectSkills: string[] = []) {
    if (node.id === 'root') {
        // Sticky column header aligning the CHAT / PROJECT toggle columns
        const header = document.createElement('div');
        header.className = 'skills-column-header';
        header.innerHTML = `
            <span class="skills-column-header-title">Skills Library</span>
            <div class="skills-column-header-toggles">
                <span class="skills-col-tag" title="Enable skill in this chat only">CHAT</span>
                <span class="skills-col-tag" title="Enable skill for the whole project">PROJECT</span>
            </div>
        `;
        container.appendChild(header);
    }

    if (!node.children || node.children.length === 0) return;

    const ul = document.createElement('ul');
    ul.className = 'skills-tree-list';


    node.children.sort((a: any, b: any) => {
        if (a.isSkill === b.isSkill) return a.label.localeCompare(b.label);
        return a.isSkill ? 1 : -1;
    }).forEach((child: any) => {
        const li = document.createElement('li');
        li.className = 'skills-tree-item';

        // Ensure strictly type-safe inclusion check
        const isDiscussionActive = child.isSkill && discussionSkills.some(id => String(id).toLowerCase() === String(child.id).toLowerCase());
        const isProjectActive = child.isSkill && projectSkills.some(id => String(id).toLowerCase() === String(child.id).toLowerCase());

        const controlsHtml = child.isSkill ? `
            <div class="skill-controls">
                <label class="switch skill-switch" title="Active in this Chat">
                    <input type="checkbox" value="${child.id}" class="skill-discussion-checkbox" ${isDiscussionActive ? 'checked' : ''}>
                    <span class="slider"></span>
                </label>
                <label class="switch skill-switch" title="Active for the whole Project">
                    <input type="checkbox" value="${child.id}" class="skill-project-checkbox" ${isProjectActive ? 'checked' : ''}>
                    <span class="slider"></span>
                </label>
            </div>
        ` : `
            <div class="skill-controls">
                <label class="switch skill-switch" title="Select/Deselect All in Folder (Chat)">
                    <input type="checkbox" class="bundle-discussion-checkbox">
                    <span class="slider"></span>
                </label>
                <label class="switch skill-switch" title="Select/Deselect All in Folder (Project)">
                    <input type="checkbox" class="bundle-project-checkbox">
                    <span class="slider"></span>
                </label>
            </div>
        `;

        if (child.isSkill) {
            const displayLabel = child.label.replace(/SOURCE OF TRUTH:\s*/gi, '').trim();
            const div = document.createElement('div');
            div.className = 'skill-node';
            div.innerHTML = `
                <label class="skill-leaf-label" title="${child.description || displayLabel}">
                    <span class="skill-leaf-icon codicon codicon-bookmark"></span>
                    <span class="skill-leaf-name">${displayLabel}</span>
                    ${child.description ? `<span class="skill-leaf-desc">${child.description}</span>` : ''}
                </label>
                ${controlsHtml}
            `;
            li.appendChild(div);
        } else {
            const details = document.createElement('details');
            // Auto-expand the main top-level libraries so skills are immediately visible
            details.open = node.id === 'root' || child.id === 'global-lib' || child.id === 'project-lib';
            const summary = document.createElement('summary');
            summary.className = 'skill-summary';
            const leafCount = countSkillLeaves(child);

            summary.innerHTML = `
                <div class="skill-folder-head">
                    <span class="folder-handle codicon"></span>
                    <span class="skill-folder-icon codicon codicon-folder"></span>
                    <span class="skill-folder-label">${child.label}</span>
                    <span class="skill-folder-count">${leafCount}</span>
                </div>
                ${controlsHtml}
            `;


            // Robust folder cascade logic
            summary.querySelectorAll('input').forEach(input => {
                input.addEventListener('change', (e) => {
                    e.stopPropagation();
                    const isChat = input.classList.contains('bundle-discussion-checkbox');
                    const targetClass = isChat ? '.skill-discussion-checkbox' : '.skill-project-checkbox';
                    const checked = (e.target as HTMLInputElement).checked;
                    li.querySelectorAll(targetClass).forEach((cb: any) => {
                        cb.checked = checked;
                    });
                });
            });

            details.appendChild(summary);
            const childrenContainer = document.createElement('div');
            childrenContainer.className = 'skill-children';
            renderSkillsTree(childrenContainer, child, discussionSkills, projectSkills);
            details.appendChild(childrenContainer);
            li.appendChild(details);
        }
        ul.appendChild(li);
    });

    container.appendChild(ul);
}

/**
 * Categorizes and renders the Agent Tools list with an advanced grid UI.
 */
export function renderAdvancedToolsList(allTools: any[], toolPolicies: Record<string, string>) {
    const container = dom.toolsListDiv;
    if (!container) return;

    // 1. Setup Header, Profiles & Search
    container.innerHTML = `
        <div style="margin-bottom: 16px; position: sticky; top: 0; background: var(--vscode-editorWidget-background); z-index: 10; padding-bottom: 10px; display: flex; flex-direction: column; gap: 12px;">
            <div style="display: flex; flex-direction: column; gap: 6px;">
                <label style="font-size: 10px; font-weight: 800; opacity: 0.6; text-transform: uppercase;">Security Profiles</label>
                <div style="display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 8px;">
                    <button class="code-action-btn" id="profile-restrictive" title="Deactivate all critical tools">🛡️ Restrictive</button>
                    <button class="code-action-btn" id="profile-cautious" title="Sensitive tools require manual approval">⚖️ Cautious</button>
                    <button class="code-action-btn" id="profile-trust" title="All tools run autonomously">🚀 Full Trust</button>
                </div>
            </div>
            <div class="input-container" style="border-radius: 4px;">
                <i class="codicon codicon-search" style="margin-right: 8px; opacity: 0.7;"></i>
                <input type="text" id="tool-search-input" placeholder="Search tools by name or capability..." style="font-size: 12px; background: transparent;">
            </div>
        </div>
        <div id="tool-categories-root"></div>
    `;

    // --- Profile Logic ---
    const applyProfile = (level: 'restrictive' | 'cautious' | 'trust') => {
        const selects = container.querySelectorAll('.tool-policy-select') as NodeListOf<HTMLSelectElement>;
        selects.forEach(select => {
            const card = select.closest('.tool-card') as HTMLElement;
            const isSensitive = card?.querySelector('.badge-perm-shell') || card?.querySelector('.badge-perm-fs');

            if (level === 'restrictive') {
                select.value = isSensitive ? 'disabled' : 'autonomous';
            } else if (level === 'cautious') {
                select.value = isSensitive ? 'manual' : 'autonomous';
            } else {
                select.value = 'autonomous';
            }
            // Trigger visual update for the card
            card?.classList.toggle('active', select.value !== 'disabled');
        });
    };

    document.getElementById('profile-restrictive')!.onclick = () => applyProfile('restrictive');
    document.getElementById('profile-cautious')!.onclick = () => applyProfile('cautious');
    document.getElementById('profile-trust')!.onclick = () => applyProfile('trust');

    const root = document.getElementById('tool-categories-root')!;

    // 2. Define Categories
    const categories: Record<string, { label: string, icon: string, tools: any[] }> = {
        'filesystem': { label: 'File System & Context', icon: 'files', tools: [] },
        'execution': { label: 'Code Execution & Shell', icon: 'terminal', tools: [] },
        'research': { label: 'Research & Discovery', icon: 'globe', tools: [] },
        'knowledge': { label: 'RLM & Memory', icon: 'chip', tools: [] },
        'internal': { label: 'Infrastructure & Planning', icon: 'hubot', tools: [] },
        'mcp': { label: 'External MCP Tools', icon: 'plug', tools: [] }
    };

    // 3. Map Tools to Categories
    allTools.forEach(tool => {
        const toolName = tool.name.toLowerCase();
        const group = (tool.permissionGroup || '').toLowerCase();

        if (toolName.startsWith('mcp_') || toolName.includes('_mcp_')) categories.mcp.tools.push(tool);
        else if (group.includes('filesystem') || toolName.includes('file')) categories.filesystem.tools.push(tool);
        else if (group.includes('shell') || toolName.includes('run_') || toolName.includes('exec')) categories.execution.tools.push(tool);
        else if (group.includes('internet') || toolName.includes('search') || toolName.includes('scrape')) categories.research.tools.push(tool);
        else if (toolName.includes('memory') || toolName.includes('knowledge') || toolName.includes('repl')) categories.knowledge.tools.push(tool);
        else categories.internal.tools.push(tool);
    });

    // 4. Render Sections
    Object.entries(categories).forEach(([key, cat]) => {
        if (cat.tools.length === 0) return;

        const section = document.createElement('div');
        section.className = 'tool-category-section';
        section.dataset.category = key;

        section.innerHTML = `
            <div class="tool-category-header">
                <i class="codicon codicon-${cat.icon}"></i>
                <span>${cat.label}</span>
            </div>
            <div class="tool-grid">
                ${cat.tools.map(tool => {
                    const sensitiveGroups = ['shell_execution', 'filesystem_write'];
                    const isSensitive = tool.permissionGroup && sensitiveGroups.includes(tool.permissionGroup);

                    // Default to autonomous for safe tools, manual for sensitive ones
                    const policy = toolPolicies[tool.name] || (isSensitive ? 'manual' : 'autonomous');
                    const isEnabled = policy !== 'disabled';

                    let permClass = '';
                    if (tool.permissionGroup === 'shell_execution') permClass = 'badge-perm-shell';
                    if (tool.permissionGroup === 'internet_access') permClass = 'badge-perm-net';
                    if (tool.permissionGroup === 'filesystem_write') permClass = 'badge-perm-fs';


                    return `
                    <div class="tool-card ${isEnabled ? 'active' : ''}" data-name="${tool.name.toLowerCase()}" data-desc="${tool.description.toLowerCase()}">
                        <div class="tool-card-header">
                            <div class="tool-name-container">
                                <div class="tool-card-name">${tool.name}</div>
                                <div class="tool-badge-row">
                                    <span class="tool-mini-badge">${tool.isAgentic ? 'Agentic' : 'Utility'}</span>
                                    ${tool.permissionGroup ? `<span class="tool-mini-badge ${permClass}">${tool.permissionGroup.replace('_', ' ')}</span>` : ''}
                                </div>
                            </div>
                            <div class="tool-policy-selector">
                                <select class="tool-policy-select" data-tool="${tool.name}" style="font-size: 10px; padding: 2px; height: 22px; width: 90px; border-radius: 4px;">
                                    <option value="disabled" ${policy === 'disabled' ? 'selected' : ''}>🚫 Disabled</option>
                                    <option value="manual" ${policy === 'manual' ? 'selected' : ''}>🛡️ Manual</option>
                                    <option value="autonomous" ${policy === 'autonomous' ? 'selected' : ''}>🤖 Auto</option>
                                </select>
                            </div>
                        </div>
                        <div class="tool-card-description">${tool.description}</div>
                    </div>`;
                }).join('')}
            </div>
        `;
        root.appendChild(section);
    });

    // 5. Card UI Sync Logic
    container.querySelectorAll('.tool-policy-select').forEach((el: any) => {
        el.onchange = () => {
            const card = el.closest('.tool-card');
            card?.classList.toggle('active', el.value !== 'disabled');
        };
    });

    // 6. Search Filtering Logic
    const searchInput = document.getElementById('tool-search-input') as HTMLInputElement;
    searchInput.addEventListener('input', (e) => {
        const q = (e.target as HTMLInputElement).value.toLowerCase();
        document.querySelectorAll('.tool-card').forEach((card: any) => {
            const match = card.dataset.name.includes(q) || card.dataset.desc.includes(q);
            card.style.display = match ? 'flex' : 'none';
        });

        // Hide empty categories
        document.querySelectorAll('.tool-category-section').forEach((sec: any) => {
            const hasVisible = Array.from(sec.querySelectorAll('.tool-card')).some((c: any) => c.style.display !== 'none');
            sec.style.display = hasVisible ? 'block' : 'none';
        });
    });
}

export function renderDiscussionSearchResults(results: any[], query: string) {
    const container = dom.discussionSearchResults;
    if (!container) return;

    if (results.length === 0) {
        container.innerHTML = '<div style="opacity:0.6; text-align:center; padding: 40px;">No matching discussions found for this criteria.</div>';
        return;
    }

    // Prepare highlighting regex (handles wildcards for the UI display)
    const highlightPattern = query.replace(/[.+^${}()|[\]\\]/g, '\\$&')
                                  .replace(/\*/g, '.*')
                                  .replace(/\?/g, '.');
    const hRegex = new RegExp(`(${highlightPattern})`, 'gi');

    container.innerHTML = results.map(res => {
        const highlightedSnippet = res.snippet.replace(hRegex, '<span class="search-highlight">$1</span>');
        const highlightedTitle = res.title.replace(hRegex, '<span class="search-highlight">$1</span>');
        const dateStr = new Date(res.timestamp).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });
        
        return `
            <div class="search-result-item" data-id="${res.id}" title="Double-click to open">
                <div class="search-result-title">
                    <span class="title-text">${highlightedTitle}</span>
                    <span class="search-result-date">${dateStr}</span>
                </div>
                <div class="search-result-snippet">${highlightedSnippet}</div>
                <div style="font-size: 9px; opacity: 0.4; margin-top: 4px;">ID: ${res.id}</div>
            </div>
        `;
    }).join('');

    // Handle single click for selection visual, double click for navigation
    container.querySelectorAll('.search-result-item').forEach(item => {
        const jumpTo = () => {
            const id = (item as HTMLElement).dataset.id;
            vscode.postMessage({ command: 'switchDiscussion', discussionId: id });
            dom.discussionSearchModal.classList.remove('visible');
        };

        item.addEventListener('dblclick', (e) => {
            e.preventDefault();
            jumpTo();
        });

        // Also allow single click for convenience but with a small delay or button
        item.addEventListener('click', (e) => {
            // Highlight selected item
            container.querySelectorAll('.search-result-item').forEach(i => (i as HTMLElement).style.backgroundColor = '');
            (item as HTMLElement).style.backgroundColor = 'var(--vscode-list-activeSelectionBackground)';
            (item as HTMLElement).style.color = 'var(--vscode-list-activeSelectionForeground)';
        });
    });
}
// Add this function to src/commands/chatPanel/webview/ui.ts

/**
 * Renders web search results inside the active tab of the Web Discovery modal.
 */
export function renderWebSearchResults(action: string, results: any[]) {
    let container = document.getElementById(`tab-${action}`);
    if (!container) {
        if (['auto', 'auto_keyless', 'ddg', 'duckduckgo', 'searxng', 'google', 'so', 'stackoverflow', 'github', 'mdn', 'npm', 'pypi', 'crates', 'wiki', 'wikipedia', 'search_provider'].includes(action)) {
            container = document.getElementById('tab-search');
        } else if (['arxiv', 'hal', 'crossref', 'europepmc', 'academic_provider'].includes(action)) {
            container = document.getElementById('tab-arxiv');
        }
    }
    if (!container) return;

    // Reset button state immediately
    const submitBtn = container.querySelector('.web-submit-btn') as HTMLButtonElement;
    if (submitBtn) {
        submitBtn.innerHTML = 'Search';
        submitBtn.disabled = false;
        submitBtn.style.width = '';
    } else {
        const anyBtn = container.querySelector('button');
        if (anyBtn) {
            anyBtn.innerHTML = 'Search';
            anyBtn.disabled = false;
        }
    }

    let resultsList = container.querySelector('.web-search-results') as HTMLElement;
    if (!resultsList) {
        resultsList = document.createElement('div');
        resultsList.className = 'web-search-results';
        submitBtn?.insertAdjacentElement('beforebegin', resultsList);
    }

    if (!results || results.length === 0) {
        resultsList.innerHTML = '<div style="padding:10px; opacity:0.6;">No results found. Try another provider or click the external browser button.</div>';
        return;
    }

    resultsList.innerHTML = results.map((res, idx) => {
        const safeUrl = sanitizer.sanitize(res.url || '');
        const safeTitle = sanitizer.sanitize(res.title || safeUrl);
        const safeSnippet = sanitizer.sanitize(res.snippet || '');
        return `
        <div class="web-search-item" data-url="${safeUrl}">
            <div style="display:flex; align-items: flex-start; gap:10px;">
                <input type="checkbox" class="web-result-check" id="web-res-${action}-${idx}" value="${safeUrl}" style="margin-top: 3px;">
                <label for="web-res-${action}-${idx}" style="flex:1; min-width:0; cursor:pointer;">
                    <div class="web-result-title">${safeTitle}</div>
                    <div class="web-result-url">${safeUrl}</div>
                    ${safeSnippet ? `<div style="font-size:10.5px; opacity:0.75; margin-top:3px; line-height:1.35;">${safeSnippet}</div>` : ''}
                </label>
            </div>
        </div>`;
    }).join('');

    // Add "Add Selected" button if it doesn't exist
    let addBtn = container.querySelector('.web-add-selected-btn') as HTMLButtonElement;
    if (!addBtn) {
        addBtn = document.createElement('button');
        addBtn.className = 'code-action-btn apply-btn web-add-selected-btn';
        addBtn.style.width = '100%';
        addBtn.style.marginTop = '10px';
        addBtn.innerHTML = '<span class="codicon codicon-add"></span> Add Selected to Context';
        resultsList.insertAdjacentElement('afterend', addBtn);
        
        addBtn.onclick = () => {
            const selected = Array.from(resultsList.querySelectorAll('input:checked')).map((el: any) => el.value);
            if (selected.length > 0) {
                vscode.postMessage({ command: 'addWebPagesToContext', urls: selected });
                dom.webModal.classList.remove('visible');
            } else {
                vscode.postMessage({ command: 'showError', message: 'Please select at least one result.' });
            }
        };
    }
    addBtn.style.display = 'flex';
}
// Add this inside the updateDiscussionCapabilities logic or as an init listener
export function initAutomationUI() {
    const autoMode = (document.getElementById('cap-autoExecuteTools') || document.getElementById('cap-autoApply')) as HTMLInputElement;
    const subOptions = document.getElementById('automation-sub-options') as HTMLElement;

    if (autoMode && subOptions) {
        const updateVisibility = () => {
            subOptions.style.opacity = autoMode.checked ? "1" : "0.5";
            subOptions.style.pointerEvents = autoMode.checked ? "auto" : "none";
        };
        autoMode.addEventListener('change', updateVisibility);
        updateVisibility(); // Initial state
    }
}

export function getContextCapacity(): number {
    const sizeMatch = (dom.tokenCountLabel?.textContent || "").match(/\/ ([\d\s,.]+)/);
    if (sizeMatch) {
        const parsed = parseInt(sizeMatch[1].replace(/\D/g, ''), 10);
        if (!isNaN(parsed) && parsed > 0) return parsed;
    }
    return state.lastTokenMetrics?.contextSize || 128000;
}

export function calculateUsageTotal(): { total: number, isPending: boolean } {
    let total = 0;
    let isPending = false;

    const countList = (list: any[]) => {
        for (const item of list) {
            if (item.tokens === -1) isPending = true;
            else if (item.tokens > 0) total += item.tokens;
        }
    };

    if (state.usageData) {
        if (Array.isArray(state.usageData.project)) countList(state.usageData.project);
        if (Array.isArray(state.usageData.extra)) countList(state.usageData.extra);
    }

    return { total, isPending };
}

export function updateUsageDashboardHeader() {
    const contextSize = getContextCapacity();
    const { total, isPending } = calculateUsageTotal();

    const totalLabel = document.getElementById('usage-total-label');
    if (totalLabel) {
        totalLabel.textContent = `${total.toLocaleString()} / ${contextSize.toLocaleString()} tokens${isPending ? ' (Computing...)' : ''}`;
    }

    const pct = Math.min((total / contextSize) * 100, 100);
    const pctBadge = document.getElementById('usage-pct-badge');
    if (pctBadge) {
        pctBadge.textContent = `${pct.toFixed(1)}%`;
        pctBadge.className = `token-mini-badge ${pct > 85 ? 'weight-heavy' : (pct > 60 ? 'weight-medium' : 'weight-light')}`;
    }

    const bar = document.getElementById('usage-modal-bar');
    if (bar) {
        bar.style.width = `${pct}%`;
        bar.className = `token-progress-bar ${pct > 85 ? 'range-danger' : (pct > 60 ? 'range-warning' : 'range-safe')}`;
    }
}

function renderUsageRows(type: 'project' | 'extra', contextSize: number): string {
    const list = state.usageData[type] || [];
    if (list.length === 0) {
        return `<tr><td colspan="4" style="padding: 12px; text-align:center; opacity:0.5; font-style:italic;">No ${type === 'project' ? 'project' : 'external'} files in context.</td></tr>`;
    }

    const sorted = [...list].sort((a, b) => {
        const dir = state.currentUsageSort.direction === 'asc' ? 1 : -1;
        if (state.currentUsageSort.column === 'name') {
            const nameA = a.path.split('/').pop() || a.path;
            const nameB = b.path.split('/').pop() || b.path;
            return dir * nameA.localeCompare(nameB);
        } else {
            return dir * ((a.tokens || 0) - (b.tokens || 0));
        }
    });

    return sorted.map(item => {
        const tokens = item.tokens;
        const isPending = tokens === -1;
        const validTokens = Math.max(0, tokens || 0);
        const pct = Math.min((validTokens / contextSize) * 100, 100);
        const barClass = pct > 20 ? 'range-warning' : 'range-safe';
        const fileName = item.path.split('/').pop() || item.path;
        const dirName = item.path.includes('/') ? item.path.substring(0, item.path.lastIndexOf('/')) : '';
        
        return `
            <tr data-path="${item.path}" class="usage-file-row">
                <td style="padding: 8px 6px; width: 28px; vertical-align: middle;">
                    <input type="checkbox" class="usage-row-check" value="${item.path}" style="cursor:pointer; margin:0;">
                </td>
                <td style="padding: 8px 10px; max-width: 280px; vertical-align: middle;">
                    <div style="font-weight: 600; font-size: 12px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${item.path}">${fileName}</div>
                    ${dirName ? `<div style="font-size: 10px; opacity: 0.5; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${dirName}</div>` : ''}
                </td>
                <td style="padding: 8px 12px; width: 140px; vertical-align: middle;">
                    <div style="display:flex; flex-direction:column; gap:4px;">
                        <div style="display:flex; justify-content:space-between; align-items:center;">
                            <span class="file-token-label" style="font-weight:700; font-family:var(--vscode-editor-font-family); font-size:11px;">
                                ${isPending ? '<span class="spinner" style="width:8px; height:8px; border-width:1.5px;"></span>' : validTokens.toLocaleString()}
                            </span>
                            <span style="font-size:9px; opacity:0.5;">${isPending ? '' : (pct < 0.1 ? '<0.1%' : pct.toFixed(1) + '%')}</span>
                        </div>
                        <div class="token-progress-container" style="height:4px; width:100%; background:rgba(0,0,0,0.25); border-radius:2px;">
                            <div class="token-progress-bar file-usage-bar ${barClass}" style="width:${isPending ? '0%' : pct + '%'};"></div>
                        </div>
                    </div>
                </td>
                <td style="padding: 8px 6px; text-align:right; width: 36px; vertical-align: middle;">
                    <button class="icon-btn remove-usage-item-btn" data-path="${item.path}" title="Remove file from AI context" style="padding:4px; border-radius:4px; opacity:0.7;">
                        <i class="codicon codicon-trash" style="color:var(--vscode-errorForeground);"></i>
                    </button>
                </td>
            </tr>
        `;
    }).join('');
}

function refreshUsageDisplay(contextSize: number) {
    const projectBody = document.getElementById('usage-table-project');
    const extraBody = document.getElementById('usage-table-extra');
    
    if (projectBody) projectBody.innerHTML = renderUsageRows('project', contextSize);
    if (extraBody) extraBody.innerHTML = renderUsageRows('extra', contextSize);

    // Update section counts and visibility
    const projCount = state.usageData.project.length;
    const extraCount = state.usageData.extra.length;

    const projCategory = document.getElementById('usage-category-project');
    if (projCategory) projCategory.style.display = projCount > 0 ? 'block' : 'none';
    const projBadge = document.getElementById('count-badge-project');
    if (projBadge) projBadge.textContent = `(${projCount})`;

    const extraCategory = document.getElementById('usage-category-extra');
    if (extraCategory) extraCategory.style.display = extraCount > 0 ? 'block' : 'none';
    const extraBadge = document.getElementById('count-badge-extra');
    if (extraBadge) extraBadge.textContent = `(${extraCount})`;

    // Update sort button visual states
    document.querySelectorAll('.usage-sort-controls .sort-btn').forEach((btn: any) => {
        if (btn.dataset.col) {
            btn.classList.toggle('active', btn.dataset.col === state.currentUsageSort.column);
        } else if (btn.classList.contains('direction-btn')) {
            const icon = btn.querySelector('i');
            if (icon) {
                icon.className = `codicon ${state.currentUsageSort.direction === 'asc' ? 'codicon-arrow-up' : 'codicon-arrow-down'}`;
            }
        }
    });

    updateUsageDashboardHeader();
}

export function renderContextUsage(usage: any[]) {
    const container = dom.usageListContainer;
    if (!container) return;

    if (!usage || usage.length === 0) {
        container.innerHTML = `
            <div style="padding: 40px 20px; opacity: 0.6; text-align: center; display: flex; flex-direction: column; align-items: center; gap: 8px;">
                <i class="codicon codicon-files" style="font-size: 32px; opacity: 0.5;"></i>
                <div style="font-size: 13px; font-weight: bold;">No files currently included in AI context.</div>
                <div style="font-size: 11px;">Add files via the Explorer or with <code>&lt;add_files_to_context&gt;</code>.</div>
            </div>
        `;
        return;
    }

    // Initialize state model with raw tokens or cached values
    state.usageData.project = usage.filter(f => !f.isExtra).map(f => ({
        ...f,
        tokens: state.fileTokensMap?.[f.path] !== undefined ? state.fileTokensMap[f.path] : (f.tokens !== undefined ? f.tokens : -1)
    }));

    state.usageData.extra = usage.filter(f => f.isExtra).map(f => ({
        ...f,
        tokens: state.fileTokensMap?.[f.path] !== undefined ? state.fileTokensMap[f.path] : (f.tokens !== undefined ? f.tokens : -1)
    }));

    const contextSize = getContextCapacity();

    let html = `
        <div class="usage-dashboard-header" style="margin-bottom: 20px; background: var(--vscode-editor-inactiveSelectionBackground); padding: 14px 16px; border-radius: 8px; border: 1px solid var(--vscode-widget-border);">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom: 8px; font-weight:bold; font-size: 13px;">
                <div style="display:flex; align-items:center; gap:8px;">
                    <i class="codicon codicon-graph-line" style="color:var(--vscode-charts-blue);"></i>
                    <span>Total Context Load</span>
                </div>
                <div style="display:flex; align-items:center; gap:8px;">
                    <span id="usage-pct-badge" class="token-mini-badge weight-light">0%</span>
                    <span id="usage-total-label" style="font-family: var(--vscode-editor-font-family); font-size:12px;">Calculating...</span>
                </div>
            </div>
            <div class="token-progress-container" style="height: 8px; margin-bottom: 4px; background: rgba(0,0,0,0.3); border-radius: 4px;">
                <div id="usage-modal-bar" class="token-progress-bar range-safe" style="width: 0%;"></div>
            </div>
        </div>
    `;

    const renderTableSection = (type: 'project' | 'extra', title: string, icon: string) => {
        const count = state.usageData[type].length;
        return `
            <div class="usage-category-wrapper" id="usage-category-${type}" style="margin-bottom: 24px; ${count === 0 ? 'display:none;' : ''}">
                <div class="usage-section-header">
                    <div class="section-title">
                        <i class="codicon ${icon}"></i> 
                        <span>${title}</span> 
                        <span class="usage-badge-count" id="count-badge-${type}" style="opacity:0.6; font-size:10px;">(${count})</span>
                    </div>
                    <div class="usage-sort-controls">
                        <button class="sort-btn ${state.currentUsageSort.column === 'name' ? 'active' : ''}" data-col="name" title="Sort by Name">
                            <i class="codicon codicon-sort-alphabetically"></i>
                        </button>
                        <button class="sort-btn ${state.currentUsageSort.column === 'tokens' ? 'active' : ''}" data-col="tokens" title="Sort by Size">
                            <i class="codicon codicon-graph-line"></i>
                        </button>
                        <div class="sort-divider"></div>
                        <button class="sort-btn direction-btn" title="Toggle Direction">
                            <i class="codicon ${state.currentUsageSort.direction === 'asc' ? 'codicon-arrow-up' : 'codicon-arrow-down'}"></i>
                        </button>
                    </div>
                </div>
                <table style="width:100%; border-collapse:collapse; font-size:12px;">
                    <tbody id="usage-table-${type}">
                        ${renderUsageRows(type, contextSize)}
                    </tbody>
                </table>
            </div>
        `;
    };

    container.innerHTML = html + renderTableSection('project', "Project Workspace Files", "codicon-root-folder") + renderTableSection('extra', "External & Research Documents", "codicon-globe");

    // Add Interactive Action Footer
    const actionBar = document.createElement('div');
    actionBar.className = 'usage-action-bar-footer';
    actionBar.style.cssText = "position: sticky; bottom: 0; background: var(--vscode-editorWidget-background); padding: 10px 14px; border-top: 1px solid var(--vscode-widget-border); display: flex; justify-content: space-between; align-items: center; z-index: 10; margin-top: 10px;";
    actionBar.innerHTML = `
        <div style="display:flex; gap:10px; align-items:center;">
            <input type="checkbox" id="usage-master-check" title="Select All Files" style="cursor:pointer; margin:0;">
            <label for="usage-master-check" id="usage-selected-count" style="font-size:11px; opacity:0.7; cursor:pointer;">0 selected</label>
        </div>
        <div style="display:flex; gap:8px;">
            <button id="usage-bulk-remove-btn" class="code-action-btn delete-btn" disabled style="width:auto; height:28px; padding: 0 12px;">
                <i class="codicon codicon-trash"></i> Remove Selected from Context
            </button>
        </div>
    `;
    container.appendChild(actionBar);

    updateUsageDashboardHeader();

    // Master Checkbox Logic
    const master = document.getElementById('usage-master-check') as HTMLInputElement;
    const bulkBtn = document.getElementById('usage-bulk-remove-btn') as HTMLButtonElement;
    const countLabel = document.getElementById('usage-selected-count');

    const updateCheckState = () => {
        const checks = Array.from(container.querySelectorAll('.usage-row-check:checked')) as HTMLInputElement[];
        const checkedCount = checks.length;
        bulkBtn.disabled = checkedCount === 0;

        let selectedTokens = 0;
        checks.forEach(c => {
            const p = c.value;
            const item = state.usageData.project.find(i => i.path === p) || state.usageData.extra.find(i => i.path === p);
            if (item && item.tokens > 0) selectedTokens += item.tokens;
        });

        if (countLabel) {
            countLabel.textContent = checkedCount > 0 
                ? `${checkedCount} selected (~${selectedTokens.toLocaleString()} tok)` 
                : "0 selected";
        }
    };

    master.onchange = () => {
        container.querySelectorAll('.usage-row-check').forEach((cb: any) => cb.checked = master.checked);
        updateCheckState();
    };

    // Assign (not addEventListener) so repeated renders do not stack duplicate change handlers on the persistent container
    container.onchange = (e: Event) => {
        if ((e.target as HTMLElement).classList.contains('usage-row-check')) {
            updateCheckState();
        }
    };

    bulkBtn.onclick = () => {
        const paths = Array.from(container.querySelectorAll('.usage-row-check:checked')).map((cb: any) => cb.value);
        if (paths.length === 0) return;

        // Perform instant optimistic removal
        paths.forEach(p => {
            state.usageData.project = state.usageData.project.filter(i => i.path !== p);
            state.usageData.extra = state.usageData.extra.filter(i => i.path !== p);
            if (state.fileTokensMap) delete state.fileTokensMap[p];
            const row = container.querySelector(`tr[data-path="${p}"]`);
            if (row) row.remove();
        });

        vscode.postMessage({ command: 'bulkRemoveFiles', paths });

        refreshUsageDisplay(getContextCapacity());
        updateUsageDashboardHeader();
        updateCheckState();
    };

    // Sort buttons listener
    container.querySelectorAll('.sort-btn').forEach(btn => {
        (btn as HTMLElement).onclick = (e) => {
            e.stopPropagation();
            const col = (btn as HTMLElement).dataset.col as 'name' | 'tokens';
            if (col) {
                if (state.currentUsageSort.column === col) {
                    state.currentUsageSort.direction = state.currentUsageSort.direction === 'asc' ? 'desc' : 'asc';
                } else {
                    state.currentUsageSort.column = col;
                }
            } else if ((btn as HTMLElement).classList.contains('direction-btn')) {
                state.currentUsageSort.direction = state.currentUsageSort.direction === 'asc' ? 'desc' : 'asc';
            }
            refreshUsageDisplay(getContextCapacity());
        };
    });

    // Single item removal click handler (Trash button)
    container.onclick = (e) => {
        const target = e.target as HTMLElement;
        const btn = target.closest('.remove-usage-item-btn') as HTMLButtonElement;
        if (btn && btn.dataset.path) {
            e.preventDefault();
            e.stopPropagation();
            const targetPath = btn.dataset.path;
            const row = btn.closest('tr');

            if (row) {
                row.style.transition = 'all 0.2s ease-out';
                row.style.opacity = '0';
                row.style.transform = 'translateX(20px)';

                setTimeout(() => {
                    row.remove();
                    // Remove from data model
                    state.usageData.project = state.usageData.project.filter(i => i.path !== targetPath);
                    state.usageData.extra = state.usageData.extra.filter(i => i.path !== targetPath);
                    if (state.fileTokensMap) delete state.fileTokensMap[targetPath];

                    // Recalculate totals and counts
                    updateUsageDashboardHeader();
                    refreshUsageDisplay(getContextCapacity());
                    updateCheckState();
                }, 200);
            }

            vscode.postMessage({ command: 'removeFileFromContext', path: targetPath });
        }
    };
}
/**
 * Renders the Tool Picker modal allowing users to equip specific agent capabilities.
 */
export function renderToolPicker(allTools: any[], discussionTools: string[], projectTools: string[], isAssistantMode: boolean = false) {
    const modal = document.getElementById('tool-picker-modal');
    const list = document.getElementById('tool-picker-list');
    const searchInp = document.getElementById('tool-picker-search') as HTMLInputElement;
    if (!modal || !list) return;

    if (searchInp) searchInp.value = '';

    const isAssistant = isAssistantMode || (!state.capabilities?.agentMode && !(state.capabilities as any)?.dynamicMode);

    const renderList = (filter = "") => {
        const query = filter.toLowerCase();

        let html = '';
        if (isAssistant) {
            html += `
                <div style="padding: 8px 10px; margin-bottom: 10px; background: rgba(244, 160, 0, 0.1); border: 1px solid var(--vscode-charts-orange); border-radius: 4px; font-size: 11px; color: var(--vscode-charts-orange);">
                    <i class="codicon codicon-warning"></i> <strong>Assistant Mode Active</strong>: Tools are deactivated in Assistant mode. Switch to <strong>Co-Engineer (🧠)</strong> or <strong>Agent (🤖)</strong> mode to activate equipped tools.
                </div>
            `;
        }

        html += `
            <div style="display: flex; justify-content: flex-end; padding: 0 10px 8px 10px; border-bottom: 1px solid var(--vscode-widget-border); margin-bottom: 10px;">
                <div style="display: flex; gap: 20px;">
                    <span style="font-size: 9px; font-weight: 800; opacity: 0.6;">CHAT</span>
                    <span style="font-size: 9px; font-weight: 800; opacity: 0.6;">PROJECT</span>
                </div>
            </div>
        `;

        html += allTools.map(tool => {
            const inChat = discussionTools.includes(tool.name);
            const inProject = projectTools.includes(tool.name);
            const matches = tool.name.toLowerCase().includes(query) || tool.description.toLowerCase().includes(query);

            return `
                <div class="tool-picker-item ${(inChat || inProject) ? 'selected' : ''}" data-name="${tool.name}" style="display: ${matches ? 'flex' : 'none'}; align-items: center; justify-content: space-between; padding: 8px 12px;">
                    <div style="flex:1; min-width:0; padding-right: 15px;">
                        <div style="font-weight:bold; font-size:12px; color: var(--vscode-foreground);">${tool.name}</div>
                        <div style="font-size:10px; opacity:0.7; line-height:1.4; margin-bottom: 4px;">${tool.description}</div>
                        <div style="font-size:9px; opacity:0.5; font-family:monospace;">
                            Params: [${(tool.parameters || []).map((p: any) => p.name).join(', ')}]
                        </div>
                    </div>
                    <div style="display: flex; gap: 20px; flex-shrink: 0;">
                        <label class="switch" style="width: 24px; height: 14px;">
                            <input type="checkbox" value="${tool.name}" class="tool-chat-check" ${inChat ? 'checked' : ''}>
                            <span class="slider" style="border-radius: 14px;"></span>
                        </label>
                        <label class="switch" style="width: 24px; height: 14px;">
                            <input type="checkbox" value="${tool.name}" class="tool-project-check" ${inProject ? 'checked' : ''}>
                            <span class="slider" style="border-radius: 14px;"></span>
                        </label>
                    </div>
                </div>
            `;
        }).join('');

        list.innerHTML = html;
    };

    renderList();

    if (searchInp) {
        searchInp.oninput = () => renderList(searchInp.value);
        setTimeout(() => searchInp.focus(), 100);
    }

    modal.classList.add('visible');

    const closeBtn = document.getElementById('tool-picker-close-btn');
    if (closeBtn) closeBtn.onclick = () => modal.classList.remove('visible');

    const applyBtn = document.getElementById('tool-picker-apply-btn');
    if (applyBtn) {
        applyBtn.onclick = () => {
            const chatTools = Array.from(list.querySelectorAll('.tool-chat-check:checked')).map((el: any) => el.value);
            const projTools = Array.from(list.querySelectorAll('.tool-project-check:checked')).map((el: any) => el.value);

            vscode.postMessage({ 
                command: 'updateDiscussionCapabilitiesPartial', 
                partial: { 
                    importedTools: chatTools,
                    projectTools: projTools
                } 
            });
            modal.classList.remove('visible');

            if (state.capabilities) {
                (state.capabilities as any).importedTools = chatTools;
            }
            updateBadges();
            vscode.postMessage({ command: 'calculateTokens' });
        };
    }
}
// Expose globally for the message handler
(window as any).renderToolPicker = renderToolPicker;

export function updateContextFileUsage(filePath: string, tokens: number) {
    // 1. Update State Model
    if (!state.usageData || !state.usageData.project) return;

    let item = state.usageData.project.find(i => i.path === filePath) || state.usageData.extra.find(i => i.path === filePath);
    if (item) item.tokens = tokens;

    if (!state.fileTokensMap) state.fileTokensMap = {};
    state.fileTokensMap[filePath] = tokens;

    const contextSize = getContextCapacity();

    // 2. Direct DOM row update
    const row = document.querySelector(`tr[data-path="${filePath}"]`);
    if (row) {
        const label = row.querySelector('.file-token-label');
        const bar = row.querySelector('.file-usage-bar') as HTMLElement;

        if (label) label.textContent = tokens >= 0 ? tokens.toLocaleString() : '0';
        if (bar) {
            const pct = Math.min((Math.max(0, tokens) / contextSize) * 100, 100);
            bar.style.width = `${pct}%`;
            bar.className = `token-progress-bar file-usage-bar ${pct > 20 ? 'range-warning' : 'range-safe'}`;
        }
    }

    // 3. Update authoritative dashboard header using numerical state model
    updateUsageDashboardHeader();
}

/**
 * Updates a progress bar with segmented color logic.
 */
/**
 * Renders the Workspace Access Matrix rows inside the HUD modal.
 */
// --- NEW DISCUSSION WIZARD RENDERING ---
export function refreshVisibilityPresetsDropdowns(presets?: Record<string, string[]>) {
    const rawSaved = presets || (state as any).visibilityPresets || JSON.parse(localStorage.getItem('lollms_saved_mute_patterns') || '{}');
    const hudSelect = document.getElementById('hud-visibility-preset-select') as HTMLSelectElement;
    const wizardPresetSelect = document.getElementById('wizard-visibility-preset-select') as HTMLSelectElement;
    const modalSelect = document.getElementById('modal-visibility-preset-select') as HTMLSelectElement;
    const bulkSelect = document.getElementById('bulk-mute-pattern-select') as HTMLSelectElement;

    const populate = (sel: HTMLSelectElement | null, defaultLabel: string) => {
        if (!sel) return;
        const currentVal = sel.value;
        sel.innerHTML = `<option value="">${defaultLabel}</option>`;
        Object.keys(rawSaved).forEach(name => {
            const count = Array.isArray(rawSaved[name]) ? rawSaved[name].length : 0;
            const opt = new Option(`${name} (${count} muted)`, name);
            if (name === currentVal) opt.selected = true;
            sel.appendChild(opt);
        });
    };

    populate(hudSelect, '📁 Preset...');
    populate(wizardPresetSelect, '📁 Preset...');
    populate(modalSelect, '-- Select Saved Preset --');
    populate(bulkSelect, '-- Apply Saved Pattern --');
}
(window as any).refreshVisibilityPresetsDropdowns = refreshVisibilityPresetsDropdowns;

export function updateWizardSkillsCount() {
    const container = document.getElementById('wizard-skills-tree-container');
    const badge = document.getElementById('wizard-tab-skills-count');
    if (!container || !badge) return;

    const activeIds = new Set<string>();
    container.querySelectorAll('.skill-node input.skill-discussion-checkbox:checked, .skill-node input.skill-project-checkbox:checked').forEach((cb: any) => {
        if (cb.value) activeIds.add(cb.value);
    });
    badge.textContent = String(activeIds.size);
}

export function renderWizardSkillsTab(skillsTree: any, discussionSkills: string[] = [], projectSkills: string[] = []) {
    const container = document.getElementById('wizard-skills-tree-container');
    if (!container) return;

    container.innerHTML = '';
    if (!skillsTree || !skillsTree.children || skillsTree.children.every((c: any) => !c.children || c.children.length === 0)) {
        container.innerHTML = '<div style="padding: 30px; text-align: center; opacity: 0.6; font-size: 11px;">No saved skills found in your library.</div>';
        updateWizardSkillsCount();
        return;
    }

    renderSkillsTree(container, skillsTree, discussionSkills, projectSkills);
    // Assignment avoids stacking duplicate change handlers each time the wizard tab is rendered
    container.onchange = () => updateWizardSkillsCount();
    updateWizardSkillsCount();
}

export interface GovernorCandidateFile {
    path: string;
    fileName: string;
    dirName: string;
    tokens: number;
    bytes: number;
}

export interface FileDiagnosticError {
    line: number;
    character: number;
    message: string;
    source?: string;
    code?: string;
    snippet?: string;
}

export const fileRepairStudioState = {
    filePath: '',
    messageId: '',
    blockIndex: undefined as number | undefined,
    blockId: undefined as string | undefined,
    errors: [] as FileDiagnosticError[],
    selectedErrorIndexes: new Set<number>(),
    currentCode: '',
    history: [] as { role: 'user' | 'assistant'; text: string; patchApplied?: boolean }[],
    round: 0,
    maxRounds: 20,
    isRunning: false,
    model: '',
    temperature: 0.2 as number | undefined,
    reasoningEffort: 'none' as 'none' | 'low' | 'medium' | 'high' | 'max'
};
(window as any).fileRepairStudioState = fileRepairStudioState;

export function updateFileDiagnosticsUI(
    filePath: string,
    messageId?: string,
    blockIndex?: number,
    blockId?: string,
    errorsCount: number = 0,
    errors: FileDiagnosticError[] = [],
    warningsCount?: number
) {
    const normTarget = filePath.replace(/\\/g, '/').toLowerCase().trim();

    // Accurately separate critical compiler/linter errors from warnings
    const realErrorsCount = typeof warningsCount === 'number'
        ? errorsCount
        : errors.filter((e: any) => e.severity === 0 || e.severity === 'Error').length;

    const realWarningsCount = typeof warningsCount === 'number'
        ? warningsCount
        : errors.filter((e: any) => e.severity === 1 || e.severity === 'Warning').length;

    const totalCount = realErrorsCount + realWarningsCount;

    // Build distinct visual badges and icons for errors vs warnings
    const hasCriticalErrors = realErrorsCount > 0;
    const isWarningsOnly = !hasCriticalErrors && realWarningsCount > 0;

    let rowBadgeHtml = '';
    let cardBadgeHtml = '';
    let tooltipTitle = '';
    let badgeClass = 'code-action-btn file-repair-alert-btn';

    if (hasCriticalErrors && realWarningsCount > 0) {
        rowBadgeHtml = `<i class="codicon codicon-error" style="color:var(--vscode-charts-red)"></i> <span>${realErrorsCount} Err, ${realWarningsCount} Warn &middot; Studio</span>`;
        cardBadgeHtml = `<i class="codicon codicon-error" style="color:var(--vscode-charts-red)"></i> <span>${realErrorsCount} Error${realErrorsCount > 1 ? 's' : ''}, ${realWarningsCount} Warning${realWarningsCount > 1 ? 's' : ''} &middot; Studio</span>`;
        tooltipTitle = `${realErrorsCount} critical error(s) and ${realWarningsCount} warning(s) detected. Click to open in File Repair Studio tab.`;
        badgeClass += ' has-errors';
    } else if (hasCriticalErrors) {
        rowBadgeHtml = `<i class="codicon codicon-error" style="color:var(--vscode-charts-red)"></i> <span>${realErrorsCount} Err &middot; Studio</span>`;
        cardBadgeHtml = `<i class="codicon codicon-error" style="color:var(--vscode-charts-red)"></i> <span>${realErrorsCount} Error${realErrorsCount > 1 ? 's' : ''} &middot; Studio</span>`;
        tooltipTitle = `${realErrorsCount} critical error(s) detected. Click to open in File Repair Studio tab.`;
        badgeClass += ' has-errors';
    } else if (isWarningsOnly) {
        rowBadgeHtml = `<i class="codicon codicon-warning" style="color:var(--vscode-charts-yellow, #cca700)"></i> <span style="color:var(--vscode-charts-yellow, #cca700)">${realWarningsCount} Warn &middot; Studio</span>`;
        cardBadgeHtml = `<i class="codicon codicon-warning" style="color:var(--vscode-charts-yellow, #cca700)"></i> <span style="color:var(--vscode-charts-yellow, #cca700)">${realWarningsCount} Warning${realWarningsCount > 1 ? 's' : ''} &middot; Studio</span>`;
        tooltipTitle = `${realWarningsCount} warning(s) detected (0 critical errors). Click to open in File Repair Studio tab.`;
        badgeClass += ' has-warnings-only';
    }

    // 1. Locate relevant card or block element
    const cards = Array.from(document.querySelectorAll('.file-mutation-card, details.code-collapsible')) as HTMLElement[];
    cards.forEach(card => {
        const cardPath = (card.dataset.path || '').replace(/\\/g, '/').toLowerCase().trim();
        const matches = card.id === blockId || cardPath === normTarget || cardPath.endsWith('/' + normTarget) || normTarget.endsWith('/' + cardPath);

        if (matches) {
            const actions = card.querySelector('.code-actions');
            let errorBtn = card.querySelector('.file-repair-alert-btn') as HTMLElement;

            if (totalCount > 0) {
                if (!errorBtn && actions) {
                    errorBtn = document.createElement('button');
                    errorBtn.setAttribute('data-filepath', filePath);
                    if (messageId) errorBtn.setAttribute('data-message-id', messageId);
                    if (blockIndex !== undefined) errorBtn.setAttribute('data-block-index', String(blockIndex));
                    if (blockId) errorBtn.setAttribute('data-block-id', blockId);
                    actions.insertBefore(errorBtn, actions.firstChild);
                }
                if (errorBtn) {
                    errorBtn.className = badgeClass;
                    errorBtn.innerHTML = cardBadgeHtml;
                    errorBtn.title = tooltipTitle;
                    if (isWarningsOnly) {
                        errorBtn.style.borderColor = 'rgba(204, 167, 0, 0.4)';
                        errorBtn.style.color = 'var(--vscode-charts-yellow, #cca700)';
                    } else {
                        errorBtn.style.borderColor = '';
                        errorBtn.style.color = '';
                    }
                    (errorBtn as any)._errors = errors;
                    errorBtn.onclick = (e: MouseEvent) => {
                        e.preventDefault();
                        e.stopPropagation();
                        vscode.postMessage({
                            command: 'openFileRepairStudio',
                            filePath,
                            errors
                        });
                    };
                }
            } else if (errorBtn) {
                errorBtn.remove();
            }
        }
    });

    // 2. Locate apply-all rows if present
    const rows = Array.from(document.querySelectorAll('.apply-row')) as HTMLElement[];
    rows.forEach(row => {
        const rowPath = (row.querySelector('.row-path')?.textContent || '').split('(')[0].trim().replace(/\\/g, '/').toLowerCase();
        if (rowPath === normTarget || rowPath.endsWith('/' + normTarget) || normTarget.endsWith('/' + rowPath)) {
            let rowAlertBtn = row.querySelector('.file-repair-alert-btn') as HTMLElement;
            if (totalCount > 0) {
                if (!rowAlertBtn) {
                    rowAlertBtn = document.createElement('button');
                    rowAlertBtn.setAttribute('data-filepath', filePath);
                    if (messageId) rowAlertBtn.setAttribute('data-message-id', messageId);
                    if (blockIndex !== undefined) rowAlertBtn.setAttribute('data-block-index', String(blockIndex));
                    row.appendChild(rowAlertBtn);
                }
                rowAlertBtn.className = badgeClass;
                rowAlertBtn.innerHTML = rowBadgeHtml;
                rowAlertBtn.title = tooltipTitle;
                if (isWarningsOnly) {
                    rowAlertBtn.style.borderColor = 'rgba(204, 167, 0, 0.4)';
                    rowAlertBtn.style.color = 'var(--vscode-charts-yellow, #cca700)';
                } else {
                    rowAlertBtn.style.borderColor = '';
                    rowAlertBtn.style.color = '';
                }
                (rowAlertBtn as any)._errors = errors;
                rowAlertBtn.onclick = (e: MouseEvent) => {
                    e.preventDefault();
                    e.stopPropagation();
                    vscode.postMessage({
                        command: 'openFileRepairStudio',
                        filePath,
                        errors
                    });
                };
            } else if (rowAlertBtn) {
                rowAlertBtn.remove();
            }
        }
    });

    // 3. If the Repair Studio modal is currently open for this file, update its live view
    if (fileRepairStudioState.filePath.replace(/\\/g, '/').toLowerCase().trim() === normTarget) {
        fileRepairStudioState.errors = errors;
        renderRepairErrorsList();
    }
}
(window as any).updateFileDiagnosticsUI = updateFileDiagnosticsUI;

export function renderRepairErrorsList() {
    const listEl = document.getElementById('repair-errors-list');
    const spottedCountEl = document.getElementById('repair-spotted-count');
    const topStats = document.getElementById('repair-top-stats');
    const counterBadge = document.getElementById('repair-error-counter-badge');
    const footerSummary = document.getElementById('repair-footer-summary');
    const selectAllCheck = document.getElementById('repair-select-all-errors') as HTMLInputElement | null;
    const selectedCountLabel = document.getElementById('repair-selected-errors-count');
    const toolbar = document.getElementById('repair-errors-selection-toolbar');

    if (!listEl) return;

    const errors = fileRepairStudioState.errors || [];
    const count = errors.length;

    const criticalErrorsCount = errors.filter((e: any) => (e.severity === 0 || e.severity === 'Error') && !e.isFixed).length;
    const warningsCount = errors.filter((e: any) => (e.severity === 1 || e.severity === 'Warning') && !e.isFixed).length;

    // By default, if selectedErrorIndexes is uninitialized or invalid, select all errors
    if (!fileRepairStudioState.selectedErrorIndexes || fileRepairStudioState.selectedErrorIndexes.size === 0) {
        fileRepairStudioState.selectedErrorIndexes = new Set<number>(errors.map((_, i) => i));
    } else {
        // Prune any indexes that are out of bounds
        const validIndexes = new Set<number>();
        fileRepairStudioState.selectedErrorIndexes.forEach(i => {
            if (i >= 0 && i < count) validIndexes.add(i);
        });
        fileRepairStudioState.selectedErrorIndexes = validIndexes.size > 0 ? validIndexes : new Set(errors.map((_, i) => i));
    }

    const selectedCount = fileRepairStudioState.selectedErrorIndexes.size;

    if (spottedCountEl) spottedCountEl.textContent = String(count);
    if (selectedCountLabel) selectedCountLabel.textContent = `(${selectedCount} of ${count} selected)`;
    if (selectAllCheck) {
        selectAllCheck.checked = count > 0 && selectedCount === count;
        selectAllCheck.indeterminate = selectedCount > 0 && selectedCount < count;
    }
    if (toolbar) {
        toolbar.style.display = count > 0 ? 'flex' : 'none';
    }

    if (topStats) {
        const fileName = (fileRepairStudioState.filePath || 'File').split(/[\\/]/).pop() || 'File';
        if (count === 0) {
            topStats.textContent = `${fileName} · Clean (0 Issues)`;
            topStats.className = 'file-token-badge weight-light';
        } else if (criticalErrorsCount > 0 && warningsCount > 0) {
            topStats.textContent = `${fileName} · ${criticalErrorsCount} Error${criticalErrorsCount > 1 ? 's' : ''}, ${warningsCount} Warn`;
            topStats.className = 'file-token-badge weight-heavy';
        } else if (criticalErrorsCount > 0) {
            topStats.textContent = `${fileName} · ${criticalErrorsCount} Error${criticalErrorsCount > 1 ? 's' : ''}`;
            topStats.className = 'file-token-badge weight-heavy';
        } else {
            topStats.textContent = `${fileName} · ${warningsCount} Warning${warningsCount > 1 ? 's' : ''} (0 Errors)`;
            topStats.className = 'file-token-badge weight-medium';
        }
    }
    if (counterBadge) {
        if (count === 0) {
            counterBadge.textContent = 'Clean (0 Issues)';
            counterBadge.className = 'token-mini-badge weight-light';
        } else if (criticalErrorsCount > 0 && warningsCount > 0) {
            counterBadge.textContent = `${criticalErrorsCount} Err, ${warningsCount} Warn`;
            counterBadge.className = 'token-mini-badge weight-heavy';
        } else if (criticalErrorsCount > 0) {
            counterBadge.textContent = `${criticalErrorsCount} Error${criticalErrorsCount > 1 ? 's' : ''}`;
            counterBadge.className = 'token-mini-badge weight-heavy';
        } else {
            counterBadge.textContent = `${warningsCount} Warning${warningsCount > 1 ? 's' : ''} (0 Errors)`;
            counterBadge.className = 'token-mini-badge weight-medium';
        }
    }
    if (footerSummary) {
        if (count === 0) {
            footerSummary.textContent = '🎉 All diagnostics have been resolved! Click Accept & Keep File to close.';
        } else if (criticalErrorsCount === 0) {
            footerSummary.textContent = `${warningsCount} warning(s) remaining (0 critical errors). You can accept at any time.`;
        } else {
            footerSummary.textContent = `${criticalErrorsCount} error(s) and ${warningsCount} warning(s) remaining (${selectedCount} targeted for next fix). You can accept at any time.`;
        }
    }

    if (count === 0) {
        listEl.innerHTML = `
            <div style="padding: 24px; text-align: center; color: var(--vscode-charts-green); display: flex; flex-direction: column; align-items: center; gap: 8px;">
                <i class="codicon codicon-pass-filled" style="font-size: 28px;"></i>
                <div style="font-weight: 700; font-size: 13px;">No Errors Detected on Disk</div>
                <div style="font-size: 11px; opacity: 0.8; color: var(--vscode-foreground);">The file passes language server diagnostics with 0 errors.</div>
            </div>
        `;
        return;
    }

    listEl.innerHTML = errors.map((e, idx) => {
        const isSelected = fileRepairStudioState.selectedErrorIndexes.has(idx);
        const isFixed = (e as any).isFixed === true;

        const copyPayload = `File: ${fileRepairStudioState.filePath}\nLine ${e.line}:${e.character}\nError: ${e.message}${e.source || e.code ? `\nSource: ${e.source || ''}${e.code ? ' (' + e.code + ')' : ''}` : ''}${e.snippet ? `\n\nCode snippet:\n${e.snippet}` : ''}`;

        if (isFixed) {
            return `
            <div class="repair-error-card fixed" data-idx="${idx}" data-line="${e.line}" style="cursor: pointer; border-left: 3.5px solid var(--vscode-charts-green); background: rgba(46, 204, 113, 0.08); border-color: rgba(46, 204, 113, 0.35);">
                <div class="repair-error-header" style="display: flex; justify-content: space-between; align-items: center;">
                    <div style="display: flex; align-items: center; gap: 8px;">
                        <span class="fixed-check-icon" style="color:white; background:var(--vscode-charts-green); border-radius:3px; width:16px; height:16px; display:inline-flex; align-items:center; justify-content:center; font-size:11px; font-weight:bold;">
                            <i class="codicon codicon-check"></i>
                        </span>
                        <span class="error-line-badge" style="background:var(--vscode-charts-green); color:white;">Line ${e.line}:${e.character}</span>
                        <span class="file-token-badge weight-light" style="border-color:var(--vscode-charts-green); color:var(--vscode-charts-green); font-size:9px; font-weight:bold;"><i class="codicon codicon-pass-filled"></i> FIXED</span>
                        <button type="button" class="code-action-btn secondary-btn goto-error-btn" data-line="${e.line}" data-character="${e.character}" style="height: 18px; font-size: 9px; padding: 0 5px;" title="Go to line in editor">
                            <i class="codicon codicon-go-to-file"></i> Goto
                        </button>
                        <button type="button" class="code-action-btn secondary-btn copy-error-btn" data-copy-text="${encodeURIComponent(copyPayload)}" style="height: 18px; font-size: 9px; padding: 0 5px;" title="Copy error content for external LLM">
                            <i class="codicon codicon-copy"></i> Copy
                        </button>
                    </div>
                    <span class="error-source" style="color:var(--vscode-charts-green); font-weight:bold;"><i class="codicon codicon-check"></i> Resolved</span>
                </div>
                <div class="repair-error-msg" style="margin-top: 4px;">
                    <span style="text-decoration:line-through; opacity:0.7;">${sanitizer.sanitize(e.message)}</span>
                    <span style="color:var(--vscode-charts-green); font-weight:bold; font-size:10.5px; margin-left:6px;">✓ Clean</span>
                </div>
                ${e.snippet ? `<div class="repair-error-snippet" style="border-color:rgba(46,204,113,0.3);"><code>${sanitizer.sanitize(e.snippet)}</code></div>` : ''}
            </div>
            `;
        }

        return `
        <div class="repair-error-card ${isSelected ? 'targeted-error' : 'unselected-error'}" data-idx="${idx}" data-line="${e.line}" style="cursor: pointer; opacity: ${isSelected ? '1' : '0.55'}; transition: opacity 0.15s, border-color 0.15s;">
            <div class="repair-error-header" style="display: flex; justify-content: space-between; align-items: center;">
                <div style="display: flex; align-items: center; gap: 8px;">
                    <input type="checkbox" class="repair-error-checkbox" data-idx="${idx}" ${isSelected ? 'checked' : ''} style="margin: 0; cursor: pointer;">
                    <span class="error-line-badge">Line ${e.line}:${e.character}</span>
                    <button type="button" class="code-action-btn secondary-btn goto-error-btn" data-line="${e.line}" data-character="${e.character}" style="height: 18px; font-size: 9px; padding: 0 5px;" title="Go to line in editor">
                        <i class="codicon codicon-go-to-file"></i> Goto
                    </button>
                    <button type="button" class="code-action-btn secondary-btn copy-error-btn" data-copy-text="${encodeURIComponent(copyPayload)}" style="height: 18px; font-size: 9px; padding: 0 5px;" title="Copy error content for external LLM">
                        <i class="codicon codicon-copy"></i> Copy
                    </button>
                </div>
                <span class="error-source">${sanitizer.sanitize(e.source || e.code || 'Diagnostics')}</span>
            </div>
            <div class="repair-error-msg" style="margin-top: 4px;">${sanitizer.sanitize(e.message)}</div>
            ${e.snippet ? `<div class="repair-error-snippet"><code>${sanitizer.sanitize(e.snippet)}</code></div>` : ''}
        </div>
        `;
    }).join('');

    // Attach row & checkbox listeners for interactive toggling
    listEl.querySelectorAll('.copy-error-btn').forEach((btn: any) => {
        btn.onclick = (e: MouseEvent) => {
            e.preventDefault();
            e.stopPropagation();
            const text = decodeURIComponent(btn.dataset.copyText || '');
            vscode.postMessage({ command: 'copyToClipboard', text });
            try { navigator.clipboard.writeText(text); } catch {}
            const origHtml = btn.innerHTML;
            btn.innerHTML = '<i class="codicon codicon-check"></i> Copied!';
            btn.style.color = 'var(--vscode-charts-green)';
            setTimeout(() => {
                btn.innerHTML = origHtml;
                btn.style.color = '';
            }, 1500);
        };
    });

    listEl.querySelectorAll('.repair-error-card').forEach((card: any) => {
        const idx = parseInt(card.dataset.idx, 10);
        const cb = card.querySelector('.repair-error-checkbox') as HTMLInputElement | null;
        const gotoBtn = card.querySelector('.goto-error-btn') as HTMLElement | null;

        card.onclick = (e: MouseEvent) => {
            if ((e.target as HTMLElement).tagName === 'INPUT' || (e.target as HTMLElement).closest('button')) return;
            e.stopPropagation();
            if (fileRepairStudioState.selectedErrorIndexes.has(idx)) {
                fileRepairStudioState.selectedErrorIndexes.delete(idx);
            } else {
                fileRepairStudioState.selectedErrorIndexes.add(idx);
            }
            renderRepairErrorsList();
        };

        if (gotoBtn) {
            gotoBtn.onclick = (e: MouseEvent) => {
                e.preventDefault();
                e.stopPropagation();
                const l = parseInt(gotoBtn.dataset.line || '1', 10);
                const c = parseInt(gotoBtn.dataset.character || '1', 10);
                vscode.postMessage({ command: 'openFile', path: fileRepairStudioState.filePath, line: l, character: c });
            };
        }

        if (cb) {
            cb.onchange = (e: Event) => {
                e.stopPropagation();
                if (cb.checked) {
                    fileRepairStudioState.selectedErrorIndexes.add(idx);
                } else {
                    fileRepairStudioState.selectedErrorIndexes.delete(idx);
                }
                renderRepairErrorsList();
            };
        }
    });

    // Wire up toolbar buttons (Select All, None, Invert)
    if (selectAllCheck) {
        selectAllCheck.onchange = () => {
            if (selectAllCheck.checked) {
                fileRepairStudioState.selectedErrorIndexes = new Set<number>(errors.map((_, i) => i));
            } else {
                fileRepairStudioState.selectedErrorIndexes.clear();
            }
            renderRepairErrorsList();
        };
    }

    const selectNoneBtn = document.getElementById('repair-select-none-btn');
    if (selectNoneBtn) {
        selectNoneBtn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            fileRepairStudioState.selectedErrorIndexes.clear();
            renderRepairErrorsList();
        };
    }

    const selectInvertBtn = document.getElementById('repair-select-invert-btn');
    if (selectInvertBtn) {
        selectInvertBtn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            const inverted = new Set<number>();
            errors.forEach((_, i) => {
                if (!fileRepairStudioState.selectedErrorIndexes.has(i)) {
                    inverted.add(i);
                }
            });
            fileRepairStudioState.selectedErrorIndexes = inverted;
            renderRepairErrorsList();
        };
    }

    const getErrorCategory = (err: any): 'critical' | 'type' | 'import' | 'warning' | 'cosmetic' => {
        if (err.criticality) return err.criticality;
        const msg = (err.message || '').toLowerCase();
        const isWarning = err.severity === 1 || err.severity === 'Warning' || /warning/i.test(err.source || '') || /warning/i.test(msg);
        if (isWarning) return 'warning';

        if (/syntax|parse|expected|unterminated|unexpected token|cannot find name|is not defined|referenceerror|invalid/i.test(msg)) {
            return 'critical';
        }
        if (/type|assignable|property|does not exist on type|expected \d+ argument|incompatible|signature|mismatch/i.test(msg)) {
            return 'type';
        }
        if (/cannot find module|module not found|import|require|package|unresolved/i.test(msg)) {
            return 'import';
        }
        return 'critical';
    };

    const selectCriticalBtn = document.getElementById('repair-select-critical-btn');
    if (selectCriticalBtn) {
        selectCriticalBtn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            const critSet = new Set<number>();
            errors.forEach((err, i) => {
                if (getErrorCategory(err) === 'critical') {
                    critSet.add(i);
                }
            });
            fileRepairStudioState.selectedErrorIndexes = critSet;
            renderRepairErrorsList();
        };
    }

    const selectTypesBtn = document.getElementById('repair-select-types-btn');
    if (selectTypesBtn) {
        selectTypesBtn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            const typeSet = new Set<number>();
            errors.forEach((err, i) => {
                if (getErrorCategory(err) === 'type') {
                    typeSet.add(i);
                }
            });
            fileRepairStudioState.selectedErrorIndexes = typeSet;
            renderRepairErrorsList();
        };
    }

    const selectImportsBtn = document.getElementById('repair-select-imports-btn');
    if (selectImportsBtn) {
        selectImportsBtn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            const importSet = new Set<number>();
            errors.forEach((err, i) => {
                if (getErrorCategory(err) === 'import') {
                    importSet.add(i);
                }
            });
            fileRepairStudioState.selectedErrorIndexes = importSet;
            renderRepairErrorsList();
        };
    }

    const selectWarningsBtn = document.getElementById('repair-select-warnings-btn');
    if (selectWarningsBtn) {
        selectWarningsBtn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            const warnSet = new Set<number>();
            errors.forEach((err, i) => {
                if (getErrorCategory(err) === 'warning') {
                    warnSet.add(i);
                }
            });
            fileRepairStudioState.selectedErrorIndexes = warnSet;
            renderRepairErrorsList();
        };
    }

    const copySelectedMdBtn = document.getElementById('repair-copy-selected-md-btn') as HTMLElement;
    if (copySelectedMdBtn) {
        copySelectedMdBtn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();

            const selectedIndices = fileRepairStudioState.selectedErrorIndexes || new Set<number>();
            const selectedErrors = errors.filter((_, idx) => selectedIndices.has(idx) && !(errors[idx] as any).isFixed);

            if (selectedErrors.length === 0) {
                vscode.postMessage({ command: 'showWarning', message: 'No errors are currently selected.' });
                return;
            }

            const fileGroups = new Map<string, FileDiagnosticError[]>();
            selectedErrors.forEach(err => {
                const fPath = (fileRepairStudioState.filePath || 'Target File').replace(/\\/g, '/');
                if (!fileGroups.has(fPath)) fileGroups.set(fPath, []);
                fileGroups.get(fPath)!.push(err);
            });

            const mdLines: string[] = [];
            mdLines.push(`# 🛠️ Diagnostic Errors Report (${selectedErrors.length} selected issues across ${fileGroups.size} file(s))\n`);

            fileGroups.forEach((errorsInFile, fPath) => {
                const ext = fPath.split('.').pop() || '';
                let lang = ext.toLowerCase();
                if (lang === 'ts' || lang === 'tsx') lang = 'typescript';
                else if (lang === 'js' || lang === 'jsx') lang = 'javascript';
                else if (lang === 'py') lang = 'python';

                mdLines.push(`## File: \`${fPath}\` (${errorsInFile.length} issue${errorsInFile.length > 1 ? 's' : ''})`);

                errorsInFile.forEach((d, i) => {
                    const srcCode = (d.source || d.code) ? ` [${d.source || ''}${d.code ? ' ' + d.code : ''}]` : '';

                    mdLines.push(`### ${i + 1}. Line ${d.line}:${d.character}${srcCode}`);
                    mdLines.push(`- **Error**: \`${d.message.replace(/`/g, "'")}\``);
                    if (d.snippet) {
                        mdLines.push(`- **Code Snippet**:`);
                        mdLines.push('```' + lang);
                        mdLines.push(d.snippet);
                        mdLines.push('```');
                    }
                    mdLines.push('');
                });

                mdLines.push('---\n');
            });

            const markdownText = mdLines.join('\n').trim();
            vscode.postMessage({ command: 'copyToClipboard', text: markdownText });
            try { navigator.clipboard.writeText(markdownText); } catch {}

            const origHtml = copySelectedMdBtn.innerHTML;
            copySelectedMdBtn.innerHTML = `<i class="codicon codicon-check"></i> Copied (${selectedErrors.length})!`;
            copySelectedMdBtn.style.color = 'var(--vscode-charts-green)';
            setTimeout(() => {
                copySelectedMdBtn.innerHTML = origHtml;
                copySelectedMdBtn.style.color = '';
            }, 2000);
        };
    }
}
(window as any).renderRepairErrorsList = renderRepairErrorsList;

export function renderRepairCodePreview(codeText?: string) {
    const previewEl = document.getElementById('repair-code-preview');
    if (!previewEl) return;
    const text = codeText !== undefined ? codeText : fileRepairStudioState.currentCode;
    previewEl.textContent = text || '(File content empty or loading...)';
}
(window as any).renderRepairCodePreview = renderRepairCodePreview;

export function setRepairRunningState(isRunning: boolean) {
    fileRepairStudioState.isRunning = isRunning;
    const runBtn = document.getElementById('repair-run-btn') as HTMLButtonElement | null;
    const stepInd = document.getElementById('repair-step-indicator');
    const statusText = document.getElementById('repair-round-status');
    const modelSelect = document.getElementById('repair-model-select') as HTMLSelectElement | null;
    const tempSelect = document.getElementById('repair-temp-select') as HTMLSelectElement | null;
    const effortSelect = document.getElementById('repair-effort-select') as HTMLSelectElement | null;
    const promptInput = document.getElementById('repair-prompt-input') as HTMLTextAreaElement | null;

    // Keep dropdowns and prompt editable whenever generation stops
    if (modelSelect) modelSelect.disabled = isRunning;
    if (tempSelect) tempSelect.disabled = isRunning;
    if (effortSelect) effortSelect.disabled = isRunning;
    if (promptInput) promptInput.disabled = isRunning;

    if (runBtn) {
        if (isRunning) {
            runBtn.disabled = false;
            runBtn.classList.remove('apply-btn');
            runBtn.classList.add('delete-btn');
            runBtn.style.setProperty('background', 'var(--vscode-charts-red)', 'important');
            runBtn.title = 'Stop Repair generation immediately';
            runBtn.innerHTML = '<i class="codicon codicon-primitive-square" style="font-size: 16px;"></i><span style="font-size: 9px;">Stop</span>';
        } else {
            runBtn.disabled = false;
            runBtn.classList.remove('delete-btn');
            runBtn.classList.add('apply-btn');
            runBtn.style.setProperty('background', 'var(--vscode-charts-purple)', 'important');
            runBtn.title = 'Run Repair Pass (Enter)';
            runBtn.innerHTML = '<i class="codicon codicon-sparkle" style="font-size: 16px;"></i><span style="font-size: 9px;">Fix</span>';
        }
    }

    if (stepInd) {
        stepInd.style.display = isRunning ? 'flex' : 'none';
    }

    if (statusText && !isRunning) {
        statusText.textContent = 'Ready (Configure settings & click Fix)';
    }
}
(window as any).setRepairRunningState = setRepairRunningState;

export function appendRepairStreamMessage(role: 'user' | 'assistant' | 'system', text: string) {
    const container = document.getElementById('repair-chat-messages');
    if (!container) return;

    const bubble = document.createElement('div');
    bubble.className = `gov-chat-bubble ${role === 'user' ? 'user' : (role === 'assistant' ? 'governor' : 'system')}`;

    const title = role === 'user' ? 'You' : (role === 'assistant' ? 'Repair Agent' : 'Guardian Status');
    const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    bubble.innerHTML = `
        <div class="gov-bubble-header">
            <span style="color: ${role === 'assistant' ? 'var(--vscode-charts-purple)' : (role === 'user' ? 'var(--vscode-charts-blue)' : 'var(--vscode-charts-orange)')}; display: flex; align-items: center; gap: 4px;">
                <i class="codicon ${role === 'assistant' ? 'codicon-sparkle' : (role === 'user' ? 'codicon-account' : 'codicon-shield')}"></i> ${title}
            </span>
            <span>${time}</span>
        </div>
        <div class="markdown-body" style="font-size: 11px; line-height: 1.45;">
            ${(window as any).DOMPurify.sanitize((window as any).marked.parse(text))}
        </div>
    `;

    container.appendChild(bubble);
    container.scrollTop = container.scrollHeight;
}
(window as any).appendRepairStreamMessage = appendRepairStreamMessage;

export function streamRepairChunk(round: number, maxRounds: number, chunk: string, fullText: string, messageId: string) {
    if (!fileRepairStudioState.isRunning) return;
    const container = document.getElementById('repair-chat-messages');
    if (!container) return;

    let bubble = document.getElementById(`repair-bubble-${messageId}`) as HTMLElement;
    if (!bubble) {
        bubble = document.createElement('div');
        bubble.id = `repair-bubble-${messageId}`;
        bubble.className = 'gov-chat-bubble governor';
        bubble.innerHTML = `
            <div class="gov-bubble-header">
                <span style="color: var(--vscode-charts-purple); display: flex; align-items: center; gap: 4px;">
                    <i class="codicon codicon-sparkle"></i> Repair Agent (Round ${round}/${maxRounds})
                </span>
                <span class="gov-live-spinner"><span class="spinner" style="width:10px; height:10px; border-width:1.5px; margin-right:4px;"></span> repairing...</span>
            </div>
            <div class="repair-bubble-stream-content markdown-body" style="font-size: 11px; line-height: 1.45;"></div>
        `;
        container.appendChild(bubble);
    }

    const contentArea = bubble.querySelector('.repair-bubble-stream-content') as HTMLElement;
    if (contentArea) {
        const thinkResult = processThinkTags(fullText);
        let htmlOut = "";

        if (thinkResult.thoughts.length > 0) {
            htmlOut += thinkResult.thoughts.map((t: any) => `
                <div class="plan-scratchpad" style="margin: 4px 0 8px 0; border-left: 3px solid var(--thinking-color);">
                    <details>
                        <summary class="scratchpad-header" style="color: var(--thinking-color); font-size: 10px; font-weight: bold;">
                            <span class="spinner" style="width:9px; height:9px; border-width:1.5px; margin-right:4px;"></span> Reasoning...
                        </summary>
                        <div class="scratchpad-content markdown-body" style="padding: 6px 10px; font-size: 10.5px; opacity: 0.9; max-height: 160px; overflow-y: auto;">
                            ${DOMPurify.sanitize((window as any).marked.parse(t.content || 'Reasoning...'))}
                        </div>
                    </details>
                </div>
            `).join('');
        }

        const findingsList = thinkResult.findings || [];
        if (findingsList.length > 0) {
            htmlOut += findingsList.map((f: string) => `
                <details class="findings-waypoint" open style="margin: 4px 0 8px 0; border-left: 3px solid var(--vscode-charts-blue, #4a90d9);">
                    <summary style="cursor: pointer; font-size: 11px; font-weight: bold; color: var(--vscode-charts-blue, #4a90d9); padding: 3px 8px;">🔎 Findings / Waypoint</summary>
                    <div class="markdown-body" style="padding: 6px 10px; font-size: 11px; opacity: 0.95;">
                        ${DOMPurify.sanitize((window as any).marked.parse(f))}
                    </div>
                </details>
            `).join('');
        }

        const remainingText = thinkResult.processedContent;
        if (remainingText.trim()) {
            htmlOut += DOMPurify.sanitize((window as any).marked.parse(remainingText));
        }

        contentArea.innerHTML = htmlOut || '<div class="spinner" style="width:10px; height:10px; border-width:1.5px;"></div>';
    }

    container.scrollTop = container.scrollHeight;
}
(window as any).streamRepairChunk = streamRepairChunk;

export function populateRepairModelSelect(models?: any[], selectedModel?: string) {
    const select = document.getElementById('repair-model-select') as HTMLSelectElement | null;
    if (!select) return;
    const modelList = (models && models.length > 0) ? models : ((state as any).models || []);
    const targetSel = selectedModel || fileRepairStudioState.model || state.currentModelName || '';

    if (modelList.length > 0) {
        select.innerHTML = modelList.map((m: any) => {
            const id = m.id || m;
            const name = m.name || id;
            const isMatch = id === targetSel || (targetSel && (id.endsWith('::' + targetSel) || targetSel.endsWith('::' + id)));
            return `<option value="${id}" ${isMatch ? 'selected' : ''}>${name}</option>`;
        }).join('');
    } else if (targetSel) {
        select.innerHTML = `<option value="${targetSel}" selected>${targetSel}</option>`;
    } else {
        select.innerHTML = `<option value="default" selected>Default Model</option>`;
    }
}

export function openFileRepairStudio(
    filePath: string,
    errors: FileDiagnosticError[] = [],
    messageId?: string,
    blockIndex?: number,
    blockId?: string
) {
    fileRepairStudioState.filePath = filePath;
    fileRepairStudioState.errors = errors;
    if (errors.length === 1) {
        fileRepairStudioState.selectedErrorIndexes = new Set<number>([0]);
    }
    populateRepairModelSelect();
    vscode.postMessage({
        command: 'openFileRepairStudio',
        filePath,
        errors,
        messageId,
        blockIndex,
        blockId
    });
}
(window as any).openFileRepairStudio = openFileRepairStudio;

export function triggerRepairPass(promptText?: string) {
    if (fileRepairStudioState.isRunning) return;

    // Filter target errors based on user checkboxes
    const allErrors = fileRepairStudioState.errors || [];
    const selectedIdxs = fileRepairStudioState.selectedErrorIndexes || new Set<number>();
    const targetedErrors = allErrors.filter((_, idx) => selectedIdxs.has(idx));

    if (allErrors.length > 0 && targetedErrors.length === 0) {
        vscode.postMessage({ command: 'showError', message: 'Please select at least one error to repair, or click "Select All".' });
        return;
    }

    fileRepairStudioState.round++;
    setRepairRunningState(true);

    const roundBadge = document.getElementById('repair-round-badge');
    if (roundBadge) roundBadge.textContent = `Round ${fileRepairStudioState.round} / ${fileRepairStudioState.maxRounds}`;

    const stepText = document.getElementById('repair-step-text');
    if (stepText) stepText.textContent = `Analyzing diagnostics & drafting repair (Round ${fileRepairStudioState.round})...`;

    if (promptText) {
        appendRepairStreamMessage('user', promptText);
        fileRepairStudioState.history.push({ role: 'user', text: promptText });
    }

    const modelSelect = document.getElementById('repair-model-select') as HTMLSelectElement;
    const tempSelect = document.getElementById('repair-temp-select') as HTMLSelectElement;
    const effortSelect = document.getElementById('repair-effort-select') as HTMLSelectElement;
    const roundsInput = document.getElementById('repair-max-rounds-input') as HTMLInputElement | null;

    const selectedModel = modelSelect?.value || fileRepairStudioState.model || '';
    const tempVal = tempSelect?.value;
    const parsedTemp = (tempVal === 'auto' || !tempVal) ? undefined : parseFloat(tempVal);
    const selectedEffort = (effortSelect?.value || fileRepairStudioState.reasoningEffort || 'none') as any;
    const customMaxRounds = roundsInput ? parseInt(roundsInput.value, 10) : undefined;
    if (customMaxRounds && !isNaN(customMaxRounds) && customMaxRounds > 0) {
        fileRepairStudioState.maxRounds = customMaxRounds;
    }

    vscode.postMessage({
        command: 'runFileRepairPass',
        filePath: fileRepairStudioState.filePath,
        messageId: fileRepairStudioState.messageId,
        blockIndex: fileRepairStudioState.blockIndex,
        blockId: fileRepairStudioState.blockId,
        prompt: promptText,
        round: fileRepairStudioState.round,
        maxRounds: fileRepairStudioState.maxRounds,
        errors: targetedErrors.length > 0 ? targetedErrors : allErrors,
        model: selectedModel,
        temperature: parsedTemp,
        reasoningEffort: selectedEffort
    });
}
(window as any).triggerRepairPass = triggerRepairPass;

export const governorStudioState = {
    caller: 'chat' as 'chat' | 'wizard',
    candidateFiles: [] as GovernorCandidateFile[],
    mutedSet: new Set<string>(),
    newAddedFiles: new Set<string>(),
    history: [] as { role: 'user' | 'assistant'; text: string; discoverySteps?: any[]; advice?: string; rationale?: string }[],
    searchFilter: '',
    initialPrompt: '',
    customCapacity: undefined as number | undefined,
    targetPercent: 70,
    reasoningEffort: 'none' as 'none' | 'low' | 'medium' | 'high' | 'max',
    ignoreContextSize: false
};
(window as any).governorStudioState = governorStudioState;

export function renderGovernorFileList() {
    const listEl = document.getElementById('gov-files-list');
    if (!listEl) return;

    const files = governorStudioState.candidateFiles;
    const filter = (governorStudioState.searchFilter || '').trim();
    const mutedSet = governorStudioState.mutedSet;

    const matcher = createFilePatternMatcher(filter);
    const filtered = filter
        ? files.filter(f => matcher(f.path, f.fileName))
        : files;

    if (filtered.length === 0) {
        listEl.innerHTML = '<div style="padding: 20px; opacity: 0.6; text-align: center; font-size: 11px;">No matching candidate files in context.</div>';
        return;
    }

    listEl.innerHTML = filtered.map(f => {
        const isMuted = mutedSet.has(f.path.toLowerCase().trim());
        const tokStr = f.tokens >= 1000 ? `${(f.tokens / 1000).toFixed(1)}k` : `${f.tokens}`;
        const icon = isMuted ? 'codicon-eye-closed' : 'codicon-check';
        const color = isMuted ? 'var(--vscode-charts-orange)' : 'var(--vscode-charts-green)';

        const bytes = f.bytes || Math.round(f.tokens * 3.5);
        let formattedBytes = `${bytes} B`;
        if (bytes >= 1024 * 1024) formattedBytes = `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
        else if (bytes >= 1024) formattedBytes = `${(bytes / 1024).toFixed(1)} KB`;

        const isAdded = governorStudioState.newAddedFiles?.has(f.path.toLowerCase().trim());
        const addedTag = isAdded ? '<span style="font-size: 9px; background: rgba(0, 122, 204, 0.25); color: var(--vscode-charts-blue); font-weight: bold; padding: 1px 4px; border-radius: 3px; margin-right: 4px;">ADDED</span>' : '';

        return `
        <div class="gov-file-row ${isMuted ? 'is-muted' : 'is-active'}" data-path="${f.path}">
            <div style="display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0;">
                <i class="codicon ${icon}" style="color: ${color}; flex-shrink: 0; font-size: 13px;"></i>
                <div style="min-width: 0; flex: 1;">
                    <div class="gov-file-title" style="font-weight: 600; font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${f.path}">${addedTag}${f.fileName}</div>
                    ${f.dirName ? `<div style="font-size: 9px; opacity: 0.5; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${f.dirName}</div>` : ''}
                </div>
            </div>
            <div style="display: flex; align-items: center; gap: 6px; flex-shrink: 0;">
                <span class="file-token-badge ${isMuted ? 'weight-muted' : 'weight-light'}" title="Size: ${bytes.toLocaleString()} bytes">${isMuted ? `${formattedBytes} [MUTED]` : `${formattedBytes} (~${tokStr} tok)`}</span>
                <button type="button" class="code-action-btn secondary-btn gov-row-toggle-btn" data-path="${f.path}" style="height: 20px; font-size: 9px; padding: 0 6px;">
                    ${isMuted ? 'Reveal (Edit)' : 'Mute (Reference)'}
                </button>
            </div>
        </div>`;
    }).join('');

    // Update numbers and metrics
    const totalFiles = files.length;
    const mutedCount = files.filter(f => mutedSet.has(f.path.toLowerCase().trim())).length;
    const activeCount = totalFiles - mutedCount;

    let activeTokens = 0;
    let activeBytes = 0;
    files.forEach(f => {
        if (!mutedSet.has(f.path.toLowerCase().trim())) {
            activeTokens += f.tokens;
            activeBytes += (f.bytes || Math.round(f.tokens * 3.5));
        }
    });

    const activeTokStr = activeTokens >= 1000 ? `${(activeTokens / 1000).toFixed(1)}k` : `${activeTokens}`;

    const activeCountEl = document.getElementById('gov-active-count');
    if (activeCountEl) activeCountEl.textContent = String(activeCount);
    const mutedCountEl = document.getElementById('gov-muted-count');
    if (mutedCountEl) mutedCountEl.textContent = String(mutedCount);

    const tokenLoadLabel = document.getElementById('gov-token-load-label');
    if (tokenLoadLabel) tokenLoadLabel.textContent = `~${activeTokStr} tok active`;

    // ── 📊 CONTEXT PROGRESS BAR & CAPACITY HUD INTEGRATION ──────────────────
    const isIgnoreLimit = governorStudioState.ignoreContextSize === true;
    const defaultCapacity = getContextCapacity();
    const capacity = (typeof governorStudioState.customCapacity === 'number' && governorStudioState.customCapacity > 0)
        ? governorStudioState.customCapacity
        : defaultCapacity;
    const targetPct = (typeof governorStudioState.targetPercent === 'number' && governorStudioState.targetPercent > 0)
        ? governorStudioState.targetPercent
        : (state.capabilities?.contextGovernorTargetThreshold ?? 70);
    const targetBudget = isIgnoreLimit ? 100000000 : Math.round(capacity * (targetPct / 100));
    const targetBudgetStr = targetBudget >= 1000 ? `${(targetBudget / 1000).toFixed(1)}k` : `${targetBudget}`;
    const capacityStr = isIgnoreLimit ? 'Unlimited' : (capacity >= 1000 ? `${(capacity / 1000).toFixed(0)}k` : `${capacity}`);

    const pct = capacity > 0 ? (activeTokens / capacity) * 100 : 0;
    const clampedPct = isIgnoreLimit ? Math.min(100, (activeTokens / 300000) * 100) : Math.min(100, Math.max(0, pct));

    const loadDetailEl = document.getElementById('gov-context-load-detail');
    if (loadDetailEl) {
        let sizeFormatted = `${activeBytes} B`;
        if (activeBytes >= 1024 * 1024) sizeFormatted = `${(activeBytes / (1024 * 1024)).toFixed(1)} MB`;
        else if (activeBytes >= 1024) sizeFormatted = `${(activeBytes / 1024).toFixed(1)} KB`;
        loadDetailEl.textContent = isIgnoreLimit
            ? `${activeTokens.toLocaleString()} tokens active · ${sizeFormatted} (Context Limit Ignored)`
            : `${activeTokens.toLocaleString()} / ${capacity.toLocaleString()} tokens (${pct.toFixed(1)}% · ${sizeFormatted})`;
    }

    const budgetBadge = document.getElementById('gov-context-budget-badge');
    if (budgetBadge) {
        if (isIgnoreLimit) {
            budgetBadge.textContent = 'Unlimited (Ignored)';
            budgetBadge.className = 'token-mini-badge weight-light';
        } else if (pct > 95) {
            budgetBadge.textContent = 'Overflow (>95%)';
            budgetBadge.className = 'token-mini-badge weight-heavy';
        } else if (pct > targetPct) {
            budgetBadge.textContent = `Over Target (>${targetPct}%)`;
            budgetBadge.className = 'token-mini-badge weight-medium';
        } else {
            budgetBadge.textContent = `Optimal (<${targetPct}%)`;
            budgetBadge.className = 'token-mini-badge weight-light';
        }
    }

    const targetLabel = document.getElementById('gov-target-budget-label');
    if (targetLabel) {
        targetLabel.textContent = isIgnoreLimit
            ? 'Target Budget: Unlimited (All Task Files Allowed)'
            : `Target Budget: ${targetPct}% (~${targetBudgetStr} tok)`;
    }

    const capLabel = document.getElementById('gov-context-capacity-label');
    if (capLabel) {
        capLabel.textContent = isIgnoreLimit ? 'Capacity: Ignored' : `Capacity: ${capacityStr} tok`;
    }

    const progressBar = document.getElementById('gov-context-progress-bar');
    if (progressBar) {
        progressBar.style.width = `${clampedPct}%`;
        progressBar.className = `token-progress-bar ${pct > 95 ? 'range-danger' : (pct > targetPct ? 'range-warning' : 'range-safe')}`;
    }

    const marker = document.getElementById('gov-target-threshold-marker');
    if (marker) {
        marker.style.left = `${Math.min(100, Math.max(0, targetPct))}%`;
    }

    const topStats = document.getElementById('gov-top-stats');
    if (topStats) topStats.textContent = `${activeCount} Active (~${activeTokStr} tok / ${pct.toFixed(0)}%) \u00B7 ${mutedCount} Muted`;

    const footerSummary = document.getElementById('gov-footer-summary');
    if (footerSummary) {
        footerSummary.textContent = isIgnoreLimit
            ? `${activeCount} files loaded with content [C] (Context limit ignored for export/manual curation).`
            : `${activeCount} files will be loaded with content [C], ${mutedCount} kept in tree at 0 tokens [M].`;
    }
}
(window as any).renderGovernorFileList = renderGovernorFileList;

export function streamGovernorChunk(round: number, maxRounds: number, chunk: string, fullText: string, messageId: string) {
    const container = document.getElementById('gov-chat-messages');
    if (!container) return;

    const roundCountEl = document.getElementById('gov-round-count');
    if (roundCountEl) {
        roundCountEl.textContent = `Round ${round} / ${maxRounds}`;
        roundCountEl.style.color = 'var(--vscode-charts-orange)';
        roundCountEl.style.fontWeight = 'bold';
    }

    let bubble = document.getElementById(`gov-bubble-${messageId}`) as HTMLElement;
    if (!bubble) {
        bubble = document.createElement('div');
        bubble.id = `gov-bubble-${messageId}`;
        bubble.className = 'gov-chat-bubble governor';
        bubble.innerHTML = `
            <div class="gov-bubble-header">
                <span style="color: var(--vscode-charts-orange); display: flex; align-items: center; gap: 4px;">
                    <i class="codicon codicon-law"></i> Context Governor (Round ${round}/${maxRounds})
                </span>
                <span class="gov-live-spinner"><span class="spinner" style="width:10px; height:10px; border-width:1.5px; margin-right:4px;"></span> streaming...</span>
            </div>
            <div class="gov-bubble-stream-content markdown-body" style="font-size: 11px; line-height: 1.45;"></div>
        `;
        container.appendChild(bubble);
    }

    const contentArea = bubble.querySelector('.gov-bubble-stream-content') as HTMLElement;
    if (contentArea) {
        const thinkResult = processThinkTags(fullText);
        let htmlOut = "";

        if (thinkResult.thoughts.length > 0) {
            htmlOut += thinkResult.thoughts.map((t: any) => `
                <div class="plan-scratchpad" style="margin: 4px 0 8px 0; border-left: 3px solid var(--thinking-color);">
                    <details>
                        <summary class="scratchpad-header" style="color: var(--thinking-color); font-size: 10px; font-weight: bold;">
                            <span class="spinner" style="width:9px; height:9px; border-width:1.5px; margin-right:4px;"></span> Thinking...
                        </summary>
                        <div class="scratchpad-content markdown-body" style="padding: 6px 10px; font-size: 10.5px; opacity: 0.9; max-height: 180px; overflow-y: auto;">
                            ${DOMPurify.sanitize((window as any).marked.parse(t.content || 'Thinking...'))}
                        </div>
                    </details>
                </div>
            `).join('');
        }

        const findingsList = thinkResult.findings || [];
        if (findingsList.length > 0) {
            htmlOut += findingsList.map((f: string) => `
                <details class="findings-waypoint" open style="margin: 4px 0 8px 0; border-left: 3px solid var(--vscode-charts-blue, #4a90d9);">
                    <summary style="cursor: pointer; font-size: 11px; font-weight: bold; color: var(--vscode-charts-blue, #4a90d9); padding: 3px 8px;">🔎 Findings / Waypoint</summary>
                    <div class="markdown-body" style="padding: 6px 10px; font-size: 11px; opacity: 0.95;">
                        ${DOMPurify.sanitize((window as any).marked.parse(f))}
                    </div>
                </details>
            `).join('');
        }

        const remainingText = thinkResult.processedContent;
        if (remainingText.trim()) {
            htmlOut += DOMPurify.sanitize((window as any).marked.parse(remainingText));
        }

        contentArea.innerHTML = htmlOut || '<div class="spinner" style="width:10px; height:10px; border-width:1.5px;"></div>';
    }

    container.scrollTop = container.scrollHeight;
}
(window as any).streamGovernorChunk = streamGovernorChunk;

export function setGovernorRunningState(isRunning: boolean) {
    (state as any).isGovernorRunning = isRunning;
    const runBtn = document.getElementById('governor-filter-run-btn') as HTMLButtonElement;
    const runIcon = document.getElementById('gov-run-icon');
    const stepInd = document.getElementById('gov-step-indicator');

    if (runBtn) {
        if (isRunning) {
            runBtn.disabled = false;
            runBtn.classList.remove('apply-btn');
            runBtn.classList.add('delete-btn');
            runBtn.style.setProperty('background', 'var(--vscode-charts-red)', 'important');
            runBtn.title = 'Stop Governor generation immediately (Esc)';
            runBtn.innerHTML = '<i class="codicon codicon-primitive-square" style="font-size: 16px;"></i><span style="font-size: 9px;">Stop</span>';
        } else {
            runBtn.disabled = false;
            runBtn.classList.remove('delete-btn');
            runBtn.classList.add('apply-btn');
            runBtn.style.setProperty('background', 'var(--vscode-charts-orange)', 'important');
            runBtn.title = 'Send prompt to Governor (Enter)';
            runBtn.innerHTML = '<i class="codicon codicon-send" style="font-size: 16px;"></i><span style="font-size: 9px;">Filter</span>';
        }
    }

    if (stepInd) {
        stepInd.style.display = isRunning ? 'flex' : 'none';
    }
}
(window as any).setGovernorRunningState = setGovernorRunningState;

export function appendGovernorDiscoveryStep(action: { type: string; label: string; detail?: string; path?: string; tokens?: number; bytes?: number }) {
    const container = document.getElementById('gov-chat-messages');
    if (!container) return;

    let stepsContainer = container.querySelector('.gov-live-discovery-group') as HTMLElement;
    if (!stepsContainer) {
        stepsContainer = document.createElement('div');
        stepsContainer.className = 'gov-live-discovery-group';
        stepsContainer.style.cssText = "display: flex; flex-direction: column; gap: 4px; margin-bottom: 8px; padding: 6px 10px; background: rgba(0,0,0,0.18); border-radius: 6px; border: 1px dashed var(--vscode-widget-border);";
        stepsContainer.innerHTML = `
            <div style="font-size: 9px; font-weight: 800; text-transform: uppercase; color: var(--vscode-charts-orange); opacity: 0.9; display: flex; align-items: center; gap: 4px;">
                <i class="codicon codicon-sparkle"></i> Autonomous Discovery Steps
            </div>
            <div class="gov-discovery-chips-container" style="display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px;"></div>
        `;
        container.appendChild(stepsContainer);
    }

    const chipsArea = stepsContainer.querySelector('.gov-discovery-chips-container');
    if (chipsArea) {
        const chip = document.createElement('div');
        chip.className = `gov-discovery-chip ${action.type || 'thought'}`;
        chip.innerHTML = `
            <i class="codicon ${action.type === 'grep' ? 'codicon-search' : (action.type === 'sparql' ? 'codicon-graph' : (action.type === 'peek' ? 'codicon-eye' : (action.type === 'add_file' ? 'codicon-diff-added' : (action.type === 'structure' ? 'codicon-book' : 'codicon-symbol-misc'))))}"></i>
            <span>${sanitizer.sanitize(action.label || 'Step')}</span>
            ${action.detail ? `<span style="opacity:0.6;">(${sanitizer.sanitize(action.detail)})</span>` : ''}
        `;
        chipsArea.appendChild(chip);
    }

    // If a new file was added from the workspace, integrate it into candidateFiles dynamically
    if (action.type === 'add_file' && action.path) {
        const studioState = (window as any).governorStudioState;
        if (studioState) {
            const rawPath = action.path.replace(/\\/g, '/');
            const cleanPath = rawPath.toLowerCase().trim();
            studioState.newAddedFiles?.add(cleanPath);

            const exists = studioState.candidateFiles.some((cf: any) => cf.path.toLowerCase() === cleanPath);
            if (!exists) {
                const fileName = rawPath.split('/').pop() || rawPath;
                const dirName = rawPath.includes('/') ? rawPath.substring(0, rawPath.lastIndexOf('/')) : '';
                const tokens = action.tokens || 500;
                const bytes = action.bytes || Math.round(tokens * 3.5);
                studioState.candidateFiles.push({
                    path: rawPath,
                    fileName,
                    dirName,
                    tokens,
                    bytes
                });
                renderGovernorFileList();
            }
        }
    }

    container.scrollTop = container.scrollHeight;
}
(window as any).appendGovernorDiscoveryStep = appendGovernorDiscoveryStep;

export function appendGovernorMessage(role: 'user' | 'assistant', text: string, data?: { discoverySteps?: any[]; advice?: string; signatures?: string; rationale?: string }) {
    const container = document.getElementById('gov-chat-messages');
    if (!container) return;

    const bubble = document.createElement('div');
    bubble.className = `gov-chat-bubble ${role === 'user' ? 'user' : 'governor'}`;

    if (role === 'user') {
        bubble.innerHTML = `
            <div class="gov-bubble-header">
                <span>You</span>
                <span>${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
            </div>
            <div style="font-weight: 600; white-space: pre-wrap;">${sanitizer.sanitize(text)}</div>
        `;
    } else {
        const steps = data?.discoverySteps || [];
        let stepsHtml = '';
        if (steps.length > 0) {
            const items = steps.map((s: any) => `
                <div class="gov-discovery-chip ${s.type || 'thought'}">
                    <i class="codicon ${s.type === 'grep' ? 'codicon-search' : (s.type === 'sparql' ? 'codicon-graph' : (s.type === 'peek' ? 'codicon-eye' : (s.type === 'structure' ? 'codicon-book' : 'codicon-symbol-misc')))}"></i>
                    <span>${sanitizer.sanitize(s.label || s.query || 'Step')}</span>
                    ${s.detail ? `<span style="opacity:0.6;">(${sanitizer.sanitize(s.detail)})</span>` : ''}
                </div>
            `).join('');

            stepsHtml = `
            <div style="display: flex; flex-direction: column; gap: 4px; margin-bottom: 6px; padding: 6px 8px; background: rgba(0,0,0,0.15); border-radius: 6px; border: 1px dashed var(--vscode-widget-border);">
                <div style="font-size: 9px; font-weight: 800; text-transform: uppercase; color: var(--vscode-charts-orange); opacity: 0.85;">
                    <i class="codicon codicon-sparkle"></i> Autonomous Discovery Steps Taken
                </div>
                <div style="display: flex; flex-wrap: wrap; gap: 4px;">${items}</div>
            </div>`;
        }

        const signaturesHtml = data?.signatures ? `
            <div style="padding: 8px 12px; background: rgba(155, 89, 182, 0.08); border-left: 3px solid var(--vscode-charts-purple); border-radius: 4px; margin-top: 6px;">
                <strong style="color: var(--vscode-charts-purple); font-size: 11px; display: flex; align-items: center; gap: 6px;">
                    <i class="codicon codicon-graph"></i> Muted Files Architecture & Signatures
                </strong>
                <div class="markdown-body" style="font-size: 11.5px; opacity: 0.9; margin-top: 4px; min-height: 60px; max-height: 380px; overflow-y: auto; line-height: 1.45;">
                    ${(window as any).DOMPurify.sanitize((window as any).marked.parse(data.signatures)).trim()}
                </div>
            </div>
        ` : '';

        const adviceHtml = data?.advice ? `
            <div style="padding: 6px 10px; background: rgba(0, 122, 204, 0.08); border-left: 3px solid var(--vscode-charts-blue); border-radius: 4px; margin-top: 4px;">
                <strong style="color: var(--vscode-charts-blue); font-size: 11px;">Advice for Worker:</strong>
                <div style="font-size: 11px; opacity: 0.9; margin-top: 2px;">${sanitizer.sanitize(data.advice)}</div>
            </div>
        ` : '';

        const rationaleHtml = data?.rationale ? `
            <div style="font-size: 11px; opacity: 0.9; line-height: 1.4; margin-top: 2px;">${sanitizer.sanitize(data.rationale)}</div>
        ` : '';

        bubble.innerHTML = `
            <div class="gov-bubble-header">
                <span style="color: var(--vscode-charts-orange); display: flex; align-items: center; gap: 4px;">
                    <i class="codicon codicon-law"></i> Context Governor
                </span>
                <span>${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
            </div>
            ${stepsHtml}
            ${rationaleHtml}
            ${signaturesHtml}
            ${adviceHtml}
        `;
    }

    container.appendChild(bubble);
    container.scrollTop = container.scrollHeight;
}
(window as any).appendGovernorMessage = appendGovernorMessage;

export function openGovernorFilterModal(initialPrompt?: string) {
    const modal = document.getElementById('governor-filter-modal');
    if (!modal) return;
    refreshVisibilityPresetsDropdowns();

    const isWizard = state.governorCaller === 'wizard';
    governorStudioState.caller = isWizard ? 'wizard' : 'chat';
    governorStudioState.searchFilter = '';
    governorStudioState.history = [];
    governorStudioState.initialPrompt = initialPrompt || '';
    governorStudioState.ignoreContextSize = state.capabilities?.ignoreContextSize === true;

    // Collect candidate files
    const allFiles: (string | { path: string, bytes?: number, tokens?: number })[] = (isWizard && wizardCandidateFiles.length > 0)
        ? wizardCandidateFiles
        : (state.lastContextData?.files || []);
    governorStudioState.candidateFiles = allFiles.map((f: any) => {
        const rawPath = typeof f === 'string' ? f : (f.path || '');
        const normPath = rawPath.replace(/\\/g, '/');
        const fileName = normPath.split('/').pop() || normPath;
        const dirName = normPath.includes('/') ? normPath.substring(0, normPath.lastIndexOf('/')) : '';
        const tokens = (typeof f === 'object' && f.tokens) ? f.tokens : (state.fileTokensMap?.[rawPath] || Math.ceil((f.bytes || 1000) / 3.5));
        const bytes = (typeof f === 'object' && f.bytes) ? f.bytes : Math.round(tokens * 3.5);
        return { path: rawPath, fileName, dirName, tokens, bytes };
    });

    // Populate initial mutedSet
    const initialMuted = isWizard
        ? (state.wizardMutedFiles || [])
        : (state.mutedFiles || state.lastContextData?.mutedFiles || []);

    governorStudioState.mutedSet = new Set(initialMuted.map(m => m.replace(/\\/g, '/').toLowerCase().trim()));
    governorStudioState.newAddedFiles = new Set();

    // Clear chat stream and render welcome
    const chatContainer = document.getElementById('gov-chat-messages');
    if (chatContainer) {
        chatContainer.innerHTML = '';
        const initialText = initialPrompt ? `Working on task: "${initialPrompt}". Analyzing files and token budget...` : `Hello! Describe your technical objective, and I will scout the project, evaluate dependencies, query the architecture ontology, and prepare the exact context needed:

**Capabilities:**
- 🛠️ **Files to Edit**: Handed to the worker with full content loaded ([C])
- 📖 **Reference Files**: Summarized into the Architecture Guide (\`.lollms/structure.md\`) and muted ([M], 0 tokens)
- 📝 **Analysis Paragraph**: I will provide an architectural overview explaining codebase relationships to the worker.

**My Autonomous Tools:**
- 🔍 \`Grep Search\`: \`<grep pattern="..." />\`
- 📊 \`SPARQL Query\`: \`<sparql query="..." />\`
- 📄 \`Peek Files\`: \`<peek_files path="..." lines="30" />\`
- 📖 \`Full File Read\`: \`<read_full_file path="..." />\`
- 🏛️ \`Structure Guide\`: \`<structure>...</structure>\`
- ➕ \`Add Files\`: \`<add_files_to_context>\\npath/to/file.ext\\n</add_files_to_context>

\``;

        appendGovernorMessage('assistant', initialText, {
            rationale: "Candidate files are loaded on the right. You can prompt or reprompt anytime, or manually toggle files directly."
        });
    }

    const promptInput = document.getElementById('governor-filter-prompt') as HTMLTextAreaElement;
    if (promptInput) {
        promptInput.value = initialPrompt || '';
    }

    const stepIndicator = document.getElementById('gov-step-indicator');
    if (stepIndicator) stepIndicator.style.display = 'none';

    const roundCountEl = document.getElementById('gov-round-count');
    if (roundCountEl) {
        roundCountEl.textContent = 'Ready';
        roundCountEl.style.color = '';
        roundCountEl.style.fontWeight = '';
    }

    // Initialize Governor Budget and Effort Controls
    const budgetSelect = document.getElementById('gov-budget-preset-select') as HTMLSelectElement;
    const customCapInput = document.getElementById('gov-custom-capacity-input') as HTMLInputElement;
    const targetPctInput = document.getElementById('gov-target-percent-input') as HTMLInputElement;
    const effortSelect = document.getElementById('gov-effort-select') as HTMLSelectElement;

    if (budgetSelect && customCapInput) {
        if (governorStudioState.customCapacity) {
            const matchedOption = Array.from(budgetSelect.options).find(o => o.value === String(governorStudioState.customCapacity));
            if (matchedOption) {
                budgetSelect.value = String(governorStudioState.customCapacity);
                customCapInput.style.display = 'none';
            } else {
                budgetSelect.value = 'custom';
                customCapInput.style.display = 'inline-block';
                customCapInput.value = String(governorStudioState.customCapacity);
            }
        } else {
            budgetSelect.value = 'model';
            customCapInput.style.display = 'none';
            customCapInput.value = String(getContextCapacity());
        }
    }

    if (targetPctInput) {
        targetPctInput.value = String(governorStudioState.targetPercent || state.capabilities?.contextGovernorTargetThreshold || 70);
    }

    if (effortSelect) {
        effortSelect.value = governorStudioState.reasoningEffort || 'high';
    }

    const ignoreCheck = document.getElementById('gov-ignore-context-size') as HTMLInputElement;
    if (ignoreCheck) {
        ignoreCheck.checked = governorStudioState.ignoreContextSize;
    }

    renderGovernorFileList();

    modal.style.setProperty('z-index', '110000', 'important');
    modal.style.display = 'flex';
    modal.classList.add('visible');
    setTimeout(() => { promptInput?.focus(); }, 100);
}
(window as any).openGovernorFilterModal = openGovernorFilterModal;

export interface WizardCandidateFile {
    path: string;
    fileName: string;
    dirName: string;
    tokens: number;
    bytes: number;
    mtime: number;
    state?: string;
    symbols?: string[];
}

export let wizardCandidateFiles: WizardCandidateFile[] = [];
export let wizardMutedSet: Set<string> = new Set<string>();
export let wizardStagedImages: { name: string; data: string }[] = [];
(window as any).wizardStagedImages = wizardStagedImages;
(window as any).wizardMutedSet = wizardMutedSet;

let wizardFileListRenderSeq = 0;

export function areWizardPathsEqual(pathA: string, pathB: string): boolean {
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

export function getCanonicalWizardMutedList(): string[] {
    const out: string[] = [];
    wizardMutedSet.forEach(rawNorm => {
        const cand = wizardCandidateFiles.find(f => areWizardPathsEqual(f.path, rawNorm));
        const val = cand ? cand.path : rawNorm;
        if (!out.some(existing => areWizardPathsEqual(existing, val))) {
            out.push(val);
        }
    });
    return out;
}

export function setWizardFilesMuted(paths: string[], mute: boolean): void {
    for (const p of paths) {
        const clean = p.replace(/\\/g, '/').toLowerCase().trim();
        if (!clean) continue;
        for (const existing of Array.from(wizardMutedSet)) {
            if (areWizardPathsEqual(existing, clean)) {
                wizardMutedSet.delete(existing);
            }
        }
        if (mute) {
            wizardMutedSet.add(clean);
        }
    }
    state.wizardMutedFiles = getCanonicalWizardMutedList();
    (window as any).wizardMutedSet = wizardMutedSet;
}

export function renderWizardStagedImages() {
    const previewArea = document.getElementById('wizard-image-preview-area');
    if (!previewArea) return;

    if (wizardStagedImages.length === 0) {
        previewArea.style.display = 'none';
        previewArea.innerHTML = '';
        updateWizardContextBar();
        return;
    }

    previewArea.style.display = 'flex';
    previewArea.innerHTML = wizardStagedImages.map((img, idx) => `
        <div class="staged-image-card" style="background-image: url(${img.data}); width: 55px; height: 55px;">
            <div class="remove-btn wizard-remove-img-btn" data-idx="${idx}" title="Remove image">&times;</div>
        </div>
    `).join('');

    previewArea.querySelectorAll('.wizard-remove-img-btn').forEach((btn: any) => {
        btn.onclick = (e: MouseEvent) => {
            e.stopPropagation();
            const idx = parseInt(btn.dataset.idx, 10);
            if (!isNaN(idx)) {
                wizardStagedImages.splice(idx, 1);
                renderWizardStagedImages();
            }
        };
    });

    updateWizardContextBar();
}
(window as any).renderWizardStagedImages = renderWizardStagedImages;

export function updateWizardContextBar() {
    const capacity = getContextCapacity();
    const targetPct = state.capabilities?.contextGovernorTargetThreshold ?? 70;
    const targetBudget = Math.round(capacity * (targetPct / 100));

    let activeFilesTokens = 0;
    let activeFilesBytes = 0;
    let activeCount = 0;
    let mutedCount = 0;

    wizardCandidateFiles.forEach(f => {
        const isMuted = Array.from(wizardMutedSet).some(m => areWizardPathsEqual(m, f.path));
        if (isMuted) {
            mutedCount++;
        } else {
            activeCount++;
            const isDefOnly = f.state === 'definitions-only' || f.state === 'structure' || f.state === 'definitions';
            const effTokens = isDefOnly ? Math.min(f.tokens, Math.max(25, Math.round(f.tokens * 0.15))) : f.tokens;
            const effBytes = isDefOnly ? Math.round(effTokens * 3.5) : f.bytes;
            activeFilesTokens += effTokens;
            activeFilesBytes += effBytes;
        }
    });

    const promptText = dom.wizardPrompt ? dom.wizardPrompt.value : '';
    const promptTokens = Math.ceil(promptText.length / 3.5);
    const imagesTokens = wizardStagedImages.length * 600;

    const totalLoad = activeFilesTokens + promptTokens + imagesTokens;
    const pct = capacity > 0 ? (totalLoad / capacity) * 100 : 0;
    const clampedPct = Math.min(100, Math.max(0, pct));

    const isExceeded = totalLoad > capacity;
    const isOverTarget = totalLoad > targetBudget;

    const promptTokEl = document.getElementById('wizard-prompt-tok-estimate');
    if (promptTokEl) {
        promptTokEl.textContent = `~${promptTokens + imagesTokens} tok (prompt + ${wizardStagedImages.length} img)`;
    }

    const loadDetailEl = document.getElementById('wizard-context-load-detail');
    if (loadDetailEl) {
        let sizeFormatted = `${activeFilesBytes} B`;
        if (activeFilesBytes >= 1024 * 1024) sizeFormatted = `${(activeFilesBytes / (1024 * 1024)).toFixed(1)} MB`;
        else if (activeFilesBytes >= 1024) sizeFormatted = `${(activeFilesBytes / 1024).toFixed(1)} KB`;
        loadDetailEl.textContent = `${totalLoad.toLocaleString()} / ${capacity.toLocaleString()} tokens (${pct.toFixed(1)}% · ${sizeFormatted})`;
    }

    const budgetBadge = document.getElementById('wizard-context-budget-badge');
    if (budgetBadge) {
        if (isExceeded) {
            budgetBadge.textContent = 'Exceeded (>100%)';
            budgetBadge.className = 'token-mini-badge weight-heavy';
        } else if (isOverTarget) {
            budgetBadge.textContent = `Over Target (>${targetPct}%)`;
            budgetBadge.className = 'token-mini-badge weight-medium';
        } else {
            budgetBadge.textContent = 'Optimal (<70%)';
            budgetBadge.className = 'token-mini-badge weight-light';
        }
    }

    const progressBar = document.getElementById('wizard-context-progress-bar');
    if (progressBar) {
        progressBar.style.width = `${clampedPct}%`;
        progressBar.className = `token-progress-bar ${isExceeded ? 'range-danger' : (isOverTarget ? 'range-warning' : 'range-safe')}`;
    }

    const targetMarker = document.getElementById('wizard-target-threshold-marker');
    if (targetMarker) {
        targetMarker.style.left = `${Math.min(100, Math.max(0, targetPct))}%`;
    }

    const targetLabel = document.getElementById('wizard-target-budget-label');
    if (targetLabel) {
        const targetBudgetStr = targetBudget >= 1000 ? `${(targetBudget / 1000).toFixed(1)}k` : `${targetBudget}`;
        targetLabel.textContent = `Target Budget: ${targetPct}% (~${targetBudgetStr} tok)`;
    }

    const capLabel = document.getElementById('wizard-context-capacity-label');
    if (capLabel) {
        const capStr = capacity >= 1000 ? `${(capacity / 1000).toFixed(0)}k` : `${capacity}`;
        capLabel.textContent = `Capacity: ${capStr} tok`;
    }

    const topBadge = document.getElementById('wizard-top-context-badge');
    if (topBadge) {
        const totalTokStr = totalLoad >= 1000 ? `${(totalLoad / 1000).toFixed(1)}k` : `${totalLoad}`;
        topBadge.textContent = `${activeCount} Active (~${totalTokStr} tok / ${pct.toFixed(0)}%) · ${mutedCount} Muted`;
        topBadge.className = isExceeded ? 'file-token-badge weight-heavy' : 'file-token-badge weight-light';
    }

    const warningBanner = document.getElementById('wizard-context-warning');
    const warningText = document.getElementById('wizard-context-warning-text');
    if (warningBanner) {
        if (isExceeded) {
            warningBanner.style.display = 'flex';
            warningBanner.style.background = 'rgba(231, 76, 60, 0.15)';
            warningBanner.style.borderColor = 'var(--vscode-charts-red)';
            warningBanner.style.color = 'var(--vscode-charts-red)';
            if (warningText) {
                warningText.textContent = `⚠️ Active context (${totalLoad.toLocaleString()} tokens, ${pct.toFixed(0)}%) exceeds model capacity (${capacity.toLocaleString()} tokens)! Mute files or compact the context.`;
            }
        } else if (isOverTarget) {
            warningBanner.style.display = 'flex';
            warningBanner.style.background = 'rgba(214, 122, 13, 0.12)';
            warningBanner.style.borderColor = 'var(--vscode-charts-orange)';
            warningBanner.style.color = 'var(--vscode-charts-orange)';
            if (warningText) {
                warningText.textContent = `⚠️ Active context (${totalLoad.toLocaleString()} tokens, ${pct.toFixed(0)}%) is over the target threshold (${targetPct}%). Consider pruning the context.`;
            }
        } else {
            warningBanner.style.display = 'none';
        }
    }

    const footerSummary = document.getElementById('wizard-footer-summary');
    if (footerSummary) {
        footerSummary.textContent = `${activeCount} files will be loaded [C], ${mutedCount} kept in tree [M].`;
    }

    const activeCountEl = document.getElementById('wizard-active-count');
    if (activeCountEl) activeCountEl.textContent = String(activeCount);
    const mutedCountEl = document.getElementById('wizard-muted-count');
    if (mutedCountEl) mutedCountEl.textContent = String(mutedCount);

    const filesLoadLabel = document.getElementById('wizard-files-load-label');
    if (filesLoadLabel) {
        const tokStr = activeFilesTokens >= 1000 ? `${(activeFilesTokens / 1000).toFixed(1)}k` : `${activeFilesTokens}`;
        filesLoadLabel.textContent = `~${tokStr} tok active`;
    }

    const tabCountEl = document.getElementById('wizard-tab-files-count');
    if (tabCountEl) {
        tabCountEl.textContent = `${activeCount}/${wizardCandidateFiles.length}`;
    }
}
(window as any).updateWizardContextBar = updateWizardContextBar;

export function renderWizardFileList(searchQuery?: string) {
    const host = document.getElementById('wizard-files-panel-host');
    if (!host) return;

    const effectiveQuery = searchQuery !== undefined ? searchQuery : ((state as any).wizardFileFilterQuery || '');
    (state as any).wizardFileFilterQuery = effectiveQuery;
    const sortOrder = (state as any).wizardFileSortOrder || 'visible-first';
    const isBulk = !!(state as any).isWizardInlineBulkMode;
    const renderSeq = ++wizardFileListRenderSeq;

    import('./messageRenderer.js').then(m => {
        if (renderSeq !== wizardFileListRenderSeq) return;

        // Capture folder open/closed states & scroll position before replacing innerHTML
        const openStates: Record<string, boolean> = {};
        host.querySelectorAll('details').forEach((d, i) => {
            const key = d.getAttribute('data-folder') || d.getAttribute('data-path') || d.id || i.toString();
            openStates[key] = d.open;
        });
        const prevScrollEl = host.querySelector('.context-tree-root-container, .context-file-list') as HTMLElement | null;
        const prevScrollTop = prevScrollEl ? prevScrollEl.scrollTop : 0;

        const mutedList = getCanonicalWizardMutedList();
        const showUnloaded = !!(state as any).wizardShowUnloadedFiles;
        const filesHtml = m.ContextPresenter.renderFileList(
            wizardCandidateFiles,
            "No candidate files in context. Use Add File or Power Search above.",
            false,
            state.fileTokensMap || {},
            sortOrder,
            mutedList,
            {
                isInlineBulkMode: isBulk,
                workspaceFiles: state.workspaceFiles || [],
                showUnloaded,
                filterQuery: effectiveQuery
            }
        );

        host.innerHTML = m.ContextPresenter.renderFilesPanelHtml({
            idPrefix: 'wizard',
            filesCount: wizardCandidateFiles.length,
            filesHtml,
            sortOrder,
            isInlineBulkMode: isBulk,
            filterQuery: effectiveQuery,
            showLibrarianBtn: false,
            showUnloaded,
            unloadedCount: Array.isArray(state.workspaceFiles) ? state.workspaceFiles.length : undefined
        });

        host.querySelectorAll('details').forEach((d, i) => {
            const key = d.getAttribute('data-folder') || d.getAttribute('data-path') || d.id || i.toString();
            if (openStates[key] !== undefined) d.open = openStates[key];
        });
        const nextScrollEl = host.querySelector('.context-tree-root-container, .context-file-list') as HTMLElement | null;
        if (nextScrollEl && prevScrollTop > 0) {
            nextScrollEl.scrollTop = prevScrollTop;
        }

        refreshVisibilityPresetsDropdowns();

        const syncWizardMute = (filePath: string, isMutingNow: boolean) => {
            setWizardFilesMuted([filePath], isMutingNow);
            updateWizardContextBar();
        };

        const setWizardFilesStructure = (paths: string[], targetState: string) => {
            for (const p of paths) {
                const cand = wizardCandidateFiles.find(f => areWizardPathsEqual(f.path, p));
                if (cand) {
                    cand.state = targetState;
                    if (targetState === 'included') delete cand.symbols;
                }
            }
            setWizardFilesMuted(paths, false);
        };

        const ensureInWizardCandidates = (paths: string[], targetState: string = 'included') => {
            for (const p of paths) {
                const rawPath = p.replace(/\\/g, '/').trim();
                if (!rawPath) continue;
                const existing = wizardCandidateFiles.find(f => areWizardPathsEqual(f.path, rawPath));
                if (!existing) {
                    const fileName = rawPath.split('/').pop() || rawPath;
                    const dirName = rawPath.includes('/') ? rawPath.substring(0, rawPath.lastIndexOf('/')) : '';
                    wizardCandidateFiles.push({
                        path: rawPath,
                        fileName,
                        dirName,
                        tokens: 0,
                        bytes: 0,
                        mtime: 0,
                        state: targetState
                    });
                } else {
                    existing.state = targetState;
                    if (targetState === 'included') delete existing.symbols;
                }
            }
        };

        m.ContextBinder.bindFilesPanel(host, {
            filterQuery: effectiveQuery,
            sortOrder,
            getMutedFiles: () => getCanonicalWizardMutedList(),
            onFilterChange: (q) => {
                const prevQ = ((state as any).wizardFileFilterQuery || '').trim();
                (state as any).wizardFileFilterQuery = q;
                if ((q.trim().length > 0 || prevQ.length > 0) && !(state as any).wizardShowUnloadedFiles) {
                    renderWizardFileList(q);
                    const freshInp = document.getElementById('wizard-files-search-input') as HTMLInputElement;
                    if (freshInp) {
                        freshInp.focus();
                        freshInp.setSelectionRange(freshInp.value.length, freshInp.value.length);
                    }
                }
            },
            onToggleUnloaded: () => {
                (state as any).wizardShowUnloadedFiles = !(state as any).wizardShowUnloadedFiles;
                renderWizardFileList();
            },
            onLoadUnloadedFile: (filePath) => {
                ensureInWizardCandidates([filePath], 'included');
                setWizardFilesMuted([filePath], false);
                renderWizardFileList();
            },
            onSortChange: (newOrder) => {
                (state as any).wizardFileSortOrder = newOrder;
                try { localStorage.setItem('lollms_wizard_file_sort_order', newOrder); } catch {}
                renderWizardFileList();
            },
            onToggleInlineBulk: () => {
                (state as any).isWizardInlineBulkMode = !(state as any).isWizardInlineBulkMode;
                renderWizardFileList();
            },
            onApplyPreset: (presetName) => {
                vscode.postMessage({ command: 'applyVisibilityPreset', name: presetName, caller: 'wizard' });
            },
            onToggleMuteFile: (filePath, isMutingNow) => {
                syncWizardMute(filePath, isMutingNow);
            },
            onBulkMuteFolder: (paths, isUnmuting) => {
                setWizardFilesMuted(paths, !isUnmuting);
                updateWizardContextBar();
            },
            onBulkMute: (paths) => {
                setWizardFilesMuted(paths, true);
                renderWizardFileList();
            },
            onBulkUnmute: (paths) => {
                ensureInWizardCandidates(paths, 'included');
                setWizardFilesMuted(paths, false);
                renderWizardFileList();
            },
            onBulkStructure: (paths) => {
                ensureInWizardCandidates(paths, 'definitions-only');
                setWizardFilesStructure(paths, 'definitions-only');
                renderWizardFileList();
            },
            onBulkRemove: (paths) => {
                for (let i = wizardCandidateFiles.length - 1; i >= 0; i--) {
                    if (paths.some(p => areWizardPathsEqual(wizardCandidateFiles[i].path, p))) {
                        wizardCandidateFiles.splice(i, 1);
                    }
                }
                setWizardFilesMuted(paths, false);
                vscode.postMessage({ command: 'bulkRemoveFiles', paths });
                renderWizardFileList();
            },
            onRemoveSingle: (filePath) => {
                for (let i = wizardCandidateFiles.length - 1; i >= 0; i--) {
                    if (areWizardPathsEqual(wizardCandidateFiles[i].path, filePath)) {
                        wizardCandidateFiles.splice(i, 1);
                    }
                }
                setWizardFilesMuted([filePath], false);
                vscode.postMessage({ command: 'removeFileFromContext', path: filePath });
                renderWizardFileList();
            },
            onToggleStructure: (filePath, targetState) => {
                setWizardFilesStructure([filePath], targetState);
                renderWizardFileList();
            }
        });

        updateWizardContextBar();
    });
}
(window as any).renderWizardFileList = renderWizardFileList;



interface WizardDropdownItem {
    value: string;
    label: string;
    description?: string;
    hasVision?: boolean;
    isDefault?: boolean;
    imgIcon?: string;
    iconClass?: string;
}
interface WizardDropdownGroup {
    label: string;
    iconClass: string;
    items: WizardDropdownItem[];
}

const _wizardDropdownBound = new WeakSet<HTMLElement>();

function _toggleWizardDropdown(menuId: string) {
    const menu = document.getElementById(menuId);
    if (!menu) return;
    const willOpen = !menu.classList.contains('visible');
    document.querySelectorAll('.wz-select-menu.visible').forEach(m => m.classList.remove('visible'));
    if (willOpen) menu.classList.add('visible');
}

/**
 * Renders a custom SVG-based dropdown (trigger label + grouped menu) while keeping a
 * hidden native <select> as the authoritative backing store. Native <select>/<option>
 * cannot render SVG, so this layer provides codicon vector icons and category headers
 * while all existing `.value` consumers (events.ts / dom.ts) keep working unchanged.
 */
function renderWizardDropdown(opts: {
    triggerId: string;
    menuId: string;
    labelId: string;
    hiddenSelectId: string;
    groups: WizardDropdownGroup[];
    selectedValue: string;
    emptyLabel: string;
}) {
    const trigger = document.getElementById(opts.triggerId) as HTMLButtonElement | null;
    const menu = document.getElementById(opts.menuId);
    const labelEl = document.getElementById(opts.labelId);
    const hidden = document.getElementById(opts.hiddenSelectId) as HTMLSelectElement | null;
    if (!trigger || !menu || !labelEl || !hidden) return;

    const allItems = opts.groups.flatMap(g => g.items);

    // Resolve the effective selection: honour requested value, else fall back to first.
    let effValue = opts.selectedValue;
    if (!effValue || !allItems.some(it => it.value === effValue)) {
        effValue = allItems.length > 0 ? allItems[0].value : '';
    }
    const selectedItem = allItems.find(it => it.value === effValue) || allItems[0] || null;

    // 1. Rebuild hidden native <select> backing store (optgroups mirror the SVG menu).
    hidden.innerHTML = '';
    for (const g of opts.groups) {
        const og = document.createElement('optgroup');
        og.label = g.label;
        for (const it of g.items) {
            const o = document.createElement('option');
            o.value = it.value;
            o.textContent = it.label;
            if (it.value === effValue) o.selected = true;
            og.appendChild(o);
        }
        hidden.appendChild(og);
    }
    hidden.value = effValue;

    // 2. Trigger label + tooltip.
    labelEl.textContent = selectedItem ? selectedItem.label : opts.emptyLabel;
    trigger.title = selectedItem
        ? (selectedItem.description ? `${selectedItem.label} — ${selectedItem.description}` : selectedItem.label)
        : opts.emptyLabel;

    // 3. Grouped menu markup with codicon SVGs.
    let html = '';
    if (allItems.length === 0) {
        html = `<div style="padding: 16px; opacity: 0.6; text-align: center; font-size: 11px;">${opts.emptyLabel}</div>`;
    } else {
        for (const g of opts.groups) {
            html += `<div class="wz-select-group-header"><i class="codicon ${g.iconClass}"></i><span>${g.label}</span><span style="margin-left:auto; opacity:0.6;">${g.items.length}</span></div>`;
            for (const it of g.items) {
                const isSel = it.value === effValue;
                const lead = (it.imgIcon && it.imgIcon.startsWith('data:image/'))
                    ? `<img src="${it.imgIcon}" style="width:14px;height:14px;border-radius:2px;object-fit:contain;flex-shrink:0;" />`
                    : `<i class="codicon ${it.iconClass || 'codicon-symbol-method'}" style="flex-shrink:0;color:${isSel ? 'var(--vscode-charts-green)' : 'var(--vscode-charts-orange)'};"></i>`;
                const vision = it.hasVision ? `<i class="codicon codicon-eye" title="Vision capable" style="opacity:0.7;flex-shrink:0;"></i>` : '';
                const def = it.isDefault ? `<i class="codicon codicon-star-full" title="Configured default model" style="color:var(--vscode-charts-yellow,#e2c08d);flex-shrink:0;"></i>` : '';
                const check = isSel ? `<i class="codicon codicon-check" style="margin-left:auto;color:var(--vscode-charts-green);flex-shrink:0;"></i>` : '';
                html += `<div class="custom-menu-item wz-select-item" data-value="${it.value.replace(/"/g, '&quot;')}" style="${isSel ? 'background: var(--vscode-list-activeSelectionBackground);' : ''}">
                    ${lead}
                    <div style="flex:1;min-width:0;">
                        <div style="display:flex;align-items:center;gap:4px;overflow:hidden;">
                            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;${isSel ? 'font-weight:bold;' : ''}">${it.label}</span>
                            ${vision}${def}
                        </div>
                        ${it.description ? `<div style="font-size:10px;opacity:0.65;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;line-height:1.3;">${it.description}</div>` : ''}
                    </div>
                    ${check}
                </div>`;
            }
        }
    }
    menu.innerHTML = html;

    // 4. Wire trigger toggle (once per element) + global outside-click close.
    if (!_wizardDropdownBound.has(trigger)) {
        _wizardDropdownBound.add(trigger);
        trigger.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            _toggleWizardDropdown(opts.menuId);
        });
    }
    if (!(window as any)._wzDropdownOutsideBound) {
        (window as any)._wzDropdownOutsideBound = true;
        document.addEventListener('click', (e) => {
            const t = e.target as HTMLElement | null;
            if (t && t.closest('.wz-select')) return;
            document.querySelectorAll('.wz-select-menu.visible').forEach(m => m.classList.remove('visible'));
        });
    }

    // 5. Wire item clicks — update backing store, dispatch change, close menu.
    menu.querySelectorAll('.wz-select-item').forEach(el => {
        (el as HTMLElement).onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            const val = (el as HTMLElement).dataset.value || '';
            hidden.value = val;
            hidden.dispatchEvent(new Event('change', { bubbles: true }));
            menu.classList.remove('visible');
            renderWizardDropdown({ ...opts, selectedValue: val });
        };
    });
}

export function populateWizardModelSelect(models?: any[], selectedModel?: string) {
    const hidden = document.getElementById('wizard-model') as HTMLSelectElement | null;
    if (!hidden) return;

    const modelList = (models && models.length > 0) ? models : ((state as any).models || []);
    const defaultModelName = String((state as any).defaultModelName || '').trim();
    const activeModelName = String(state.currentModelName || '').trim();

    // Normalize a model identifier to its server-agnostic raw name (lowercase).
    // Multi-server IDs are "ServerName::rawName"; single-server IDs are "rawName".
    const normalizeModelRaw = (val: string): string => {
        const raw = String(val || '').replace(/\\/g, '/').trim();
        const idx = raw.indexOf('::');
        return (idx >= 0 ? raw.substring(idx + 2) : raw).toLowerCase();
    };
    const modelMatches = (m: any, targetRaw: string): boolean => {
        if (!targetRaw) return false;
        const id = typeof m === 'string' ? m : (m && m.id) || '';
        if (!id) return false;
        if (id === targetRaw) return true;
        return normalizeModelRaw(id) === normalizeModelRaw(targetRaw);
    };

    // Priority chain (highest first) — the configured DEFAULT model ALWAYS wins so the
    // wizard opens on what the user actually configured (lollmsVsCoder.modelName):
    // 1. Configured default model.  2. Explicitly supplied model.
    // 3. Active discussion model.   4. First item (last resort only).
    let targetModel = '';
    if (defaultModelName && modelList.some((m: any) => modelMatches(m, defaultModelName))) {
        targetModel = defaultModelName;
    } else if (selectedModel && modelList.some((m: any) => modelMatches(m, selectedModel))) {
        targetModel = selectedModel;
    } else if (activeModelName && modelList.some((m: any) => modelMatches(m, activeModelName))) {
        targetModel = activeModelName;
    }

    // Group by originating server binding and sort servers alphabetically; within each
    // server, pin the default model first.
    const serverGroups = new Map<string, any[]>();
    modelList.forEach((m: any) => {
        const sName = (typeof m === 'object' && m.server) ? m.server : 'Primary Server';
        if (!serverGroups.has(sName)) serverGroups.set(sName, []);
        serverGroups.get(sName)!.push(m);
    });
    const sortServerModels = (arr: any[]) => arr.slice().sort((a, b) => {
        const aId = typeof a === 'string' ? a : a.id || '';
        const bId = typeof b === 'string' ? b : b.id || '';
        const aIsDefault = !!defaultModelName && normalizeModelRaw(aId) === normalizeModelRaw(defaultModelName);
        const bIsDefault = !!defaultModelName && normalizeModelRaw(bId) === normalizeModelRaw(defaultModelName);
        if (aIsDefault !== bIsDefault) return aIsDefault ? -1 : 1;
        return aId.localeCompare(bId);
    });

    const groups: WizardDropdownGroup[] = Array.from(serverGroups.keys())
        .sort((a, b) => a.localeCompare(b))
        .map(serverName => ({
            label: serverName,
            iconClass: 'codicon-server',
            items: sortServerModels(serverGroups.get(serverName)!).map((m: any) => {
                const id = typeof m === 'string' ? m : m.id;
                const rawName = id && id.includes('::') ? id.split('::')[1] : id;
                return {
                    value: id,
                    label: rawName || id,
                    hasVision: typeof m === 'object' && !!m.hasVision,
                    isDefault: !!defaultModelName && normalizeModelRaw(id) === normalizeModelRaw(defaultModelName),
                    iconClass: 'codicon-symbol-method'
                } as WizardDropdownItem;
            }).filter((it: WizardDropdownItem) => !!it.value)
        }));

    // Fallback when no models are known yet (e.g. offline fetch).
    if (groups.length === 0) {
        const fallbackValue = defaultModelName || activeModelName || selectedModel || 'default';
        groups.push({
            label: 'Models',
            iconClass: 'codicon-server',
            items: [{ value: fallbackValue, label: fallbackValue, iconClass: 'codicon-symbol-method' }]
        });
    }

    renderWizardDropdown({
        triggerId: 'wizard-model-trigger',
        menuId: 'wizard-model-menu',
        labelId: 'wizard-model-label',
        hiddenSelectId: 'wizard-model',
        groups,
        selectedValue: targetModel,
        emptyLabel: 'No models available'
    });
}


(window as any).populateWizardModelSelect = populateWizardModelSelect;

export function populateWizardPersonalitySelect() {
    const hidden = document.getElementById('wizard-personality') as HTMLSelectElement | null;
    if (!hidden) return;

    const personalities = (state.personalities && state.personalities.length > 0)
        ? state.personalities
        : [{ id: 'default_coder', name: 'Lollms Coder (Default)', category: 'General', description: 'Default coding persona' }];
    const currentId = state.currentPersonalityId || 'default_coder';

    // Group personas by their category, mirroring the HUD persona menu.
    const categories = new Map<string, any[]>();
    personalities.forEach((p: any) => {
        const cat = (p.category && String(p.category).trim()) || 'General';
        if (!categories.has(cat)) categories.set(cat, []);
        categories.get(cat)!.push(p);
    });
    const catNames = Array.from(categories.keys()).sort((a, b) => a.localeCompare(b));

    const groups: WizardDropdownGroup[] = catNames.map(cat => ({
        label: cat,
        iconClass: 'codicon-organization',
        items: categories.get(cat)!
            .slice()
            .sort((a, b) => (a.name || '').localeCompare(b.name || ''))
            .map((p: any) => ({
                value: p.id,
                label: p.name || p.id,
                description: p.description,
                imgIcon: (p.icon && String(p.icon).startsWith('data:image/')) ? p.icon : undefined,
                iconClass: 'codicon-account'
            } as WizardDropdownItem))
    }));

    renderWizardDropdown({
        triggerId: 'wizard-personality-trigger',
        menuId: 'wizard-personality-menu',
        labelId: 'wizard-personality-label',
        hiddenSelectId: 'wizard-personality',
        groups,
        selectedValue: currentId,
        emptyLabel: 'No personas available'
    });
}
(window as any).populateWizardPersonalitySelect = populateWizardPersonalitySelect;

// Mirrors the HUD options hub (bindOptionsHubMenu) so the wizard shows the exact
// rich Tools & Protocols list. Defaults come from the last saved capabilities.
export const WIZARD_HUB_TOOLS: Array<{ label: string; key: string }> = [
    { label: 'Auto Mode', key: 'autoExecuteTools' },
    { label: 'Sparse Mode (KV Cache)', key: 'sparseMode' },
    { label: 'SPARQL Engine', key: 'sparqlEnabled' },
    { label: 'GREP Indexer', key: 'grepEnabled' },
    { label: 'Peek Files', key: 'peekEnabled' },
    { label: 'Web Research', key: 'webSearch' },
    { label: 'Memory Tiers', key: 'projectMemoryEnabled' },
    { label: 'Skills Library', key: 'autoSkillMode' }
];

export const WIZARD_HUB_PROTOCOLS: Array<{ label: string; key: string }> = [
    { label: 'Debug Protocol', key: 'debugMode' },
    { label: 'Verifier Protocol', key: 'verifierMode' },
    { label: 'Test Protocol', key: 'testMode' },
    { label: 'Docs Protocol', key: 'documentationMode' },
    { label: 'Git Integration', key: 'gitAutoWorkflow' },
    { label: 'Native Tool Calling', key: 'nativeToolCallingExplicit' },
    { label: 'Multi-Agent (Herd)', key: 'herdMode' }
];

// Computes the effective checked state for an HUD option key (mirrors the tri-state logic
// in bindOptionsHubMenu), defaulting undefined values to sensible effective defaults.
function resolveHubOptionChecked(caps: any, key: string): boolean {
    if (!caps) return false;
    switch (key) {
        case 'autoExecuteTools': return caps.autoExecuteTools === true;
        case 'sparseMode': return caps.sparseMode === true;
        case 'sparqlEnabled': return caps.sparqlEnabled !== false;
        case 'grepEnabled': return caps.grepEnabled !== false;
        case 'peekEnabled': return caps.peekEnabled === true;
        case 'projectMemoryEnabled': return caps.projectMemoryEnabled !== false;
        case 'nativeToolCallingExplicit':
            return caps.nativeToolCallingExplicit === undefined
                ? caps.nativeToolCalling === true
                : caps.nativeToolCallingExplicit === true;
        default: return !!(caps as any)[key];
    }
}

// Draft of wizard-edited hub options; submit reads this and sends as capability overrides.
export const wizardHubDraft: Record<string, boolean> = {};

export function populateWizardHubOptions() {
    const container = document.getElementById('wizard-hub-options') as HTMLDivElement | null;
    if (!container) return;

    const caps: any = state.capabilities || {};
    // Reset draft to the last-saved effective values.
    Object.keys(wizardHubDraft).forEach(k => delete wizardHubDraft[k]);
    [...WIZARD_HUB_TOOLS, ...WIZARD_HUB_PROTOCOLS].forEach(o => {
        wizardHubDraft[o.key] = resolveHubOptionChecked(caps, o.key);
    });

    const renderRow = (opt: { label: string; key: string }) => {
        const checked = wizardHubDraft[opt.key];
        return `
        <div class="hud-opt-row wizard-hub-row" data-key="${opt.key}" style="display: flex; align-items: center; justify-content: space-between; gap: 15px; padding: 4px 6px; border-radius: 4px; font-size: 12px; cursor: pointer;">
            <div style="display: flex; align-items: center; gap: 8px; opacity: 0.9; user-select: none;">
                <span class="hud-opt-icon" style="display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;flex-shrink:0;opacity:0.9;">${renderHudOptIcon(opt.key)}</span>
                <span>${opt.label}</span>
            </div>
            <label class="switch" style="width: 28px; height: 16px; margin: 0; flex-shrink: 0; cursor: pointer;">
                <input type="checkbox" data-key="${opt.key}" ${checked ? 'checked' : ''} style="margin: 0; cursor: pointer;">
                <span class="slider" style="border-radius: 16px;"></span>
            </label>
        </div>`;
    };

    const sectionHeader = (text: string) => `<div style="font-size: 10px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.5px; opacity: 0.6; padding: 2px 6px;">${text}</div>`;

    container.innerHTML = `
        ${sectionHeader('Tools')}
        ${WIZARD_HUB_TOOLS.map(renderRow).join('')}
        <div style="height: 1px; background: var(--vscode-menu-separatorBackground); margin: 4px 0;"></div>
        ${sectionHeader('Protocols')}
        ${WIZARD_HUB_PROTOCOLS.map(renderRow).join('')}
    `;

    // Whole-row click toggles the checkbox (same UX as the HUD hub).
    container.querySelectorAll('.wizard-hub-row').forEach((row: any) => {
        row.onclick = (e: MouseEvent) => {
            const target = e.target as HTMLElement;
            if (target.tagName === 'INPUT') return;
            e.preventDefault();
            e.stopPropagation();
            const cb = row.querySelector('input[type="checkbox"]') as HTMLInputElement;
            if (cb) {
                cb.checked = !cb.checked;
                cb.dispatchEvent(new Event('change', { bubbles: true }));
            }
        };
    });

    container.querySelectorAll('input[type="checkbox"]').forEach((cb: any) => {
        cb.onchange = (e: Event) => {
            e.stopPropagation();
            const key = cb.dataset.key;
            wizardHubDraft[key] = cb.checked;
            // Switching Sparse Mode in the wizard immediately reflects files-UI visibility.
            if (key === 'sparseMode') {
                if (state.capabilities) (state.capabilities as any).sparseMode = cb.checked;
                applyWizardSparseModeVisibility();
            }
        };
    });
}
(window as any).populateWizardHubOptions = populateWizardHubOptions;
(window as any).wizardHubDraft = wizardHubDraft;

// Sparse Mode omits preloaded tree/files, so file-selection UI is hidden in the wizard.
export function applyWizardSparseModeVisibility() {
    const sparse = state.capabilities?.sparseMode === true;
    const filesTabBtn = document.getElementById('wizard-tab-files-btn');
    const filesTabContent = document.getElementById('tab-wizard-files');
    const contextBar = document.getElementById('wizard-context-bar-container');
    if (filesTabBtn) filesTabBtn.style.display = sparse ? 'none' : '';
    if (filesTabContent) filesTabContent.style.display = sparse ? 'none' : '';
    if (contextBar) contextBar.style.display = sparse ? 'none' : '';
    // If the currently-active tab was Files, fall back to Prompt.
    if (sparse) {
        const activeTab = document.querySelector('.wizard-tab-btn.active') as HTMLElement | null;
        if (activeTab && activeTab.dataset.tab === 'tab-wizard-files') {
            document.querySelectorAll('.wizard-tab-btn').forEach(b => b.classList.remove('active'));
            document.querySelectorAll('.wizard-tab-content').forEach(c => c.classList.remove('active'));
            document.querySelector('.wizard-tab-btn[data-tab="tab-wizard-prompt"]')?.classList.add('active');
            document.getElementById('tab-wizard-prompt')?.classList.add('active');
        }
    }
}
(window as any).applyWizardSparseModeVisibility = applyWizardSparseModeVisibility;

export function openNewDiscussionWizard(
    selections: (string | { name: string; fileName: string; fileCount?: number })[] = [],
    initialFiles?: any[],
    initialMutedFiles?: string[]
) {
    if (!dom.wizardModal) return;

    // Reset staged images and candidate lists
    wizardStagedImages = [];
    (window as any).wizardStagedImages = wizardStagedImages;
    renderWizardStagedImages();

    // 0. Populate Candidate Files List with robust fallback sourcing
    let allFiles: any[] = [];
    if (initialFiles && initialFiles.length > 0) {
        allFiles = initialFiles;
    } else if (state.lastContextData?.files && state.lastContextData.files.length > 0) {
        allFiles = state.lastContextData.files;
    } else if ((window as any).lazyFilesRegistry && (window as any).lazyFilesRegistry.size > 0) {
        allFiles = Array.from((window as any).lazyFilesRegistry.values());
    }

    const mtimeMap = (state as any).fileMtimeMap || {};
    const registry = (window as any).lazyFilesRegistry;
    const dedupedWizardFiles: WizardCandidateFile[] = [];
    for (const f of allFiles) {
        const rawPath = (typeof f === 'string' ? f : (f?.path || '')).replace(/\\/g, '/').trim();
        if (!rawPath) continue;
        if (dedupedWizardFiles.some(existing => areWizardPathsEqual(existing.path, rawPath))) continue;
        const regItem = registry?.get(rawPath);
        const fileName = rawPath.split('/').pop() || rawPath;
        const dirName = rawPath.includes('/') ? rawPath.substring(0, rawPath.lastIndexOf('/')) : '';
        const tokens = (typeof f === 'object' && f.tokens) ? f.tokens : (regItem?.tokens || state.fileTokensMap?.[rawPath] || Math.ceil(((typeof f === 'object' ? f.bytes : 0) || regItem?.bytes || 1000) / 3.5));
        const bytes = (typeof f === 'object' && f.bytes) ? f.bytes : (regItem?.bytes || Math.round(tokens * 3.5));
        const mtime = (typeof f === 'object' && f.mtime) ? f.mtime : (regItem?.mtime || mtimeMap[rawPath] || 0);
        const fileState = (typeof f === 'object' && f.state) ? f.state : (regItem?.state || 'included');
        const symbols = (typeof f === 'object' && Array.isArray(f.symbols)) ? [...f.symbols] : (Array.isArray(regItem?.symbols) ? [...regItem.symbols] : undefined);
        dedupedWizardFiles.push({ path: rawPath, fileName, dirName, tokens, bytes, mtime, state: fileState, symbols });
    }
    wizardCandidateFiles = dedupedWizardFiles;

    const savedSortOrder = (typeof localStorage !== 'undefined' ? localStorage.getItem('lollms_wizard_file_sort_order') : null) as any || 'visible-first';
    (state as any).wizardFileSortOrder = savedSortOrder;
    const wizardSortSelect = document.getElementById('wizard-files-sort-select') as HTMLSelectElement;
    if (wizardSortSelect) {
        wizardSortSelect.value = savedSortOrder;
    }

    const resolvedMuted = Array.isArray(initialMutedFiles)
        ? initialMutedFiles
        : (state.mutedFiles || state.lastContextData?.mutedFiles || []);
    if (Array.isArray(initialMutedFiles)) {
        state.mutedFiles = [...initialMutedFiles];
    }
    wizardMutedSet.clear();
    resolvedMuted.forEach((m: string) => {
        const clean = String(m || '').replace(/\\/g, '/').toLowerCase().trim();
        if (clean) wizardMutedSet.add(clean);
    });
    state.wizardMutedFiles = getCanonicalWizardMutedList();
    (window as any).wizardMutedSet = wizardMutedSet;
    (state as any).wizardFileFilterQuery = '';

    // Reset active wizard tab to Prompt
    document.querySelectorAll('.wizard-tab-btn').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.wizard-tab-content').forEach(c => c.classList.remove('active'));
    document.querySelector('.wizard-tab-btn[data-tab="tab-wizard-prompt"]')?.classList.add('active');
    document.getElementById('tab-wizard-prompt')?.classList.add('active');

    renderWizardFileList('');

    // 0.4 Load Skills Library into Wizard Skills Tab
    const wizardSkillsContainer = document.getElementById('wizard-skills-tree-container');
    if (wizardSkillsContainer) {
        wizardSkillsContainer.innerHTML = '<div style="padding: 30px; text-align: center; opacity: 0.7; font-size: 11px;"><div class="spinner" style="margin-bottom: 8px;"></div><div>Loading skills library...</div></div>';
    }
    const wizardSkillsSearch = document.getElementById('wizard-skills-search-input') as HTMLInputElement;
    if (wizardSkillsSearch) wizardSkillsSearch.value = '';
    vscode.postMessage({ command: 'requestWizardSkills' });

    // 0.5 Populate Target Model Select in Wizard
    populateWizardModelSelect();
    if (((state as any).models || []).length === 0) {
        const refreshBtn = document.getElementById('wizard-refresh-models-btn') as HTMLButtonElement | null;
        if (refreshBtn) {
            refreshBtn.querySelector('.codicon')?.classList.add('spin');
            refreshBtn.disabled = true;
        }
        vscode.postMessage({ command: 'refreshModels' });
    }

    // 0.6 Wire Context Export Buttons in Wizard
    const wizardExportBtn = document.getElementById('wizard-export-context-btn');
    if (wizardExportBtn) {
        wizardExportBtn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            const activePaths = wizardCandidateFiles
                .filter(f => !wizardMutedSet.has(f.path.toLowerCase().trim()))
                .map(f => f.path);
            if (activePaths.length === 0) {
                vscode.postMessage({ command: 'showError', message: 'No active files selected to export.' });
                return;
            }
            vscode.postMessage({
                command: 'executeLollmsCommand',
                details: {
                    command: 'lollms-vs-coder.saveCustomContextSelection',
                    params: [activePaths]
                }
            });
        };
    }

    const wizardCopyBtn = document.getElementById('wizard-copy-context-btn');
    if (wizardCopyBtn) {
        wizardCopyBtn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            const activePaths = wizardCandidateFiles
                .filter(f => !wizardMutedSet.has(f.path.toLowerCase().trim()))
                .map(f => f.path);
            if (activePaths.length === 0) {
                vscode.postMessage({ command: 'showError', message: 'No active files selected to copy.' });
                return;
            }
            vscode.postMessage({
                command: 'copyFilesToClipboard',
                files: activePaths
            });
            const origText = wizardCopyBtn.innerHTML;
            wizardCopyBtn.innerHTML = '<i class="codicon codicon-check"></i> Copied';
            setTimeout(() => { wizardCopyBtn.innerHTML = origText; }, 2000);
        };
    }

    // 1. Populate Personalities Select (grouped, SVG icons)
    populateWizardPersonalitySelect();

    // 1.5. Populate Response Profiles Select
    const currentProfileId = state.capabilities?.responseProfileId || 'balanced';
    const wizardProfileEl = dom.wizardProfile;
    const availableProfiles = state.profiles && state.profiles.length > 0 ? state.profiles : [{ id: 'balanced', name: 'Balanced' }];
    if (wizardProfileEl) {
        wizardProfileEl.innerHTML = availableProfiles.map(p =>
            `<option value="${p.id}" ${p.id === currentProfileId ? 'selected' : ''}>${p.name}</option>`
        ).join('');
    }

    // 2. Populate Context Selections Dropdown (with Clean/Empty, Current, and Saved options)
    const ctxSelect = document.getElementById('wizard-context-selection') as HTMLSelectElement;
    if (ctxSelect) {
        ctxSelect.innerHTML = `
            <option value="current" selected>⚡ Current Active Selection (Keep loaded files)</option>
            <option value="empty">🧹 Clean / Empty Context (Start with 0 files)</option>
        `;

        const savedGroup = document.createElement('optgroup');
        savedGroup.label = "Saved File Selections";

        let hasSaved = false;
        (selections || []).forEach(s => {
            const fileName = typeof s === 'string' ? s : s.fileName;
            const displayName = typeof s === 'string' ? s.replace('.lollms-ctx', '') : s.name;
            const fileCount = typeof s === 'object' && s.fileCount !== undefined ? ` (${s.fileCount} files)` : '';
            const desc = (typeof s === 'object' && s.description) ? ` — ${s.description}` : '';

            const opt = document.createElement('option');
            opt.value = fileName;
            opt.textContent = `📁 ${displayName}${fileCount}${desc}`;
            opt.title = (typeof s === 'object' && s.description) ? s.description : '';
            savedGroup.appendChild(opt);
            hasSaved = true;
        });

        if (hasSaved) {
            ctxSelect.appendChild(savedGroup);
        }
    }

    // 4. Render Matrix Folder Rows inside Wizard
    renderWizardMatrix();

    // 5. Populate User Preference Profiles in Wizard
    const prefSelect = document.getElementById('wizard-preferences-profile') as HTMLSelectElement;
    const wizardUserPref = document.getElementById('wizard-user-preferences') as HTMLTextAreaElement;
    const profiles = (state as any).userPreferenceProfiles || [];
    const activeProfileId = state.capabilities?.userPreferenceProfileId || 'clean_craftsman';

    if (prefSelect && profiles.length > 0) {
        prefSelect.innerHTML = profiles.map((p: any) => 
            `<option value="${p.id}" ${p.id === activeProfileId ? 'selected' : ''}>${p.name}</option>`
        ).join('') + `<option value="custom" ${activeProfileId === 'custom' ? 'selected' : ''}>✏️ Custom Preferences</option>`;
    }

    if (wizardUserPref) {
        const matched = profiles.find((p: any) => p.id === activeProfileId);
        wizardUserPref.value = state.capabilities?.userPreferences || matched?.preferences || '';
    }

    // 5.5 Populate Reasoning Effort & Fast Mode in Wizard
    const wizardEffortSelect = document.getElementById('wizard-reasoning-effort') as HTMLSelectElement;
    if (wizardEffortSelect) {
        wizardEffortSelect.value = state.capabilities?.reasoningEffort || 'low';
    }

    // 5.6 Populate Tools & Protocols tab (mirrors HUD options hub; defaults from last saved params)
    populateWizardHubOptions();

    // 5.7 In Sparse Mode, file/tree preloading is irrelevant — hide file selection UI
    applyWizardSparseModeVisibility();



    // 6. Reset governor caller context for wizard
    state.governorCaller = 'chat';
    const govStatus = document.getElementById('wizard-governor-status');
    if (govStatus) govStatus.style.display = 'none';

    // 7. Reveal Modal and focus the input field
    dom.wizardModal.style.display = 'flex';
    dom.wizardModal.classList.add('visible');

    setTimeout(() => {
        if (dom.wizardPrompt) dom.wizardPrompt.focus();
    }, 100);
}

export function renderWizardMatrix() {
    const container = dom.wizardMatrixContainer;
    if (!container) return;

    const workspaceFolders = (window as any).workspaceFolders || (state as any).workspaceFolders || [];
    const folderSettings = (state.capabilities as any)?.folderSettings || {};

    container.innerHTML = '';
    const validFolders = workspaceFolders.filter((f: any) => f && f.uri);

    if (validFolders.length === 0) {
        container.innerHTML = '<div style="padding: 15px; opacity: 0.5; text-align: center; font-size:11px;">No workspace folders open.</div>';
        return;
    }

    validFolders.forEach((f: any) => {
        const uriKey = typeof f.uri === 'string' ? f.uri : (f.uri ? f.uri.toString() : '');
        if (!uriKey) return;

        const settings = folderSettings[uriKey] || { tree: true, content: true };

        const row = document.createElement('div');
        row.className = 'ws-matrix-row';
        row.dataset.uri = uriKey;
        row.style.cssText = "display: flex; align-items: center; justify-content: space-between; padding: 10px 16px; border-bottom: 1px solid var(--vscode-widget-border); gap: 15px;";

        row.innerHTML = `
            <div style="display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0;">
                <span class="codicon codicon-root-folder" style="opacity: 0.6; font-size: 16px;"></span>
                <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; font-weight: 700;">${f.name || 'Folder'}</span>
            </div>
            <div style="display: flex; gap: 8px;">
                <button class="matrix-toggle-btn ${settings.tree ? 'active' : 'inactive'}" 
                        data-type="tree" 
                        style="display: flex; align-items: center; gap: 6px; font-size: 10px; padding: 4px 12px; border-radius: 4px; border: 1px solid var(--vscode-widget-border); cursor: pointer; transition: all 0.1s;
                        background: ${settings.tree ? 'var(--vscode-button-background)' : 'var(--vscode-button-secondaryBackground)'}; 
                        color: ${settings.tree ? 'var(--vscode-button-foreground)' : 'var(--vscode-button-secondaryForeground)'};"
                        title="${settings.tree ? 'Hide project structure (Tree)' : 'Include project structure (Tree)'}">
                        <i class="codicon ${settings.tree ? 'codicon-check' : 'codicon-circle-slash'}"></i>
                        <span>Tree</span>
                </button>
                <button class="matrix-toggle-btn ${settings.content ? 'active' : 'inactive'}" 
                        data-type="content" 
                        style="display: flex; align-items: center; gap: 6px; font-size: 10px; padding: 4px 12px; border-radius: 4px; border: 1px solid var(--vscode-widget-border); cursor: pointer; transition: all 0.1s;
                        background: ${settings.content ? 'var(--vscode-button-background)' : 'var(--vscode-button-secondaryBackground)'}; 
                        color: ${settings.content ? 'var(--vscode-button-foreground)' : 'var(--vscode-button-secondaryForeground)'};"
                        title="${settings.content ? 'Mute file contents (Files)' : 'Include file contents (Files)'}">
                        <i class="codicon ${settings.content ? 'codicon-check' : 'codicon-circle-slash'}"></i>
                        <span>Content</span>
                </button>
            </div>
        `;

        row.querySelectorAll('.matrix-toggle-btn').forEach(btn => {
            (btn as HTMLElement).onclick = (e) => {
                e.stopPropagation();
                const type = (btn as HTMLElement).dataset.type as 'tree' | 'content';
                const currentSettings = { ... ((state.capabilities as any)?.folderSettings || {}) };
                const nodeSettings = currentSettings[uriKey] || { tree: true, content: true };

                nodeSettings[type] = !nodeSettings[type];
                currentSettings[uriKey] = nodeSettings;

                if (state.capabilities) {
                    (state.capabilities as any).folderSettings = currentSettings;
                }

                // Render local changes instantly in wizard
                renderWizardMatrix();
            };
        });

        container.appendChild(row);
    });
}

// Expose globally for events handler
(window as any).openNewDiscussionWizard = openNewDiscussionWizard;

export function renderWorkspaceMatrix() {
    const container = document.getElementById('matrix-rows-container');
    const modal = document.getElementById('workspace-matrix-modal');

    if (!container || !modal) {
        console.error("Matrix elements not found in DOM");
        return;
    }

    // Fallback to state if window object is not yet populated
    const workspaceFolders = (window as any).workspaceFolders || (state as any).workspaceFolders || [];

    // Crucial: Use an empty object fallback for settings to prevent undefined errors
    const folderSettings = (state.capabilities as any)?.folderSettings || {};

    container.innerHTML = '';

    const validFolders = workspaceFolders.filter((f: any) => f && f.uri);

    if (validFolders.length === 0) {
        container.innerHTML = '<div style="padding: 20px; opacity: 0.5; text-align: center;">No workspace folders open.</div>';
        return;
    }

    validFolders.forEach((f: any) => {
        const uriKey = typeof f.uri === 'string' ? f.uri : (f.uri ? f.uri.toString() : '');
        if (!uriKey) return;

        const settings = folderSettings[uriKey] || { tree: true, content: true };
        const stats = state.matrixStats?.[uriKey] || { tree: 0, files: 0 };

        const row = document.createElement('div');
        row.className = 'ws-matrix-row';
        row.dataset.uri = uriKey;
        row.style.cssText = "display: flex; align-items: center; justify-content: space-between; padding: 10px 16px; border-bottom: 1px solid var(--vscode-widget-border); gap: 15px;";

        row.innerHTML = `
            <div style="display: flex; align-items: center; gap: 10px; flex: 1; min-width: 0;">
                <span class="codicon codicon-root-folder" style="opacity: 0.6; font-size: 16px;"></span>
                <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; font-weight: 800;">${f.name || 'Workspace Folder'}</span>
            </div>
            <div style="display: flex; gap: 8px;">
                <button class="matrix-toggle-btn ${settings.tree ? 'active' : 'inactive'}" 
                        data-type="tree" 
                        style="display: flex; align-items: center; gap: 6px; font-size: 10px; padding: 4px 12px; border-radius: 4px; border: 1px solid var(--vscode-widget-border); cursor: pointer; transition: all 0.1s;
                        background: ${settings.tree ? 'var(--vscode-button-background)' : 'var(--vscode-button-secondaryBackground)'}; 
                        color: ${settings.tree ? 'var(--vscode-button-foreground)' : 'var(--vscode-button-secondaryForeground)'};"
                        title="${settings.tree ? 'Hide project structure (Tree)' : 'Include project structure (Tree)'}">
                        <i class="codicon ${settings.tree ? 'codicon-check' : 'codicon-circle-slash'}"></i>
                        <span>Tree</span>
                        <span class="token-mini-badge" style="background: rgba(0,0,0,0.3); padding: 1px 5px; border-radius: 4px; font-weight: 800; font-family: var(--vscode-editor-font-family);">${stats.tree.toLocaleString()}</span>
                </button>
                <button class="matrix-toggle-btn ${settings.content ? 'active' : 'inactive'}" 
                        data-type="content" 
                        style="display: flex; align-items: center; gap: 6px; font-size: 10px; padding: 4px 12px; border-radius: 4px; border: 1px solid var(--vscode-widget-border); cursor: pointer; transition: all 0.1s;
                        background: ${settings.content ? 'var(--vscode-button-background)' : 'var(--vscode-button-secondaryBackground)'}; 
                        color: ${settings.content ? 'var(--vscode-button-foreground)' : 'var(--vscode-button-secondaryForeground)'};"
                        title="${settings.content ? 'Mute file contents (Files)' : 'Include file contents (Files)'}">
                        <i class="codicon ${settings.content ? 'codicon-check' : 'codicon-circle-slash'}"></i>
                        <span>Content</span>
                        ${stats.files > 0 ? `<span class="token-mini-badge" style="background: rgba(0,0,0,0.3); padding: 1px 5px; border-radius: 4px; font-weight: 800; font-family: var(--vscode-editor-font-family);">${stats.files.toLocaleString()}</span>` : ''}
                </button>
            </div>
        `;

        // Attach listeners to buttons
        row.querySelectorAll('.matrix-toggle-btn').forEach(btn => {
            (btn as HTMLElement).onclick = (e) => {
                e.stopPropagation();
                const type = (btn as HTMLElement).dataset.type as 'tree' | 'content';
                const currentSettings = JSON.parse(JSON.stringify((state.capabilities as any)?.folderSettings || {}));
                const nodeSettings = currentSettings[uriKey] || { tree: true, content: true };

                // Toggle setting
                nodeSettings[type] = !nodeSettings[type];

                vscode.postMessage({ 
                    command: 'updateDiscussionCapabilitiesPartial', 
                    partial: { folderSettings: { ...currentSettings, [uriKey]: nodeSettings } } 
                });

                // IMMEDIATE UI REFRESH: Trigger token calculation to update the bar
                vscode.postMessage({ command: 'calculateTokens' });
            };
        });

        container.appendChild(row);
    });
}

let currentStagingChanges: any[] = [];
let currentStagingIdx = 0;
let lastButtonClickTime = 0;
(window as any).currentStagingChanges = currentStagingChanges;
(window as any).currentStagingIdx = currentStagingIdx;

export function isButtonThrottled(cooldownMs: number = 250): boolean {
    const now = Date.now();
    if (now - lastButtonClickTime < cooldownMs) {
        return true;
    }
    lastButtonClickTime = now;
    return false;
}
(window as any).isButtonThrottled = isButtonThrottled;

/**
 * Opens the Raw Aider Block modal with tabs for each hunk.
 */
/**
 * Opens the Raw Aider Block modal with tabs for each hunk.
 */
// --- PROGRESSIVE HUNK MATCHING STATE MACHINE ---
export let progressiveSearchState: {
    lines: string[];
    currentStartLineIdx: number;
    currentEndLineIdx: number;
    filePath: string;
    messageId: string;
    blockIndex: number;
    hunkIndex: number;
    originalSearchBlock: string;
} | null = null;

export function runProgressiveHunkSearch() {
    if (!progressiveSearchState) return;

    const { lines, currentStartLineIdx, currentEndLineIdx, filePath } = progressiveSearchState;

    if (currentStartLineIdx >= lines.length) {
        // We have exhausted all lines without finding any match
        renderProgressiveSearchFailure();
        return;
    }

    // Isolate current window of lines and join them with space for fast AND-pattern searching
    const queryLines = lines.slice(currentStartLineIdx, currentEndLineIdx + 1);
    const query = queryLines.join(' ').trim();

    if (!query) {
        // If empty line, skip directly to next starting line
        progressiveSearchState.currentStartLineIdx++;
        progressiveSearchState.currentEndLineIdx = progressiveSearchState.currentStartLineIdx;
        runProgressiveHunkSearch();
        return;
    }

    // Show temporary progress status in results panel
    if (dom.rawSearchResultsMini) {
        dom.rawSearchResultsMini.style.display = 'flex';
        dom.rawSearchResultsMini.innerHTML = `
            <div style="padding:15px; text-align:center; opacity:0.7; width:100%;">
                <div class="spinner" style="margin-bottom:8px;"></div>
                <div>Searching: <code>${sanitizer.sanitize(query.substring(0, 40))}${query.length > 40 ? '...' : ''}</code></div>
            </div>
        `;
    }

    // Trigger on-disk grep/findstr search
    vscode.postMessage({
        command: 'requestFileSearch',
        query: query,
        mode: 'content',
        options: { matchCase: true, wholeWord: false, include: filePath }
    });
}

function renderProgressiveSearchFailure() {
    progressiveSearchState = null;
    if (dom.rawSearchResultsMini) {
        dom.rawSearchResultsMini.style.display = 'flex';
        dom.rawSearchResultsMini.innerHTML = `
            <div style="padding:20px; opacity:0.6; text-align:center; width:100%;">
                <i class="codicon codicon-search-stop" style="font-size:24px; display:block; margin-bottom:8px; color:var(--vscode-charts-orange);"></i>
                <strong>No exact match found on disk</strong>
                <div style="font-size:10px; margin-top:4px;">Try selecting a smaller block and clicking <strong>Search Selection</strong>.</div>
            </div>
        `;
    }
}

export function handleProgressiveSearchResults(results: any[]) {
    if (!progressiveSearchState) return;

    const { lines, currentStartLineIdx, currentEndLineIdx, filePath, originalSearchBlock } = progressiveSearchState;
    const matchedCount = results.length;

    if (matchedCount === 1) {
        // Perfect match! Show result, highlight matched query portion, and terminate loop
        const result = results[0];
        const queryText = lines.slice(currentStartLineIdx, currentEndLineIdx + 1).join(' ').trim();
        progressiveSearchState = null; // Clear state machine

        if (dom.rawSearchResultsMini) {
            dom.rawSearchResultsMini.style.display = 'flex';
            dom.rawSearchResultsMini.innerHTML = `
                <div style="font-size: 10px; font-weight: bold; opacity: 0.8; padding: 8px; border-bottom: 1px solid var(--vscode-widget-border); margin-bottom: 5px; color: var(--vscode-charts-green); width:100%;">
                    <i class="codicon codicon-check"></i> EXACT MATCH LOCATED ON DISK
                </div>
                <div class="mini-search-item raw-stitch-result-item" 
                     style="flex-direction:column; align-items:flex-start; gap:4px; padding: 10px; border-bottom: 1px solid var(--vscode-widget-border); cursor:pointer; width:100%; box-sizing:border-box;" 
                     data-path="${result.path}" 
                     data-query="${queryText.replace(/"/g, '&quot;')}"
                     data-line="${result.line}">
                    <div style="display:flex; justify-content:space-between; width:100%; font-size: 11px;">
                        <span style="font-weight:bold; color: var(--vscode-textLink-foreground);">${result.path.split('/').pop()}</span>
                        <span style="opacity:0.6; font-size:10px; font-weight:bold;">Line ${result.line}</span>
                    </div>
                    <div style="font-size:10px; opacity:0.9; font-family:var(--vscode-editor-font-family); white-space:pre; overflow:hidden; text-overflow:ellipsis; width:100%; background:rgba(0,0,0,0.25); padding:4px 8px; border-radius:4px; border:1px solid rgba(255,255,255,0.05); margin-top:4px;">
                        ${sanitizer.sanitize(result.snippet).replace(new RegExp(`(${queryText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi'), '<mark class="search-highlight">$1</mark>')}
                    </div>
                    <div style="font-size:9px; opacity:0.5; margin-top:4px;">Click this result to open and automatically highlight in your editor. Then press Ctrl+V to paste the replacement.</div>
                </div>
            `;
        }
    } else if (matchedCount > 1) {
        // Multiple matches: Try adding more lines to increase uniqueness
        if (currentEndLineIdx + 1 < lines.length) {
            progressiveSearchState.currentEndLineIdx++;
            runProgressiveHunkSearch();
        } else {
            // Cannot expand further: Show multiple candidates so user can choose
            const queryText = lines.slice(currentStartLineIdx, currentEndLineIdx + 1).join(' ').trim();
            progressiveSearchState = null; // Clear state machine

            if (dom.rawSearchResultsMini) {
                dom.rawSearchResultsMini.style.display = 'flex';
                dom.rawSearchResultsMini.innerHTML = `
                    <div style="font-size: 10px; font-weight: bold; opacity: 0.8; padding: 8px; border-bottom: 1px solid var(--vscode-widget-border); margin-bottom: 5px; color: var(--vscode-charts-orange); width:100%;">
                        <i class="codicon codicon-warning"></i> MULTIPLE MATCHES DETECTED (${matchedCount})
                    </div>
                ` + results.map((res: any) => `
                    <div class="mini-search-item raw-stitch-result-item" 
                         style="flex-direction:column; align-items:flex-start; gap:4px; padding: 10px; border-bottom: 1px solid var(--vscode-widget-border); cursor:pointer; width:100%; box-sizing:border-box;" 
                         data-path="${res.path}" 
                         data-query="${queryText.replace(/"/g, '&quot;')}"
                         data-line="${res.line}">
                        <div style="display:flex; justify-content:space-between; width:100%; font-size: 11px;">
                            <span style="font-weight:bold; color: var(--vscode-textLink-foreground);">${res.path.split('/').pop()}</span>
                            <span style="opacity:0.6; font-size:10px;">Line ${res.line}</span>
                        </div>
                        <div style="font-size:10px; opacity:0.8; font-family:var(--vscode-editor-font-family); white-space:pre; overflow:hidden; text-overflow:ellipsis; width:100%; background:rgba(0,0,0,0.15); padding:4px; border-radius:4px;">${sanitizer.sanitize(res.snippet)}</div>
                    </div>
                `).join('');
            }
        }
    } else {
        // Zero matches: Match failed with this combination
        if (currentEndLineIdx > currentStartLineIdx) {
            // Sliding anchor: Increment start line index and reset end line to start searching next line individually
            progressiveSearchState.currentStartLineIdx++;
            progressiveSearchState.currentEndLineIdx = progressiveSearchState.currentStartLineIdx;
        } else {
            // Single line search failed: move to next line directly
            progressiveSearchState.currentStartLineIdx++;
            progressiveSearchState.currentEndLineIdx = progressiveSearchState.currentStartLineIdx;
        }
        runProgressiveHunkSearch();
    }
}

export function openRawCodeModal(messageId: string, blockIndex: number, filePath: string, rawCode: string, initialHunkIdx: number = 0, blockId?: string) {
    // 🧹 CLEANUP GHOST ELEMENTS: Remove any orphaned action buttons from previous failed renders
    document.querySelectorAll('.modal-footer > button, .raw-block-actions').forEach(el => {
        if (!el.closest('#raw-code-modal')) el.remove();
    });

    const modal = dom.rawCodeModal;
    const tabBar = document.getElementById('modal-hunk-tabs');
    const display = dom.rawCodeDisplay;
    const filenameEl = dom.rawCodeFilename;

    if (!modal || !tabBar || !display) return;

    // Force visible state via class
    modal.classList.add('visible');

    filenameEl.textContent = filePath;
    display.dataset.messageId = messageId;
    display.dataset.blockIndex = String(blockIndex);
    display.dataset.filePath = filePath;
    if (blockId) {
        display.dataset.blockId = blockId;
    } else {
        delete display.dataset.blockId;
    }

    // Normalize rawCode to handle lone ======= separators seamlessly
    const normalizedRawCode = normalizeAiderContent(rawCode);

    // Extract all hunks using robust parser supporting deletions
    const hunks = parseAiderHunks(normalizedRawCode);
    const matches = hunks.map(h => [h.fullMatch, h.searchPart, h.replacePart]);

    tabBar.innerHTML = '';

    const hunkIdBadge = document.getElementById('raw-hunk-id');
    display.dataset.totalHunks = String(matches.length);

    const switchHunk = (idx: number) => {
        const match = matches[idx] || [normalizedRawCode, "", ""];
        display.textContent = match[0];
        display.dataset.rawText = match[0];
        display.dataset.hunkIndex = String(idx);

        if (hunkIdBadge) {
            hunkIdBadge.textContent = matches.length > 1 ? `Hunk ${idx + 1} of ${matches.length}` : 'Single Hunk';
        }

        tabBar.querySelectorAll('.hunk-tab').forEach((t: any, i) => {
            t.classList.toggle('active', i === idx);
        });

        // Sync "Applied" state of this specific hunk
        const appliedHunks = state.appliedState?.[messageId]?.[blockIndex] || [];
        const isHunkApplied = appliedHunks.includes(idx) || (matches.length <= 1 && appliedHunks.includes(-1));

        dom.markAppliedBtn.classList.toggle('applied', isHunkApplied);
        dom.markAppliedBtn.innerHTML = isHunkApplied 
            ? `<span class="codicon codicon-check"></span> Hunk ${idx + 1} Applied (Click to Unmark)`
            : `<span class="codicon codicon-check"></span> Mark Hunk ${idx + 1} as Applied`;

        const rawApplyBtn = document.getElementById('raw-apply-hunk-btn') as HTMLButtonElement;
        if (rawApplyBtn) {
            rawApplyBtn.disabled = false;
            rawApplyBtn.classList.toggle('applied', isHunkApplied);
            rawApplyBtn.innerHTML = isHunkApplied
                ? `<span class="codicon codicon-check"></span> Hunk ${idx + 1} Applied (Re-apply)`
                : `<span class="codicon codicon-arrow-swap"></span> Apply Hunk ${idx + 1}`;
        }

        // --- AUTOMATED STITCH RESEARCH PROTOCOL ---
        const searchPart = match[1] || "";
        const cleanLines = searchPart.split('\n').map((l: string) => l.trim()).filter((l: string) => l.length > 0);

        if (cleanLines.length > 0) {
            (window as any).progressiveSearchState = {
                lines: cleanLines,
                currentStartLineIdx: 0,
                currentEndLineIdx: 0,
                filePath: filePath,
                messageId: messageId,
                blockIndex: blockIndex,
                hunkIndex: idx,
                originalSearchBlock: searchPart
            };
            runProgressiveHunkSearch();
        } else {
            renderProgressiveSearchFailure();
        }
    };

    tabBar.style.display = matches.length > 1 ? 'flex' : 'none';
    matches.forEach((_, i) => {
        const tab = document.createElement('div');
        tab.className = 'hunk-tab';
        const appliedHunks = state.appliedState?.[messageId]?.[blockIndex] || [];
        const isHunkApplied = appliedHunks.includes(i) || appliedHunks.includes(-1);

        tab.innerHTML = `<i class="codicon ${isHunkApplied ? 'codicon-check' : 'codicon-primitive-dot'}"></i> HUNK ${i + 1}`;
        tab.onclick = () => switchHunk(i);
        tabBar.appendChild(tab);
    });

    switchHunk(initialHunkIdx);

    // Clear manual search box when opening
    if (dom.rawSearchInput) dom.rawSearchInput.value = '';

    // Explicitly force layout to absolute center
    modal.style.display = 'flex';
    modal.classList.add('visible');
}

export async function openStagingRevamp(messageId: string, changes: any[]) {
    currentStagingChanges = changes;
    (window as any).currentStagingChanges = changes;
    currentStagingIdx = 0;
    (window as any).currentStagingIdx = 0;

    const modal = document.getElementById('staging-revamp-modal');
    const closeBtn = document.getElementById('staging-revamp-close');
    const applyAllBtn = document.getElementById('staging-apply-all-btn') as HTMLButtonElement;
    const applyOneBtn = document.getElementById('staging-apply-current-btn') as HTMLButtonElement;

    if (!modal) return;

    modal.classList.add('visible');
    renderStagingList();
    loadStagingDiff(0);

    // Modal Close
    const close = () => {
        modal.classList.remove('visible');
        currentStagingChanges = [];
    };
    closeBtn!.onclick = close;

    // Apply CURRENT File Only
    applyOneBtn.onclick = () => {
        const change = currentStagingChanges[currentStagingIdx];
        if (change.isApplied) return;

        applyOneBtn.disabled = true;
        applyOneBtn.innerHTML = '<div class="spinner"></div> Applying...';

        const cmd = change.type === 'delete_code'
            ? 'deleteCodeBlock'
            : (change.type === 'replace'
                ? 'replaceCode'
                : (change.type === 'diff' ? 'applyPatchContent' : 'applyFileContent'));
        vscode.postMessage({
            command: cmd,
            filePath: change.path,
            content: change.content,
            messageId: messageId,
            blockIndex: change.blockIndex,
            hunkIndex: change.hunkIndex,
            options: { silent: true, autoSave: true }
        });
    };

    // Apply ALL VALID Files
    applyAllBtn.onclick = () => {
        const pending = currentStagingChanges.filter(c => !c.isApplied);
        if (pending.length === 0) return;

        applyAllBtn.disabled = true;
        applyAllBtn.innerHTML = '<div class="spinner"></div> Processing Batch...';

        vscode.postMessage({
            command: 'applyAllChanges',
            messageId: messageId,
            changes: pending
        });
    };
}

function renderStagingList() {
    const list = document.getElementById('staging-files-list');
    if (!list) return;

    list.innerHTML = currentStagingChanges.map((c, i) => `
        <div class="staging-file-item ${i === currentStagingIdx ? 'active' : ''} ${c.isApplied ? 'applied' : ''}" 
             data-index="${i}">
            <div style="display:flex; flex-direction:column; flex:1; min-width:0;">
                <div style="font-size:12px; font-weight:bold; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${c.path.split('/').pop()}</div>
                <div style="font-size:9px; opacity:0.6; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${c.path}</div>
            </div>
            <div class="item-status">
                ${c.isApplied 
                    ? '<i class="codicon codicon-check" style="color:var(--vscode-charts-green)"></i>' 
                    : (c.error ? '<i class="codicon codicon-error" style="color:var(--vscode-charts-red)"></i>' : '')}
            </div>
        </div>
    `).join('');

    // CSP-compliant event attachment (no inline onclick handlers)
    list.querySelectorAll('.staging-file-item').forEach((item) => {
        item.addEventListener('click', () => {
            const idx = parseInt((item as HTMLElement).dataset.index || '0', 10);
            loadStagingDiff(idx);
        });
    });

    const stats = document.getElementById('staging-stats');
    const applied = currentStagingChanges.filter(c => c.isApplied).length;
    if (stats) stats.textContent = `${applied} / ${currentStagingChanges.length} applied`;
}

async function loadStagingDiff(index: number) {
    currentStagingIdx = index;
    (window as any).currentStagingIdx = index;
    renderStagingList();

    const change = currentStagingChanges[index];
    const viewer = document.getElementById('staging-diff-content');
    if (!viewer) return;

    viewer.innerHTML = '<div style="padding:40px; text-align:center; opacity:0.5;"><div class="spinner"></div> Reading disk state...</div>';

    // Fetch original content from extension to perform real-time diff comparison
    vscode.postMessage({ 
        command: 'requestFileContentForDiff', 
        path: change.path,
        changeIndex: index 
    });
}

(window as any).loadStagingDiff = loadStagingDiff;

/**
 * Split-View Diff Renderer (Before vs After)
 */
function renderSplitDiff(oldText: string, patch: string) {
    const container = document.getElementById('staging-diff-content');
    if (!container) return;

    const activeChange = currentStagingChanges[currentStagingIdx];

    // 1. Calculate the final state as intended by the patch
    let newText = oldText;
    const normalizedPatch = typeof normalizeAiderContent === 'function' ? normalizeAiderContent(patch) : patch;
    const hunks = parseAiderHunks(normalizedPatch);

    if (activeChange?.type === 'delete_code') {
        const res = applySearchReplace(newText, patch, '');
        if (res.success) newText = res.result;
    } else if (hunks.length > 0) {
        for (const hunk of hunks) {
            const res = applySearchReplace(newText, hunk.searchPart || "", hunk.replacePart || "");
            if (res.success) newText = res.result;
        }
    } else {
        newText = patch; // Full rewrite case
    }

    const oldLines = oldText.split('\n');
    const newLines = newText.split('\n');

    const leftPane = document.createElement('div');
    leftPane.className = 'diff-pane';
    leftPane.innerHTML = '<div class="diff-pane-header">BEFORE (DISK)</div><div class="diff-scroll-container" id="left-diff"></div>';

    const rightPane = document.createElement('div');
    rightPane.className = 'diff-pane';
    rightPane.innerHTML = '<div class="diff-pane-header">AFTER (PROPOSED)</div><div class="diff-scroll-container" id="right-diff"></div>';

    container.innerHTML = '';
    container.appendChild(leftPane);
    container.appendChild(rightPane);

    const leftScroll = leftPane.querySelector('#left-diff') as HTMLElement;
    const rightScroll = rightPane.querySelector('#right-diff') as HTMLElement;

    // Simple side-by-side reconstruction
    // We iterate through both and highlight the changes
    const max = Math.max(oldLines.length, newLines.length);
    let leftHtml = '', rightHtml = '';

    for (let i = 0; i < max; i++) {
        const o = oldLines[i];
        const n = newLines[i];

        if (o === n) {
            leftHtml += `<div class="diff-line"><span class="diff-line-num">${i+1}</span><span class="diff-line-content">${sanitizer.sanitize(o || '')}</span></div>`;
            rightHtml += `<div class="diff-line"><span class="diff-line-num">${i+1}</span><span class="diff-line-content">${sanitizer.sanitize(n || '')}</span></div>`;
        } else {
            // Find if this is a block replacement
            if (o !== undefined) leftHtml += `<div class="diff-line removed"><span class="diff-line-num">${i+1}</span><span class="diff-line-content">${sanitizer.sanitize(o)}</span></div>`;
            else leftHtml += `<div class="diff-line empty-placeholder"><span class="diff-line-num">&nbsp;</span></div>`;

            if (n !== undefined) rightHtml += `<div class="diff-line added"><span class="diff-line-num">${i+1}</span><span class="diff-line-content">${sanitizer.sanitize(n)}</span></div>`;
            else rightHtml += `<div class="diff-line empty-placeholder"><span class="diff-line-num">&nbsp;</span></div>`;
        }
    }

    leftScroll.innerHTML = leftHtml;
    rightScroll.innerHTML = rightHtml;

    // SYNC SCROLLING
    leftScroll.onscroll = () => rightScroll.scrollTop = leftScroll.scrollTop;
    rightScroll.onscroll = () => leftScroll.scrollTop = rightScroll.scrollTop;
}

// Global exposure for event handler
(window as any).renderSplitDiff = renderSplitDiff;

export function updateProgressBar(container: HTMLElement | null, current: number, total: number, segments?: any) {
    if (!container) return;

    if (segments && total > 0) {
        container.innerHTML = '';
        // Ordered array for visual consistency in the bar
        const types = ['system', 'briefing', 'tree', 'skills', 'memory', 'diagrams', 'files', 'external', 'history', 'images'];

        types.forEach(type => {
            const count = segments[type] || 0;
            if (count > 0) {
                const segDiv = document.createElement('div');
                segDiv.className = `token-bar-segment segment-${type}`;
                segDiv.dataset.type = type;
                if (type === 'external') {
                    segDiv.style.backgroundColor = 'var(--vscode-charts-teal, #00b4d8)';
                }

                // Calculate percentage based on the AUTHORITATIVE total
                // If sum of counts > total (due to race conditions), we cap at 100% 
                // to prevent the bar from breaking the UI layout.
                const pct = (count / total) * 100;
                segDiv.style.width = `${pct}%`;
                segDiv.title = `${type.toUpperCase()}: ${count.toLocaleString()} tokens (Click to view)`;

                // Segment click handler
                segDiv.onclick = (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const contextViewType = type === 'history' ? 'chat' : type;
                    vscode.postMessage({
                        command: 'executeLollmsCommand', 
                        details: { command: 'lollms-vs-coder.viewFullContext', params: contextViewType }
                    });
                };
                container.appendChild(segDiv);
            }
        });

        // 🧬 RENDER CLICKABLE LEGEND
        let legendContainer = document.getElementById('token-bar-legend');
        if (!legendContainer) {
            legendContainer = document.createElement('div');
            legendContainer.id = 'token-bar-legend';
            legendContainer.className = 'token-legend';
            container.parentElement?.after(legendContainer);
        }

        // Force visibility
        legendContainer.style.display = 'flex';

        legendContainer.innerHTML = types.map(type => {
            const count = segments[type] || 0;
            if (count === 0) return '';

            // Clean up the label for the UI
            let label = type.charAt(0).toUpperCase() + type.slice(1);
            if (type === 'files') label = 'Code';
            if (type === 'external') label = 'External';
            if (type === 'history') label = 'History';

            // High-density numeric display
            const displayVal = count >= 1000 ? `${(count/1024).toFixed(1)}k` : count;

            return `
                <div class="legend-item" data-type="${type}" title="Analyze ${label} Segment">
                    <div class="legend-dot segment-${type}" ${type === 'external' ? 'style="background: var(--vscode-charts-teal, #00b4d8);"' : ''}></div>
                    <span class="legend-label">${label}</span>
                    <span style="opacity:0.5; margin-left:2px; font-weight:bold;">${displayVal}</span>
                </div>`;
        }).join('');

        // Attach listeners to legend items
        legendContainer.querySelectorAll('.legend-item').forEach(item => {
            (item as HTMLElement).onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                const type = (item as HTMLElement).dataset.type;
                const contextViewType = type === 'history' ? 'chat' : type;
                vscode.postMessage({
                    command: 'executeLollmsCommand',
                    details: { command: 'lollms-vs-coder.viewFullContext', params: contextViewType }
                });
            };
        });
    } else {
        container.innerHTML = `<div class="token-bar-segment segment-files" style="width: ${Math.min((current/total)*100, 100)}%"></div>`;
    }

    const ratio = current / total;
    container.style.borderColor = ratio > 1.0 ? 'var(--vscode-charts-red)' : '';
}

// --- STRUCTURE SELECTION STUDIO (SYMBOL-LEVEL HALF-MUTE EDITOR) ---
export const structureEditorState = {
    filePath: '',
    symbols: [] as { name: string; displayName: string; kind: string; detail?: string; startLine: number; endLine: number; tokens: number; parent?: string }[],
    activeSymbols: new Set<string>(),
    selectedSymbols: new Set<string>(),
    searchQuery: '',
    useRegex: false,
    matchCase: false
};
(window as any).structureEditorState = structureEditorState;

export function openStructureEditorModal(filePath: string) {
    const modal = document.getElementById('structure-editor-modal');
    const pathEl = document.getElementById('structure-editor-filepath');
    const listEl = document.getElementById('structure-symbols-list');
    const searchInp = document.getElementById('structure-search-input') as HTMLInputElement | null;
    if (!modal || !listEl) return;

    structureEditorState.filePath = filePath;
    structureEditorState.symbols = [];
    structureEditorState.activeSymbols.clear();
    structureEditorState.selectedSymbols.clear();
    structureEditorState.searchQuery = '';
    if (searchInp) searchInp.value = '';
    if (pathEl) pathEl.textContent = filePath;
    listEl.innerHTML = '<div style="padding: 30px; text-align: center; opacity: 0.7; font-size: 11px;"><div class="spinner" style="margin-bottom:8px;"></div><div>Extracting symbols...</div></div>';

    modal.style.display = 'flex';
    modal.classList.add('visible');

    bindStructureEditorEvents();
    vscode.postMessage({ command: 'requestFileSymbols', filePath });
}
(window as any).openStructureEditorModal = openStructureEditorModal;

export function handleFileSymbolsData(msg: any) {
    if (msg.filePath !== structureEditorState.filePath) return;
    structureEditorState.symbols = Array.isArray(msg.symbols) ? msg.symbols : [];
    structureEditorState.activeSymbols = new Set<string>(Array.isArray(msg.activeSymbols) ? msg.activeSymbols : []);
    structureEditorState.selectedSymbols.clear();
    renderStructureSymbolsList();
}
(window as any).handleFileSymbolsData = handleFileSymbolsData;

function getFilteredStructureSymbols() {
    const q = structureEditorState.searchQuery.trim();
    if (!q) return structureEditorState.symbols;

    if (structureEditorState.useRegex) {
        try {
            const re = new RegExp(q, structureEditorState.matchCase ? '' : 'i');
            return structureEditorState.symbols.filter(s => re.test(s.name) || (s.detail && re.test(s.detail)));
        } catch {
            return [];
        }
    }

    const needle = structureEditorState.matchCase ? q : q.toLowerCase();
    return structureEditorState.symbols.filter(s => {
        const hay = structureEditorState.matchCase ? `${s.name} ${s.detail || ''}` : `${s.name} ${s.detail || ''}`.toLowerCase();
        return hay.includes(needle);
    });
}

export function renderStructureSymbolsList() {
    const listEl = document.getElementById('structure-symbols-list');
    const statsEl = document.getElementById('structure-editor-stats');
    const footerEl = document.getElementById('structure-editor-footer-summary');
    const selCountEl = document.getElementById('structure-selected-count');
    const selAllCheck = document.getElementById('structure-select-all-check') as HTMLInputElement | null;
    const unmuteSelBtn = document.getElementById('structure-unmute-selected-btn') as HTMLButtonElement | null;
    const muteSelBtn = document.getElementById('structure-mute-selected-btn') as HTMLButtonElement | null;
    if (!listEl) return;

    const filtered = getFilteredStructureSymbols();
    const total = structureEditorState.symbols.length;
    const activeCount = structureEditorState.symbols.filter(s => structureEditorState.activeSymbols.has(s.name)).length;
    const activeTokens = structureEditorState.symbols
        .filter(s => structureEditorState.activeSymbols.has(s.name))
        .reduce((sum, s) => sum + s.tokens, 0);

    if (statsEl) statsEl.textContent = `${activeCount} / ${total} Active (~${activeTokens.toLocaleString()} tok)`;
    if (footerEl) footerEl.textContent = `${activeCount} symbol(s) kept in full; ${total - activeCount} compacted to signatures.`;

    const selectedVisibleCount = filtered.filter(s => structureEditorState.selectedSymbols.has(s.name)).length;
    if (selCountEl) selCountEl.textContent = `(${structureEditorState.selectedSymbols.size} selected)`;
    if (selAllCheck) {
        selAllCheck.checked = filtered.length > 0 && selectedVisibleCount === filtered.length;
        selAllCheck.indeterminate = selectedVisibleCount > 0 && selectedVisibleCount < filtered.length;
    }
    if (unmuteSelBtn) unmuteSelBtn.disabled = structureEditorState.selectedSymbols.size === 0;
    if (muteSelBtn) muteSelBtn.disabled = structureEditorState.selectedSymbols.size === 0;

    if (filtered.length === 0) {
        listEl.innerHTML = `<div style="padding: 24px; text-align: center; opacity: 0.6; font-size: 11px;">${total === 0 ? 'No symbols found in this file.' : 'No symbols match the current filter.'}</div>`;
        return;
    }

    const kindIcon = (kind: string) => {
        if (kind === 'class') return 'codicon-symbol-class';
        if (kind === 'interface') return 'codicon-symbol-interface';
        if (kind === 'method' || kind === 'function') return 'codicon-symbol-method';
        if (kind === 'enum') return 'codicon-symbol-enum';
        return 'codicon-symbol-misc';
    };

    listEl.innerHTML = filtered.map(sym => {
        const isActive = structureEditorState.activeSymbols.has(sym.name);
        const isSelected = structureEditorState.selectedSymbols.has(sym.name);
        const encodedName = encodeURIComponent(sym.name);
        const displayName = sym.name ? sanitizer.sanitize(sym.name) : '<span style="opacity:0.6; font-style:italic;">(anonymous)</span>';
        const detailHtml = sym.detail ? `<span style="opacity:0.6; font-size:10px; margin-left:6px;">${sanitizer.sanitize(sym.detail)}</span>` : '';

        return `
        <div class="structure-symbol-row" data-symbol="${encodedName}" style="display:flex; align-items:center; gap:8px; padding:6px 10px; border-radius:4px; border:1px solid var(--vscode-widget-border); background:${isActive ? 'rgba(46, 204, 113, 0.08)' : 'var(--vscode-editor-inactiveSelectionBackground)'}; border-left:3px solid ${isActive ? 'var(--vscode-charts-green)' : 'var(--vscode-widget-border)'};">
            <input type="checkbox" class="structure-select-check" data-symbol="${encodedName}" ${isSelected ? 'checked' : ''} style="margin:0; cursor:pointer;">
            <span class="codicon ${kindIcon(sym.kind)}" style="color:${isActive ? 'var(--vscode-charts-green)' : 'var(--vscode-charts-blue)'}; flex-shrink:0;"></span>
            <div style="flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">
                <span style="font-weight:600; font-size:11.5px; ${!isActive ? 'opacity:0.75;' : ''}">${displayName}</span>${detailHtml}
            </div>
            <span style="font-size:10px; opacity:0.6; font-family:var(--vscode-editor-font-family);">L${sym.startLine}-${sym.endLine}</span>
            <span class="file-token-badge ${isActive ? 'weight-light' : 'weight-muted'}" style="font-size:9.5px;">~${sym.tokens} tok</span>
            <button type="button" class="code-action-btn ${isActive ? 'secondary-btn' : 'apply-btn'} structure-toggle-sym-btn" data-symbol="${encodedName}" style="height:22px; font-size:10px; padding:0 8px; min-width:74px; justify-content:center;">
                <i class="codicon ${isActive ? 'codicon-eye-closed' : 'codicon-eye'}"></i> ${isActive ? 'Mute' : 'Unmute'}
            </button>
        </div>`;
    }).join('');

    listEl.querySelectorAll('.structure-select-check').forEach((cb: any) => {
        cb.onchange = () => {
            const rawSym = cb.dataset.symbol;
            if (rawSym === undefined) return;
            const sym = decodeURIComponent(rawSym);
            if (cb.checked) structureEditorState.selectedSymbols.add(sym);
            else structureEditorState.selectedSymbols.delete(sym);
            renderStructureSymbolsList();
        };
    });

    listEl.querySelectorAll('.structure-toggle-sym-btn').forEach((btn: any) => {
        btn.onclick = (e: MouseEvent) => {
            e.stopPropagation();
            const rawSym = btn.dataset.symbol;
            if (rawSym === undefined) return;
            const sym = decodeURIComponent(rawSym);
            if (structureEditorState.activeSymbols.has(sym)) structureEditorState.activeSymbols.delete(sym);
            else structureEditorState.activeSymbols.add(sym);
            renderStructureSymbolsList();
        };
    });
}

let structureEventsBound = false;
function bindStructureEditorEvents() {
    if (structureEventsBound) return;
    structureEventsBound = true;

    const modal = document.getElementById('structure-editor-modal');
    const close = () => {
        if (modal) {
            modal.style.display = 'none';
            modal.classList.remove('visible');
        }
    };

    document.getElementById('structure-editor-close-btn')?.addEventListener('click', close);
    document.getElementById('structure-cancel-btn')?.addEventListener('click', close);

    const searchInp = document.getElementById('structure-search-input') as HTMLInputElement | null;
    const clearBtn = document.getElementById('structure-search-clear-btn');
    const regexBtn = document.getElementById('structure-search-regex-btn');
    const caseBtn = document.getElementById('structure-search-case-btn');

    searchInp?.addEventListener('input', () => {
        structureEditorState.searchQuery = searchInp.value;
        if (clearBtn) clearBtn.style.display = searchInp.value ? 'inline-flex' : 'none';
        renderStructureSymbolsList();
    });

    clearBtn?.addEventListener('click', () => {
        if (searchInp) searchInp.value = '';
        structureEditorState.searchQuery = '';
        if (clearBtn) clearBtn.style.display = 'none';
        renderStructureSymbolsList();
    });

    regexBtn?.addEventListener('click', () => {
        structureEditorState.useRegex = !structureEditorState.useRegex;
        regexBtn.classList.toggle('apply-btn', structureEditorState.useRegex);
        regexBtn.classList.toggle('secondary-btn', !structureEditorState.useRegex);
        renderStructureSymbolsList();
    });

    caseBtn?.addEventListener('click', () => {
        structureEditorState.matchCase = !structureEditorState.matchCase;
        caseBtn.classList.toggle('apply-btn', structureEditorState.matchCase);
        caseBtn.classList.toggle('secondary-btn', !structureEditorState.matchCase);
        renderStructureSymbolsList();
    });

    document.getElementById('structure-select-all-check')?.addEventListener('change', (e) => {
        const checked = (e.target as HTMLInputElement).checked;
        const filtered = getFilteredStructureSymbols();
        filtered.forEach(s => {
            if (checked) structureEditorState.selectedSymbols.add(s.name);
            else structureEditorState.selectedSymbols.delete(s.name);
        });
        renderStructureSymbolsList();
    });

    document.getElementById('structure-unmute-selected-btn')?.addEventListener('click', () => {
        structureEditorState.selectedSymbols.forEach(s => structureEditorState.activeSymbols.add(s));
        renderStructureSymbolsList();
    });

    document.getElementById('structure-mute-selected-btn')?.addEventListener('click', () => {
        structureEditorState.selectedSymbols.forEach(s => structureEditorState.activeSymbols.delete(s));
        renderStructureSymbolsList();
    });

    document.getElementById('structure-unmute-all-btn')?.addEventListener('click', () => {
        getFilteredStructureSymbols().forEach(s => structureEditorState.activeSymbols.add(s.name));
        renderStructureSymbolsList();
    });

    document.getElementById('structure-mute-all-btn')?.addEventListener('click', () => {
        getFilteredStructureSymbols().forEach(s => structureEditorState.activeSymbols.delete(s.name));
        renderStructureSymbolsList();
    });

    document.getElementById('structure-apply-btn')?.addEventListener('click', () => {
        vscode.postMessage({
            command: 'updateFileSymbols',
            filePath: structureEditorState.filePath,
            activeSymbols: Array.from(structureEditorState.activeSymbols)
        });
        close();
    });
}

// --- INTER-PROJECT AGENT PROMPT GENERATOR STUDIO ---
export const interProjectPromptState = {
    isGenerating: false,
    generatedText: '',
    viewMode: 'preview' as 'preview' | 'raw'
};
(window as any).interProjectPromptState = interProjectPromptState;

export function populateInterProjectModelSelect(models?: any[], selectedModel?: string) {
    const select = document.getElementById('inter-project-model-select') as HTMLSelectElement | null;
    if (!select) return;

    const prevSelected = select.value;
    const modelList = (models && models.length > 0) ? models : ((state as any).models || []);
    const targetModel = (prevSelected && modelList.some((m: any) => (m.id || m) === prevSelected))
        ? prevSelected
        : (selectedModel || state.currentModelName || '');

    if (modelList.length > 0) {
        select.innerHTML = modelList.map((m: any) => {
            const id = typeof m === 'string' ? m : m.id;
            const rawName = id.includes('::') ? id.split('::')[1] : id;
            const isMatch = id === targetModel || rawName === targetModel;
            return `<option value="${id}" ${isMatch ? 'selected' : ''}>${rawName}</option>`;
        }).join('');
    } else {
        select.innerHTML = `<option value="${targetModel || ''}" selected>${targetModel || 'Default Model'}</option>`;
    }
}
(window as any).populateInterProjectModelSelect = populateInterProjectModelSelect;

export function openInterProjectPromptModal() {
    const modal = document.getElementById('inter-project-prompt-modal');
    if (!modal) return;

    populateInterProjectModelSelect();
    if (((state as any).models || []).length === 0) {
        vscode.postMessage({ command: 'refreshModels' });
    }

    modal.style.display = 'flex';
    modal.classList.add('visible');

    setTimeout(() => {
        (document.getElementById('inter-project-request-input') as HTMLTextAreaElement | null)?.focus();
    }, 80);
}
(window as any).openInterProjectPromptModal = openInterProjectPromptModal;

export function setInterProjectGeneratingState(isGenerating: boolean) {
    interProjectPromptState.isGenerating = isGenerating;
    const genBtn = document.getElementById('inter-project-generate-btn') as HTMLButtonElement | null;
    const statusBadge = document.getElementById('inter-project-status-badge');

    if (genBtn) {
        if (isGenerating) {
            genBtn.classList.remove('apply-btn');
            genBtn.classList.add('delete-btn');
            genBtn.style.setProperty('background', 'var(--vscode-charts-red)', 'important');
            genBtn.style.setProperty('color', '#ffffff', 'important');
            genBtn.innerHTML = '<span class="spinner" style="width:12px; height:12px; border-width:2px; border-color:rgba(255,255,255,0.35); border-top-color:#ffffff;"></span> Stop Generation';
        } else {
            genBtn.classList.remove('delete-btn');
            genBtn.classList.add('apply-btn');
            genBtn.style.removeProperty('background');
            genBtn.style.removeProperty('color');
            genBtn.innerHTML = '<i class="codicon codicon-sparkle"></i> Generate Agent Prompt Document';
        }
    }

    if (statusBadge && isGenerating) {
        statusBadge.textContent = 'Generating...';
        statusBadge.className = 'file-token-badge weight-medium';
    }
}
(window as any).setInterProjectGeneratingState = setInterProjectGeneratingState;

export function renderInterProjectOutput(text: string) {
    const previewEl = document.getElementById('inter-project-output-preview');
    const rawEl = document.getElementById('inter-project-output-raw') as HTMLTextAreaElement | null;
    const copyBtn = document.getElementById('inter-project-copy-btn') as HTMLButtonElement | null;
    const saveBtn = document.getElementById('inter-project-save-btn') as HTMLButtonElement | null;

    // Thinking models may include reasoning blocks in their response. Keep only
    // the actual inter-project prompt so previews and clipboard actions never
    // expose internal thoughts to the user.
    const promptText = processThinkTags(text).processedContent;
    interProjectPromptState.generatedText = promptText;
    const hasText = promptText.trim().length > 0;

    if (copyBtn) copyBtn.disabled = !hasText;
    if (saveBtn) saveBtn.disabled = !hasText;
    if (rawEl && rawEl.value !== promptText) {
        rawEl.value = promptText;
    }

    if (previewEl) {
        if (!hasText) {
            previewEl.innerHTML = `
                <div style="opacity: 0.6; text-align: center; padding: 40px 20px;">
                    <i class="codicon codicon-references" style="font-size: 28px; display: block; margin-bottom: 10px; color: var(--vscode-charts-blue);"></i>
                    Generating comprehensive cross-project prompt document...
                </div>`;
        } else {
            try {
                previewEl.innerHTML = sanitizer.sanitize((window as any).marked.parse(promptText) as string);
            } catch {
                previewEl.textContent = text;
            }
            if (interProjectPromptState.isGenerating) {
                previewEl.scrollTop = previewEl.scrollHeight;
            }
        }
    }
}

export function streamInterProjectPromptChunk(fullText: string) {
    renderInterProjectOutput(fullText);
}
(window as any).streamInterProjectPromptChunk = streamInterProjectPromptChunk;

export function handleInterProjectPromptResult(msg: any) {
    setInterProjectGeneratingState(false);
    const statusBadge = document.getElementById('inter-project-status-badge');

    if (typeof msg.fullText === 'string' && msg.fullText.trim()) {
        renderInterProjectOutput(msg.fullText);
    }

    if (statusBadge) {
        if (msg.cancelled) {
            statusBadge.textContent = 'Stopped';
            statusBadge.className = 'file-token-badge weight-medium';
        } else if (msg.success) {
            statusBadge.textContent = 'Document Ready';
            statusBadge.className = 'file-token-badge weight-light';
        } else {
            statusBadge.textContent = 'Error';
            statusBadge.className = 'file-token-badge weight-heavy';
        }
    }

    if (!msg.success && !msg.cancelled && msg.error) {
        const previewEl = document.getElementById('inter-project-output-preview');
        if (previewEl && !interProjectPromptState.generatedText.trim()) {
            previewEl.innerHTML = `<div style="padding: 16px; color: var(--vscode-charts-red); font-weight: 600;">❌ Failed to generate prompt: ${sanitizer.sanitize(msg.error)}</div>`;
        }
    }
}
(window as any).handleInterProjectPromptResult = handleInterProjectPromptResult;
