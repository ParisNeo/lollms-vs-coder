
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

import { spawn } from 'child_process';

/** Escape a value for safe embedding inside a PowerShell single-quoted string. */
function escapePowerShellSingleQuoted(value: string): string {
    return value.replace(/'/g, "''");
}

/**
 * Encode a PowerShell script (UTF-16LE → base64) so that it is passed via
 * `-EncodedCommand`. This sidesteps ALL argv / CreateProcess quoting rules,
 * which are the root cause of the classic "PowerShell quoting hell" on
 * Windows (single quotes, `&`, `|`, `$`, `%`, `(`, `)`, newlines, ...).
 */
function encodeForPowerShell(script: string): string {
    return Buffer.from(script, 'utf16le').toString('base64');
}

/**
 * Executes a command in a visible VS Code terminal via the Task API.
 * Handles PowerShell, CMD, and various Unix shells (Bash, Zsh, Fish).
 *
 * Windows strategy (robust against quoting):
 *   1. Write the command payload into a `.ps1` / `.bat` file (verbatim, no
 *      re-parsing by cmd.exe or argv).
 *   2. Wrap the file in a short outer PowerShell script that redirects all
 *      streams (`*>&1`) to the output file and propagates the real exit code
 *      via `exit $LASTEXITCODE`.
 *   3. Invoke `powershell.exe -EncodedCommand <base64>` so the wrapper itself
 *      cannot be corrupted by argv escaping.
 */
export async function runCommandInTerminal(
    command: string, 
    cwd: string, 
    taskName: string, 
    signal?: AbortSignal,
    options?: { 
        shell?: 'powershell' | 'cmd' | 'bash' | 'zsh' | 'fish',
        timeoutMs?: number,
        stealth?: boolean
    }
): Promise<{ success: boolean, output: string }> {
    // ---------------------------------------------------------------
    // STEALTH MODE: raw child_process (no terminal, no VS Code Task API)
    // ---------------------------------------------------------------
    if (options?.stealth) {
        return new Promise((resolve) => {
            const isWin = process.platform === 'win32';
            
            // Bulletproof quoting: use -EncodedCommand on Windows so that
            // the entire command string is base64-wrapped (UTF-16LE) and
            // NEVER goes through argv / CreateProcess quoting rules.
            let shell: string;
            let shellArgs: string[];
            if (isWin) {
                shell = 'powershell.exe';
                shellArgs = [
                    '-NoProfile',
                    '-NonInteractive',
                    '-ExecutionPolicy', 'Bypass',
                    '-EncodedCommand', encodeForPowerShell(command)
                ];
            } else {
                shell = '/bin/bash';
                shellArgs = ['-c', command];
            }
            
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
            let settled = false;
            const finish = (success: boolean, out: string) => {
                if (settled) return;
                settled = true;
                resolve({ success, output: out.trim() || "[No output]" });
            };
            
            child.stdout?.on('data', (data) => output += data.toString());
            child.stderr?.on('data', (data) => output += data.toString());
            
            // Guard against silent hangs if spawn fails (missing binary, EACCES, ...)
            child.on('error', (err) => {
                finish(false, `[SPAWN ERROR] ${err.message}`);
            });
            child.on('close', (code) => {
                finish(code === 0, output);
            });

            if (signal) {
                signal.addEventListener('abort', () => {
                    if (!child.killed) {
                        try { child.kill(); } catch {}
                    }
                });
            }
        });
    }

    // ---------------------------------------------------------------
    // STANDARD MODE: visible VS Code Task (with output capture)
    // ---------------------------------------------------------------
    return new Promise(async (resolve) => {
        const outputDir = path.join(cwd, '.lollms');
        // Ensure the directory is clean and exists before every run
        if (!fs.existsSync(outputDir)) {
            try { fs.mkdirSync(outputDir, { recursive: true }); } catch (e) {
                return resolve({ success: false, output: `Failed to create output directory .lollms: ${e}` });
            }
        }

        // Unique ID per execution to avoid cross-task races
        const executionId = Math.random().toString(36).substring(2, 10);
        const outputFile = path.join(outputDir, `output_${executionId}.txt`);

        if (fs.existsSync(outputFile)) {
            try { fs.unlinkSync(outputFile); } catch(e) {}
        }

        const isWin = process.platform === 'win32';
        let execution: vscode.ShellExecution;

        // Load .env variables dynamically and FORCE UTF-8 for Python/System
        const envVars: Record<string, string> = {
            "PYTHONIOENCODING": "utf-8",
            "PYTHONUTF8": "1",
            "LANG": "en_US.UTF-8"
        };
        try {
            const envPath = path.join(cwd, '.lollms', '.env');
            const content = fs.readFileSync(envPath, 'utf8');
            content.split('\n').forEach(line => {
                const [k, ...v] = line.split('=');
                if (k) envVars[k.trim()] = v.join('=').trim();
            });
        } catch {}

        let sanitizedCommand = command;
        if (isWin) {
            // Never let PowerShell's `curl` alias shadow the real curl.exe
            sanitizedCommand = sanitizedCommand.replace(/(?<![\w.-])curl(?![\w.-])/g, 'curl.exe');
        }

        let scriptFileToCleanup: string | null = null;

        /** Collapse a multi-line command into a single readable line for terminal echo. */
        const toDisplayCommand = (cmd: string): string => cmd.replace(/\r?\n/g, ' ; ').trim();

        if (isWin && options?.shell !== 'cmd') {
            // --- PowerShell dialect (default on Windows) ---
            // Run the model's script from a .ps1 FILE invoked via `& <file>`.
            // This preserves PowerShell quoting verbatim and avoids any cmd.exe
            // re-parsing. The outer wrapper is passed via -EncodedCommand so that
            // even the WRAPPER command line is immune to argv escaping issues.
            const ps1File = path.resolve(outputDir, `run_${executionId}.ps1`);
            const absOutputFile = path.resolve(outputFile);

            const psEnvSetters = Object.entries(envVars)
                .map(([k, v]) => `$env:${k} = '${escapePowerShellSingleQuoted(String(v))}'`)
                .join('\n');
            fs.writeFileSync(ps1File, `${psEnvSetters}\n${sanitizedCommand}\n`, 'utf8');
            scriptFileToCleanup = ps1File;

            // Write the bootstrap to a readable .ps1 file and launch it with -File so the
            // terminal shows a short, human-readable invocation instead of a base64 blob.
            // The bootstrap echoes the real command before executing and tees output to file.
            const bootstrapFile = path.resolve(outputDir, `bootstrap_${executionId}.ps1`);
            const bootstrapScript = [
                `[Console]::InputEncoding = [Console]::OutputEncoding = [System.Text.Encoding]::UTF8`,
                `$OutputEncoding = [System.Text.Encoding]::UTF8`,
                `$global:LASTEXITCODE = 0`,
                `Write-Host '${escapePowerShellSingleQuoted(toDisplayCommand(sanitizedCommand))}' -ForegroundColor Cyan`,
                `try {`,
                `    & '${escapePowerShellSingleQuoted(ps1File)}' *>&1 | Tee-Object -FilePath '${escapePowerShellSingleQuoted(absOutputFile)}' -Encoding utf8 | Out-Host`,
                `    $ec = if ($null -ne $LASTEXITCODE) { $LASTEXITCODE } else { 0 }`,
                `} catch {`,
                `    try { $_ | Out-String | Tee-Object -FilePath '${escapePowerShellSingleQuoted(absOutputFile)}' -Encoding utf8 | Out-Host } catch {}`,
                `    $ec = 1`,
                `}`,
                `exit $ec`
            ].join('\n');
            fs.writeFileSync(bootstrapFile, bootstrapScript, 'utf8');
            scriptFileToCleanup = scriptFileToCleanup
                ? `${scriptFileToCleanup}\u0000${bootstrapFile}`
                : bootstrapFile;

            execution = new vscode.ShellExecution(
                "powershell.exe",
                ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", bootstrapFile],
                { cwd }
            );
        } else if (isWin) {
            // --- Explicit CMD dialect (options.shell === 'cmd') ---
            const batFile = path.resolve(outputDir, `run_${executionId}.bat`);
            const absOutputFile = path.resolve(outputFile);

            const envSetters = Object.entries(envVars).map(([k, v]) => `set "${k}=${v}"`).join('\r\n');
            const drive = cwd.substring(0, 2);

            const batContent = [
                `@echo off`,
                `chcp 65001 >nul`,
                `${drive}`,
                `cd /d "${cwd}"`,
                envSetters,
                sanitizedCommand,
                `exit /b %ERRORLEVEL%`,
                ``
            ].join('\r\n');
            fs.writeFileSync(batFile, batContent);
            scriptFileToCleanup = batFile;

            const bootstrapFile = path.resolve(outputDir, `bootstrap_${executionId}.ps1`);
            const bootstrapScript = [
                `[Console]::InputEncoding = [Console]::OutputEncoding = [System.Text.Encoding]::UTF8`,
                `$OutputEncoding = [System.Text.Encoding]::UTF8`,
                `$global:LASTEXITCODE = 0`,
                `Write-Host '${escapePowerShellSingleQuoted(toDisplayCommand(sanitizedCommand))}' -ForegroundColor Cyan`,
                `try {`,
                `    & { cmd /c '${escapePowerShellSingleQuoted(batFile)}' } *>&1 | Tee-Object -FilePath '${escapePowerShellSingleQuoted(absOutputFile)}' -Encoding utf8 | Out-Host`,
                `    $ec = if ($null -ne $LASTEXITCODE) { $LASTEXITCODE } else { 0 }`,
                `} catch {`,
                `    try { $_ | Out-String | Tee-Object -FilePath '${escapePowerShellSingleQuoted(absOutputFile)}' -Encoding utf8 | Out-Host } catch {}`,
                `    $ec = 1`,
                `}`,
                `exit $ec`
            ].join('\n');
            fs.writeFileSync(bootstrapFile, bootstrapScript, 'utf8');
            scriptFileToCleanup = scriptFileToCleanup
                ? `${scriptFileToCleanup}\u0000${bootstrapFile}`
                : bootstrapFile;

            execution = new vscode.ShellExecution(
                "powershell.exe",
                ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", bootstrapFile],
                { cwd }
            );
        } else {
            // --- Unix dialect ---
            const targetShell = options?.shell || 'bash';
            const relOutputFile = `.lollms/output_${executionId}.txt`;
            const supportsPipefail = ['bash', 'zsh', 'sh'].includes(targetShell);
            const pipefailPrefix = supportsPipefail ? 'set -o pipefail; ' : '';
            const shCommand = `${pipefailPrefix}export LANG=en_US.UTF-8 FORCE_COLOR=1 TERM=xterm-256color CLICOLOR_FORCE=1; (${sanitizedCommand}) 2>&1 | tee "${relOutputFile}"; exit $?`;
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
            reveal: vscode.TaskRevealKind.Always,
            focus: true,
            panel: vscode.TaskPanelKind.Dedicated,
            showReuseMessage: false,
            clear: true
        };

        let executionTask: vscode.TaskExecution | undefined;
        let timeoutHandle: NodeJS.Timeout | null = null;
        
        const disposable = vscode.tasks.onDidEndTaskProcess(e => {
            if (!executionTask || e.execution !== executionTask) return;
            disposable.dispose();
            if (timeoutHandle) { clearTimeout(timeoutHandle); timeoutHandle = null; }

            // Wait briefly for the OS to finalize the output file write on Windows
            setTimeout(async () => {
                let buffer: Buffer | null = null;
                let fileFound = false;

                // Robust retry loop: trust the file the moment it exists, even
                // if its size is 0. Otherwise fall back to the OS-error path.
                for (let i = 0; i < 15; i++) {
                    if (fs.existsSync(outputFile)) {
                        try {
                            buffer = fs.readFileSync(outputFile);
                            fileFound = true;
                            break;
                        } catch {}
                    }
                    await new Promise(r => setTimeout(r, 300));
                }

                let output = "";
                // With the -EncodedCommand wrapper propagating `exit $LASTEXITCODE`,
                // the VS Code task exit code now correctly reflects the wrapped
                // command's exit code (native exe / PowerShell / cmd alike).
                let success = e.exitCode === 0;

                try {
                    if (buffer) {
                        const stats = fs.statSync(outputFile);

                        // Resilient decoding (UTF-16LE BOM, UTF-16BE BOM, else UTF-8)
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
                            // Inform the agent of the exact payload size so it never
                            // hallucinates truncation.
                            output = `[EXECUTION PAYLOAD: ${stats.size} bytes]\n${output}`;
                        }
                    } else if (fileFound) {
                        output = "[Command completed with no output]";
                    } else {
                        output = "[OS ERROR: Output capture file missing. The process may have been terminated by the OS or Anti-Virus.]";
                        success = false;
                    }
                } catch (err) {
                    output = `[Extension Error] Failed to read terminal output: ${err}`;
                    success = false;
                }

                // Cleanup temp files
                try {
                    if (fs.existsSync(outputFile)) fs.unlinkSync(outputFile);
                    if (scriptFileToCleanup) {
                        for (const f of scriptFileToCleanup.split(/\u0000/).filter(Boolean)) {
                            try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch {}
                        }
                    }
                } catch (e: any) {
                    Logger.warn(`Failed to cleanup temp terminal files: ${e.message}`);
                }

                // Strip ANSI codes before returning to the AI agent
                const { stripAnsiCodes } = require('./utils');
                resolve({ success, output: stripAnsiCodes(output) });
            }, 500);
        });

        try {
            executionTask = await vscode.tasks.executeTask(task);

            if (!executionTask) {
                return resolve({ success: false, output: "OS ERROR: Task execution failed to initialize. Verify your terminal settings." });
            }

            if (signal) {
                signal.addEventListener('abort', () => {
                    executionTask?.terminate();
                    disposable.dispose();
                    if (timeoutHandle) clearTimeout(timeoutHandle);
                    resolve({ success: false, output: "Execution cancelled by user." });
                });
            }

            // Safety timeout (default 120s, configurable by the caller)
            const timeoutDuration = options?.timeoutMs || 120000;
            timeoutHandle = setTimeout(() => {
                if (executionTask) {
                    executionTask.terminate();
                    disposable.dispose();
                    const seconds = Math.floor(timeoutDuration / 1000);
                    resolve({ success: false, output: `TIMEOUT: Command took longer than ${seconds}s and was terminated. Hint: Increase the 'timeout_s' parameter for heavy tasks.` });
                }
            }, timeoutDuration);

        } catch (err: any) {
            disposable.dispose();
            if (timeoutHandle) clearTimeout(timeoutHandle);
            resolve({ success: false, output: `Task execution failed: ${err.message}` });
        }
    });
}
