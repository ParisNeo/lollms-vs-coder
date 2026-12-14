
import * as vscode from 'vscode';
import { Logger } from './logger';

export type PipelineTaskStatus = 'pending' | 'running' | 'done' | 'error';

export interface PipelineTask {
    id: string;
    prompt: string;
    status: PipelineTaskStatus;
    startTime?: number;
    endTime?: number;
    error?: string;
}

export interface SubAgentInfo {
    id: string;
    label: string;
    role: 'scout' | 'writer';
    round: number;
    maxRounds: number;
    status: 'running' | 'done' | 'error';
    startedAt: number;
}

export interface DiscussionPipeline {
    discussionId: string;
    title: string;
    tasks: PipelineTask[];
    subAgents: Map<string, SubAgentInfo>;
    currentTaskId?: string;
    needsAttention?: boolean; // a form/interaction is waiting for the user
}

/**
 * Per-discussion prompt pipeline registry + sub-agent tracker.
 * A singleton so both the chat panel generation loop and the
 * Sovereign Processes Monitor can observe the same live state.
 */
export class PipelineManager {
    private static _instance: PipelineManager | undefined;

    public static getInstance(): PipelineManager {
        if (!PipelineManager._instance) {
            PipelineManager._instance = new PipelineManager();
        }
        return PipelineManager._instance;
    }

    private pipelines: Map<string, DiscussionPipeline> = new Map();
    private readonly _onDidChange = new vscode.EventEmitter<void>();
    public readonly onDidChange: vscode.Event<void> = this._onDidChange.event;

    private ensure(discussionId: string, title?: string): DiscussionPipeline {
        let p = this.pipelines.get(discussionId);
        if (!p) {
            p = { discussionId, title: title || `Discussion ${discussionId.slice(0, 6)}`, tasks: [], subAgents: new Map() };
            this.pipelines.set(discussionId, p);
        } else if (title && title !== p.title) {
            p.title = title;
        }
        return p;
    }

    public setTitle(discussionId: string, title: string): void {
        const p = this.ensure(discussionId);
        if (title && title !== p.title) {
            p.title = title;
            this._onDidChange.fire();
        }
    }

    public appendTask(discussionId: string, prompt: string): PipelineTask {
        const p = this.ensure(discussionId);
        const task: PipelineTask = {
            id: 'pl_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
            prompt,
            status: 'pending'
        };
        p.tasks.push(task);
        Logger.info(`[PipelineManager] Queued task ${task.id} for discussion ${discussionId} (queue length: ${p.tasks.length})`);
        this._onDidChange.fire();
        return task;
    }

    public getNextPending(discussionId: string): PipelineTask | undefined {
        const p = this.pipelines.get(discussionId);
        if (!p) return undefined;
        return p.tasks.find(t => t.status === 'pending');
    }

    public markRunning(discussionId: string, taskId: string): void {
        const p = this.pipelines.get(discussionId);
        if (!p) return;
        const t = p.tasks.find(x => x.id === taskId);
        if (t) {
            t.status = 'running';
            t.startTime = Date.now();
            p.currentTaskId = taskId;
            this._onDidChange.fire();
        }
    }

    public markDone(discussionId: string, taskId: string, error?: string): void {
        const p = this.pipelines.get(discussionId);
        if (!p) return;
        const t = p.tasks.find(x => x.id === taskId);
        if (t) {
            t.status = error ? 'error' : 'done';
            t.endTime = Date.now();
            if (error) t.error = error;
            if (p.currentTaskId === taskId) p.currentTaskId = undefined;
            this._onDidChange.fire();
        }
    }

    public skipTask(discussionId: string): PipelineTask | undefined {
        const p = this.pipelines.get(discussionId);
        if (!p) return undefined;
        const running = p.tasks.find(t => t.status === 'running');
        if (running) {
            running.status = 'error';
            running.error = 'Skipped by user';
            running.endTime = Date.now();
        }
        this._onDidChange.fire();
        return p.tasks.find(t => t.status === 'pending');
    }

    public stopTask(discussionId: string): void {
        const p = this.pipelines.get(discussionId);
        if (!p) return;
        const running = p.tasks.find(t => t.status === 'running');
        if (running) {
            running.status = 'error';
            running.error = 'Stopped by user';
            running.endTime = Date.now();
        }
        this._onDidChange.fire();
    }

    public clear(discussionId: string): void {
        const p = this.pipelines.get(discussionId);
        if (!p) return;
        p.tasks = [];
        p.currentTaskId = undefined;
        this._onDidChange.fire();
    }

    public getAll(): DiscussionPipeline[] {
        return Array.from(this.pipelines.values());
    }

    public getPipeline(discussionId: string): DiscussionPipeline | undefined {
        return this.pipelines.get(discussionId);
    }

    // ─── User-Attention tracking (forms / interactive prompts) ──────────
    // When a background agent stops to present a form, we flag the discussion
    // so the Sovereign Processes Monitor can surface an "Open form" button.
    private attention: Map<string, string> = new Map();

    public setAttention(discussionId: string, reason: string = 'form'): void {
        if (this.attention.get(discussionId) !== reason) {
            this.attention.set(discussionId, reason);
            this._onDidChange.fire();
        }
    }

    public clearAttention(discussionId: string): void {
        if (this.attention.delete(discussionId)) {
            this._onDidChange.fire();
        }
    }

    public getAttentionReason(discussionId: string): string | undefined {
        return this.attention.get(discussionId);
    }

    // ─── Sub-Agent Live Tracking ───────────────────────────────────────
    public reportSubAgentStart(discussionId: string, info: Omit<SubAgentInfo, 'startedAt'>): void {
        const p = this.ensure(discussionId);
        p.subAgents.set(info.id, { ...info, startedAt: Date.now() });
        this._onDidChange.fire();
    }

    public reportSubAgentRound(discussionId: string, agentId: string, round: number): void {
        const p = this.pipelines.get(discussionId);
        if (!p) return;
        const s = p.subAgents.get(agentId);
        if (s) {
            s.round = round;
            this._onDidChange.fire();
        }
    }

    public reportSubAgentDone(discussionId: string, agentId: string, status: 'done' | 'error' = 'done'): void {
        const p = this.pipelines.get(discussionId);
        if (!p) return;
        const s = p.subAgents.get(agentId);
        if (s) {
            s.status = status;
            this._onDidChange.fire();
        }
        setTimeout(() => {
            const pl = this.pipelines.get(discussionId);
            if (pl && pl.subAgents.has(agentId)) {
                pl.subAgents.delete(agentId);
                this._onDidChange.fire();
            }
        }, 8000);
    }
}
