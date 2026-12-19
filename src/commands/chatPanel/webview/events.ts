import { dom, vscode, state } from './dom.js';
import { performSearch, navigateSearch, clearSearch } from './search.js';
import { insertNewMessageEditor } from './messageRenderer.js';
import { setGeneratingState, updateBadges, openImageEditor, renderPendingImages, renderWorkspaceMatrix, openRawCodeModal, setCalculatingTokens, renderWizardMatrix, openSovereignZoom, closeSovereignZoom } from './ui.js';
import { isScrolledToBottom, scrollMessagesToBottom, parseAiderHunks, createFilePatternMatcher } from "./utils.js";

export function initEventHandlers() {
    console.log("[DEBUG:Events] Initializing handlers...");
    console.log("[DEBUG:Events] discussionToolsButton found:", !!dom.discussionToolsButton);

    const resizer = dom.planResizer;
    const planZone = dom.agentPlanZone;
    const wrapper = dom.chatContentWrapper;

    if (resizer && planZone && wrapper) {
        let isResizing = false;
        resizer.addEventListener('mousedown', (e) => {
            isResizing = true;
            resizer.classList.add('resizing');
            document.body.style.cursor = 'col-resize';
            document.querySelectorAll('iframe, .messages').forEach(el => (el as HTMLElement).style.pointerEvents = 'none');
        });
        window.addEventListener('mousemove', (e) => {
            if (!isResizing) return;
            const rect = wrapper.getBoundingClientRect();
            // Sidebar is on the LEFT: calculate width from the left boundary to mouse position
            const newWidth = e.clientX - rect.left;
            if (newWidth > 180 && newWidth < rect.width * 0.75) {
                planZone.style.width = `${newWidth}px`;
            }
        });
        // Handle Space key for Panning mode
        window.addEventListener('keydown', (e) => {
            if (e.code === 'Space') {
                // If the image editor modal is active, prevent Space from triggering focused button clicks or scrolling
                if (dom.editorModal && dom.editorModal.style.display === 'flex') {
                    if (document.activeElement !== dom.editorTextInput) {
                        e.preventDefault();
                        e.stopPropagation();
                    }
                }
                (window as any).isSpaceDown = true;
            }
        });
        window.addEventListener('keyup', (e) => {
            if (e.code === 'Space') {
                if (dom.editorModal && dom.editorModal.style.display === 'flex') {
                    if (document.activeElement !== dom.editorTextInput) {
                        e.preventDefault();
                        e.stopPropagation();
                    }
                }
                (window as any).isSpaceDown = false;
            }
        });

    window.addEventListener('mouseup', () => {
        if (isResizing) {
            isResizing = false;
            resizer.classList.remove('resizing');
            document.body.style.cursor = '';
            document.querySelectorAll('iframe, .messages').forEach(el => (el as HTMLElement).style.pointerEvents = 'auto');
        }
    });
}

const handlePasteImages = (e: ClipboardEvent): boolean => {
    const clipboardData = e.clipboardData;
    if (!clipboardData) return false;

    const imageBlobs: { blob: Blob; name: string }[] = [];

    // 1. Inspect items for direct image objects (screenshots, copied image data) - exclude SVGs so they are treated as editable XML
    if (clipboardData.items && clipboardData.items.length > 0) {
        for (let i = 0; i < clipboardData.items.length; i++) {
            const item = clipboardData.items[i];
            if (item.type && item.type.indexOf('image') !== -1 && !item.type.includes('svg')) {
                const blob = item.getAsFile();
                if (blob) {
                    imageBlobs.push({ blob, name: (blob as File).name || `pasted_${Date.now()}_${i}.png` });
                }
            } else if (item.kind === 'file') {
                const file = item.getAsFile();
                if (file && (file.type.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp)$/i.test(file.name)) && !file.name.toLowerCase().endsWith('.svg') && file.type !== 'image/svg+xml') {
                    imageBlobs.push({ blob: file, name: file.name });
                }
            }
        }
    }

    // 2. Inspect files collection as fallback (copied image files from desktop/explorer)
    if (imageBlobs.length === 0 && clipboardData.files && clipboardData.files.length > 0) {
        for (let i = 0; i < clipboardData.files.length; i++) {
            const file = clipboardData.files[i];
            if (file && (file.type.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp)$/i.test(file.name)) && !file.name.toLowerCase().endsWith('.svg') && file.type !== 'image/svg+xml') {
                imageBlobs.push({ blob: file, name: file.name });
            }
        }
    }

    if (imageBlobs.length > 0) {
        e.preventDefault();
        e.stopPropagation();

        imageBlobs.forEach(({ blob, name }) => {
            const reader = new FileReader();
            reader.onload = (event) => {
                const base64 = event.target?.result as string;
                if (base64) {
                    state.pendingImages.push({
                        name,
                        data: base64
                    });
                    renderPendingImages();
                }
            };
            reader.readAsDataURL(blob);
        });
        return true;
    }

    return false;
};

if (dom.sendButton) {
    dom.sendButton.addEventListener('click', () => {
        if (state.isGenerating) {
            // Clicking the morphed send button while generating immediately stops execution
            dom.stopButton?.click();
            return;
        }
        const text = dom.messageInput.value.trim();
        if (text || state.pendingImages.length > 0) {
            let content: any = text;

            // If we have images, wrap in multipart format
            if (state.pendingImages.length > 0) {
                const parts: any[] = [];
                if (text) {
                    parts.push({ type: 'text', text: text });
                } else {
                    parts.push({ type: 'text', text: "Attached image." });
                }
                state.pendingImages.forEach(img => {
                    parts.push({ type: 'image_url', image_url: { url: img.data } });
                });
                content = parts;
            }

            vscode.postMessage({ 
                command: 'sendMessage', 
                message: { role: 'user', content: content } 
            });

            // Reset
            dom.messageInput.value = '';
            dom.messageInput.style.height = 'auto';
            state.pendingImages = [];
            renderPendingImages();
        }
    });
}

// Attach paste handler to input-area container and focus textarea on input area click
const inputAreaEl = document.querySelector('.input-area');
if (inputAreaEl) {
    inputAreaEl.addEventListener('paste', (e: Event) => {
        handlePasteImages(e as ClipboardEvent);
    });
    inputAreaEl.addEventListener('click', (e: Event) => {
        const target = e.target as HTMLElement;
        if (target !== dom.messageInput && !target.closest('button, input, select, .staged-image-card')) {
            dom.messageInput?.focus();
        }
    });
}

// Catch paste events when chat window is active and no modal/search input is open
window.addEventListener('paste', (e: ClipboardEvent) => {
    if (document.querySelector('.modal.visible') || document.activeElement === dom.searchInput) {
        return;
    }
    const target = e.target as HTMLElement;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') && target.id !== 'messageInput') {
        return;
    }
    handlePasteImages(e);
});

    const wrapText = (type: string, target?: HTMLTextAreaElement | any) => {
        // 1. Detect if target is CodeMirror (EditorView) or standard Textarea
        const isCodeMirror = target && target.state && target.dispatch;
        const input = target || dom.messageInput;
        if (!input) return;

        let start: number, end: number, text: string, selected: string;

        if (isCodeMirror) {
            const sel = input.state.selection.main;
            start = sel.from;
            end = sel.to;
            selected = input.state.sliceDoc(start, end);
        } else {
            start = input.selectionStart;
            end = input.selectionEnd;
            text = input.value;
            selected = text.substring(start, end);
        }

        let before = "";
        let after = "";
        let replacement = selected;

        switch (type) {
            case 'librarian':
            case 'governor':
                before = "<ask_librarian>\n";
                after = "\n</ask_librarian>";
                if (!selected) replacement = "Please inspect the codebase, verify dependencies, and generate the architectural plan...";
                break;
            case 'plan':
                before = "<plan>\n<findings>\n";
                after = "\n</findings>\n<phase id=\"1\">\n<instruction>Implement Phase 1</instruction>\n<files_list>\npath/to/file.ext\n</files_list>\n</phase>\n</plan>";
                break;
            case 'python': before = "```python\n"; after = "\n```"; break;
            case 'code': before = "```\n"; after = "\n```"; break;
            case 'text': before = "```text\n"; after = "\n```"; break;
            case 'bold': before = "**"; after = "**"; break;
            case 'italic': before = "*"; after = "*"; break;
            case 'h1': before = "# "; break;
            case 'h2': before = "## "; break;
            case 'h3': before = "### "; break;
            case 'aider-search': before = "<<<<<<< SEARCH\n"; break;
            case 'aider-sep': before = "\n=======\n"; break;
            case 'aider-replace': before = "\n>>>>>>> REPLACE\n"; break;
            case 'list': 
                before = "- "; 
                replacement = selected.split('\n').join('\n- ');
                break;
        }

        if (isCodeMirror) {
            input.dispatch({
                changes: { from: start, to: end, insert: before + replacement + after },
                selection: { anchor: start + before.length + replacement.length + after.length },
                scrollIntoView: true
            });
            input.focus();
        } else {
            const newText = input.value.substring(0, start) + before + replacement + after + input.value.substring(end);
            input.value = newText;
            input.focus();
            const newCursorPos = start + before.length + replacement.length + after.length;
            input.setSelectionRange(newCursorPos, newCursorPos);
            input.dispatchEvent(new Event('input'));
        }
    };

    // Expose globally so messageRenderer can use it
    (window as any).wrapText = wrapText;

    const insertXmlTagTemplate = (tagKey: string, target?: HTMLTextAreaElement) => {
        const input = target || dom.messageInput;
        if (!input || !tagKey) return;

        const templates: Record<string, { before: string; placeholder: string; after: string }> = {
            add_files: { before: '<add_files_to_context>\n', placeholder: 'path/to/file.ext', after: '\n</add_files_to_context>\n' },
            remove_files: { before: '<remove_files_from_context>\n', placeholder: 'path/to/file.ext', after: '\n</remove_files_from_context>\n' },
            mute_files: { before: '<mute_files>\n', placeholder: 'path/to/file.ext', after: '\n</mute_files>\n' },
            unmute_files: { before: '<unmute_files>\n', placeholder: 'path/to/file.ext', after: '\n</unmute_files>\n' },
            load_structure: { before: '<load_structure>\n', placeholder: 'path/to/file.ext', after: '\n</load_structure>\n' },
            show_symbol: { before: '<show_symbol target="', placeholder: 'path/to/file.ext:SymbolName', after: '" />' },
            grep: { before: '<grep pattern="', placeholder: 'search_pattern', after: '" />' },
            read_full_file: { before: '<read_full_file path="', placeholder: 'path/to/file.ext', after: '" />' },
            execute_code: { before: '<execute_code lang="bash">\n', placeholder: 'echo "hello"', after: '\n</execute_code>\n' },
            file_write: { before: '<file path="', placeholder: 'path/to/file.ext', after: '" action="write">\n\n<' + '/file>\n' },
            file_patch: {
                before: '<file path="',
                placeholder: 'path/to/file.ext',
                after: '" action="patch">\n' + '<'.repeat(7) + ' SEARCH\n\n' + '='.repeat(7) + '\n\n' + '>'.repeat(7) + ' REPLACE\n<' + '/file>\n'
            },
            run_tests: { before: '<run_tests targets="', placeholder: 'tests/', after: '" />' },
            sparql: { before: '<sparql>\n', placeholder: 'SELECT ?s ?p ?o WHERE { ?s ?p ?o } LIMIT 20', after: '\n</sparql>\n' }
        };

        const tpl = templates[tagKey];
        if (!tpl) return;

        const start = input.selectionStart ?? input.value.length;
        const end = input.selectionEnd ?? input.value.length;
        const selected = input.value.substring(start, end);
        const replacement = selected || tpl.placeholder;
        const inserted = tpl.before + replacement + tpl.after;

        input.value = input.value.substring(0, start) + inserted + input.value.substring(end);
        input.focus();
        const selStart = start + tpl.before.length;
        const selEnd = selStart + replacement.length;
        input.setSelectionRange(selStart, selEnd);
        input.dispatchEvent(new Event('input'));
    };

    const tagInsertSelect = document.getElementById('toolbar-tag-insert-select') as HTMLSelectElement | null;
    if (tagInsertSelect) {
        tagInsertSelect.addEventListener('change', () => {
            const val = tagInsertSelect.value;
            if (val) {
                insertXmlTagTemplate(val, dom.messageInput);
                tagInsertSelect.value = '';
            }
        });
    }

    document.querySelectorAll('.rich-input-toolbar .toolbar-tool[data-wrap-type]').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            const type = (btn as HTMLElement).dataset.wrapType;
            if (type) {
                wrapText(type, dom.messageInput);
            }
        });
    });

    const jumpToContextBtn = document.getElementById('jump-to-context-btn');
    if (jumpToContextBtn) {
        jumpToContextBtn.addEventListener('click', (e) => {
            e.preventDefault();
            const hud = document.getElementById('context-container');
            if (hud) {
                hud.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
        });
    }

    // --- GLOBAL DRAG & DROP HANDLERS ---
    const chatContainer = document.querySelector('.chat-container') as HTMLElement;
    const inputArea = dom.inputArea;
    
    if (chatContainer) {
        // We use { capture: true } and stopImmediatePropagation to prevent VS Code 
        // workbench from intercepting the file drop and opening it in a new tab.
        ['dragenter', 'dragover'].forEach(eventName => {
            window.addEventListener(eventName, (e) => {
                e.preventDefault();
                e.stopPropagation();
                e.stopImmediatePropagation();
                inputArea.classList.add('drag-over');
            }, { capture: true, passive: false });
        });

        ['dragleave'].forEach(eventName => {
            window.addEventListener(eventName, (e) => {
                e.preventDefault();
                e.stopPropagation();
                e.stopImmediatePropagation();
                // Only remove if we actually leave the window
                if ((e as MouseEvent).relatedTarget === null) {
                    inputArea.classList.remove('drag-over');
                }
            }, { capture: true, passive: false });
        });

        window.addEventListener('drop', (e: DragEvent) => {
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();
            inputArea.classList.remove('drag-over');
            handleFileImport(e.dataTransfer?.files || null);
        }, false);
    }

    if (dom.messageInput) {
        dom.messageInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                if (state.isGenerating) {
                    const addBtn = document.getElementById('addToCurrentTurnButton');
                    if (addBtn) addBtn.click();
                } else {
                    dom.sendButton.click();
                }
            }
        });
        dom.messageInput.addEventListener('input', () => {
            dom.messageInput.style.height = 'auto';
            dom.messageInput.style.height = dom.messageInput.scrollHeight + 'px';
        });
        dom.messageInput.addEventListener('paste', (e: ClipboardEvent) => {
            handlePasteImages(e);
        });
    }

    if (dom.stopButton) {
        dom.stopButton.addEventListener('click', (e) => {
            e.stopPropagation();
            // If waiting for an input (such as Safety Gate), resolve it with a stop signal
            if ((window as any).inputResolver) {
                vscode.postMessage({
                    command: 'sendMessage',
                    message: { role: 'user', content: 'STOP_REQUESTED', isSilentSignal: true }
                });
            }

            if (window.speechSynthesis) {
                window.speechSynthesis.cancel();
            }
            if (typeof (window as any).resetActiveSpeakButton === 'function') {
                (window as any).resetActiveSpeakButton();
            }

            vscode.postMessage({ command: 'stopGeneration' });
            setGeneratingState(false);
        });
    }

    // Global keyboard shortcut: Escape stops active generation
    window.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && state.isGenerating) {
            dom.stopButton?.click();
        }
    });

    const raiseHandBtn = document.getElementById('raiseHandButton');
    if (raiseHandBtn) {
        raiseHandBtn.addEventListener('click', () => {
            vscode.postMessage({ command: 'stopGeneration', isInterruption: true });
            // We don't call setGeneratingState(false) immediately to keep the 
            // overlay slightly visible or transition to an "Awaiting Feedback" state
        });
    }
    
    if (dom.moreActionsButton) dom.moreActionsButton.addEventListener('click', (e) => {
        e.stopPropagation();
        dom.moreActionsMenu.classList.toggle('visible');
    });

    window.addEventListener('click', (e) => {
        const target = e.target as HTMLElement;
        // Only close the menu if the click was outside of it
        if (dom.moreActionsMenu && !dom.moreActionsMenu.contains(target) && target !== dom.moreActionsButton) {
            dom.moreActionsMenu.classList.remove('visible');
        }
        document.querySelectorAll('.custom-menu').forEach(el => el.classList.remove('visible'));
    });

    if (dom.moreActionsMenu) {
        dom.moreActionsMenu.addEventListener('click', (e) => {
            e.stopPropagation();
        });
    }

    dom.subMenuTriggers.forEach(trigger => {
        trigger.addEventListener('click', (e) => {
            const targetId = (trigger as HTMLElement).dataset.target;
            if (targetId) {
                const targetView = document.getElementById(targetId);
                const mainView = document.getElementById('menu-main');
                if (targetView && mainView) {
                    mainView.classList.add('hidden');
                    targetView.classList.remove('hidden');
                }
            }
        });
    });

    dom.backButtons.forEach(btn => {
        btn.addEventListener('click', () => {
            const currentView = btn.closest('.menu-view');
            const mainView = document.getElementById('menu-main');
            if (currentView && mainView) {
                currentView.classList.add('hidden');
                mainView.classList.remove('hidden');
            }
        });
    });

    const bindClick = (el: HTMLElement | null, command: string, params?: any) => {
        if (el) el.addEventListener('click', () => {
            vscode.postMessage({ command, ...params });
        });
    };

    // Delegated handler for dynamically-rendered inline action buttons (e.g. the
    // "Cancel" button on the graph-build animation card). Buttons opt in via
    // data-cmd="<message command>" and can carry extra params via data-* attrs.
    document.body.addEventListener('click', (e: Event) => {
        const target = e.target as HTMLElement | null;
        const btn = target?.closest?.('[data-cmd]') as HTMLElement | null;
        if (!btn || !btn.dataset?.cmd) return;
        const command = btn.dataset.cmd;
        e.preventDefault();
        vscode.postMessage({ command });
    });


    if (dom.agentToolsButton) {
        dom.agentToolsButton.addEventListener('click', () => {
            vscode.postMessage({ command: 'requestAgentSettings' });
            dom.moreActionsMenu.classList.remove('visible');
        });
    }
    // Removed old attachButton bindClick as it's now handled with processing state
    const openCompanionMenuBtn = document.getElementById('openCompanionMenuBtn');
    if (openCompanionMenuBtn) {
        openCompanionMenuBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            vscode.postMessage({
                command: 'executeLollmsCommand',
                details: { command: 'lollms-vs-coder.quickEdit' }
            });
            if (dom.moreActionsMenu) {
                dom.moreActionsMenu.classList.remove('visible');
            }
        });
    }

    const newDiscSameCtxBtn = document.getElementById('newDiscussionSameContextBtn');
    if (newDiscSameCtxBtn) {
        newDiscSameCtxBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            vscode.postMessage({ command: 'newDiscussionWithSameContext' });
            if (dom.moreActionsMenu) {
                dom.moreActionsMenu.classList.remove('visible');
            }
        });
    }

    const forkAndCompressMenuBtn = document.getElementById('forkAndCompressMenuBtn');
    if (forkAndCompressMenuBtn) {
        forkAndCompressMenuBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            vscode.postMessage({ command: 'forkAndCompressDiscussion' });
            if (dom.moreActionsMenu) {
                dom.moreActionsMenu.classList.remove('visible');
            }
        });
    }

    const compressHistoryMenuBtn = document.getElementById('compressHistoryMenuBtn');
    if (compressHistoryMenuBtn) {
        compressHistoryMenuBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            vscode.postMessage({ command: 'compressDiscussionHistory' });
            if (dom.moreActionsMenu) {
                dom.moreActionsMenu.classList.remove('visible');
            }
        });
    }

    if (dom.discussionToolsButton) {
        dom.discussionToolsButton.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            console.log("[DEBUG:Events] Discussion Settings clicked.");
            try {
                vscode.postMessage({ command: 'requestDiscussionSettings' });
                console.log("[DEBUG:Events] requestDiscussionSettings sent to Extension Host.");
            } catch (err) {
                console.error("[DEBUG:Events] Failed to send message:", err);
            }
            // Close the menu immediately
            if (dom.moreActionsMenu) {
                dom.moreActionsMenu.classList.remove('visible');
            }
        });
    }

    if (dom.searchButton) {
        dom.searchButton.addEventListener('click', () => {
            if (dom.searchBar) {
                dom.searchBar.style.display = 'flex';
                dom.searchInput.focus();
            }
            dom.moreActionsMenu.classList.remove('visible');
        });
    }

    if (dom.usageCloseBtn) {
        dom.usageCloseBtn.onclick = () => dom.usageModal.classList.remove('visible');
    }
    if (dom.usageRefreshBtn) {
        dom.usageRefreshBtn.onclick = () => {
            dom.usageRefreshBtn.innerHTML = '<span class="codicon codicon-sync spin"></span> Recalculating...';
            dom.usageRefreshBtn.disabled = true;
            vscode.postMessage({ command: 'requestContextUsage' });
        };
    }

    // Integrated File Import: reads the UI parsing strategy before submitting
    const handleFileImport = (files: FileList | null) => {
        if (!files || files.length === 0) return;

        setGeneratingState(true, "Importing data...");

        const strategyRadio = document.querySelector('input[name="pdf-parse-strategy"]:checked') as HTMLInputElement;
        const parseStrategy = strategyRadio ? strategyRadio.value : 'text';

        for (const file of Array.from(files)) {
            const reader = new FileReader();
            const isSvg = file.name.toLowerCase().endsWith('.svg') || file.type === 'image/svg+xml';
            const isImage = file.type.startsWith('image/') && !isSvg;

            reader.onload = (event) => {
                const content = event.target?.result as string;
                if (isImage) {
                    state.pendingImages.push({ name: file.name, data: content });
                    renderPendingImages();
                    setGeneratingState(false);
                } else {
                    // Pass the user-selected parse strategy to the backend (SVGs are sent as text/XML)
                    vscode.postMessage({
                        command: 'loadFile',
                        file: { 
                            name: file.name, 
                            content: content, 
                            isImage: false,
                            mode: parseStrategy 
                        }
                    });
                }
            };
            reader.readAsDataURL(file);
        }
    };

    // Listen for file selection from the hidden input (triggered by + File button)
    if (dom.fileInput) {
        dom.fileInput.addEventListener('change', () => {
            handleFileImport(dom.fileInput.files);
            // Reset the input so the same file can be re-imported if needed
            dom.fileInput.value = '';
        });
    }

    // Redirection: The + File button now triggers the browser file picker
    // instead of the VS Code system picker to ensure it follows the "Imported Data" logic.
    if (dom.attachButton) {
        dom.attachButton.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            dom.fileInput.click();
        });
    }

    // --- GROUNDING & INGESTION CENTER EVENTS ---
    if (dom.webContextBtn) {
        dom.webContextBtn.addEventListener('click', () => {
            dom.webModal.classList.add('visible');
        });
    }

    if (dom.webModalCloseBtn) {
        dom.webModalCloseBtn.addEventListener('click', () => {
            dom.webModal.style.display = 'none';
            dom.webModal.classList.remove('visible');
        });
    }

    if (dom.webModal) {
        dom.webModal.addEventListener('click', (e) => {
            if (e.target === dom.webModal) {
                dom.webModal.style.display = 'none';
                dom.webModal.classList.remove('visible');
            }
        });
    }

    dom.webTabBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            const target = (btn as HTMLElement).dataset.tab;
            dom.webTabBtns.forEach(b => b.classList.remove('active'));
            dom.webTabContents.forEach(c => c.classList.remove('active'));
            btn.classList.add('active');

            const targetEl = document.getElementById(target!);
            if (targetEl) targetEl.classList.add('active');
        });
    });

    dom.webSubmitBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            const action = (btn as HTMLElement).dataset.action;
            const container = (btn as HTMLElement).closest('.web-tab-content');
            let params: any = {};

            if (action === 'scrape') {
                params = {
                    url: (document.getElementById('web-url-input') as HTMLInputElement).value,
                    depth: parseInt((document.getElementById('web-url-depth') as HTMLInputElement).value, 10) || 0
                };
                if (!params.url) {
                    vscode.postMessage({ command: 'showError', message: 'Please enter a URL to scrape.' });
                    return;
                }
                vscode.postMessage({ command: 'requestWebAction', action, params });
                dom.webModal.style.display = 'none';
                dom.webModal.classList.remove('visible');
            } else if (action === 'youtube') {
                const urlInp = document.getElementById('web-youtube-input') as HTMLInputElement;
                const langInp = document.getElementById('web-youtube-lang') as HTMLInputElement;
                const videoInput = urlInp ? urlInp.value.trim() : "";
                if (!videoInput) {
                    vscode.postMessage({ command: 'showError', message: 'Please enter a YouTube video URL or ID.' });
                    return;
                }
                params = {
                    url: videoInput,
                    language: langInp ? langInp.value.trim() || 'en' : 'en'
                };
                vscode.postMessage({ command: 'requestWebAction', action, params });
                dom.webModal.style.display = 'none';
                dom.webModal.classList.remove('visible');
            } else if (action === 'search_provider') {
                const queryInp = document.getElementById('web-search-query') as HTMLInputElement;
                const providerSelect = document.getElementById('web-search-provider') as HTMLSelectElement;

                if (!queryInp.value.trim()) {
                    vscode.postMessage({ command: 'showError', message: 'Please enter a search query.' });
                    return;
                }

                btn.innerHTML = '<div class="spinner"></div>';
                btn.disabled = true;

                vscode.postMessage({ 
                    command: 'requestWebAction', 
                    action: providerSelect.value, 
                    params: { query: queryInp.value, limit: 5 } 
                });
            } else if (action === 'academic_provider') {
                const queryInp = document.getElementById('web-arxiv-input') as HTMLInputElement;
                const providerSelect = document.getElementById('web-academic-provider') as HTMLSelectElement;
                const limitInp = document.getElementById('web-arxiv-limit') as HTMLInputElement;

                if (!queryInp.value.trim()) {
                    vscode.postMessage({ command: 'showError', message: 'Please enter a scholarly search query.' });
                    return;
                }

                btn.innerHTML = '<div class="spinner"></div>';
                btn.disabled = true;

                vscode.postMessage({ 
                    command: 'requestWebAction', 
                    action: providerSelect.value, 
                    params: { 
                        query: queryInp.value, 
                        limit: parseInt(limitInp.value, 10) || 5 
                    } 
                });
            }
        });
    });

    const openBrowserBtn = document.getElementById('web-open-browser-btn');
    if (openBrowserBtn) {
        openBrowserBtn.addEventListener('click', () => {
            const queryInp = document.getElementById('web-search-query') as HTMLInputElement;
            const q = queryInp?.value?.trim();
            if (!q) {
                vscode.postMessage({ command: 'showError', message: 'Please enter a search query.' });
                return;
            }
            vscode.postMessage({
                command: 'requestWebAction',
                action: 'open_browser',
                params: { query: q }
            });
        });
    }

    // Integrated Drag & Drop Zone for Local Files Ingestion
    const dragDropZone = document.getElementById('drag-drop-zone');
    if (dragDropZone) {
        ['dragenter', 'dragover'].forEach(eventName => {
            dragDropZone.addEventListener(eventName, (e) => {
                e.preventDefault();
                e.stopPropagation();
                dragDropZone.classList.add('drag-over');
            });
        });

        ['dragleave', 'drop'].forEach(eventName => {
            dragDropZone.addEventListener(eventName, (e) => {
                e.preventDefault();
                e.stopPropagation();
                dragDropZone.classList.remove('drag-over');
            });
        });

        dragDropZone.addEventListener('drop', (e: DragEvent) => {
            handleFileImport(e.dataTransfer?.files || null);
        });
    }

    if (dom.fileSearchInput) {
        let searchTimeout: any;
        const triggerSearch = () => {
            const query = dom.fileSearchInput.value.trim();
            const modeEl = document.getElementById('file-search-mode') as HTMLSelectElement;
            const mode = modeEl ? modeEl.value : 'content';
            const matchCase = (document.getElementById('file-search-case') as HTMLInputElement)?.checked || false;
            const wholeWord = (document.getElementById('file-search-word') as HTMLInputElement)?.checked || false;
            const fuzzy = (document.getElementById('file-search-fuzzy') as HTMLInputElement)?.checked || false;
            const include = (document.getElementById('file-search-include') as HTMLInputElement)?.value.trim() || "";
            const exclude = (document.getElementById('file-search-exclude') as HTMLInputElement)?.value.trim() || "";

            if (!query) {
                if (dom.fileSearchResults) {
                    dom.fileSearchResults.innerHTML = '<div style="opacity:0.6; text-align:center; padding: 20px;">Type to start searching...</div>';
                }
                return;
            }

            if (dom.fileSearchResults) {
                dom.fileSearchResults.innerHTML = `
                    <div style="text-align:center; padding: 30px; opacity: 0.8;">
                        <div class="spinner" style="width: 24px; height: 24px; border-width: 3px; margin-bottom: 10px;"></div>
                        <div style="font-size: 11px;">Searching ${mode === 'content' ? 'code content' : 'filenames'}...</div>
                    </div>
                `;
            }
            vscode.postMessage({ 
                command: 'requestFileSearch', 
                query, 
                mode,
                options: { matchCase, wholeWord, fuzzy, include, exclude }
            });
        };

        dom.fileSearchInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                clearTimeout(searchTimeout);
                triggerSearch();
            }
        });

        // Trigger search when typing
        dom.fileSearchInput.addEventListener('input', () => {
            clearTimeout(searchTimeout);
            const query = dom.fileSearchInput.value.trim();
            const modeEl = document.getElementById('file-search-mode') as HTMLSelectElement;
            const mode = modeEl ? modeEl.value : 'content';
            
            if (!query) {
                triggerSearch(); // This will clear the results
                return;
            }

            // Real-time search for filenames (faster)
            if (mode === 'path' && query.length >= 2) {
                searchTimeout = setTimeout(triggerSearch, 300);
            }
        });

        // REFRESH when the switches or the mode dropdown are changed
        const searchOptions = [
            'file-search-case', 
            'file-search-word', 
            'file-search-fuzzy',
            'file-search-mode'
        ];
        
        searchOptions.forEach(id => {
            const el = document.getElementById(id);
            if (el) {
                el.addEventListener('change', () => {
                    clearTimeout(searchTimeout);
                    triggerSearch();
                });
            }
        });
    }

    if (dom.fileSearchAddBtn) {
        dom.fileSearchAddBtn.addEventListener('click', () => {
            const toAdd: string[] = [];
            const toRemove: string[] = [];
            
            const rows = dom.fileSearchResults.querySelectorAll('.file-search-item');
            rows.forEach((row: any) => {
                const cb = row.querySelector('.file-search-check') as HTMLInputElement;
                const path = row.dataset.path;
                const wasIncluded = row.dataset.wasIncluded === 'true';

                if (cb.checked && !wasIncluded) {
                    toAdd.push(path);
                } else if (!cb.checked && wasIncluded) {
                    toRemove.push(path);
                }
            });

            if (toAdd.length > 0 || toRemove.length > 0) {
                vscode.postMessage({ 
                    command: 'syncFilesContext', 
                    add: toAdd, 
                    remove: toRemove 
                });
                dom.fileSearchModal.classList.remove('visible');
            }
        });
    }

    if (dom.fileSearchCloseBtn) dom.fileSearchCloseBtn.addEventListener('click', () => dom.fileSearchModal.classList.remove('visible'));

    // Handle Wizard Cancel button (close panel if on temp wizard view)
    if (dom.wizardCancelBtn) {
        dom.wizardCancelBtn.onclick = () => {
            dom.wizardModal.style.display = 'none';
            dom.wizardModal.classList.remove('visible');
        };
    }

    if (dom.fileSearchSelectAll) {
        dom.fileSearchSelectAll.addEventListener('change', () => {
            const checked = dom.fileSearchSelectAll.checked;
            dom.fileSearchResults.querySelectorAll('input[type="checkbox"]').forEach((i: any) => i.checked = checked);
        });
    }

    bindClick(dom.importSkillsButton, 'importSkills');
    
    if (dom.copyFullPromptButton) {
        dom.copyFullPromptButton.addEventListener('click', () => {
            const draft = dom.messageInput ? dom.messageInput.value : '';
            vscode.postMessage({ 
                command: 'copyFullPrompt', 
                draftMessage: draft 
            });
            dom.moreActionsMenu.classList.remove('visible');
        });
    }

    if (dom.copyHistoryButton) {
        dom.copyHistoryButton.addEventListener('click', () => {
            const draft = dom.messageInput ? dom.messageInput.value : '';
            vscode.postMessage({ 
                command: 'copyHistory', 
                draftMessage: draft 
            });
            dom.moreActionsMenu.classList.remove('visible');
        });
    }

    if (dom.copySystemPromptButton) {
        dom.copySystemPromptButton.addEventListener('click', () => {
            vscode.postMessage({ command: 'copySystemPrompt' });
            dom.moreActionsMenu.classList.remove('visible');
        });
    }

    if (dom.copyTreeAndContentButton) {
        dom.copyTreeAndContentButton.addEventListener('click', () => {
            vscode.postMessage({ command: 'copyTreeAndContent' });
            dom.moreActionsMenu.classList.remove('visible');
        });
    }

    const runTestsMenuBtn = document.getElementById('runTestsMenuBtn');
    if (runTestsMenuBtn) {
        runTestsMenuBtn.onclick = () => {
            vscode.postMessage({ command: 'runTestsAndReport' });
            if (dom.moreActionsMenu) {
                dom.moreActionsMenu.classList.remove('visible');
            }
        };
    }

    bindClick(dom.setEntryPointButton, 'setEntryPoint');
    bindClick(dom.executeButton, 'executeProject');

    // Debug Project Entry Point (Auto-Audit) Button
    const debugProjectBtn = document.getElementById('debugProjectButton');
    if (debugProjectBtn) {
        debugProjectBtn.onclick = () => {
            const activeMsgId = 'app_monitor_run_' + Date.now();
            vscode.postMessage({ 
                command: 'runAndMonitorApp', 
                messageId: activeMsgId 
            });
            dom.moreActionsMenu.classList.remove('visible');
        };
    }

    bindClick(dom.debugRestartButton, 'debugRestart');
    if (dom.showDebugLogButton) dom.showDebugLogButton.addEventListener('click', () => {
        vscode.postMessage({ command: 'requestLog' });
        dom.moreActionsMenu.classList.remove('visible');
    });

    if (dom.addDrawingButton) {
        dom.addDrawingButton.addEventListener('click', () => {
            openImageEditor();
        });
    }

    if (dom.addUserMessageBtn) {
        dom.addUserMessageBtn.addEventListener('click', () => {
            insertNewMessageEditor('user');
        });
    }

    if (dom.addAiMessageBtn) {
        dom.addAiMessageBtn.addEventListener('click', () => {
            insertNewMessageEditor('assistant');
        });
    }

    const bindChange = (el: HTMLInputElement | HTMLSelectElement | null, handler: (e: Event) => void) => {
        if (el) el.addEventListener('change', handler);
    };



    // Auxiliary Protocols (Checkboxes)
    const bindProtoCheck = (id: string, capabilityKey: string) => {
        const el = document.getElementById(id) as HTMLInputElement;
        if (el) {
            el.addEventListener('change', () => {
                vscode.postMessage({
                    command: 'updateDiscussionCapabilitiesPartial',
                    partial: { [capabilityKey]: el.checked }
                });
            });
        }
    };

    bindProtoCheck('protoDebugCheckbox', 'debugMode');
    bindProtoCheck('protoVerifierCheckbox', 'verifierMode');
    bindProtoCheck('protoTestCheckbox', 'testMode');
    bindProtoCheck('protoDocsCheckbox', 'documentationMode');
    bindProtoCheck('protoGitCheckbox', 'gitAutoWorkflow');
    bindProtoCheck('protoHerdCheckbox', 'herdMode');

    // The injected bubble is rendered inline inside the assistant's round stream
    // (chatPanel.ts buildTurnInjectionBubble), so just make sure it's scrolled into view.
    const chat = document.getElementById('chat-messages');
    if (chat) {
        requestAnimationFrame(() => {
            chat.scrollTop = chat.scrollHeight;
        });
    }

    if (dom.capAutoFix && state.capabilities) dom.capAutoFix.checked = state.capabilities.autoFix !== false;
    if (dom.capAutoBranch && state.capabilities) dom.capAutoBranch.checked = !!state.capabilities.autoBranch;

    bindChange(dom.modelSelector, (e) => {
        const val = (e.target as HTMLSelectElement).value;
        vscode.postMessage({ command: 'updateDiscussionModel', model: val });
        // Force context header update to show the new model name
        if (state.lastContextData) {
            const { context, files, skills, diagrams, briefing } = state.lastContextData;
            // Use dynamic import to avoid 'require is not defined' in ESM webview
            import('./messageRenderer.js').then(module => {
                module.updateContext(context, files, skills, diagrams, briefing);
            });
        }
    });
    
    if (dom.refreshModelsBtn) {
        dom.refreshModelsBtn.addEventListener('click', () => {
            const iconEl = dom.refreshModelsBtn.querySelector('.codicon');
            if(iconEl) iconEl.classList.add('spin');
            vscode.postMessage({ command: 'refreshModels' });
        });
    }

    if (dom.tempSlider) {
        dom.tempSlider.addEventListener('input', (e) => {
            const val = (e.target as HTMLInputElement).value;
            if (dom.tempValDisplay) dom.tempValDisplay.textContent = val;
        });

        dom.tempSlider.addEventListener('change', (e) => {
            const val = parseFloat((e.target as HTMLInputElement).value);
            vscode.postMessage({ 
                command: 'updateDiscussionCapabilitiesPartial', 
                partial: { temperature: val, enableTemperature: true } 
            });
        });
    }

    if (dom.toggleReasoningEffortBtn) {
        dom.toggleReasoningEffortBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const isActive = dom.inputReasoningEffortContainer.style.display === 'flex';
            const newShowState = !isActive;

            dom.inputReasoningEffortContainer.style.display = newShowState ? 'flex' : 'none';
            dom.toggleReasoningEffortBtn.classList.toggle('active', newShowState);
        });
    }

    if (dom.reasoningEffortSelector) {
        dom.reasoningEffortSelector.addEventListener('change', (e) => {
            const val = (e.target as HTMLSelectElement).value;
            vscode.postMessage({
                command: 'updateDiscussionCapabilitiesPartial',
                partial: { reasoningEffort: val }
            });
            if (dom.capReasoningEffort) {
                dom.capReasoningEffort.value = val;
            }
        });
    }

    if (dom.toggleTempSliderBtn) {
        dom.toggleTempSliderBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const isActive = dom.inputTempContainer.style.display === 'flex';
            const newEnableState = !isActive;

            dom.inputTempContainer.style.display = newEnableState ? 'flex' : 'none';
            dom.toggleTempSliderBtn.classList.toggle('active', newEnableState);

            vscode.postMessage({
                command: 'updateDiscussionCapabilitiesPartial',
                partial: { 
                    enableTemperature: newEnableState,
                    temperature: newEnableState ? parseFloat(dom.tempSlider.value) : undefined
                }
            });
        });
    }

    if (dom.maxTokensSlider) {
        dom.maxTokensSlider.addEventListener('input', (e) => {
            const val = (e.target as HTMLInputElement).value;
            if (dom.maxTokensValDisplay) dom.maxTokensValDisplay.textContent = val;
        });

        dom.maxTokensSlider.addEventListener('change', (e) => {
            const val = parseInt((e.target as HTMLInputElement).value, 10);
            vscode.postMessage({ 
                command: 'updateDiscussionCapabilitiesPartial', 
                partial: { maxTokens: val, enableMaxTokens: true } 
            });
        });
    }

    const discTestOptimizeBtn = document.getElementById('btn-discussion-test-optimize');
    if (discTestOptimizeBtn) {
        discTestOptimizeBtn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            const currentModel = state.currentModelName || (dom.modelSelector ? dom.modelSelector.value : undefined);
            vscode.postMessage({ command: 'openTestAndOptimize', model: currentModel });
        };
    }

    if (dom.toggleMaxTokensSliderBtn) {
        dom.toggleMaxTokensSliderBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const isActive = dom.inputMaxTokensContainer.style.display === 'flex';
            const newEnableState = !isActive;

            dom.inputMaxTokensContainer.style.display = newEnableState ? 'flex' : 'none';
            dom.toggleMaxTokensSliderBtn.classList.toggle('active', newEnableState);

            vscode.postMessage({
                command: 'updateDiscussionCapabilitiesPartial',
                partial: { 
                    enableMaxTokens: newEnableState,
                    maxTokens: newEnableState ? parseInt(dom.maxTokensSlider.value, 10) : undefined
                }
            });
        });
    }

    bindChange(dom.personalitySelector, (e) => {
        const val = (e.target as HTMLSelectElement).value;
        vscode.postMessage({ command: 'updateDiscussionPersonality', personalityId: val });
    });
    // Ensure the scroll to bottom button actually functions
    if (dom.scrollToBottomBtn) {
        dom.scrollToBottomBtn.onclick = (e) => {
            e.stopPropagation();
            scrollMessagesToBottom(dom.messagesDiv, true);
        };
    }

    // Scroll spy logic for visibility
    if (dom.messagesDiv) {
        dom.messagesDiv.addEventListener('scroll', () => {
            if (isScrolledToBottom(dom.messagesDiv)) {
                dom.scrollToBottomBtn.style.display = 'none';
            } else {
                dom.scrollToBottomBtn.style.display = 'flex';
            }
        });
    }
    if (dom.closeToolsModal) dom.closeToolsModal.addEventListener('click', () => dom.toolsModal.classList.remove('visible'));
    if (dom.saveToolsBtn) dom.saveToolsBtn.addEventListener('click', () => {
        const policies: Record<string, string> = {};
        dom.toolsListDiv.querySelectorAll('.tool-policy-select').forEach((el: any) => {
            policies[el.dataset.tool] = el.value;
        });

        const maxSteps = parseInt((document.getElementById('setting-maxSteps') as HTMLInputElement).value, 10);
        const maxEditRetries = parseInt((document.getElementById('setting-maxEditRetries') as HTMLInputElement).value, 10);
        const autoProfileSwitch = (document.getElementById('setting-autoProfileSwitch') as HTMLInputElement).checked;
        const activeProfile = (document.getElementById('setting-activeProfile') as HTMLSelectElement).value;
        const agentSecurityLevel = ((document.getElementById('setting-securityLevel') as HTMLSelectElement)?.value || 'guarded') as 'strict' | 'guarded' | 'relaxed';

        // 1. Update internal capability state
        if (state.capabilities) {
            state.capabilities.toolPolicies = policies;
            state.capabilities.maxSteps = maxSteps;
            state.capabilities.maxEditRetries = maxEditRetries;
            state.capabilities.activeAgentProfileId = activeProfile;
            state.capabilities.agentSecurityLevel = agentSecurityLevel;
        }

        // 2. Notify extension
        vscode.postMessage({ 
            command: 'updateDiscussionCapabilitiesPartial', 
            partial: { 
                toolPolicies: policies,
                maxSteps,
                maxEditRetries,
                autoProfileSwitch,
                activeAgentProfileId: activeProfile,
                agentSecurityLevel
            } 
        });

        dom.agentSettingsModal.classList.remove('visible');
    });

    // Discussion Settings Tabs & Search
    const dsTabBtns = document.querySelectorAll('.ds-tab-btn');
    const dsTabContents = document.querySelectorAll('.ds-tab-content');
    const dsSearchInput = document.getElementById('ds-search-input') as HTMLInputElement | null;
    const dsSearchClear = document.getElementById('ds-search-clear') as HTMLElement | null;

    const applyDsActiveTab = (tabId: string) => {
        dsTabBtns.forEach(b => b.classList.toggle('active', (b as HTMLElement).dataset.dsTab === tabId));
        dsTabContents.forEach(c => {
            const el = c as HTMLElement;
            el.style.display = el.id === tabId ? 'block' : 'none';
        });
        document.querySelectorAll('#ds-modal-body .modal-section').forEach(s => {
            (s as HTMLElement).style.display = '';
        });
    };

    dsTabBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            const tabId = (btn as HTMLElement).dataset.dsTab || 'tab-ds-ai';
            if (dsSearchInput && dsSearchInput.value.trim()) {
                dsSearchInput.value = '';
                if (dsSearchClear) dsSearchClear.style.display = 'none';
            }
            applyDsActiveTab(tabId);
        });
    });

    const filterDsSettings = (query: string) => {
        const q = query.trim().toLowerCase();
        if (dsSearchClear) dsSearchClear.style.display = q ? 'inline-flex' : 'none';
        if (!q) {
            const activeBtn = document.querySelector('.ds-tab-btn.active') as HTMLElement | null;
            applyDsActiveTab(activeBtn?.dataset.dsTab || 'tab-ds-ai');
            return;
        }
        dsTabContents.forEach(c => {
            (c as HTMLElement).style.display = 'block';
        });
        const words = q.split(/\s+/).filter(Boolean);
        document.querySelectorAll('#ds-modal-body .modal-section').forEach(sec => {
            const el = sec as HTMLElement;
            const text = (el.textContent || '').toLowerCase();
            el.style.display = words.every(w => text.includes(w)) ? '' : 'none';
        });
    };

    if (dsSearchInput) {
        dsSearchInput.addEventListener('input', () => filterDsSettings(dsSearchInput.value));
    }
    if (dsSearchClear) {
        dsSearchClear.addEventListener('click', () => {
            if (dsSearchInput) dsSearchInput.value = '';
            filterDsSettings('');
        });
    }

    if (dom.closeDiscussionToolsModal) dom.closeDiscussionToolsModal.addEventListener('click', () => {
        dom.discussionToolsModal.classList.remove('visible');
        dom.discussionToolsModal.style.display = 'none';
        // Clean up profile editor state if it was open
        const editor = document.getElementById('modal-profile-editor');
        const container = document.getElementById('modal-profiles-container');
        if (editor && container) {
            editor.style.display = 'none';
            container.style.display = 'flex';
        }
    });

    // Register the shared handler on all relevant containers
    if (dom.messagesDiv) dom.messagesDiv.addEventListener('click', handleGlobalClick);
    if (dom.agentPlanZone) dom.agentPlanZone.addEventListener('click', handleGlobalClick);
    if (dom.inputAreaWrapper) dom.inputAreaWrapper.addEventListener('click', handleGlobalClick);
    if (dom.contextContainer) dom.contextContainer.addEventListener('click', handleGlobalClick);


    
    // Live update of temperature label
    const tempRange = document.getElementById('modal-temperature') as HTMLInputElement;
    const tempLabel = document.getElementById('modal-temperature-val');
    if (tempRange && tempLabel) {
        tempRange.oninput = () => { tempLabel.textContent = tempRange.value; };
    }

    const modalTempCheck = document.getElementById('cap-enableTemperature') as HTMLInputElement;
    const modalTempContainer = document.getElementById('modal-temperature-container');
    if (modalTempCheck && modalTempContainer) {
        modalTempCheck.addEventListener('change', () => {
            const isChecked = modalTempCheck.checked;
            modalTempContainer.style.display = isChecked ? 'block' : 'none';

            vscode.postMessage({
                command: 'updateDiscussionCapabilitiesPartial',
                partial: { 
                    enableTemperature: isChecked,
                    temperature: isChecked ? parseFloat(tempRange.value) : undefined
                }
            });
        });
    }

    // Live update of max tokens label
    const maxTokensRange = document.getElementById('modal-max-tokens') as HTMLInputElement;
    const maxTokensLabel = document.getElementById('modal-max-tokens-val');
    if (maxTokensRange && maxTokensLabel) {
        maxTokensRange.oninput = () => { maxTokensLabel.textContent = maxTokensRange.value; };
    }

    const modalMaxTokensCheck = document.getElementById('cap-enableMaxTokens') as HTMLInputElement;
    const modalMaxTokensContainer = document.getElementById('modal-max-tokens-container');
    if (modalMaxTokensCheck && modalMaxTokensContainer) {
        modalMaxTokensCheck.addEventListener('change', () => {
            const isChecked = modalMaxTokensCheck.checked;
            modalMaxTokensContainer.style.display = isChecked ? 'block' : 'none';

            vscode.postMessage({
                command: 'updateDiscussionCapabilitiesPartial',
                partial: { 
                    enableMaxTokens: isChecked,
                    maxTokens: isChecked ? parseInt(maxTokensRange.value, 10) : undefined
                }
            });
        });
    }

    const resetDiscussionToolsBtn = document.getElementById('reset-discussion-tools-btn');
    if (resetDiscussionToolsBtn) {
        resetDiscussionToolsBtn.addEventListener('click', () => {
            vscode.postMessage({ command: 'resetDiscussionCapabilities' });
        });
    }

    if (dom.capPreferencesProfile) {
        dom.capPreferencesProfile.addEventListener('change', () => {
            const selectedId = dom.capPreferencesProfile.value;
            const profiles = (state as any).userPreferenceProfiles || [];
            const matched = profiles.find((p: any) => p.id === selectedId);
            if (matched && dom.capUserPreferences) {
                dom.capUserPreferences.value = matched.preferences;
            }
        });
    }

    if (dom.wizardPreferencesProfile) {
        dom.wizardPreferencesProfile.addEventListener('change', () => {
            const selectedId = dom.wizardPreferencesProfile.value;
            const profiles = (state as any).userPreferenceProfiles || [];
            const matched = profiles.find((p: any) => p.id === selectedId);
            if (matched && dom.wizardUserPreferences) {
                dom.wizardUserPreferences.value = matched.preferences;
            }
        });
    }

    if (dom.capSavePrefProfileBtn) {
        dom.capSavePrefProfileBtn.addEventListener('click', () => {
            const text = dom.capUserPreferences?.value?.trim();
            if (!text) {
                vscode.postMessage({ command: 'showError', message: 'Preferences text is empty.' });
                return;
            }
            vscode.postMessage({
                command: 'requestSavePreferenceProfile',
                preferences: text
            });
        });
    }

    if (dom.wizardSavePrefProfileBtn) {
        dom.wizardSavePrefProfileBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            const text = dom.wizardUserPreferences?.value?.trim();
            if (!text) {
                vscode.postMessage({ command: 'showError', message: 'Preferences text is empty.' });
                return;
            }
            vscode.postMessage({
                command: 'requestSavePreferenceProfile',
                preferences: text
            });
        });
    }

    if (dom.saveDiscussionToolsBtn) {
        dom.saveDiscussionToolsBtn.addEventListener('click', () => {
            const partialFormat = (document.querySelector('input[name="cap-partialFormat"]:checked') as HTMLInputElement)?.value || 'aider';
            const selectedPrefProfileId = dom.capPreferencesProfile?.value || 'clean_craftsman';

            const enableTempInput = document.getElementById('cap-enableTemperature') as HTMLInputElement;
            const isTempEnabled = enableTempInput ? enableTempInput.checked : false;

            const enableMaxTokensInput = document.getElementById('cap-enableMaxTokens') as HTMLInputElement;
            const isMaxTokensEnabled = enableMaxTokensInput ? enableMaxTokensInput.checked : false;

            const selectedProfileId = (document.getElementById('modal-default-profile-select') as HTMLSelectElement)?.value || state.capabilities?.responseProfileId || 'balanced';

            const reasoningEffortInput = document.getElementById('cap-reasoningEffort') as HTMLSelectElement;
            const selectedReasoningEffort = reasoningEffortInput ? reasoningEffortInput.value : 'low';

            const ignoreContextSizeInput = document.getElementById('cap-ignoreContextSize') as HTMLInputElement;
            const isIgnoreContextSize = ignoreContextSizeInput ? ignoreContextSizeInput.checked : false;

            const caps = {
                userName: (document.getElementById('cap-userName') as HTMLInputElement)?.value?.trim() || undefined,
                userPreferenceProfileId: selectedPrefProfileId,
                ignoreContextSize: isIgnoreContextSize,
                userPreferences: (document.getElementById('cap-userPreferences') as HTMLTextAreaElement)?.value?.trim() ?? '',
                reasoningEffort: selectedReasoningEffort,
                generationFormats: {
                    fullFile: dom.capAllowFullFallback?.checked ?? true,
                    partialFormat: partialFormat
                },
                responseProfileId: selectedProfileId,
                language: (document.getElementById('modal-language') as HTMLSelectElement)?.value || 'auto',
                enableTemperature: isTempEnabled,
                temperature: isTempEnabled ? parseFloat((document.getElementById('modal-temperature') as HTMLInputElement)?.value || '0.7') : undefined,
                enableMaxTokens: isMaxTokensEnabled,
                maxTokens: isMaxTokensEnabled ? parseInt((document.getElementById('modal-max-tokens') as HTMLInputElement)?.value || '4096', 10) : undefined,
                ttftTimeout: parseInt((document.getElementById('modal-ttft-timeout') as HTMLInputElement)?.value || '0', 10),
                interTokenTimeout: parseInt((document.getElementById('modal-inter-token-timeout') as HTMLInputElement)?.value || '0', 10),

                contextGovernorThreshold: parseInt((document.getElementById('modal-governor-threshold') as HTMLInputElement)?.value || '95', 10),
                contextGovernorTargetThreshold: parseInt((document.getElementById('modal-governor-target-threshold') as HTMLInputElement)?.value || '70', 10),
                librarianDebateTurns: parseInt((document.getElementById('modal-librarian-debate-turns') as HTMLInputElement)?.value || '2', 10),
                contextGovernorMaxRounds: parseInt((document.getElementById('modal-governor-max-rounds') as HTMLInputElement)?.value || '15', 10),
                contextGovernorPermanentPruning: (document.getElementById('cap-contextGovernorPermanentPruning') as HTMLInputElement)?.checked ?? false,
                contextGovernorCropHistory: (document.getElementById('cap-contextGovernorCropHistory') as HTMLInputElement)?.checked ?? true,
                contextAggression: dom.contextAggressionSelect?.value || 'respect',
                forceFullCode: dom.capForceFullCode?.checked ?? false,
                enableSymbolMode: (document.getElementById('cap-enableSymbolMode') as HTMLInputElement)?.checked ?? true,
                allowedFormats: {
                    fullFile: dom.fmtFullFile?.checked ?? true,
                    insert: dom.fmtInsert?.checked ?? true,
                    replace: dom.fmtReplace?.checked ?? true,
                    delete: dom.fmtDelete?.checked ?? true
                },
                explainCode: dom.capExplainCode?.checked ?? true,
                projectMemoryEnabled: dom.capProjectMemory?.checked ?? true,
                sparqlEnabled: (document.getElementById('cap-sparqlEnabled') as HTMLInputElement)?.checked ?? true,
                grepEnabled: (document.getElementById('cap-grepEnabled') as HTMLInputElement)?.checked ?? true,
                sparseMode: (document.getElementById('cap-sparseMode') as HTMLInputElement)?.checked ?? false,
                tokenEconomyMode: (document.getElementById('cap-tokenEconomyMode') as HTMLInputElement)?.checked ?? false,
                clipboardInsertRole: dom.capClipboardRole?.value || 'user',
                monitoredLogPaths: (document.getElementById('cap-monitoredLogPaths') as HTMLInputElement)?.value.split('\n').map(p => p.trim()).filter(p => p),
                autoFix: dom.capAutoFix?.checked ?? true,
                autoBranch: dom.capAutoBranch?.checked ?? false,
                maxFixRetries: Math.max(1, parseInt((document.getElementById('cap-maxFixRetries') as HTMLInputElement)?.value || '5', 10) || 5),
                addPedagogicalInstruction: dom.capAddPedagogicalInstruction?.checked ?? false,
                forceFullCodePath: dom.capForceFullCodePath?.checked ?? false,
                fileRename: dom.capFileRename?.checked ?? true,
                fileDelete: dom.capFileDelete?.checked ?? true,
                fileSelect: dom.capFileSelect?.checked ?? true,
                fileReset: dom.capFileReset?.checked ?? true,
                imageGen: dom.capImageGen?.checked ?? true,
                enableImages: dom.capEnableImages?.checked ?? true,
                useImageModeForDocs: dom.capUseImageModeForDocs?.checked ?? false,
                webSearch: dom.capWebSearch?.checked ?? false,
                antiPromptInjection: (document.getElementById('cap-antiPromptInjection') as HTMLInputElement)?.checked ?? true,
                contextPoisoningGateEnabled: (document.getElementById('cap-antiPromptInjection') as HTMLInputElement)?.checked ?? true,
                contextPoisoningGateMode: ((document.getElementById('cap-contextPoisoningGateMode') as HTMLSelectElement)?.value || 'quarantine_and_sanitize') as any,
                contextPoisoningLlmAudit: (document.getElementById('cap-contextPoisoningLlmAudit') as HTMLInputElement)?.checked ?? false,
                searchSources: {
                    google: (document.getElementById('src-google') as HTMLInputElement)?.checked ?? false,
                    ddg: (document.getElementById('src-ddg') as HTMLInputElement)?.checked ?? true,
                    searxng: (document.getElementById('src-searxng') as HTMLInputElement)?.checked ?? false,
                    arxiv: (document.getElementById('src-arxiv') as HTMLInputElement)?.checked ?? true,
                    hal: (document.getElementById('src-hal') as HTMLInputElement)?.checked ?? false,
                    crossref: (document.getElementById('src-crossref') as HTMLInputElement)?.checked ?? false,
                    europepmc: (document.getElementById('src-europepmc') as HTMLInputElement)?.checked ?? false,
                    wikipedia: (document.getElementById('src-wikipedia') as HTMLInputElement)?.checked ?? true,
                    stackoverflow: (document.getElementById('src-stackoverflow') as HTMLInputElement)?.checked ?? true,
                    mdn: (document.getElementById('src-mdn') as HTMLInputElement)?.checked ?? true,
                    youtube: (document.getElementById('src-youtube') as HTMLInputElement)?.checked ?? true,
                    github: (document.getElementById('src-github') as HTMLInputElement)?.checked ?? true
                },
                gitWorkflow: dom.capGitWorkflow?.checked ?? false,
                includeGitInfo: dom.capIncludeGitInfo?.checked ?? false,
                fastMode: state.capabilities?.fastMode !== false,
                allowCodeExecution: state.capabilities?.allowCodeExecution === true,
                autoExecuteScouting: state.capabilities?.autoExecuteScouting === true,
                autoExecuteCode: state.capabilities?.allowCodeExecution === true && state.capabilities?.autoExecuteCode === true,
                requireExplicitEndTag: state.capabilities?.requireExplicitEndTag === true,
                autoMaxRounds: state.capabilities?.autoMaxRounds,
                autoApply: (document.getElementById('cap-autoExecuteTools') as HTMLInputElement)?.checked ?? dom.capAutoApply?.checked ?? false,
                autoExecuteTools: (document.getElementById('cap-autoExecuteTools') as HTMLInputElement)?.checked ?? false,
                autoMode: (document.getElementById('cap-autoExecuteTools') as HTMLInputElement)?.checked ?? false,
                enableSTT: (document.getElementById('cap-enableSTT') as HTMLInputElement)?.checked ?? true,
                multiAgentMode: (document.getElementById('cap-multiAgentMode') as HTMLInputElement)?.checked ?? false,
                multiAgentMaxRounds: Math.max(1, parseInt((document.getElementById('cap-multiAgentMaxRounds') as HTMLInputElement)?.value || '5', 10) || 5),
            multiAgentMaxParallel: Math.max(1, Math.min(8, parseInt((document.getElementById('cap-multiAgentMaxParallel') as HTMLInputElement)?.value || '3', 10) || 3)),
                multiAgentBuildOnSite: (document.getElementById('cap-multiAgentBuildOnSite') as HTMLInputElement)?.checked ?? false,
                herdMode: dom.capHerdMode?.checked ?? false,
                herdParallelGeneration: dom.capHerdParallelGeneration?.checked ?? false,
                herdOrchestratorModel: dom.capHerdOrchestrator?.value || undefined,
                herdParticipantModels: Array.from(dom.capHerdParticipants?.querySelectorAll('input:checked') || []).map((el: any) => el.value),
                herdCriticEnabled: dom.capHerdCritic?.checked ?? false
            };
            vscode.postMessage({ command: 'updateDiscussionCapabilities', capabilities: caps });
            dom.discussionToolsModal.classList.remove('visible');
            dom.discussionToolsModal.style.display = 'none';
            });
            }

    if (dom.stagingCloseBtn) dom.stagingCloseBtn.addEventListener('click', () => dom.stagingModal.classList.remove('visible'));
    if (dom.stagingNextBtn) dom.stagingNextBtn.addEventListener('click', () => {
        const checked = Array.from(dom.stagingList.querySelectorAll('input:checked')).map((el: any) => el.value);
        if (checked.length > 0) {
            // Disable button and show loading state
            dom.stagingNextBtn.disabled = true;
            const originalText = dom.stagingNextBtn.innerHTML;
            dom.stagingNextBtn.dataset.originalText = originalText;
            // Use the CSS spinner class defined in your chatPanel.css
            dom.stagingNextBtn.innerHTML = '<div class="spinner"></div> Generating...';

            vscode.postMessage({ command: 'stageAndGenerateMessage', files: checked });
            
            // Note: We don't remove 'visible' here anymore because we want to see the 
            // result before switching to the commit message modal. 
            // The extension will trigger the next modal.
        } else {
            vscode.postMessage({ command: 'showError', message: 'No files selected.' });
        }
    });

    if (dom.commitCancelBtn) dom.commitCancelBtn.addEventListener('click', () => dom.commitModal.classList.remove('visible'));
    if (dom.commitConfirmBtn) dom.commitConfirmBtn.addEventListener('click', () => {
        const msg = dom.commitMessageInput.value;
        if (msg) {
            vscode.postMessage({ command: 'performCommit', message: msg });
            dom.commitModal.classList.remove('visible');
        }
    });

    if (dom.historyCloseBtn) dom.historyCloseBtn.addEventListener('click', () => dom.historyModal.classList.remove('visible'));

    // --- Skills Modal Events ---
    if (dom.skillsCloseBtn) {
        dom.skillsCloseBtn.addEventListener('click', () => {
            dom.skillsModal.classList.remove('visible');
            if (dom.skillsSearchInput) dom.skillsSearchInput.value = '';
        });
    }

    if (dom.skillsSearchInput) {
        const triggerFilter = () => {
            const query = dom.skillsSearchInput.value;
            if (typeof (window as any).filterSkillsTree === 'function') {
                (window as any).filterSkillsTree(query);
            }
        };

        dom.skillsSearchInput.addEventListener('input', triggerFilter);

        ['skills-search-case', 'skills-search-regex'].forEach(id => {
            document.getElementById(id)?.addEventListener('change', triggerFilter);
        });
    }

    if (dom.skillsImportBtn) {
        dom.skillsImportBtn.addEventListener('click', () => {
            // Strictly select leaf skill checkboxes only (excludes any folder/bundle switches)
            const discussionSkills = Array.from(dom.skillsTreeContainer.querySelectorAll('.skill-node input.skill-discussion-checkbox:checked'))
                .map((el: any) => el.value)
                .filter(Boolean);
            const projectSkills = Array.from(dom.skillsTreeContainer.querySelectorAll('.skill-node input.skill-project-checkbox:checked'))
                .map((el: any) => el.value)
                .filter(Boolean);

            vscode.postMessage({ command: 'importSelectedSkills', discussionSkills, projectSkills });
            dom.skillsModal.classList.remove('visible');
        });
    }

    // --- Mission Briefing Modal Events ---
    const briefingBtn = document.getElementById('edit-briefing-btn');
    if (briefingBtn) {
        briefingBtn.addEventListener('click', () => {
            vscode.postMessage({ command: 'requestMissionBriefingUI' });
        });
    }

    if (dom.missionBriefingCloseBtn) {
        dom.missionBriefingCloseBtn.addEventListener('click', () => {
            dom.missionBriefingModal.classList.remove('visible');
        });
    }

    const autoDoctrineBtn = document.getElementById('briefing-auto-doctrine-btn') as HTMLButtonElement;
    if (autoDoctrineBtn) {
        autoDoctrineBtn.onclick = () => {
            autoDoctrineBtn.disabled = true;
            autoDoctrineBtn.innerHTML = '<span class="spinner" style="width:12px; height:12px; border-width:2px; margin-right:6px;"></span> Scouting Project & Building Doctrine...';

            const eventsContainer = document.getElementById('briefing-doctrine-events');
            const eventsList = document.getElementById('briefing-doctrine-events-list');
            const currentPhase = document.getElementById('briefing-doctrine-current-phase');

            if (eventsContainer && eventsList) {
                eventsContainer.style.display = 'block';
                eventsList.innerHTML = '';
                if (currentPhase) currentPhase.textContent = 'Pipeline Starting...';
            }

            vscode.postMessage({ command: 'autoBuildDoctrine' });
        };
    }

    if (dom.briefingUploadBtn) {
        dom.briefingUploadBtn.addEventListener('click', () => {
            vscode.postMessage({ command: 'requestBriefingFileUpload' });
        });
    }

    if (dom.briefingClipboardBtn) {
        dom.briefingClipboardBtn.addEventListener('click', () => {
            vscode.postMessage({ command: 'requestBriefingClipboard' });
        });
    }

    const briefingScopeRadios = document.getElementsByName('briefing-scope');
    briefingScopeRadios.forEach(radio => {
        radio.addEventListener('change', () => {
            const scope = (radio as HTMLInputElement).value;
            const modal = dom.missionBriefingModal as any;
            if (dom.briefingContentInput && modal) {
                if (scope === 'global') {
                    dom.briefingContentInput.value = modal._globalBriefing || '';
                } else {
                    dom.briefingContentInput.value = modal._localBriefing || '';
                }
            }
        });
    });

    const briefingCompactBtn = document.getElementById('briefing-compact-btn') as HTMLButtonElement | null;
    if (briefingCompactBtn) {
        briefingCompactBtn.addEventListener('click', () => {
            briefingCompactBtn.disabled = true;
            briefingCompactBtn.innerHTML = '<span class="spinner" style="width:12px; height:12px; border-width:2px; margin-right:6px;"></span> Compacting...';
            vscode.postMessage({ command: 'compactMissionBriefing' });
            setTimeout(() => {
                briefingCompactBtn.disabled = false;
                briefingCompactBtn.innerHTML = '<i class="codicon codicon-fold"></i> Compact &amp; Prune';
            }, 2500);
        });
    }

    if (dom.briefingClearBtn) {
        dom.briefingClearBtn.addEventListener('click', () => {
            const scopeElement = document.querySelector('input[name="briefing-scope"]:checked') as HTMLInputElement;
            const scope = scopeElement ? scopeElement.value : 'local';

            if (dom.briefingContentInput) {
                dom.briefingContentInput.value = '';
            }

            const modal = dom.missionBriefingModal as any;
            if (modal) {
                if (scope === 'global') modal._globalBriefing = '';
                else modal._localBriefing = '';
            }

            vscode.postMessage({
                command: 'clearMissionBriefing',
                scope: scope
            });
        });
    }

    if (dom.briefingSaveBtn) {
        dom.briefingSaveBtn.addEventListener('click', () => {
            if (!dom.briefingContentInput) return;
            const content = dom.briefingContentInput.value;
            const scopeElement = document.querySelector('input[name="briefing-scope"]:checked') as HTMLInputElement;
            const scope = scopeElement ? scopeElement.value : 'local';
            
            vscode.postMessage({
                command: 'saveMissionBriefing',
                content: content,
                scope: scope
            });
            dom.missionBriefingModal.classList.remove('visible');
        });
    }

    // --- Global Discussion Search Events ---
    if (dom.discussionSearchRunBtn) {
        const runSearch = () => {
            const query = dom.discussionSearchInput.value.trim();
            if (query) {
                dom.discussionSearchResults.innerHTML = '<div style="text-align:center; padding:20px;"><div class="spinner"></div> Searching discussions...</div>';
                vscode.postMessage({ command: 'performDeepDiscussionSearch', query });
            }
        };
        dom.discussionSearchRunBtn.addEventListener('click', runSearch);
        dom.discussionSearchInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') runSearch();
        });
    }

    if (dom.discussionSearchCloseBtn) {
        dom.discussionSearchCloseBtn.addEventListener('click', () => dom.discussionSearchModal.classList.remove('visible'));
    }

    // --- Raw Code Modal Search Logic ---
    let rawMatches: HTMLElement[] = [];
    let currentRawIdx = -1;

    function clearRawSearch() {
        rawMatches = [];
        currentRawIdx = -1;
        if (dom.rawSearchCount) dom.rawSearchCount.textContent = '';
        const display = dom.rawCodeDisplay;
        if (display && display.dataset.rawText) {
            display.textContent = display.dataset.rawText;
        }
    }

    function performRawSearch() {
        const query = dom.rawSearchInput.value;
        const display = dom.rawCodeDisplay;
        if (!query || !display) {
            clearRawSearch();
            return;
        }

        const text = display.dataset.rawText || display.textContent || "";
        if (!display.dataset.rawText) display.dataset.rawText = text;

        const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const regex = new RegExp(`(${escaped})`, 'gi');
        
        display.innerHTML = text.replace(regex, '<mark class="raw-match">$1</mark>');
        rawMatches = Array.from(display.querySelectorAll('.raw-match'));
        
        if (rawMatches.length > 0) {
            currentRawIdx = 0;
            updateRawNavigation();
        } else {
            currentRawIdx = -1;
            if (dom.rawSearchCount) dom.rawSearchCount.textContent = '0/0';
        }
    }

    function updateRawNavigation() {
        rawMatches.forEach((m, i) => m.classList.toggle('current-match', i === currentRawIdx));
        if (dom.rawSearchCount) dom.rawSearchCount.textContent = `${currentRawIdx + 1}/${rawMatches.length}`;
        if (rawMatches[currentRawIdx]) {
            rawMatches[currentRawIdx].scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
    }

    if (dom.rawSearchInput) {
        dom.rawSearchInput.addEventListener('input', performRawSearch);
        dom.rawSearchInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                if (e.shiftKey) {
                    currentRawIdx = (currentRawIdx - 1 + rawMatches.length) % rawMatches.length;
                } else {
                    currentRawIdx = (currentRawIdx + 1) % rawMatches.length;
                }
                updateRawNavigation();
            }
            if (e.key === 'Escape') {
                closeRawCodeModal();
            }
        });
    }

    if (dom.rawSearchNext) dom.rawSearchNext.onclick = () => {
        if (rawMatches.length === 0) return;
        currentRawIdx = (currentRawIdx + 1) % rawMatches.length;
        updateRawNavigation();
    };

    if (dom.rawSearchPrev) dom.rawSearchPrev.onclick = () => {
        if (rawMatches.length === 0) return;
        currentRawIdx = (currentRawIdx - 1 + rawMatches.length) % rawMatches.length;
        updateRawNavigation();
    };

    // --- Raw Code Modal Events ---
    function closeRawCodeModal() {
        if ((window as any).progressiveSearchState !== undefined) {
            (window as any).progressiveSearchState = null;
        }
        if (dom.rawCodeModal) {
            dom.rawCodeModal.style.display = 'none';
            dom.rawCodeModal.classList.remove('visible');
        }
        if (dom.rawSearchResultsMini) {
            dom.rawSearchResultsMini.style.display = 'none';
        }
        clearRawSearch();
        if (dom.rawSearchInput) dom.rawSearchInput.value = '';
    }

    if (dom.rawCodeCloseBtn) {
        dom.rawCodeCloseBtn.addEventListener('click', () => {
            closeRawCodeModal();
        });
    }

    // --- MANUAL STITCHING SECURE HANDLERS ---
    const helpBtn = document.getElementById('raw-stitch-help-btn');
    if (helpBtn) {
        helpBtn.onclick = () => {
            vscode.postMessage({
                command:'executeLollmsCommand', 
                details:{command:'lollms-vs-coder.showHelp', params:{section:'manual-stitching'}}
            });
        };
    }

    // Delegated listener for search results in Raw Block Modal
    if (dom.rawSearchResultsMini) {
        dom.rawSearchResultsMini.addEventListener('click', (e) => {
            const item = (e.target as HTMLElement).closest('.mini-search-item') as HTMLElement;
            if (!item) return;

            const path = item.dataset.path;
            const query = item.dataset.query;
            
            // 1. Extract and Copy REPLACE block from the hunk currently displayed in the modal
            const fullText = dom.rawCodeDisplay.textContent || "";
            const replaceMatch = fullText.match(/=======[\r\n]*([\s\S]*?)[\r\n]*>>>>>>> REPLACE/s);
            if (replaceMatch) {
                vscode.postMessage({ command: 'copyToClipboard', text: replaceMatch[1].trim() });
            }

            // 2. Open and Select target using the main lollms command
            if (path && query) {
                vscode.postMessage({
                    command: 'executeLollmsCommand',
                    details: {
                        command: 'lollms-vs-coder.openAndSelect',
                        params: { path, text: query }
                    }
                });
            }
        });
    }

    if (dom.rawFixAiBtn) {
        dom.rawFixAiBtn.onclick = () => {
            const display = dom.rawCodeDisplay;
            if (!display) return;

            const messageId = display.dataset.messageId;
            const blockIndex = parseInt(display.dataset.blockIndex || "0", 10);
            const hunkIndexRaw = display.dataset.hunkIndex;
            const hunkIndex = hunkIndexRaw === "" ? undefined : parseInt(hunkIndexRaw || "0", 10);
            const filePath = dom.rawCodeFilename.textContent;

            if (messageId && filePath) {
                dom.rawFixAiBtn.disabled = true;
                dom.rawFixAiBtn.innerHTML = '<div class="spinner"></div> Repairing...';

                vscode.postMessage({ 
                    command: 'replaceCode', 
                    filePath: filePath, 
                    content: "REPAIR_REQUESTED", 
                    messageId: messageId,
                    blockIndex: blockIndex,
                    hunkIndex: hunkIndex,
                    options: { silent: true }
                });

                // Close modal so user can see progress in chat
                dom.rawCodeModal.classList.remove('visible');
            }
        };
    }

    const rawApplyHunkBtn = document.getElementById('raw-apply-hunk-btn') as HTMLButtonElement;
    if (rawApplyHunkBtn) {
        rawApplyHunkBtn.onclick = () => {
            const display = dom.rawCodeDisplay;
            if (!display) return;

            const messageId = display.dataset.messageId;
            const blockIndex = parseInt(display.dataset.blockIndex || "0", 10);
            const hunkIndexRaw = display.dataset.hunkIndex;
            const hunkIndex = hunkIndexRaw === "" ? 0 : parseInt(hunkIndexRaw || "0", 10);
            const filePath = display.dataset.filePath || dom.rawCodeFilename.textContent || "";
            const rawHunkText = display.dataset.rawText || display.textContent || "";
            const blockId = display.dataset.blockId;

            if (!filePath || !rawHunkText) return;

            rawApplyHunkBtn.disabled = true;
            rawApplyHunkBtn.innerHTML = '<div class="spinner"></div> Applying Hunk...';

            vscode.postMessage({
                command: 'replaceCode',
                filePath,
                content: rawHunkText,
                messageId,
                blockIndex,
                hunkIndex,
                blockId,
                options: {
                    silent: true,
                    autoSave: true,
                    blockIndex,
                    hunkIndex,
                    blockId
                }
            });
        };
    }

    if (dom.rawCodeFilename) {
        dom.rawCodeFilename.onclick = () => {
            const path = dom.rawCodeFilename.textContent;
            if (path) vscode.postMessage({ command: 'openFile', path });
        };
    }

    if (dom.searchSelectionBtn) {
        dom.searchSelectionBtn.onclick = () => {
            const selection = window.getSelection()?.toString().trim();
            if (!selection) {
                vscode.postMessage({ command: 'showError', message: 'Please select some text in the code block first.' });
                return;
            }

            // 1. Automatically copy the REPLACE part of the current block to clipboard
            const fullText = dom.rawCodeDisplay.textContent || "";
            const replaceMatch = fullText.match(/=======[\r\n]*([\s\S]*?)[\r\n]*>>>>>>> REPLACE/);
            if (replaceMatch) {
                vscode.postMessage({ command: 'copyToClipboard', text: replaceMatch[1].trim() });
            }

            // 2. Perform project-wide search
            dom.rawSearchResultsMini.style.display = 'block';
            dom.rawSearchResultsMini.innerHTML = '<div style="padding:10px; opacity:0.6;"><div class="spinner"></div> Searching workspace...</div>';
            
            vscode.postMessage({ 
                command: 'requestFileSearch', 
                query: selection, 
                mode: 'content',
                options: { matchCase: true, wholeWord: false }
            });
        };
    }

    const handleRawCopy = (btn: HTMLButtonElement, mode: 'full' | 'search' | 'replace') => {
        const text = dom.rawCodeDisplay.textContent || '';
        let textToCopy = text;

        if (mode !== 'full') {
            const hunks = parseAiderHunks(text);
            if (hunks.length > 0) {
                if (mode === 'search') {
                    textToCopy = hunks.map(h => h.searchPart).join('\n\n');
                } else if (mode === 'replace') {
                    textToCopy = hunks.map(h => h.replacePart).join('\n\n');
                }
            } else {
                vscode.postMessage({ command: 'showError', message: 'No SEARCH/REPLACE markers found in this block.' });
                return;
            }
        }

        if (textToCopy) {
            vscode.postMessage({ command: 'copyToClipboard', text: textToCopy });
            const originalHtml = btn.innerHTML;
            btn.innerHTML = '<span class="codicon codicon-check"></span> Copied!';
            btn.classList.add('success');
            setTimeout(() => {
                btn.innerHTML = originalHtml;
                btn.classList.remove('success');
            }, 2000);
        }
    };

    if (dom.copyRawBtn) {
        dom.copyRawBtn.addEventListener('click', () => handleRawCopy(dom.copyRawBtn, 'full'));
    }
    if (dom.copySearchBtn) {
        dom.copySearchBtn.addEventListener('click', () => handleRawCopy(dom.copySearchBtn, 'search'));
    }
    if (dom.copyReplaceBtn) {
        dom.copyReplaceBtn.addEventListener('click', () => handleRawCopy(dom.copyReplaceBtn, 'replace'));
    }

    if (dom.markAppliedBtn) {
        dom.markAppliedBtn.addEventListener('click', () => {
            const display = dom.rawCodeDisplay;
            if (!display) return;

            const messageId = display.dataset.messageId;
            const blockIndex = parseInt(display.dataset.blockIndex || "0", 10);
            const hunkIndexRaw = display.dataset.hunkIndex;
            const hunkIndex = hunkIndexRaw === "" ? 0 : parseInt(hunkIndexRaw || "0", 10);
            const totalHunks = parseInt(display.dataset.totalHunks || "1", 10);
            const filePath = display.dataset.filePath || dom.rawCodeFilename.textContent || "";
            const blockId = display.dataset.blockId;

            if (!messageId) return;

            // Target the specific hunk value
            const hunkVal = totalHunks > 1 ? hunkIndex : -1;

            if (!state.appliedState[messageId]) state.appliedState[messageId] = {};
            if (!state.appliedState[messageId][blockIndex]) state.appliedState[messageId][blockIndex] = [];

            const appliedList = state.appliedState[messageId][blockIndex];
            const isAlreadyApplied = appliedList.includes(hunkVal) || (totalHunks > 1 && appliedList.includes(hunkIndex));
            const isUndo = isAlreadyApplied;

            // 1. Toggle applied state for this specific hunk
            if (isUndo) {
                state.appliedState[messageId][blockIndex] = appliedList.filter(v => v !== hunkVal && v !== hunkIndex && v !== -1);
            } else {
                if (!appliedList.includes(hunkVal)) appliedList.push(hunkVal);
                // Check if all hunks are now applied
                if (totalHunks > 1) {
                    let allHunksDone = true;
                    for (let i = 0; i < totalHunks; i++) {
                        if (!appliedList.includes(i)) { allHunksDone = false; break; }
                    }
                    if (allHunksDone && !appliedList.includes(-1)) {
                        appliedList.push(-1);
                    }
                }
            }

            // 2. Synchronize the modal button text and styling
            dom.markAppliedBtn.classList.toggle('applied', !isUndo);
            dom.markAppliedBtn.innerHTML = !isUndo 
                ? `<span class="codicon codicon-check"></span> Hunk ${hunkIndex + 1} Applied (Click to Unmark)`
                : `<span class="codicon codicon-check"></span> Mark Hunk ${hunkIndex + 1} as Applied`;

            // 3. Update the modal tab icon
            const tabBar = document.getElementById('modal-hunk-tabs');
            if (tabBar && tabBar.children[hunkIndex]) {
                const modalTab = tabBar.children[hunkIndex] as HTMLElement;
                modalTab.classList.toggle('status-completed', !isUndo);
                modalTab.innerHTML = `<i class="codicon ${!isUndo ? 'codicon-check' : 'codicon-primitive-dot'}"></i> HUNK ${hunkIndex + 1}`;
            }

            // 4. Update the card element in the chat stream specifically for this hunk
            const wrapper = document.querySelector(`.message-wrapper[data-message-id='${messageId}']`);
            const blockEl = (blockId ? document.getElementById(blockId) : null)
                || (wrapper ? wrapper.querySelector(`.file-mutation-card[data-block-index='${blockIndex}'], details[id='block-${messageId}-${blockIndex}']`) : null);

            if (blockEl) {
                // Update only this hunk's tab and pane button on the card
                const cardHunkTab = blockEl.querySelector(`.hunk-tab-${hunkIndex}`) as HTMLElement;
                if (cardHunkTab) {
                    cardHunkTab.classList.toggle('status-completed', !isUndo);
                    const tabIcon = cardHunkTab.querySelector('.hunk-status-icon i');
                    if (tabIcon) tabIcon.className = `codicon ${!isUndo ? 'codicon-check' : 'codicon-primitive-dot'}`;
                }

                const cardHunkPane = blockEl.querySelector(`.hunk-pane-${hunkIndex}`);
                const hunkApplyBtn = cardHunkPane?.querySelector('.apply-btn, .apply-hunk-btn') as HTMLElement;
                const hunkUndoBtn = cardHunkPane?.querySelector('.undo-hunk-btn') as HTMLElement;

                if (hunkApplyBtn) hunkApplyBtn.classList.toggle('applied', !isUndo);
                if (hunkUndoBtn) hunkUndoBtn.style.display = !isUndo ? 'inline-flex' : 'none';

                // Only mark the master card button if all hunks are applied
                const currentApplied = state.appliedState[messageId][blockIndex];
                const allDone = currentApplied.includes(-1) || (totalHunks > 1 && currentApplied.length >= totalHunks);

                const mainBtn = blockEl.querySelector('.code-actions .apply-mutation-btn, .code-actions .apply-btn') as HTMLElement;
                if (mainBtn) {
                    mainBtn.classList.toggle('applied', allDone);
                }
            }

            // 5. Notify extension host to persist applied state
            vscode.postMessage({
                command: 'markHunkApplied',
                messageId,
                blockIndex,
                hunkIndex: hunkVal,
                undo: isUndo,
                filePath,
                blockId: blockEl?.id || blockId
            });

            // 6. Update results list rows
            import('./messageRenderer.js').then(m => {
                m.syncResultsListRows(messageId);
                m.checkAndSyncMessageAppliedState(messageId);
            });

            // 7. Advance to the next unapplied hunk, or auto-close modal if all hunks are completed
            if (!isUndo) {
                const currentApplied = state.appliedState[messageId]?.[blockIndex] || [];
                let nextHunkIdx = -1;

                if (totalHunks > 1 && tabBar) {
                    // Look ahead from current hunk + 1 to end
                    for (let next = hunkIndex + 1; next < totalHunks; next++) {
                        if (!currentApplied.includes(next)) {
                            nextHunkIdx = next;
                            break;
                        }
                    }

                    // If not found ahead, check earlier unapplied hunks (wrap around)
                    if (nextHunkIdx === -1) {
                        for (let prev = 0; prev < hunkIndex; prev++) {
                            if (!currentApplied.includes(prev)) {
                                nextHunkIdx = prev;
                                break;
                            }
                        }
                    }

                    if (nextHunkIdx !== -1 && tabBar.children[nextHunkIdx]) {
                        setTimeout(() => {
                            (tabBar.children[nextHunkIdx] as HTMLElement).click();
                        }, 180);
                    }
                }

                // Auto-close modal when validating a single hunk or the last remaining hunk
                const isAllDone = totalHunks <= 1 || nextHunkIdx === -1;
                if (isAllDone) {
                    setTimeout(() => {
                        closeRawCodeModal();
                    }, 250);
                }
            }
        });
    }

    const setupSearchEvents = (inputEl: HTMLInputElement | null, prevBtn: HTMLElement | null, nextBtn: HTMLElement | null, clearBtn: HTMLElement | null, allBtn?: HTMLElement | null) => {
        if (!inputEl) return;

        let debounceTimer: any;

        inputEl.addEventListener('input', () => {
            clearTimeout(debounceTimer);
            if (clearBtn) clearBtn.style.display = inputEl.value.length > 0 ? 'inline-flex' : 'none';
            debounceTimer = setTimeout(() => {
                performSearch();
            }, 200);
        });

        inputEl.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                if (e.shiftKey) {
                    navigateSearch(-1);
                } else {
                    if (state.searchMatches.length === 0) performSearch();
                    else navigateSearch(1);
                }
            } else if (e.key === 'Escape') {
                inputEl.value = '';
                if (clearBtn) clearBtn.style.display = 'none';
                clearSearch();
                inputEl.blur();
            }
        });

        if (prevBtn) prevBtn.onclick = (e) => { e.preventDefault(); e.stopPropagation(); navigateSearch(-1); };
        if (nextBtn) nextBtn.onclick = (e) => { e.preventDefault(); e.stopPropagation(); navigateSearch(1); };
        if (clearBtn) clearBtn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            inputEl.value = '';
            clearBtn.style.display = 'none';
            clearSearch();
        };
        if (allBtn) allBtn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (dom.discussionSearchModal) {
                dom.discussionSearchModal.classList.add('visible');
                if (dom.discussionSearchInput) {
                    dom.discussionSearchInput.value = inputEl.value;
                    dom.discussionSearchInput.focus();
                }
            }
        };
    };

    // Bind both the HUD search bar and legacy search bar
    setupSearchEvents(dom.hudSearchInput, dom.hudSearchPrev, dom.hudSearchNext, dom.hudSearchClear, dom.hudSearchAllBtn);
    setupSearchEvents(dom.searchInput, dom.searchPrevBtn, dom.searchNextBtn, dom.searchCloseBtn);

    if (dom.searchCloseBtn) dom.searchCloseBtn.addEventListener('click', () => {
        if(dom.searchBar) dom.searchBar.style.display = 'none';
        clearSearch();
    });

    // --- GOVERNOR FILTER & VISIBILITY PRESETS EVENTS ---
    if (dom.governorFilterBtn) {
        dom.governorFilterBtn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            state.governorCaller = 'chat';
            import('./ui.js').then(ui => ui.openGovernorFilterModal());
        };
    }

    // --- WIZARD LIVE PROMPT TOKEN COUNT & IMAGE IMPORT/PASTE ---
    if (dom.wizardPrompt) {
        dom.wizardPrompt.addEventListener('input', () => {
            import('./ui.js').then(ui => ui.updateWizardContextBar());
        });

        // Paste handler for images inside prompt
        dom.wizardPrompt.addEventListener('paste', (e: ClipboardEvent) => {
            const items = e.clipboardData?.items;
            if (!items) return;

            for (const item of Array.from(items)) {
                if (item.type.indexOf('image') !== -1) {
                    const blob = item.getAsFile();
                    if (blob) {
                        e.preventDefault();
                        const reader = new FileReader();
                        reader.onload = (ev) => {
                            const dataUrl = ev.target?.result as string;
                            const staged = (window as any).wizardStagedImages || [];
                            staged.push({
                                name: `wizard_pasted_${Date.now()}.png`,
                                data: dataUrl
                            });
                            import('./ui.js').then(ui => {
                                ui.renderWizardStagedImages();
                            });
                        };
                        reader.readAsDataURL(blob);
                        return;
                    }
                }
            }
        });
    }

    const wizardAttachImgBtn = document.getElementById('wizard-attach-image-btn');
    const wizardImgInput = document.getElementById('wizard-image-input') as HTMLInputElement;

    if (wizardAttachImgBtn && wizardImgInput) {
        wizardAttachImgBtn.onclick = () => {
            wizardImgInput.click();
        };

        wizardImgInput.onchange = () => {
            const files = wizardImgInput.files;
            if (!files || files.length === 0) return;

            Array.from(files).forEach(file => {
                const reader = new FileReader();
                reader.onload = (ev) => {
                    const dataUrl = ev.target?.result as string;
                    const staged = (window as any).wizardStagedImages || [];
                    staged.push({
                        name: file.name,
                        data: dataUrl
                    });
                    import('./ui.js').then(ui => {
                        ui.renderWizardStagedImages();
                    });
                };
                reader.readAsDataURL(file);
            });

            wizardImgInput.value = '';
        };
    }

    // Wizard Tab Navigation
    document.querySelectorAll('.wizard-tab-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const target = (btn as HTMLElement).dataset.tab;
            document.querySelectorAll('.wizard-tab-btn').forEach(b => b.classList.remove('active'));
            document.querySelectorAll('.wizard-tab-content').forEach(c => c.classList.remove('active'));
            btn.classList.add('active');
            if (target) {
                document.getElementById(target)?.classList.add('active');
            }
        });
    });

    // Wizard Add File, Power Search & External File Triggers
    document.getElementById('wizard-add-file-btn')?.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        vscode.postMessage({ command: 'requestAddFileToContext' });
    });

    document.getElementById('wizard-search-add-btn')?.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        dom.fileSearchModal?.classList.add('visible');
        dom.fileSearchInput?.focus();
    });

    document.getElementById('wizard-add-external-file-btn')?.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        vscode.postMessage({ command: 'requestAddExternalFile' });
    });

    document.getElementById('wizard-add-external-link-btn')?.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        vscode.postMessage({ command: 'requestAddExternalFileLink' });
    });

    document.getElementById('wizard-add-external-text-btn')?.addEventListener('click', (e) => {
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
    });

    document.getElementById('wizard-web-context-btn')?.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const modal = document.getElementById('web-modal');
        if (modal) {
            modal.style.display = 'flex';
            modal.classList.add('visible');
        }
    });

    // Wizard Skills Search & Refresh
    const wizardSkillsSearchInp = document.getElementById('wizard-skills-search-input') as HTMLInputElement;
    if (wizardSkillsSearchInp) {
        const triggerWizardSkillFilter = () => {
            import('./ui.js').then(ui => {
                ui.filterSkillsTree(
                    wizardSkillsSearchInp.value,
                    document.getElementById('wizard-skills-tree-container'),
                    document.getElementById('wizard-skills-search-case') as HTMLInputElement,
                    document.getElementById('wizard-skills-search-regex') as HTMLInputElement
                );
            });
        };
        wizardSkillsSearchInp.addEventListener('input', triggerWizardSkillFilter);
        document.getElementById('wizard-skills-search-case')?.addEventListener('change', triggerWizardSkillFilter);
        document.getElementById('wizard-skills-search-regex')?.addEventListener('change', triggerWizardSkillFilter);
    }

    document.getElementById('wizard-skills-refresh-btn')?.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const container = document.getElementById('wizard-skills-tree-container');
        if (container) {
            container.innerHTML = '<div style="padding: 30px; text-align: center; opacity: 0.7; font-size: 11px;"><div class="spinner" style="margin-bottom: 8px;"></div><div>Refreshing skills library...</div></div>';
        }
        vscode.postMessage({ command: 'requestWizardSkills' });
    });

    const wizardUnmuteAllBtn = document.getElementById('wizard-unmute-all-btn');
    if (wizardUnmuteAllBtn) {
        wizardUnmuteAllBtn.onclick = () => {
            import('./ui.js').then(ui => {
                const rawQuery = ((state as any).wizardFileFilterQuery || '').trim();
                const matcher = createFilePatternMatcher(rawQuery);
                const targetFiles = rawQuery
                    ? ui.wizardCandidateFiles.filter(f => matcher(f.path, f.fileName))
                    : ui.wizardCandidateFiles;
                ui.setWizardFilesMuted(targetFiles.map(f => f.path), false);
                ui.renderWizardFileList((state as any).wizardFileFilterQuery || '');
            });
        };
    }

    const wizardMuteAllBtn = document.getElementById('wizard-mute-all-btn');
    if (wizardMuteAllBtn) {
        wizardMuteAllBtn.onclick = () => {
            import('./ui.js').then(ui => {
                const rawQuery = ((state as any).wizardFileFilterQuery || '').trim();
                const matcher = createFilePatternMatcher(rawQuery);
                const targetFiles = rawQuery
                    ? ui.wizardCandidateFiles.filter(f => matcher(f.path, f.fileName))
                    : ui.wizardCandidateFiles;
                ui.setWizardFilesMuted(targetFiles.map(f => f.path), true);
                ui.renderWizardFileList((state as any).wizardFileFilterQuery || '');
            });
        };
    }

    const wizardContextSelect = document.getElementById('wizard-context-selection') as HTMLSelectElement;
    if (wizardContextSelect) {
        wizardContextSelect.addEventListener('change', () => {
            const val = wizardContextSelect.value;
            import('./ui.js').then(ui => {
                if (val === 'empty') {
                    // Mute all candidate files
                    ui.setWizardFilesMuted(ui.wizardCandidateFiles.map(f => f.path), true);
                    ui.renderWizardFileList();
                } else if (val === 'current') {
                    ui.wizardMutedSet.clear();
                    const activeMuted = state.mutedFiles || state.lastContextData?.mutedFiles || [];
                    ui.setWizardFilesMuted(activeMuted, true);
                    ui.renderWizardFileList();
                } else if (val) {
                    // Selecting a saved context selection automatically enables Fast Mode
                    const fastCheck = document.getElementById('wizard-fast-mode') as HTMLInputElement;
                    if (fastCheck) {
                        fastCheck.checked = true;
                    }
                }
            });
        });
    }

    const wizardGovBtn = document.getElementById('wizard-governor-btn');
    if (wizardGovBtn) {
        wizardGovBtn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            state.governorCaller = 'wizard';
            const promptVal = dom.wizardPrompt?.value?.trim();
            import('./ui.js').then(ui => ui.openGovernorFilterModal(promptVal));
        };
    }

    const wizardGovClearBtn = document.getElementById('wizard-governor-clear-btn');
    if (wizardGovClearBtn) {
        wizardGovClearBtn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            state.wizardMutedFiles = undefined;
            const statusEl = document.getElementById('wizard-governor-status');
            if (statusEl) statusEl.style.display = 'none';
        };
    }

    if (dom.governorFilterCloseBtn) {
        dom.governorFilterCloseBtn.onclick = () => {
            dom.governorFilterModal.style.display = 'none';
            dom.governorFilterModal.classList.remove('visible');
            if (state.governorCaller === 'wizard') {
                state.governorCaller = 'chat';
            }
        };
    }

    if (dom.governorFilterCancelBtn) {
        dom.governorFilterCancelBtn.onclick = () => {
            dom.governorFilterModal.style.display = 'none';
            dom.governorFilterModal.classList.remove('visible');
            if (state.governorCaller === 'wizard') {
                state.governorCaller = 'chat';
            }
        };
    }

    if (dom.governorFilterModal) {
        dom.governorFilterModal.addEventListener('click', (e) => {
            if (e.target === dom.governorFilterModal) {
                dom.governorFilterModal.style.display = 'none';
                dom.governorFilterModal.classList.remove('visible');
                if (state.governorCaller === 'wizard') {
                    state.governorCaller = 'chat';
                }
            }
        });
    }

    if (dom.governorSavePresetCheck) {
        dom.governorSavePresetCheck.onchange = () => {
            if (dom.governorPresetNameContainer) {
                dom.governorPresetNameContainer.style.display = dom.governorSavePresetCheck.checked ? 'block' : 'none';
                if (dom.governorSavePresetCheck.checked && dom.governorPresetNameInput) {
                    dom.governorPresetNameInput.focus();
                }
            }
        };
    }

    const cancelGovernorTurn = () => {
        vscode.postMessage({ command: 'cancelGovernorFilter' });
        import('./ui.js').then(ui => {
            (ui as any).setGovernorRunningState(false);
            const stepTxt = document.getElementById('gov-step-text');
            if (stepTxt) stepTxt.textContent = 'Generation stopped by user.';
            const roundCountEl = document.getElementById('gov-round-count');
            if (roundCountEl) {
                roundCountEl.textContent = 'Stopped';
                roundCountEl.style.color = 'var(--vscode-charts-orange)';
            }
        });
    };

    const triggerGovernorTurn = () => {
        if ((state as any).isGovernorRunning) {
            cancelGovernorTurn();
            return;
        }

        const promptInput = document.getElementById('governor-filter-prompt') as HTMLTextAreaElement;
        const promptVal = promptInput?.value?.trim();
        if (!promptVal) {
            vscode.postMessage({ command: 'showError', message: 'Please enter a task or question for the Librarian.' });
            promptInput?.focus();
            return;
        }

        import('./ui.js').then(ui => {
            (ui as any).setGovernorRunningState(true);
            ui.appendGovernorMessage('user', promptVal);
            ui.governorStudioState.history.push({ role: 'user', text: promptVal });
        });

        const roundCountEl = document.getElementById('gov-round-count');
        if (roundCountEl) {
            roundCountEl.textContent = 'Connecting...';
            roundCountEl.style.color = 'var(--vscode-charts-orange)';
            roundCountEl.style.fontWeight = 'bold';
        }

        const stepInd = document.getElementById('gov-step-indicator');
        const stepTxt = document.getElementById('gov-step-text');
        if (stepInd && stepTxt) {
            stepInd.style.display = 'flex';
            stepTxt.textContent = `Analyzing codebase & dependencies for "${promptVal.substring(0, 35)}..."`;
        }

        promptInput.value = '';

        const studioState = (window as any).governorStudioState;
        const contextSelectionEl = document.getElementById('wizard-context-selection') as HTMLSelectElement;
        const contextSelectionVal = (studioState?.caller === 'wizard' && contextSelectionEl) ? contextSelectionEl.value : undefined;

        vscode.postMessage({
            command: 'runGovernorFilter',
            prompt: promptVal,
            caller: studioState?.caller || state.governorCaller || 'chat',
            contextSelection: contextSelectionVal,
            currentMutedFiles: Array.from(studioState?.mutedSet || []),
            history: (studioState?.history || []).map((h: any) => ({ role: h.role, content: h.text })),
            customCapacity: studioState?.customCapacity,
            targetPercent: studioState?.targetPercent,
            reasoningEffort: studioState?.reasoningEffort,
            ignoreContextSize: studioState?.ignoreContextSize === true
        });
    };

    const govStopIndicatorBtn = document.getElementById('gov-stop-indicator-btn');
    if (govStopIndicatorBtn) {
        govStopIndicatorBtn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            cancelGovernorTurn();
        };
    }

    if (dom.governorFilterRunBtn) {
        dom.governorFilterRunBtn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            if ((state as any).isGovernorRunning) {
                cancelGovernorTurn();
            } else {
                triggerGovernorTurn();
            }
        };
    }

    if (dom.governorFilterPrompt) {
        dom.governorFilterPrompt.addEventListener('keydown', (e: KeyboardEvent) => {
            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                triggerGovernorTurn();
            } else if (e.key === 'Escape' && (state as any).isGovernorRunning) {
                e.preventDefault();
                cancelGovernorTurn();
            }
        });
    }

    // Interactive Budget and Effort Controls in Governor Studio
    const govBudgetSelect = document.getElementById('gov-budget-preset-select') as HTMLSelectElement;
    const govCustomCapInput = document.getElementById('gov-custom-capacity-input') as HTMLInputElement;
    const govTargetPctInput = document.getElementById('gov-target-percent-input') as HTMLInputElement;
    const govEffortSelect = document.getElementById('gov-effort-select') as HTMLSelectElement;

    if (govBudgetSelect && govCustomCapInput) {
        govBudgetSelect.onchange = () => {
            const studioState = (window as any).governorStudioState;
            const val = govBudgetSelect.value;
            if (val === 'custom') {
                govCustomCapInput.style.display = 'inline-block';
                const curVal = studioState?.customCapacity || 128000;
                govCustomCapInput.value = String(curVal);
                if (studioState) studioState.customCapacity = curVal;
                govCustomCapInput.focus();
            } else if (val === 'model') {
                govCustomCapInput.style.display = 'none';
                if (studioState) studioState.customCapacity = undefined;
            } else {
                govCustomCapInput.style.display = 'none';
                const parsed = parseInt(val, 10);
                if (studioState) studioState.customCapacity = isNaN(parsed) ? undefined : parsed;
            }
            import('./ui.js').then(ui => ui.renderGovernorFileList());
        };

        govCustomCapInput.oninput = () => {
            const studioState = (window as any).governorStudioState;
            const parsed = parseInt(govCustomCapInput.value, 10);
            if (studioState && !isNaN(parsed) && parsed > 0) {
                studioState.customCapacity = parsed;
                import('./ui.js').then(ui => ui.renderGovernorFileList());
            }
        };
    }

    if (govTargetPctInput) {
        govTargetPctInput.oninput = () => {
            const studioState = (window as any).governorStudioState;
            const parsed = parseInt(govTargetPctInput.value, 10);
            if (studioState && !isNaN(parsed) && parsed >= 10 && parsed <= 100) {
                studioState.targetPercent = parsed;
                import('./ui.js').then(ui => ui.renderGovernorFileList());
            }
        };
    }

    if (govEffortSelect) {
        govEffortSelect.onchange = () => {
            const studioState = (window as any).governorStudioState;
            if (studioState) {
                studioState.reasoningEffort = govEffortSelect.value as any;
            }
        };
    }

    // Interactive File Filter Input on Right Column
    const govIgnoreCheck = document.getElementById('gov-ignore-context-size') as HTMLInputElement;
    if (govIgnoreCheck) {
        govIgnoreCheck.onchange = () => {
            const studioState = (window as any).governorStudioState;
            if (studioState) {
                studioState.ignoreContextSize = govIgnoreCheck.checked;
                if (state.capabilities) {
                    state.capabilities.ignoreContextSize = govIgnoreCheck.checked;
                }
                vscode.postMessage({
                    command: 'updateDiscussionCapabilitiesPartial',
                    partial: { ignoreContextSize: govIgnoreCheck.checked }
                });
                import('./ui.js').then(ui => ui.renderGovernorFileList());
            }
        };
    }

    const govFileFilterInp = document.getElementById('gov-file-filter-input') as HTMLInputElement;
    if (govFileFilterInp) {
        govFileFilterInp.oninput = () => {
            const studioState = (window as any).governorStudioState;
            if (studioState) {
                studioState.searchFilter = govFileFilterInp.value;
                import('./ui.js').then(ui => ui.renderGovernorFileList());
            }
        };
    }

    // Delegated click handler on Right Column File Rows to toggle mute state
    const govFilesList = document.getElementById('gov-files-list');
    if (govFilesList) {
        govFilesList.addEventListener('click', (e: MouseEvent) => {
            const target = e.target as HTMLElement;
            const row = target.closest('.gov-file-row') as HTMLElement;
            if (!row) return;

            const filePath = row.dataset.path;
            if (!filePath) return;

            const studioState = (window as any).governorStudioState;
            if (studioState && studioState.mutedSet) {
                const clean = filePath.toLowerCase().trim();
                if (studioState.mutedSet.has(clean)) {
                    studioState.mutedSet.delete(clean);
                } else {
                    studioState.mutedSet.add(clean);
                }
                import('./ui.js').then(ui => ui.renderGovernorFileList());
            }
        });
    }

    // Governor Unmute All / Mute All in Studio
    const govUnmuteAll = document.getElementById('gov-unmute-all-btn');
    if (govUnmuteAll) {
        govUnmuteAll.onclick = () => {
            const studioState = (window as any).governorStudioState;
            if (studioState && studioState.mutedSet) {
                studioState.mutedSet.clear();
                import('./ui.js').then(ui => ui.renderGovernorFileList());
            }
        };
    }

    const govMuteAll = document.getElementById('gov-mute-all-btn');
    if (govMuteAll) {
        govMuteAll.onclick = () => {
            const studioState = (window as any).governorStudioState;
            if (studioState && studioState.candidateFiles) {
                studioState.candidateFiles.forEach((f: any) => studioState.mutedSet.add(f.path.toLowerCase().trim()));
                import('./ui.js').then(ui => ui.renderGovernorFileList());
            }
        };
    }

    // Save current muting setup as a preset from inside the Studio (Inline input replacing blocked window.prompt)
    const govSavePreset = document.getElementById('gov-save-current-preset-btn');
    const govSaveInline = document.getElementById('gov-save-preset-inline');
    const govPresetNameInput = document.getElementById('gov-preset-name-input') as HTMLInputElement;
    const govSaveConfirmBtn = document.getElementById('gov-preset-save-confirm-btn');
    const govSaveCancelBtn = document.getElementById('gov-preset-save-cancel-btn');

    const executeSaveGovernorPreset = () => {
        const cleanName = govPresetNameInput ? govPresetNameInput.value.trim() : '';
        if (!cleanName) {
            if (govPresetNameInput) govPresetNameInput.focus();
            return;
        }

        const studioState = (window as any).governorStudioState;
        const currentPresets = (state as any).visibilityPresets || JSON.parse(localStorage.getItem('lollms_saved_mute_patterns') || '{}');
        const targetList = Array.from(studioState?.mutedSet || []);
        currentPresets[cleanName] = targetList;
        (state as any).visibilityPresets = currentPresets;
        try { localStorage.setItem('lollms_saved_mute_patterns', JSON.stringify(currentPresets)); } catch {}

        vscode.postMessage({
            command: 'saveVisibilityPreset',
            name: cleanName,
            mutedFiles: targetList
        });

        import('./ui.js').then(ui => {
            ui.refreshVisibilityPresetsDropdowns(currentPresets);
            const sel = document.getElementById('modal-visibility-preset-select') as HTMLSelectElement;
            if (sel) sel.value = cleanName;
        });

        if (govSaveInline) govSaveInline.style.display = 'none';
    };

    if (govSavePreset && govSaveInline) {
        govSavePreset.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            const sel = document.getElementById('modal-visibility-preset-select') as HTMLSelectElement;
            const currentSelected = sel && sel.value ? sel.value : "Task Focus";
            if (govPresetNameInput) {
                govPresetNameInput.value = currentSelected;
            }
            govSaveInline.style.display = 'flex';
            setTimeout(() => {
                govPresetNameInput?.focus();
                govPresetNameInput?.select();
            }, 50);
        };
    }

    if (govSaveConfirmBtn) {
        govSaveConfirmBtn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            executeSaveGovernorPreset();
        };
    }

    if (govSaveCancelBtn && govSaveInline) {
        govSaveCancelBtn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            govSaveInline.style.display = 'none';
        };
    }

    if (govPresetNameInput) {
        govPresetNameInput.onkeydown = (e: KeyboardEvent) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                executeSaveGovernorPreset();
            } else if (e.key === 'Escape') {
                e.preventDefault();
                if (govSaveInline) govSaveInline.style.display = 'none';
            }
        };
    }

    // Validate and Apply Governor Selection
    const govValidateBtn = document.getElementById('governor-validate-btn');
    if (govValidateBtn) {
        govValidateBtn.onclick = () => {
            const studioState = (window as any).governorStudioState;
            const caller = studioState?.caller || state.governorCaller || 'chat';
            const finalMuted = Array.from(studioState?.mutedSet || []);
            const finalAdded = Array.from(studioState?.newAddedFiles || []);

            govValidateBtn.innerHTML = '<div class="spinner"></div> Applying...';

            vscode.postMessage({
                command: 'applyGovernorSelection',
                mutedFiles: finalMuted,
                addedFiles: finalAdded,
                caller: caller
            });

            if (caller === 'wizard') {
                state.wizardMutedFiles = finalMuted;
                import('./ui.js').then(ui => {
                    (studioState.candidateFiles || []).forEach((sc: any) => {
                        const norm = sc.path.replace(/\\/g, '/');
                        const exists = ui.wizardCandidateFiles.some(cf => cf.path.toLowerCase() === norm.toLowerCase());
                        if (!exists) {
                            ui.wizardCandidateFiles.push({
                                path: sc.path,
                                fileName: sc.fileName,
                                dirName: sc.dirName,
                                tokens: sc.tokens || 500,
                                bytes: sc.bytes || 1800,
                                mtime: Date.now()
                            });
                        }
                    });
                    ui.wizardMutedSet.clear();
                    finalMuted.forEach((m: string) => ui.wizardMutedSet.add(m.replace(/\\/g, '/').toLowerCase().trim()));
                    ui.renderWizardFileList();
                });
                const statusEl = document.getElementById('wizard-governor-status');
                const statusText = document.getElementById('wizard-governor-status-text');
                if (statusEl && statusText) {
                    statusEl.style.display = 'flex';
                    const activeCount = Math.max(0, (studioState.candidateFiles?.length || 0) - finalMuted.length);
                    statusText.textContent = `Librarian applied: ${activeCount} active, ${finalMuted.length} muted.`;
                }
            }

            const modal = document.getElementById('governor-filter-modal');
            if (modal) {
                modal.style.display = 'none';
                modal.classList.remove('visible');
            }
            govValidateBtn.innerHTML = '<i class="codicon codicon-check"></i> Validate Selection';
        };
    }

    // Reset Chat in Studio
    const govClearChat = document.getElementById('gov-clear-chat-btn');
    if (govClearChat) {
        govClearChat.onclick = () => {
            const studioState = (window as any).governorStudioState;
            if (studioState) {
                studioState.history = [];
                const chatContainer = document.getElementById('gov-chat-messages');
                if (chatContainer) {
                    chatContainer.innerHTML = '';
                    import('./ui.js').then(ui => {
                        ui.appendGovernorMessage('assistant', "Conversation reset. What technical objective should I evaluate?", {
                            rationale: "Ready for your prompt."
                        });
                    });
                }
            }
        };
    }

    if (dom.governorFilterPrompt) {
        dom.governorFilterPrompt.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                dom.governorFilterRunBtn?.click();
            }
        });
    }

    if (dom.governorUnmuteAllBtn) {
        dom.governorUnmuteAllBtn.onclick = () => {
            if (state.governorCaller === 'wizard') {
                state.wizardMutedFiles = [];
                const statusEl = document.getElementById('wizard-governor-status');
                const statusText = document.getElementById('wizard-governor-status-text');
                if (statusEl && statusText) {
                    statusEl.style.display = 'flex';
                    statusText.textContent = 'All files unmuted (0 muted).';
                }
                dom.governorFilterModal.style.display = 'none';
                dom.governorFilterModal.classList.remove('visible');
                state.governorCaller = 'chat';
                return;
            }
            const currentMuted = state.mutedFiles || [];
            if (currentMuted.length === 0) {
                vscode.postMessage({ command: 'showError', message: 'All files are already visible (no files currently muted).' });
                return;
            }
            vscode.postMessage({ command: 'bulkUnmuteFiles', paths: currentMuted });
            dom.governorFilterModal.style.display = 'none';
            dom.governorFilterModal.classList.remove('visible');
        };
    }

    if (dom.modalApplyPresetBtn) {
        dom.modalApplyPresetBtn.onclick = () => {
            const sel = dom.modalVisibilityPresetSelect?.value;
            if (!sel) {
                vscode.postMessage({ command: 'showError', message: 'Please select a preset to apply.' });
                return;
            }
            vscode.postMessage({ command: 'applyVisibilityPreset', name: sel, caller: state.governorCaller || 'chat' });
            dom.governorFilterModal.style.display = 'none';
            dom.governorFilterModal.classList.remove('visible');
        };
    }

    if (dom.modalDeletePresetBtn) {
        dom.modalDeletePresetBtn.onclick = () => {
            const sel = dom.modalVisibilityPresetSelect?.value;
            if (!sel) {
                vscode.postMessage({ command: 'showError', message: 'Please select a preset to delete.' });
                return;
            }
            if (confirm(`Delete visibility profile preset "${sel}"?`)) {
                vscode.postMessage({ command: 'deleteVisibilityPreset', name: sel });
            }
        };
    }

    // Workspace Matrix Events ---
    if (dom.hudMatrixBtn) {
        dom.hudMatrixBtn.onclick = () => {
            renderWorkspaceMatrix();
            dom.matrixModal.classList.add('visible');
        };
    }
    if (dom.matrixCloseBtn) {
        dom.matrixCloseBtn.onclick = () => {
            dom.matrixModal.style.display = 'none';
            dom.matrixModal.classList.remove('visible');
        };
    }
    if (dom.matrixDoneBtn) {
        dom.matrixDoneBtn.onclick = () => {
            dom.matrixModal.style.display = 'none';
            dom.matrixModal.classList.remove('visible');
        };
    }

    // --- NEW DISCUSSION WIZARD EVENT HANDLERS ---
    if (dom.wizardCancelBtn) {
        dom.wizardCancelBtn.onclick = () => {
            dom.wizardModal.style.display = 'none';
            dom.wizardModal.classList.remove('visible');
        };
    }

    const wizardClose = document.getElementById('wizard-close-btn');
    if (wizardClose) {
        wizardClose.onclick = () => {
            dom.wizardModal.style.display = 'none';
            dom.wizardModal.classList.remove('visible');
        };
    }

    const wizardRefreshModelsBtn = document.getElementById('wizard-refresh-models-btn') as HTMLButtonElement | null;
    if (wizardRefreshModelsBtn) {
        wizardRefreshModelsBtn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            const iconEl = wizardRefreshModelsBtn.querySelector('.codicon');
            if (iconEl) iconEl.classList.add('spin');
            wizardRefreshModelsBtn.disabled = true;
            vscode.postMessage({ command: 'refreshModels' });
        };
    }

    const handleWizardSubmit = async (sendToAi: boolean) => {
        const promptText = dom.wizardPrompt ? dom.wizardPrompt.value.trim() : '';
        const stagedImages = (window as any).wizardStagedImages || [];

        if (sendToAi && !promptText && stagedImages.length === 0) {
            vscode.postMessage({ command: 'showError', message: 'You must provide a prompt or attach an image to start the discussion!' });
            dom.wizardPrompt?.focus();
            return;
        }

        let finalPromptPayload: any = promptText;
        if (stagedImages.length > 0) {
            finalPromptPayload = [];
            if (promptText) {
                finalPromptPayload.push({ type: 'text', text: promptText });
            }
            stagedImages.forEach((img: any) => {
                finalPromptPayload.push({ type: 'image_url', image_url: { url: img.data } });
            });
        }

        const title = dom.wizardTitle ? dom.wizardTitle.value.trim() || undefined : undefined;
        const selectedModel = (document.getElementById('wizard-model') as HTMLSelectElement | null)?.value || undefined;
        const personalityId = dom.wizardPersonality ? dom.wizardPersonality.value : (state.currentPersonalityId || 'default_coder');
        const profileId = dom.wizardProfile?.value || state.capabilities?.responseProfileId || 'balanced';
        const effortSelect = document.getElementById('wizard-reasoning-effort') as HTMLSelectElement | null;
        const reasoningEffort = effortSelect ? (effortSelect.value as any) : undefined;
        const prefProfileId = dom.wizardPreferencesProfile?.value || state.capabilities?.userPreferenceProfileId || 'clean_craftsman';
        const userPreferences = (document.getElementById('wizard-user-preferences') as HTMLTextAreaElement | null)?.value?.trim();
        const contextSelectEl = document.getElementById('wizard-context-selection') as HTMLSelectElement | null;
        let contextSelection = contextSelectEl ? contextSelectEl.value : 'current';

        // Sparse Mode: omit files/folders payload (preloading is disabled)
        const wizardSparse = state.capabilities?.sparseMode === true;

        // Tool & Protocol capability flags from the wizard's Tools & Protocols tab
        // (draft is seeded from last saved capabilities; only checked toggles are applied).
        const wizardProtocols: Record<string, boolean> = { ...((window as any).wizardHubDraft || {}) };

        const selectedFolders: string[] = [];
        if (!wizardSparse && dom.wizardMatrixContainer) {
            dom.wizardMatrixContainer.querySelectorAll('.ws-matrix-row').forEach((row: any) => {
                const settings = state.capabilities?.folderSettings?.[row.dataset.uri] || { tree: true, content: true };
                if (settings.tree || settings.content) {
                    selectedFolders.push(row.dataset.uri);
                }
            });
        }

        const finalMuted = state.wizardMutedFiles !== undefined
            ? state.wizardMutedFiles
            : (state.mutedFiles || []);

        const uiMod = await import('./ui.js');
        const wizardIncludedFiles = (uiMod.wizardCandidateFiles || []).map((f: any) => ({
            path: f.path,
            state: f.state || 'included',
            ...(Array.isArray(f.symbols) && f.symbols.length > 0 ? { symbols: [...f.symbols] } : {})
        }));

        const wizardSkillsContainer = document.getElementById('wizard-skills-tree-container');
        const hasSkillsTree = !!(wizardSkillsContainer && wizardSkillsContainer.querySelectorAll('.skill-node').length > 0);
        const importedSkills = hasSkillsTree
            ? Array.from(wizardSkillsContainer!.querySelectorAll('.skill-node input.skill-discussion-checkbox:checked'))
                .map((el: any) => el.value)
                .filter(Boolean)
            : undefined;
        const projectSkills = hasSkillsTree
            ? Array.from(wizardSkillsContainer!.querySelectorAll('.skill-node input.skill-project-checkbox:checked'))
                .map((el: any) => el.value)
                .filter(Boolean)
            : undefined;

        vscode.postMessage({
            command: 'executeLollmsCommand',
            details: {
                command: 'lollms-vs-coder.initializeNewDiscussionWithWizard',
                params: {
                    title,
                    prompt: finalPromptPayload,
                    model: selectedModel,
                    personalityId,
                    profileId,
                    selectedFolders,
                    contextSelection,
                    userPreferenceProfileId: prefProfileId,
                    userPreferences,
                    reasoningEffort,
                    mutedFiles: finalMuted,
                    includedFiles: wizardSparse ? undefined : wizardIncludedFiles,
                    importedSkills,
                    projectSkills,
                    protocols: wizardProtocols,
                    sendToAi
                }
            }
        });

        state.wizardMutedFiles = undefined;
        state.governorCaller = 'chat';
        if (dom.wizardTitle) dom.wizardTitle.value = '';
        if (dom.wizardPrompt) dom.wizardPrompt.value = '';
        if (dom.wizardModal) {
            dom.wizardModal.style.display = 'none';
            dom.wizardModal.classList.remove('visible');
        }

        const loaderOverlay = document.getElementById('discussion-loading-overlay');
        const loaderTitle = document.getElementById('discussion-loading-title');
        const loaderSub = document.getElementById('discussion-loading-sub');
        if (loaderTitle) loaderTitle.textContent = sendToAi ? 'Creating discussion & preparing prompt...' : 'Creating discussion...';
        if (loaderSub) loaderSub.textContent = 'Setting up context and loading UI...';
        if (loaderOverlay) loaderOverlay.classList.add('visible');
    };

    if (dom.wizardSubmitBtn) {
        dom.wizardSubmitBtn.onclick = () => handleWizardSubmit(true);
    }

    const wizardCreateBtn = document.getElementById('wizard-create-btn');
    if (wizardCreateBtn) {
        wizardCreateBtn.onclick = () => handleWizardSubmit(false);
    }

    const wizardAllOn = document.getElementById('wizard-matrix-all-on');
    if (wizardAllOn) {
        wizardAllOn.onclick = (e) => {
            e.preventDefault();
            const folders = (window as any).workspaceFolders || [];
            const newSettings = { ... (state.capabilities?.folderSettings || {}) };
            folders.forEach((f: any) => newSettings[f.uri.toString()] = { tree: true, content: true });
            if (state.capabilities) state.capabilities.folderSettings = newSettings;
            renderWizardMatrix();
        };
    }

    const wizardAllOff = document.getElementById('wizard-matrix-all-off');
    if (wizardAllOff) {
        wizardAllOff.onclick = (e) => {
            e.preventDefault();
            const folders = (window as any).workspaceFolders || [];
            const newSettings = { ... (state.capabilities?.folderSettings || {}) };
            folders.forEach((f: any) => newSettings[f.uri.toString()] = { tree: false, content: false });
            if (state.capabilities) state.capabilities.folderSettings = newSettings;
            renderWizardMatrix();
        };
    }

    const matrixAllOn = document.getElementById('matrix-all-on');
    const matrixAllOff = document.getElementById('matrix-all-off');
    if (matrixAllOn) {
        matrixAllOn.onclick = () => {
            const folders = (window as any).workspaceFolders || [];
            const newSettings: Record<string, any> = {};
            folders.forEach((f: any) => newSettings[f.uri.toString()] = { tree: true, content: true });
            vscode.postMessage({ command: 'updateDiscussionCapabilitiesPartial', partial: { folderSettings: newSettings } });
        };
    }
    if (matrixAllOff) {
        matrixAllOff.onclick = () => {
            const folders = (window as any).workspaceFolders || [];
            const newSettings: Record<string, any> = {};
            folders.forEach((f: any) => newSettings[f.uri.toString()] = { tree: false, content: false });
            vscode.postMessage({ command: 'updateDiscussionCapabilitiesPartial', partial: { folderSettings: newSettings } });
        };
    }

    // --- INTER-PROJECT PROMPT GENERATOR MODAL EVENTS ---
    const interModal = document.getElementById('inter-project-prompt-modal');
    const interCloseBtn = document.getElementById('inter-project-close-btn');
    const interCancelBtn = document.getElementById('inter-project-cancel-btn');
    const interGenBtn = document.getElementById('inter-project-generate-btn');
    const interReqInput = document.getElementById('inter-project-request-input') as HTMLTextAreaElement | null;
    const interCopyBtn = document.getElementById('inter-project-copy-btn') as HTMLButtonElement | null;
    const interSaveBtn = document.getElementById('inter-project-save-btn') as HTMLButtonElement | null;
    const interPreviewBtn = document.getElementById('inter-project-view-preview-btn');
    const interRawBtn = document.getElementById('inter-project-view-raw-btn');
    const interPreviewEl = document.getElementById('inter-project-output-preview');
    const interRawEl = document.getElementById('inter-project-output-raw') as HTMLTextAreaElement | null;

    const closeInterProjectModal = () => {
        if (interModal) {
            interModal.style.display = 'none';
            interModal.classList.remove('visible');
        }
    };

    if (interCloseBtn) interCloseBtn.onclick = closeInterProjectModal;
    if (interCancelBtn) interCancelBtn.onclick = closeInterProjectModal;
    if (interModal) {
        interModal.addEventListener('click', (e) => {
            if (e.target === interModal) closeInterProjectModal();
        });
    }

    const triggerInterProjectGeneration = () => {
        import('./ui.js').then(ui => {
            if (ui.interProjectPromptState.isGenerating) {
                vscode.postMessage({ command: 'cancelInterProjectPrompt' });
                return;
            }
            const reqText = interReqInput?.value?.trim() || '';
            if (!reqText) {
                vscode.postMessage({ command: 'showError', message: 'Please describe what the other project\'s agent needs to accomplish.' });
                interReqInput?.focus();
                return;
            }

            const mode = (document.getElementById('inter-project-mode-select') as HTMLSelectElement | null)?.value || 'integration';
            const model = (document.getElementById('inter-project-model-select') as HTMLSelectElement | null)?.value || undefined;
            const targetProject = (document.getElementById('inter-project-target-input') as HTMLInputElement | null)?.value?.trim() || '';
            const includeActiveFiles = (document.getElementById('inter-project-inc-files') as HTMLInputElement | null)?.checked ?? true;
            const includeArchitecture = (document.getElementById('inter-project-inc-arch') as HTMLInputElement | null)?.checked ?? true;
            const includeBriefing = (document.getElementById('inter-project-inc-briefing') as HTMLInputElement | null)?.checked ?? true;
            const includeHistory = (document.getElementById('inter-project-inc-history') as HTMLInputElement | null)?.checked ?? false;

            ui.setInterProjectGeneratingState(true);
            ui.streamInterProjectPromptChunk('');

            vscode.postMessage({
                command: 'generateInterProjectPrompt',
                request: reqText,
                mode,
                model,
                targetProject,
                options: {
                    includeActiveFiles,
                    includeArchitecture,
                    includeBriefing,
                    includeHistory
                }
            });
        });
    };

    if (interGenBtn) interGenBtn.onclick = triggerInterProjectGeneration;
    if (interReqInput) {
        interReqInput.addEventListener('keydown', (e: KeyboardEvent) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                triggerInterProjectGeneration();
            }
        });
    }

    if (interPreviewBtn && interRawBtn && interPreviewEl && interRawEl) {
        interPreviewBtn.onclick = () => {
            interPreviewBtn.classList.add('apply-btn');
            interPreviewBtn.classList.remove('secondary-btn');
            interRawBtn.classList.remove('apply-btn');
            interRawBtn.classList.add('secondary-btn');
            interPreviewEl.style.display = 'block';
            interRawEl.style.display = 'none';
            import('./ui.js').then(ui => {
                ui.interProjectPromptState.viewMode = 'preview';
                ui.streamInterProjectPromptChunk(interRawEl.value || ui.interProjectPromptState.generatedText);
            });
        };
        interRawBtn.onclick = () => {
            interRawBtn.classList.add('apply-btn');
            interRawBtn.classList.remove('secondary-btn');
            interPreviewBtn.classList.remove('apply-btn');
            interPreviewBtn.classList.add('secondary-btn');
            interPreviewEl.style.display = 'none';
            interRawEl.style.display = 'block';
            import('./ui.js').then(ui => {
                ui.interProjectPromptState.viewMode = 'raw';
                interRawEl.value = ui.interProjectPromptState.generatedText;
            });
        };
        interRawEl.oninput = () => {
            import('./ui.js').then(ui => {
                ui.interProjectPromptState.generatedText = interRawEl.value;
                const hasText = interRawEl.value.trim().length > 0;
                if (interCopyBtn) interCopyBtn.disabled = !hasText;
                if (interSaveBtn) interSaveBtn.disabled = !hasText;
            });
        };
    }

    if (interCopyBtn) {
        interCopyBtn.onclick = () => {
            import('./ui.js').then(ui => {
                const text = (interRawEl && interRawEl.style.display !== 'none')
                    ? interRawEl.value
                    : ui.interProjectPromptState.generatedText;
                if (!text.trim()) return;
                vscode.postMessage({ command: 'copyToClipboard', text });
                try { navigator.clipboard.writeText(text); } catch {}
                const origHtml = interCopyBtn.innerHTML;
                interCopyBtn.innerHTML = '<i class="codicon codicon-check"></i> Copied!';
                setTimeout(() => { interCopyBtn.innerHTML = origHtml; }, 1800);
            });
        };
    }

    if (interSaveBtn) {
        interSaveBtn.onclick = () => {
            import('./ui.js').then(ui => {
                const text = (interRawEl && interRawEl.style.display !== 'none')
                    ? interRawEl.value
                    : ui.interProjectPromptState.generatedText;
                if (!text.trim()) return;
                vscode.postMessage({ command: 'saveCodeToFile', content: text, language: 'markdown' });
            });
        };
    }

    // --- FILE REPAIR STUDIO MODAL EVENTS ---
    const repairCloseBtn = document.getElementById('file-repair-close-btn');
    const repairCancelBtn = document.getElementById('repair-cancel-btn');
    const repairModal = document.getElementById('file-repair-modal');

    const closeRepairModal = () => {
        if (repairModal) {
            repairModal.style.display = 'none';
            repairModal.classList.remove('visible');
        }
        import('./ui.js').then(ui => {
            ui.setRepairRunningState(false);
        });
    };

    if (repairCloseBtn) repairCloseBtn.onclick = closeRepairModal;
    if (repairCancelBtn) repairCancelBtn.onclick = closeRepairModal;

    const repairAcceptBtn = document.getElementById('repair-accept-btn');
    const repairQuickAcceptBtn = document.getElementById('repair-quick-accept-btn');

    const acceptRepairState = () => {
        const studioState = (window as any).fileRepairStudioState;
        const remainingCount = (studioState?.errors || []).filter((e: any) => !e.isFixed).length;
        vscode.postMessage({
            command: 'acceptFileRepair',
            filePath: studioState?.filePath,
            messageId: studioState?.messageId,
            blockIndex: studioState?.blockIndex,
            blockId: studioState?.blockId,
            errorsCount: remainingCount,
            pendingContent: studioState?.currentCode || undefined
        });
        closeRepairModal();
    };

    if (repairAcceptBtn) repairAcceptBtn.onclick = acceptRepairState;
    if (repairQuickAcceptBtn) repairQuickAcceptBtn.onclick = acceptRepairState;

    const repairRescanBtn = document.getElementById('repair-rescan-btn');
    if (repairRescanBtn) {
        repairRescanBtn.onclick = () => {
            const studioState = (window as any).fileRepairStudioState;
            if (studioState?.filePath) {
                repairRescanBtn.innerHTML = '<i class="codicon codicon-sync spin"></i> Scanning...';
                vscode.postMessage({
                    command: 'rescanFileDiagnostics',
                    filePath: studioState.filePath,
                    messageId: studioState.messageId,
                    blockIndex: studioState.blockIndex,
                    blockId: studioState.blockId
                });
                setTimeout(() => {
                    repairRescanBtn.innerHTML = '<i class="codicon codicon-refresh"></i> Re-scan';
                }, 1000);
            }
        };
    }

    const repairRunBtn = document.getElementById('repair-run-btn');
    const repairPromptInput = document.getElementById('repair-prompt-input') as HTMLTextAreaElement;

    const handleRepairSubmit = () => {
        const studioState = (window as any).fileRepairStudioState;
        if (studioState?.isRunning) {
            vscode.postMessage({ 
                command: 'cancelFileRepairPass',
                filePath: studioState?.filePath
            });
            return;
        }

        const promptVal = repairPromptInput ? repairPromptInput.value.trim() : '';
        if (repairPromptInput) repairPromptInput.value = '';

        import('./ui.js').then(ui => {
            ui.triggerRepairPass(promptVal || undefined);
        });
    };

    if (repairRunBtn) repairRunBtn.onclick = handleRepairSubmit;

    window.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            const studioState = (window as any).fileRepairStudioState;
            if (studioState?.isRunning) {
                vscode.postMessage({ 
                    command: 'cancelFileRepairPass',
                    filePath: studioState?.filePath 
                });
            }
        }
    });
    if (repairPromptInput) {
        repairPromptInput.onkeydown = (e: KeyboardEvent) => {
            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleRepairSubmit();
            }
        };
    }

    const repairClearChatBtn = document.getElementById('repair-clear-chat-btn');
    if (repairClearChatBtn) {
        repairClearChatBtn.onclick = () => {
            const chatBox = document.getElementById('repair-chat-messages');
            if (chatBox) chatBox.innerHTML = '';
        };
    }

    // Tab toggle: Errors vs Code
    const repairTabErrorsBtn = document.getElementById('repair-tab-errors-btn');
    const repairTabCodeBtn = document.getElementById('repair-tab-code-btn');
    const repairErrorsContainer = document.getElementById('repair-errors-container');
    const repairCodeContainer = document.getElementById('repair-code-container');

    if (repairTabErrorsBtn && repairTabCodeBtn && repairErrorsContainer && repairCodeContainer) {
        repairTabErrorsBtn.onclick = () => {
            repairTabErrorsBtn.classList.add('apply-btn');
            repairTabCodeBtn.classList.remove('apply-btn');
            repairErrorsContainer.style.display = 'flex';
            repairCodeContainer.style.display = 'none';
        };
        repairTabCodeBtn.onclick = () => {
            repairTabCodeBtn.classList.add('apply-btn');
            repairTabErrorsBtn.classList.remove('apply-btn');
            repairErrorsContainer.style.display = 'none';
            repairCodeContainer.style.display = 'block';
        };
    }

    // --- Custom External Content Modal Events ---
    const customExtModal = document.getElementById('custom-external-text-modal');
    const closeCustomExtBtn = document.getElementById('custom-external-close-btn');
    const cancelCustomExtBtn = document.getElementById('custom-external-cancel-btn');
    const saveCustomExtBtn = document.getElementById('custom-external-save-btn');

    const closeCustomExt = () => {
        if (customExtModal) {
            customExtModal.style.display = 'none';
            customExtModal.classList.remove('visible');
        }
    };

    if (closeCustomExtBtn) closeCustomExtBtn.onclick = closeCustomExt;
    if (cancelCustomExtBtn) cancelCustomExtBtn.onclick = closeCustomExt;

    if (saveCustomExtBtn) {
        saveCustomExtBtn.onclick = () => {
            const titleInp = document.getElementById('custom-external-title-input') as HTMLInputElement;
            const contentInp = document.getElementById('custom-external-content-input') as HTMLTextAreaElement;
            const fileName = titleInp ? titleInp.value.trim() : '';
            const content = contentInp ? contentInp.value : '';

            if (!fileName) {
                vscode.postMessage({ command: 'showError', message: 'Please enter a filename or title.' });
                titleInp?.focus();
                return;
            }

            if (!content.trim()) {
                vscode.postMessage({ command: 'showError', message: 'Content cannot be empty.' });
                contentInp?.focus();
                return;
            }

            vscode.postMessage({
                command: 'createCustomExternalFile',
                fileName,
                content
            });

            closeCustomExt();
        };
    }

    // --- Context Viewer Modal Events ---
    if (dom.contextViewerCloseBtn) dom.contextViewerCloseBtn.onclick = () => dom.contextViewerModal.classList.remove('visible');
    if (dom.contextViewerDoneBtn) dom.contextViewerDoneBtn.onclick = () => dom.contextViewerModal.classList.remove('visible');
    if (dom.contextViewerCopyBtn) {
        dom.contextViewerCopyBtn.onclick = () => {
            const text = dom.contextViewerDisplay.innerText;
            vscode.postMessage({ command: 'copyToClipboard', text });

            const originalHtml = dom.contextViewerCopyBtn.innerHTML;
            dom.contextViewerCopyBtn.innerHTML = '<span class="codicon codicon-check"></span> Copied!';
            setTimeout(() => { dom.contextViewerCopyBtn.innerHTML = originalHtml; }, 2000);
        };
    }
    if (dom.searchInput) {
        dom.searchInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                if (e.shiftKey) navigateSearch(-1);
                else performSearch();
            } else if (e.key === 'Escape') {
                if(dom.searchBar) dom.searchBar.style.display = 'none';
                clearSearch();
            }
        });
    }

    if (dom.capAutoFix && state.capabilities) dom.capAutoFix.checked = state.capabilities.autoFix !== false;
    if (dom.capAutoBranch && state.capabilities) dom.capAutoBranch.checked = !!state.capabilities.autoBranch;

    if (dom.refreshContextBtn) dom.refreshContextBtn.addEventListener('click', () => {
        vscode.postMessage({ command: 'calculateTokens' });
    });
    if (dom.cancelTokensBtn) dom.cancelTokensBtn.addEventListener('click', () => {
        vscode.postMessage({ command: 'stopTokenCalculation' });
    });
    // --- 🖼️ SOVEREIGN IMAGE ZOOM DELEGATION ---
    document.addEventListener('click', (e) => {
        const target = e.target as HTMLElement;

        // 1. Handle clicking inline image cards or gallery previews
        const card = target.closest('.message-inline-image-card, .staged-image-card, .version-card') as HTMLElement;
        if (card && !target.closest('.edit-btn, .remove-btn, .discard-draft-btn, .save-draft-btn')) {
            const img = card.querySelector('img');
            const bg = card.style.backgroundImage;
            let src = img?.src || '';
            if (!src && bg) {
                const bgMatch = bg.match(/url\(['"]?(.*?)['"]?\)/);
                if (bgMatch) src = bgMatch[1];
            }
            if (src) {
                e.preventDefault();
                e.stopPropagation();
                openSovereignZoom(src);
                return;
            }
        }

        // 2. Handle clicking any standalone markdown <img> tag in the message stream
        if (target.tagName === 'IMG' && !target.closest('.no-zoom, #image-zoom-overlay, #image-editor-modal, .message-avatar')) {
            const img = target as HTMLImageElement;
            if (img.src && !img.src.endsWith('.svg') && !img.classList.contains('codicon')) {
                e.preventDefault();
                e.stopPropagation();
                openSovereignZoom(img.src);
                return;
            }
        }
    });

    // Close zoom on overlay click
    document.getElementById('image-zoom-overlay')?.addEventListener('click', () => {
        closeSovereignZoom();
    });
    window.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
            const activeEl = document.activeElement;
            const isInsideEditor = activeEl && (
                activeEl.classList.contains('cm-content') || 
                activeEl.closest('.cm-editor') !== null ||
                activeEl.closest('.edit-overlay') !== null
            );

            if (isInsideEditor) {
                return;
            }

            e.preventDefault();
            const hudInput = document.getElementById('hud-search-input') as HTMLInputElement;
            if (hudInput) {
                hudInput.focus();
                hudInput.select();
            } else if (dom.searchBar) {
                dom.searchBar.style.display = 'flex';
                dom.searchInput.focus();
            }
        }
    });
        
    if (dom.fileInput) {
        dom.fileInput.addEventListener('change', async (e) => {
            const files = (e.target as HTMLInputElement).files;
            if (files && files.length > 0) {
            }
        });
    }

    /**
     * Shared Click Delegation Handler.
     * Processes interactions for BOTH Chat Messages and the Agent Plan Zone.
     */
    function handleGlobalClick(e: MouseEvent) {
        const target = e.target as HTMLElement;
        // --- GLOBAL COLLAPSE FROM BOTTOM DELEGATION ---
        const collapseBottomBtn = target.closest('.collapse-msg-bottom-btn') as HTMLElement;
        if (collapseBottomBtn) {
            e.preventDefault();
            e.stopPropagation();
            const wrapper = collapseBottomBtn.closest('.message-wrapper') as any;
            if (wrapper && typeof wrapper.toggleCollapse === 'function') {
                wrapper.toggleCollapse(true, true);
            }
            return;
        }
        // --- GLOBAL MESSAGE BUBBLE COPY DELEGATION ---
        const copyMsgBtn = target.closest('.copy-msg-btn') as HTMLButtonElement;
        if (copyMsgBtn) {
            e.preventDefault();
            e.stopPropagation();
            const wrapper = copyMsgBtn.closest('.message-wrapper') as HTMLElement;
            let textToCopy = "";
            if (wrapper) {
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
            }

            if (textToCopy) {
                vscode.postMessage({ command: 'copyToClipboard', text: textToCopy });
                const icon = copyMsgBtn.querySelector('i, .codicon');
                if (icon) {
                    const origClass = icon.className;
                    icon.className = 'codicon codicon-check';
                    setTimeout(() => { icon.className = origClass; }, 2000);
                }
            }
            return;
        }

        // --- HUD Dashboard Clicks ---
        const matrixTrigger = target.closest('.hud-action-trigger');
        if (matrixTrigger) {
            const action = (matrixTrigger as HTMLElement).dataset.action;
            e.preventDefault();
            e.stopPropagation();

            if (action === 'open-matrix') {
                import('./ui.js').then(ui => {
                    ui.renderWorkspaceMatrix();
                    const m = document.getElementById('workspace-matrix-modal');
                    if (m) {
                        m.style.display = 'flex';
                        m.classList.add('visible');
                    }
                });
            }
            return;
        }

        const refreshBtn = target.closest('#hud-quick-refresh-btn') || target.closest('#refresh-context-btn');
        if (refreshBtn) {
            e.preventDefault();
            e.stopPropagation();
            const icon = refreshBtn.querySelector('.codicon');
            if (icon) icon.classList.add('spin');
            const label = document.getElementById('token-count-label');
            if (label) {
                if (state.lastTokenMetrics && state.lastTokenMetrics.totalTokens > 0) {
                    const prevTotal = state.lastTokenMetrics.totalTokens.toLocaleString();
                    const prevSize = state.lastTokenMetrics.contextSize.toLocaleString();
                    label.textContent = `Tokens: ${prevTotal} / ${prevSize} (Rescanning...)`;
                } else {
                    label.textContent = 'Tokens: Rescanning...';
                }
            }
            vscode.postMessage({ command: 'calculateTokens', force: true });
            setTimeout(() => { if (icon) icon.classList.remove('spin'); }, 1200);
            return;
        }

        // --- HUD Selections Fast-Switch Dropdown ---
        const selectionsDropdown = target.closest('#hud-selections-dropdown') as HTMLSelectElement;
        if (selectionsDropdown) {
            e.stopPropagation();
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
                    // Trigger instant token recount
                    vscode.postMessage({ command: 'calculateTokens' });
                }
            };
            return;
        }

        // --- HUD TOOLBAR DELEGATION ---
        const hudBtn = target.closest('.persistent-hud .icon-btn, .persistent-hud .msg-action-btn');
        if (hudBtn) {
            if (typeof (window as any).isButtonThrottled === 'function' && (window as any).isButtonThrottled(200)) {
                e.preventDefault();
                e.stopPropagation();
                return;
            }
            e.preventDefault();
            e.stopPropagation(); // Prevents dashboard details from toggling
            const id = hudBtn.id;

            if (id === 'save-context-btn') {
                vscode.postMessage({ command: 'executeLollmsCommand', details: { command: 'saveContext', params: {} } });
            } else if (id === 'load-context-btn') {
                vscode.postMessage({ command: 'executeLollmsCommand', details: { command: 'loadContext', params: {} } });
            } else if (id === 'add-context-btn') {
                vscode.postMessage({ command: 'executeLollmsCommand', details: { command: 'addContext', params: {} } });
            } else if (id === 'reset-context-bubble-btn') {
                vscode.postMessage({ command: 'executeLollmsCommand', details: { command: 'resetContext', params: {} } });
            } else if (id === 'hud-copy-markdown-btn') {
                vscode.postMessage({ command: 'executeLollmsCommand', details: { command: 'lollms-vs-coder.copyDiscussionMarkdown' } });
            } else if (id === 'hud-export-html-btn') {
                vscode.postMessage({ command: 'executeLollmsCommand', details: { command: 'lollms-vs-coder.exportDiscussionHtml' } });
            } else if (id === 'view-usage-context-btn') {
                dom.usageModal.classList.add('visible');
                vscode.postMessage({ command: 'requestContextUsage' });
            } else if (id === 'edit-briefing-btn') {
                vscode.postMessage({ command: 'requestMissionBriefingUI' });
            } else if (id === 'add-file-context-btn') {
                vscode.postMessage({ command: 'requestAddFileToContext' });
            } else if (id === 'add-skill-context-btn') {
                vscode.postMessage({ command: 'importSkills' });
            } else if (id === 'add-tool-context-btn') {
                vscode.postMessage({ command: 'requestToolPicker' });
            } else if (id === 'add-diagram-context-btn') {
                vscode.postMessage({ command: 'requestAddDiagramToContext' });
            } else if (id === 'web-context-btn') {
                const modal = document.getElementById('web-modal');
                if (modal) {
                    modal.style.display = 'flex';
                    modal.classList.add('visible');
                }
            } else if (id === 'add-external-file-btn') {
                vscode.postMessage({ command: 'requestAddExternalFile' });
            }
            return;
        }

        // --- 0. Dashboard Export Handlers (CSP Safe) ---
        const mdBtn = target.closest('.export-audit-md-btn');
        if (mdBtn) {
            e.stopPropagation();
            vscode.postMessage({
                command: 'executeLollmsCommand',
                details: { command: 'lollms-vs-coder.exportAgentAuditMarkdown', params: [] }
            });
            return;
        }

        const htmlBtn = target.closest('.export-audit-html-btn');
        if (htmlBtn) {
            e.stopPropagation();
            vscode.postMessage({
                command: 'executeLollmsCommand',
                details: { command: 'lollms-vs-coder.exportAgentTimeline', params: [] }
            });
            return;
        }
        // --- Context Verifier: Blame Librarian Handler ---
        const blameBtn = target.closest('.blame-librarian-btn') as HTMLButtonElement;
        if (blameBtn) {
            e.preventDefault();
            e.stopPropagation();
            const filesRaw = blameBtn.dataset.files || '[]';
            let files: string[] = [];
            try {
                files = JSON.parse(decodeURIComponent(filesRaw));
            } catch {
                try { files = JSON.parse(filesRaw); } catch {}
            }
            blameBtn.disabled = true;
            blameBtn.innerHTML = '<span class="spinner"></span> Blaming Librarian...';
            vscode.postMessage({
                command: 'blameLibrarianForContext',
                files
            });
            return;
        }
        // --- 0.4. Form Radio Option Card Selection ---
        const radioCard = target.closest('.radio-option') as HTMLElement;
        if (radioCard && !target.closest('.lollms-form-submit-btn')) {
            const radioInput = radioCard.querySelector('input[type="radio"]') as HTMLInputElement;
            if (radioInput) {
                radioInput.checked = true;
                const groupName = radioCard.dataset.group || radioInput.name;
                const formBlock = radioCard.closest('.lollms-form-block');
                if (formBlock) {
                    formBlock.querySelectorAll('.radio-option').forEach((opt: any) => {
                        const optGroup = opt.dataset.group || opt.querySelector('input[type="radio"]')?.name;
                        if (optGroup === groupName) {
                            opt.classList.remove('selected');
                            opt.style.border = '1px solid var(--vscode-widget-border)';
                            opt.style.background = 'rgba(0, 0, 0, 0.15)';
                        }
                    });
                    radioCard.classList.add('selected');
                    radioCard.style.border = '1.5px solid var(--vscode-charts-blue)';
                    radioCard.style.background = 'rgba(0, 122, 204, 0.12)';
                }
            }
        }

        // --- 0.5. Form Submission (Supports multiple questions & multiple forms in one round) ---
        const sendRecordedBtn = target.closest('.send-recorded-forms-btn') as HTMLButtonElement;
        if (sendRecordedBtn) {
            e.preventDefault();
            e.stopPropagation();
            const msgWrapper = sendRecordedBtn.closest('.message-wrapper') as any;
            const pendingData = msgWrapper?._pendingFormAnswers;
            if (pendingData && Object.keys(pendingData).length > 0) {
                delete msgWrapper._pendingFormAnswers;
                sendRecordedBtn.remove();
                vscode.postMessage({
                    command: 'sendMessage',
                    message: {
                        id: 'form_response_' + Date.now(),
                        role: 'user',
                        content: `FORM_SUBMISSION:${JSON.stringify(pendingData)}`
                    }
                });
            }
            return;
        }

        const formBtn = target.closest('.lollms-form-submit-btn') as HTMLButtonElement;
        if (formBtn) {
            e.preventDefault();
            e.stopPropagation();

            if (formBtn.disabled || formBtn.dataset.submitting === 'true') {
                return;
            }

            const formBlock = formBtn.closest('.lollms-form-block') as HTMLElement;
            if (!formBlock) return;

            const questionLabelMap: Record<string, string> = {};
            formBlock.querySelectorAll('.form-question-block').forEach((qBlock: any) => {
                const qName = qBlock.dataset.questionName;
                const qLabel = qBlock.dataset.questionLabel;
                if (qName && qLabel) questionLabelMap[qName] = qLabel;
            });

            // Collect Data (evaluating each radio group independently)
            const data: Record<string, string> = {};
            const radios = Array.from(formBlock.querySelectorAll('input[type="radio"]')) as HTMLInputElement[];
            const radioByGroup = new Map<string, HTMLInputElement[]>();
            radios.forEach((input) => {
                const grp = input.name || 'decision';
                if (!radioByGroup.has(grp)) radioByGroup.set(grp, []);
                radioByGroup.get(grp)!.push(input);
            });

            radioByGroup.forEach((groupInputs, grpName) => {
                let chosen = groupInputs.find(r => r.checked);
                if (!chosen && groupInputs.length > 0) {
                    chosen = groupInputs[0];
                    chosen.checked = true;
                }
                if (chosen) {
                    const card = chosen.closest('.radio-option');
                    const labelText = card?.querySelector('.radio-label-title')?.textContent?.trim() || chosen.value;
                    data[grpName] = labelText;
                }
            });

            const textInputs = Array.from(formBlock.querySelectorAll('input:not([type="radio"]):not([type="checkbox"]):not([type="submit"]):not([type="button"]):not([type="hidden"]), textarea, select')) as (HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement)[];
            textInputs.forEach(input => { if (input.name) data[input.name] = input.value; });

            const checkboxes = Array.from(formBlock.querySelectorAll('input[type="checkbox"]')) as HTMLInputElement[];
            const checkboxGroups: Record<string, string[]> = {};
            checkboxes.forEach(input => {
                if (input.checked && input.name) {
                    if (!checkboxGroups[input.name]) checkboxGroups[input.name] = [];
                    const card = input.closest('.checkbox-option');
                    const cbTitle = card?.querySelector('.checkbox-label-title')?.textContent?.trim();
                    checkboxGroups[input.name].push(cbTitle || input.value || 'yes');
                }
            });
            Object.entries(checkboxGroups).forEach(([k, vals]) => {
                data[k] = vals.join(', ');
            });

            // If still empty (e.g. description-only form with no inputs), record a confirmation decision
            if (Object.keys(data).length === 0) {
                const descText = formBlock.querySelector('.form-description')?.textContent?.trim();
                data['choice'] = descText || "Approved";
            }

            // Lock immediately to prevent double submissions
            formBtn.disabled = true;
            formBtn.dataset.submitting = 'true';
            formBtn.innerHTML = '<span class="codicon codicon-loading spin"></span> Validating...';

            // Replace interactive form with a clean confirmed card in-place using printed question labels
            const esc = (s: string) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
            const confirmedSummary = Object.entries(data)
                .map(([k, v]) => `<strong>${esc(questionLabelMap[k] || k)}</strong>: <code>${esc(v)}</code>`)
                .join(' &middot; ');

            const msgWrapper = formBlock.closest('.message-wrapper') as any;
            const remainingForms = msgWrapper
                ? Array.from(msgWrapper.querySelectorAll('.lollms-form-block')).filter((el: any) => el !== formBlock) as HTMLElement[]
                : [];

            if (msgWrapper) {
                if (!msgWrapper._pendingFormAnswers) msgWrapper._pendingFormAnswers = {};
                Object.entries(data).forEach(([k, v]) => {
                    const existingKey = k in msgWrapper._pendingFormAnswers ? `${k}_${Object.keys(msgWrapper._pendingFormAnswers).length + 1}` : k;
                    msgWrapper._pendingFormAnswers[existingKey] = v;
                });
            }

            const confirmedCard = document.createElement('div');
            confirmedCard.className = 'form-confirmed-card';
            confirmedCard.style.cssText = 'padding: 8px 12px; margin: 8px 0; background: rgba(56, 142, 60, 0.1); border: 1px solid var(--vscode-charts-green); border-radius: 6px; font-size: 11px; color: var(--vscode-charts-green); display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;';

            if (remainingForms.length > 0) {
                confirmedCard.innerHTML = `
                    <span style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                        <i class="codicon codicon-check"></i>
                        <span>Recorded: ${confirmedSummary || 'Validated'} <em>(${remainingForms.length} more question block${remainingForms.length > 1 ? 's' : ''} below)</em></span>
                    </span>
                    <button type="button" class="code-action-btn secondary-btn send-recorded-forms-btn" style="height:20px; font-size:10px; padding:0 8px;">Send Now</button>
                `;
                formBlock.replaceWith(confirmedCard);
                remainingForms[0].scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                return;
            }

            const finalPayload = msgWrapper?._pendingFormAnswers ? { ...msgWrapper._pendingFormAnswers } : data;
            if (msgWrapper) delete msgWrapper._pendingFormAnswers;

            confirmedCard.innerHTML = `<span style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;"><i class="codicon codicon-check"></i> <span>Decision Confirmed: ${confirmedSummary || 'Validated'}</span></span>`;
            formBlock.replaceWith(confirmedCard);

            vscode.postMessage({
                command: 'sendMessage',
                message: { 
                    id: 'form_response_' + Date.now(),
                    role: 'user', 
                    content: `FORM_SUBMISSION:${JSON.stringify(finalPayload)}`
                }
            });
            return;
        }

        // 1. Granular Task Memory Bar Clicks (Inside Agent Cards)
        console.log(`[Lollms] Global Click detected on:`, target.className, target.tagName);

        // 1. Granular Task Memory Bar Clicks (Inside Agent Cards)
        const segment = target.closest('.brain-segment') as HTMLElement;
        if (segment) {
            e.stopPropagation();
            const type = segment.dataset.type;
            const card = segment.closest('.agent-card') as HTMLElement;

            // If it's the main Brain HUD (no card parent)
            if (!card && type) {
                vscode.postMessage({
                    command: 'executeLollmsCommand', 
                    details: { command: 'lollms-vs-coder.peekAgentBrain', params: type }
                });
                return;
            }

            const taskId = card?.dataset.taskId;
            if (!taskId) return;

            const renderArea = document.getElementById(`task-mem-render-${taskId}`);
            const body = renderArea?.querySelector('.task-memory-body');

            const plan = (window as any).lastPlan; 
            if (!plan) return;

            const task = plan.tasks.find((t: any) => t.id == taskId);

            if (renderArea && body && task) {
                // Toggle Logic
                if (renderArea.classList.contains('visible') && renderArea.dataset.lastType === type) {
                    renderArea.classList.remove('visible');
                } else {
                    renderArea.classList.add('visible');
                    renderArea.dataset.lastType = type;
                    let content = "";
                    if (type === 'thoughts' || type === 'scratchpad') {
                        content = `### Step Reasoning\n${task.description}`;
                    } else if (type === 'memory') {
                        const vars = JSON.stringify(task.memory_delta?.variables || {}, null, 2);
                        const discs = (task.memory_delta?.discoveries || []).map((d:string) => `• ${d}`).join('\n');
                        content = `### Variables Updated\n\`\`\`json\n${vars}\n\`\`\`\n\n### New Discoveries\n${discs || 'None'}`;
                    } else if (type === 'history') {
                        content = `### Tool Output\n\`\`\`\n${task.result || 'No output recorded.'}\n\`\`\``;
                    }
                    body.innerHTML = (window as any).DOMPurify.sanitize((window as any).marked.parse(content));
                }
            }
            return;
        }

        // 2. Token Progress Bar Segments (Top HUD)
        const tokenSeg = target.closest('.token-bar-segment') as HTMLElement;
        const legendItem = target.closest('.legend-item') as HTMLElement;
        const potentialTarget = tokenSeg || legendItem;

        if (potentialTarget) {
            e.stopPropagation();
            const type = potentialTarget.dataset.type || potentialTarget.getAttribute('data-type');
            if (type) {
                const cmdType = type === 'history' ? 'chat' : type;
                vscode.postMessage({
                    command: 'executeLollmsCommand', 
                    details: { command: 'lollms-vs-coder.viewFullContext', params: cmdType }
                });
            }
            return;
        }

        // 3. Close Button for Task Memory Areas
        const closeMemBtn = target.closest('.task-memory-header .codicon-close');
        if (closeMemBtn) {
            closeMemBtn.closest('.task-memory-render-area')?.classList.remove('visible');
            return;
        }

        // --- FILE REPAIR STUDIO ALERT BUTTON HANDLER ---
        const repairAlertBtn = target.closest('.file-repair-alert-btn') as HTMLElement;
        if (repairAlertBtn) {
            e.preventDefault();
            e.stopPropagation();
            const filePath = repairAlertBtn.getAttribute('data-filepath');
            const messageId = repairAlertBtn.getAttribute('data-message-id');
            const blockIdxStr = repairAlertBtn.getAttribute('data-block-index');
            const blockIndex = blockIdxStr ? parseInt(blockIdxStr, 10) : undefined;
            const blockId = repairAlertBtn.getAttribute('data-block-id');
            const errors = (repairAlertBtn as any)._errors || [];

            if (filePath) {
                import('./ui.js').then(ui => {
                    ui.openFileRepairStudio(filePath, errors, messageId || undefined, blockIndex, blockId || undefined);
                });
            }
            return;
        }

        // --- GOTO FILE BUTTON HANDLER ---
        const gotoBtn = target.closest('.goto-file-btn') as HTMLElement;
        if (gotoBtn) {
            e.preventDefault();
            e.stopPropagation();
            const parentBlock = gotoBtn.closest('.code-collapsible, .generation-block, details, .summary-lang-label');
            const pathInp = parentBlock?.querySelector('.path-editor-input') as HTMLInputElement;
            const pathDisplay = parentBlock?.querySelector('.path-display-label') as HTMLElement;
            const targetPath = pathInp?.value || pathDisplay?.textContent || "";
            if (targetPath) {
                vscode.postMessage({ command: 'openFile', path: targetPath.trim() });
            }
            return;
        }

        // --- INTERACTIVE FILE PATHS ---
        // Clicking anywhere on a file status row navigates directly to that file
        const applyRow = target.closest('.apply-row') as HTMLElement;
        if (applyRow && !target.closest('button')) {
            e.preventDefault();
            e.stopPropagation();
            const rowPathEl = applyRow.querySelector('.row-path');
            const rawPathText = rowPathEl ? rowPathEl.textContent || "" : "";
            // Clean out any helper text like "(Hunk 1)" or "(Definitions Only)"
            const cleanPath = rawPathText.split('(')[0].trim();
            if (cleanPath) {
                vscode.postMessage({ command: 'openFile', path: cleanPath });
            }
            return;
        }

        // Legacy handler for remaining UI buttons inside messages
        // Toggle Edit Params (Universal Task Editor)
        const editBtn = target.closest('.edit-params-btn') as HTMLButtonElement;
        if (editBtn) {
            e.stopPropagation();
            const card = editBtn.closest('.agent-card');
            const editor = card?.querySelector('.task-param-editor') as HTMLElement;
            if (editor) {
                editor.style.display = (editor.style.display === 'none' || !editor.style.display) ? 'flex' : 'none';
            }
            return;
        }
        // NEW: Handle Image Generation Button (CSP Safe)
        const genImgBtn = target.closest('.generate-image-btn') as HTMLButtonElement;
        if (genImgBtn) {
            e.stopPropagation();

            const block = genImgBtn.closest('.generation-block, .file-operation-block');
            const folderInp = block?.querySelector('.asset-folder-input') as HTMLInputElement;
            const nameInp = block?.querySelector('.asset-name-input') as HTMLInputElement;

            let finalPath = decodeURIComponent(genImgBtn.dataset.path || '');

            // 🚀 PATH RE-ASSEMBLY Logic:
            // This allows the user to manually change the "source_v2.png" to anything else in the UI
            if (folderInp && nameInp) {
                const folder = folderInp.value.trim().replace(/\/+$/, '');
                const name = nameInp.value.trim();
                finalPath = (folder === '.' || folder === '') ? name : `${folder}/${name}`;
            }

            genImgBtn.disabled = true;
            genImgBtn.innerHTML = '<div class="spinner"></div> Processing...';

            const pathsRaw = genImgBtn.dataset.paths;
            if (pathsRaw) {
                // This is an EDIT request
                vscode.postMessage({
                    command: 'runTool',
                    tool: 'edit_image_asset',
                    buttonId: genImgBtn.id, // Pass the ID for callback
                    params: {
                        paths: JSON.parse(pathsRaw),
                        prompt: decodeURIComponent(genImgBtn.dataset.prompt || ''),
                        output_path: finalPath
                    }
                });
            } else {
                // This is a NEW GENERATION request
                vscode.postMessage({
                    command: 'generateImage',
                    prompt: decodeURIComponent(genImgBtn.dataset.prompt || ''),
                    filePath: finalPath,
                    width: genImgBtn.dataset.width || '',
                    height: genImgBtn.dataset.height || '',
                    buttonId: genImgBtn.id
                });
            }
            return;
        }

        // Handle "Add Files to Context" Button (CSP Safe)
        const addFilesBtn = target.closest('.add-files-to-context-btn') as HTMLButtonElement;
        const repromptBtn = target.closest('.add-and-reprompt-btn') as HTMLButtonElement;

        if (addFilesBtn || repromptBtn) {
            e.stopPropagation();
            const btn = addFilesBtn || repromptBtn;
            const filesRaw = btn.dataset.files || '[]';
            const blockId = btn.dataset.blockId;
            const isReprompt = !!repromptBtn;

            try {
                const files = JSON.parse(filesRaw);
                btn.disabled = true;
                btn.innerHTML = '<div class="spinner"></div> Adding...';

                vscode.postMessage({
                    command: 'addFilesToContext',
                    files: files,
                    blockId: blockId,
                    reprompt: isReprompt
                });
            } catch (err) {
                console.error("Failed to parse file list from button:", err);
            }
            return;
        }

        const copyFilesBtn = target.closest('.copy-files-to-clipboard-btn') as HTMLButtonElement;
        if (copyFilesBtn) {
            e.stopPropagation();
            const filesRaw = copyFilesBtn.dataset.files || '[]';
            try {
                const files = JSON.parse(filesRaw);
                vscode.postMessage({
                    command: 'copyFilesToClipboard',
                    files: files
                });

                // Immediate visual feedback
                const originalHtml = copyFilesBtn.innerHTML;
                copyFilesBtn.innerHTML = '<span class="codicon codicon-check"></span> Copied!';
                copyFilesBtn.classList.add('success');
                setTimeout(() => {
                    copyFilesBtn.innerHTML = originalHtml;
                    copyFilesBtn.classList.remove('success');
                }, 2000);
            } catch (err) {
                console.error("Failed to parse file list for clipboard:", err);
            }
            return;
        }

        const copyAllTurnBtn = target.closest('.copy-all-turn-btn, .copy-all-turn-context-btn') as HTMLButtonElement;
        if (copyAllTurnBtn) {
            e.stopPropagation();
            const msgId = copyAllTurnBtn.dataset.messageId;
            const wrapper = msgId ? document.querySelector(`.message-wrapper[data-message-id='${msgId}']`) : copyAllTurnBtn.closest('.message-wrapper');

            const allFiles: string[] = [];
            const searchScope = wrapper || document.getElementById('chat-messages-container') || document.body;
            searchScope.querySelectorAll('.context-expansion-block').forEach((block: any) => {
                try {
                    const bFiles = JSON.parse(block.dataset.files || '[]');
                    if (Array.isArray(bFiles)) {
                        bFiles.forEach((f: string) => {
                            if (f && !allFiles.includes(f)) allFiles.push(f);
                        });
                    }
                } catch {}
            });

            if (allFiles.length === 0 && copyAllTurnBtn.dataset.files) {
                try {
                    const fallback = JSON.parse(decodeURIComponent(copyAllTurnBtn.dataset.files));
                    if (Array.isArray(fallback)) {
                        fallback.forEach((f: string) => { if (f && !allFiles.includes(f)) allFiles.push(f); });
                    }
                } catch {}
            }

            if (allFiles.length > 0) {
                vscode.postMessage({
                    command: 'copyFilesToClipboard',
                    files: allFiles
                });

                const origHtml = copyAllTurnBtn.innerHTML;
                copyAllTurnBtn.classList.add('success');
                copyAllTurnBtn.innerHTML = `<span class="codicon codicon-check"></span> Copied All (${allFiles.length})!`;
                setTimeout(() => {
                    copyAllTurnBtn.classList.remove('success');
                    copyAllTurnBtn.innerHTML = origHtml;
                }, 2000);
            }
            return;
        }

        // Handle File Deletion (Single)
        const delSingleBtn = target.closest('.delete-single-btn') as HTMLButtonElement;
        if (delSingleBtn) {
            e.stopPropagation();
            const path = delSingleBtn.dataset.path;
            const rowId = delSingleBtn.dataset.rowId;
            
            vscode.postMessage({ command: 'deleteFile', filePaths: path });
            
            delSingleBtn.disabled = true;
            delSingleBtn.textContent = 'Deleted';
            const row = document.getElementById(rowId!);
            if (row) {
                row.style.color = 'var(--vscode-errorForeground)';
                row.style.opacity = '0.7';
            }
            return;
        }

        // Handle clicking a file path in an expansion block to open it
        const expansionItem = target.closest('.expansion-file-item') as HTMLElement;
        if (expansionItem && !target.closest('button')) {
            e.stopPropagation();
            // The path is in the second span
            const pathSpan = expansionItem.querySelector('span:last-child');
            const filePath = pathSpan?.textContent?.trim();
            if (filePath) {
                vscode.postMessage({ command: 'openFile', path: filePath });
            }
            return;
        }

        // Handle File Deletion (All)
        const delAllBtn = target.closest('.delete-all-btn') as HTMLButtonElement;
        if (delAllBtn) {
            e.stopPropagation();
            const paths = delAllBtn.dataset.paths;
            const blockId = delAllBtn.dataset.blockId;

            vscode.postMessage({ command: 'deleteFile', filePaths: paths });

            delAllBtn.disabled = true;
            delAllBtn.innerHTML = '<span class="codicon codicon-check"></span> All Files Deleted';
            
            // Update the visual state of all individual rows in this block
            const container = document.getElementById(blockId!);
            if (container) {
                const items = container.querySelectorAll('.expansion-file-item');
                items.forEach((row: any) => {
                    row.style.color = 'var(--vscode-errorForeground)';
                    row.style.opacity = '0.7';
                    const btn = row.querySelector('button');
                    if (btn) {
                        btn.disabled = true;
                        btn.textContent = 'Deleted';
                    }
                });
            }
            return;
        }

        // Handle File Move / Prune Actions
        const fileOpBtn = target.closest('.file-op-action-btn') as HTMLButtonElement;
        if (fileOpBtn) {
            e.stopPropagation();
            const command = fileOpBtn.dataset.command;
            const payloadRaw = fileOpBtn.dataset.payload || '{}';

            try {
                const payload = JSON.parse(payloadRaw);
                vscode.postMessage({ command, ...payload });

                fileOpBtn.disabled = true;
                fileOpBtn.innerHTML = '<span class="codicon codicon-sync spin"></span> Applying changes...';
            } catch (err) {
                console.error("Failed to parse file operation payload:", err);
            }
            return;
        }

        // Handle Manual Memory Sync
        const syncMemBtn = target.closest('.sync-memory-btn') as HTMLButtonElement;
        if (syncMemBtn) {
            e.stopPropagation();
            const { action, id, title, content, importance } = syncMemBtn.dataset;
            
            syncMemBtn.disabled = true;
            syncMemBtn.innerHTML = '<i class="codicon codicon-loading spin"></i>';

            vscode.postMessage({
                command: 'executeLollmsCommand',
                details: {
                    command: 'lollms-vs-coder.applyMemoryTag',
                    params: { 
                        action, 
                        id, 
                        title: decodeURIComponent(title || ''), 
                        content: decodeURIComponent(content || ''),
                        importance: parseFloat(importance || "1.0")
                    }
                }
            });

            setTimeout(() => {
                syncMemBtn.disabled = false;
                syncMemBtn.innerHTML = '<i class="codicon codicon-check"></i>';
                setTimeout(() => { syncMemBtn.innerHTML = '<i class="codicon codicon-sync"></i>'; }, 2000);
            }, 1000);
            return;
        }

        // Infer Prompt Button
        const inferPromptBtn = target.closest('.infer-prompt-btn') as HTMLButtonElement;
        if (inferPromptBtn) {
            e.stopPropagation();
            const msgId = inferPromptBtn.dataset.messageId;
            if (msgId) {
                inferPromptBtn.disabled = true;
                inferPromptBtn.innerHTML = '<div class="spinner"></div> Inferring...';
                vscode.postMessage({ command: 'inferPrompt', messageId: msgId });
            }
            return;
        }


        // Copy Asset Path
        const copyPathBtn = target.closest('.copy-asset-path-btn') as HTMLButtonElement;
        if (copyPathBtn) {
            e.stopPropagation();
            vscode.postMessage({ command: 'copyToClipboard', text: copyPathBtn.dataset.path });
            return;
        }

        // Save Asset As (Binary)
        const saveAssetBtn = target.closest('.save-asset-as-btn') as HTMLButtonElement;
        if (saveAssetBtn) {
            e.stopPropagation();
            vscode.postMessage({ command: 'executeLollmsCommand', details: { 
                command: 'lollms-vs-coder.saveAssetAs', 
                params: { path: saveAssetBtn.dataset.path } 
            }});
            return;
        }

        // Edit Asset (Internal Image Editor)
        const editAssetBtn = target.closest('.edit-asset-btn') as HTMLButtonElement;
        if (editAssetBtn) {
            e.stopPropagation();
            const container = document.getElementById(editAssetBtn.dataset.targetId || '');
            const img = container?.querySelector('img');
            if (img && typeof (window as any).openImageEditorFromData === 'function') {
                (window as any).openImageEditorFromData(img.src, editAssetBtn.dataset.path || 'edit.png');
            } else {
                vscode.postMessage({ command: 'showError', message: 'Asset not loaded or ready for editing.' });
            }
            return;
        }

        // Set Breakpoint
        const bpBtn = target.closest('.set-breakpoint-btn') as HTMLButtonElement;
        if (bpBtn) {
            e.stopPropagation();
            const filePath = bpBtn.dataset.path;
            const line = parseInt(bpBtn.dataset.line || "0", 10);

            if (filePath && line > 0) {
                vscode.postMessage({ 
                    command: 'executeLollmsCommand', 
                    details: { command: 'lollms-vs-coder.setBreakpoint', params: [filePath, line] }
                });
                bpBtn.disabled = true;
                bpBtn.innerHTML = '<span class="codicon codicon-check"></span> Active';
                bpBtn.classList.replace('apply-btn', 'applied');
            }
            return;
        }

        // Plan Level AI Fix
        const planFixAiBtn = target.closest('.plan-fix-ai-btn') as HTMLButtonElement;
        if (planFixAiBtn) {
            e.stopPropagation();
            const taskId = planFixAiBtn.dataset.taskId;
            const filePath = planFixAiBtn.dataset.filePath;
            if (taskId && filePath) {
                planFixAiBtn.disabled = true;
                planFixAiBtn.innerHTML = '<div class="spinner"></div> Fixing...';
                vscode.postMessage({ 
                    command: 'replaceCode', 
                    filePath: filePath, 
                    content: "REPAIR_REQUESTED", 
                    messageId: "agent_plan", 
                    blockIndex: parseInt(taskId, 10),
                    options: { silent: true }
                });
            }
            return;
        }

        // Plan Level Manual Stitch (Raw Modal)
        const planManualFixBtn = target.closest('.plan-manual-fix-btn') as HTMLButtonElement;
        if (planManualFixBtn) {
            e.stopPropagation();
            const taskId = planManualFixBtn.dataset.taskId;
            const filePath = planManualFixBtn.dataset.filePath;
            const rawCode = decodeURIComponent(planManualFixBtn.dataset.rawCode || '');
            if (taskId && filePath && rawCode) {
                openRawCodeModal(
                    "agent_plan",
                    parseInt(taskId, 10),
                    filePath,
                    rawCode,
                    0
                );
            }
            return;
        }

        // Copy Search and Hunk Actions
        const rowManualStitchBtn = target.closest('.row-manual-stitch-btn') as HTMLButtonElement;
        if (rowManualStitchBtn) {
            e.stopPropagation();
            const card = rowManualStitchBtn.closest('.apply-row') as HTMLElement;
            const wrapper = rowManualStitchBtn.closest('.message-wrapper') as HTMLElement;
            if (card && wrapper) {
                const filePath = card.querySelector('.row-path')?.textContent?.split('(')[0].trim() || "";
                const messageId = wrapper.dataset.messageId || "";
                const blockIndex = parseInt(card.dataset.blockIndex || "0", 10);
                const hunkIndex = card.dataset.hunkIndex !== undefined ? parseInt(card.dataset.hunkIndex, 10) : 0;

                // Retrieve the raw code from the corresponding block element on the page
                const blockEl = (wrapper.querySelector(`.file-mutation-card[data-block-index='${blockIndex}'], details[id='block-${messageId}-${blockIndex}']`)) as HTMLElement;
                const rawCode = blockEl ? (blockEl.dataset.rawCode ? decodeURIComponent(blockEl.dataset.rawCode) : (blockEl.textContent || "")) : "";

                if (filePath && rawCode) {
                    openRawCodeModal(messageId, blockIndex, filePath, rawCode, hunkIndex, blockEl?.id);
                }
            }
            return;
        }

        // Task Approval
        const approveBtn = target.closest('.approve-task-btn') as HTMLButtonElement;
        if (approveBtn) {
            e.stopPropagation();
            const taskId = approveBtn.dataset.taskId;
            const alwaysAllowCheck = document.getElementById(`always-allow-${taskId}`) as HTMLInputElement;
            const alwaysAllow = alwaysAllowCheck ? alwaysAllowCheck.checked : false;

            approveBtn.disabled = true;
            approveBtn.innerHTML = '<div class="spinner"></div> Running...';
            vscode.postMessage({ 
                command: 'runAgent', 
                taskId: taskId, 
                objective: 'CONTINUE_AFTER_APPROVAL',
                alwaysAllow: alwaysAllow 
            });
            return;
        }

        // Tool Bug Reporting
        const reportBugBtn = target.closest('.report-tool-bug-btn') as HTMLButtonElement;
        if (reportBugBtn) {
            e.stopPropagation();
            const action = reportBugBtn.dataset.action;
            const error = decodeURIComponent(reportBugBtn.dataset.error || "");
            const stack = decodeURIComponent(reportBugBtn.dataset.stack || "");
            const version = state.extensionVersion || "unknown";

            const reportMarkdown = `### 🐞 LoLLMs Tool Bug Report
        **Tool**: \`${action}\`
        **Extension Version**: \`${version}\`
        **Error**: \`${error}\`

        **Stack Trace**:
        \`\`\`
        ${stack}
        \`\`\``;

            // 1. Copy to clipboard for easy Discord pasting
            vscode.postMessage({ command: 'copyToClipboard', text: reportMarkdown });

            // 2. Open GitHub Issue link with pre-filled body
            const body = encodeURIComponent(reportMarkdown);
            const githubUrl = `https://github.com/ParisNeo/lollms-vs-coder/issues/new?title=[Tool Bug] ${action}: ${error.substring(0, 50)}&body=${body}`;

            // Explicitly notify user about clipboard
            vscode.postMessage({ 
                command: 'executeLollmsCommand', 
                details: { 
                    command: 'vscode.open', 
                    params: [githubUrl] 
                } 
            });

            vscode.postMessage({ 
                command: 'showWarning', 
                message: "Bug report data copied to clipboard. You can paste it into Discord or the GitHub issue that just opened." 
            });
            return;
        }

        // Save & Retry Params
        const saveRetryBtn = target.closest('.save-retry-params-btn') as HTMLButtonElement;
        if (saveRetryBtn) {
            e.stopPropagation();
            const taskIdStr = saveRetryBtn.dataset.taskId;
            if (!taskIdStr) return;

            const textArea = document.getElementById(`edit-params-text-${taskIdStr}`) as HTMLTextAreaElement;
            if (textArea) {
                try {
                    const newParams = JSON.parse(textArea.value);
                    vscode.postMessage({ 
                        command: 'editAndRetryAgentTask', 
                        taskId: taskIdStr,
                        params: newParams 
                    });
                    
                    saveRetryBtn.disabled = true;
                    saveRetryBtn.innerHTML = '<span class="codicon codicon-sync spin"></span> Running...';
                } catch (err) {
                    vscode.postMessage({ command: 'showError', message: 'Invalid JSON parameters. Please check your syntax.' });
                }
            }
            return;
        }

        const skillFileBtn = target.closest('.save-skill-file-btn') as HTMLButtonElement;
        if (skillFileBtn) {
            const content = skillFileBtn.dataset.content || '';
            const title = skillFileBtn.dataset.title || '';
            const desc = skillFileBtn.dataset.description || '';
            const cat = skillFileBtn.dataset.category || '';
            
            vscode.postMessage({ 
                command: 'saveSkillToFile', 
                skillData: { 
                    name: decodeURIComponent(title), 
                    description: decodeURIComponent(desc), 
                    content: decodeURIComponent(content), 
                    category: decodeURIComponent(cat) 
                } 
            });
            return;
        }

        const skillBtn = target.closest('.save-skill-btn') as HTMLButtonElement;
        if (skillBtn) {
            const content = skillBtn.dataset.content || '';
            const scope = skillBtn.dataset.scope as 'global' | 'local';
            const title = skillBtn.dataset.title || '';
            const desc = skillBtn.dataset.description || '';
            const cat = skillBtn.dataset.category || '';
            
            // Call the globally defined handler in main.ts
            if (typeof (window as any).saveSkill === 'function') {
                (window as any).saveSkill(content, scope, title, desc, cat);
                
                // Provide immediate visual feedback
                const originalHtml = skillBtn.innerHTML;
                skillBtn.disabled = true;
                skillBtn.classList.add('success');
                skillBtn.innerHTML = '<span class="codicon codicon-check"></span> Saved';
                
                setTimeout(() => {
                    skillBtn.innerHTML = originalHtml;
                    skillBtn.classList.remove('success');
                    skillBtn.disabled = false;
                }, 2000);
            }
        }
    }
}