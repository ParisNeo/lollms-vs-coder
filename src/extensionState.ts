import * as vscode from 'vscode';
import { Logger } from './logger';
import * as fs from 'fs';
import * as path from 'path';

export let pythonApi: any = null; 
export let lollmsExecutionTerminal: vscode.Terminal | null = null;


export const debugStateManager = {
    _onDidStop: new vscode.EventEmitter<any>(),
    get onDidStop(): vscode.Event<any> { return this._onDidStop.event; },
    lastState: null as any,
    setStoppedState(state: any) {
        this.lastState = state;
        this._onDidStop.fire(state);
    },
    clearState() {
        this.lastState = null;
    }
};

export const debugErrorManager = {
    _onDidChange: new vscode.EventEmitter<void>(),
    get onDidChange(): vscode.Event<void> { return this._onDidChange.event; },
    lastError: null as { 
        message: string, 
        stack?: string, 
        filePath?: vscode.Uri, 
        line?: number,
        locals?: string // Added to store runtime variable state
    } | null,
    
    setError(message: string, stack?: string, filePath?: vscode.Uri, line?: number, locals?: string) {
        this.lastError = { message, stack, filePath, line, locals };
        vscode.commands.executeCommand('setContext', 'lollms:hasDebugError', true);
        this._onDidChange.fire();
        Logger.info(`Debug error captured: ${message}`, { stack, filePath, line });
    },

    clearError() {
        if (this.lastError === null) return;
        this.lastError = null;
        vscode.commands.executeCommand('setContext', 'lollms:hasDebugError', false);
        this._onDidChange.fire();
    }
};

export function setPythonApi(api: any) {
    pythonApi = api;
}

export function setTerminal(terminal: vscode.Terminal) {
    lollmsExecutionTerminal = terminal;
}

export function disposeTerminal() {
    if (lollmsExecutionTerminal) {
        lollmsExecutionTerminal.dispose();
        lollmsExecutionTerminal = null;
    }
}

/**
 * Executes a command in a visible VS Code terminal via the Task API.
 * Handles PowerShell, CMD, and various Unix shells (Bash, Zsh, Fish).
 */
import { spawn } from 'child_process';


export async function runCommandInTerminal(
    command: string, 
    cwd: string, 
    taskName: string, 
    signal?: AbortSignal,
    options?: { 
        shell?: 'powershell' | 'cmd' | 'bash' | 'zsh' | 'fish',
        timeoutMs?: number,
        stealth?: boolean // NEW: Bypass VS Code Terminal UI
    }
): Promise<{ success: boolean, output: string }> {
    // 1. STEALTH MODE: Use raw child_process for background tasks
    // This bypasses the VS Code Task system entirely, preventing terminal-related crashes.
    if (options?.stealth) {
        return new Promise((resolve) => {
            const isWin = process.platform === 'win32';
            const shell = isWin ? 'powershell.exe' : '/bin/bash';
            const shellArgs = isWin ? ['-NoProfile', '-Command', command] : ['-c', command];
            
            // Force UTF-8 in the child interpreter so emoji / non-ASCII never crash on Windows cp1252.
            const child = spawn(shell, shellArgs, {
                cwd,
                env: {
                    ...process.env,
                    PYTHONIOENCODING: 'utf-8',
                    PYTHONUTF8: '1',
                    LANG: 'en_US.UTF-8',
                    LC_ALL: 'en_US.UTF-8'
                }
            });
            let output = "";
            
            child.stdout.on('data', (data) => output += data.toString());
            child.stderr.on('data', (data) => output += data.toString());
            
            child.on('close', (code) => {
                resolve({ success: code === 0, output: output.trim() || "[No output]" });
            });

            if (signal) {
                signal.addEventListener('abort', () => child.kill());
            }
        });
    }

    // 2. STANDARD MODE (Original Task-based Logic)
    return new Promise(async (resolve) => {
        const outputDir = path.join(cwd, '.lollms');
        // Ensure the directory is clean and exists before every run
        if (!fs.existsSync(outputDir)) {
            try { fs.mkdirSync(outputDir, { recursive: true }); } catch (e) {
                return resolve({ success: false, output: `Failed to create output directory .lollms: ${e}` });
            }
        }

        // Generate a unique ID for this specific execution to prevent race conditions in parallel tasks
        const executionId = Math.random().toString(36).substring(2, 10);
        const outputFile = path.join(outputDir, `output_${executionId}.txt`);
        const exitCodeFile = path.join(outputDir, `exit_code_${executionId}.txt`);
        
        // Relative paths from cwd for use in the shell command
        const relOutputFile = `.lollms/output_${executionId}.txt`;
        const relExitCodeFile = `.lollms/exit_code_${executionId}.txt`;

        if (fs.existsSync(outputFile)) { try { fs.unlinkSync(outputFile); } catch(e) {} }
        if (fs.existsSync(exitCodeFile)) { try { fs.unlinkSync(exitCodeFile); } catch(e) {} }

        const isWin = process.platform === 'win32';
        let execution: vscode.ShellExecution;

        // Load .env variables dynamically and FORCE UTF-8 for Python/System
        let envVars: Record<string, string> = {
            "PYTHONIOENCODING": "utf-8",
            "PYTHONUTF8": "1",
            "LANG": "en_US.UTF-8"
        };
        try {
            const envPath = path.join(cwd, '.lollms', '.env');
            const content = await fs.readFileSync(envPath, 'utf8');
            content.split('\n').forEach(line => {
                const [k, ...v] = line.split('=');
                if (k) envVars[k.trim()] = v.join('=').trim();
            });
        } catch {}

        let sanitizedCommand = command;
        if (isWin) {
            sanitizedCommand = sanitizedCommand.replace(/(?<![\w.-])curl(?![\w.-])/g, 'curl.exe');
        }

        let batFileToCleanup: string | null = null;

        if (isWin) {
            // Use absolute paths for everything to prevent "Path not found" errors
            const batFile = path.resolve(outputDir, `run_${executionId}.bat`);
            const absOutputFile = path.resolve(outputFile);
            const absExitCodeFile = path.resolve(exitCodeFile);

            const envSetters = Object.entries(envVars).map(([k, v]) => `set "${k}=${v}"`).join('\n');
            const drive = cwd.substring(0, 2);

            // --- FIXED: Windows Encoding & Execution Hygiene ---
            const batContent = `@echo off\nchcp 65001 >nul\n${drive}\ncd "${cwd}"\n${envSetters}\n${sanitizedCommand}\n`;
            fs.writeFileSync(batFile, batContent);
            batFileToCleanup = batFile;

            const utf8Setup = `[Console]::InputEncoding = [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8;`;

            // --- FIXED: Quoting Logic for PowerShell ---
            // Use single quotes for the internal path to avoid breaking the outer double-quoted -Command string.
            const psCommand = `${utf8Setup} & { cmd /c '${batFile}' } *>&1 | Out-File -FilePath '${absOutputFile}' -Encoding utf8; $LASTEXITCODE | Out-File -FilePath '${absExitCodeFile}' -Encoding utf8`;

            execution = new vscode.ShellExecution("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", psCommand], { cwd });
        } else {
            const targetShell = options?.shell || 'bash';
            const shCommand = `export LANG=en_US.UTF-8; export FORCE_COLOR=1; export TERM=xterm-256color; export CLICOLOR_FORCE=1; (${sanitizedCommand}) 2>&1 | tee "${relOutputFile}"; echo $? > "${relExitCodeFile}"`;
            execution = new vscode.ShellExecution(targetShell, ["-c", shCommand], { cwd });
        }

        const task = new vscode.Task(
            { type: 'lollms-execution' },
            vscode.TaskScope.Workspace,
            taskName,
            'Lollms',
            execution
        );

        task.presentationOptions = {
            reveal: vscode.TaskRevealKind.Always, // Ensure terminal is shown
            focus: true,                         // Focus the terminal so user sees the command
            panel: vscode.TaskPanelKind.Dedicated,
            showReuseMessage: false,
            clear: true                          // Clear previous output for clarity
        };

        let executionTask: vscode.TaskExecution | undefined;
        
        // 1. Register listener BEFORE executing to ensure we don't miss fast processes
        const disposable = vscode.tasks.onDidEndTaskProcess(e => {
            if (executionTask && e.execution === executionTask) {
                disposable.dispose();
                // NEW: Polling Retry Loop for Windows File Latency
                const readOutputWithRetry = async (attempts = 5) => {
                    for (let i = 0; i < attempts; i++) {
                        if (fs.existsSync(outputFile)) {
                            try {
                                const stats = fs.statSync(outputFile);
                                // Ensure file isn't empty or still being written (lock check)
                                if (stats.size > 0) return fs.readFileSync(outputFile);
                            } catch (e) {
                                // File locked, wait and retry
                            }
                        }
                        await new Promise(r => setTimeout(r, 400));
                    }
                    return null;
                };

                // Wait for the OS to finalize the file write before reading
                setTimeout(async () => {
                    let buffer: Buffer | null = null;
                    let retries = 5;

                    while (retries > 0) {
                        if (fs.existsSync(outputFile)) {
                            try {
                                buffer = fs.readFileSync(outputFile);
                                if (buffer.length > 0) break;
                            } catch (e) { /* Locked */ }
                        }
                        await new Promise(r => setTimeout(r, 300));
                        retries--;
                    }

                    let output = "";
                    let success = e.exitCode === 0; 
                    try {
                        if (buffer) {
                            const stats = fs.statSync(outputFile);

                            // Resilient Decoding
                            if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
                                output = buffer.toString('utf16le');
                            } else if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
                                output = buffer.swap16().toString('utf16le');
                            } else {
                                const decoder = new TextDecoder('utf-8', { fatal: false });
                                output = decoder.decode(buffer);
                            }

                            output = output.replace(/^\uFEFF/, '').replace(/\0/g, '');

                            if (output.trim() === '') {
                                output = "[Command completed with no output]";
                            } else {
                                // METADATA INJECTION: Inform the agent of the exact payload size
                                // to stop it from hallucinating that it's truncated.
                                output = `[EXECUTION PAYLOAD: ${stats.size} bytes]\n${output}`;
                            }
                        } else {
                            output = "[OS ERROR: Output capture file missing. The process may have been terminated by the OS or Anti-Virus.]";
                            success = false; 
                        }
                    } catch (err) {
                        output = `[Extension Error] Failed to read terminal output: ${err}`;
                        success = false;
                    }
                    // Cleanup: Remove the temporary files immediately after reading
                    try {
                        if (fs.existsSync(outputFile)) fs.unlinkSync(outputFile);
                        if (fs.existsSync(exitCodeFile)) fs.unlinkSync(exitCodeFile);
                        if (batFileToCleanup && fs.existsSync(batFileToCleanup)) fs.unlinkSync(batFileToCleanup);
                    } catch (e: any) {
                        Logger.warn(`Failed to cleanup temp terminal files: ${e.message}`);
                    }

                    // Strip ANSI codes from the output before returning to the AI agent
                    const { stripAnsiCodes } = require('./utils');
                    resolve({ success, output: stripAnsiCodes(output) });
                    }, 500); // Trigger timeout
            }
        });

        try {
            executionTask = await vscode.tasks.executeTask(task);

            // If the task failed to even start (invalid shell, missing binary)
            if (!executionTask) {
                return resolve({ success: false, output: "OS ERROR: Task execution failed to initialize. Verify your terminal settings." });
            }

            if (signal) {
                signal.addEventListener('abort', () => {
                    executionTask?.terminate();
                    disposable.dispose();
                    resolve({ success: false, output: "Execution cancelled by user." });
                });
            }

            // 2. Safety Timeout: Configurable by the Agent. Default to 120s if not specified.
            const timeoutDuration = options?.timeoutMs || 120000;
            setTimeout(() => {
                if (executionTask) {
                    executionTask.terminate();
                    disposable.dispose();
                    const seconds = Math.floor(timeoutDuration / 1000);
                    resolve({ success: false, output: `TIMEOUT: Command took longer than ${seconds}s and was terminated. Hint: Increase the 'timeout_s' parameter for heavy tasks.` });
                }
            }, timeoutDuration);

        } catch (err: any) {
            disposable.dispose();
            resolve({ success: false, output: `Task execution failed: ${err.message}` });
        }
    });
}
