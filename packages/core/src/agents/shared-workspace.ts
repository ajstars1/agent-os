import type { AgentRunPhase, AgentRunStatus, AgentWorkerLifecycle, AgentWorkerStatus } from '@agent-os-core/shared';
import type { TaskType } from './task-queue.js';
import type { WorkerResult } from './worker.js';

export interface WorkspaceTask {
  type: TaskType;
  instruction: string;
}

interface WorkspaceWorker {
  id: string;
  index: number;
  type: TaskType;
  instruction: string;
  label: string;
  status: AgentWorkerLifecycle;
  startedAt?: number;
  completedAt?: number;
  durationMs?: number;
  summary?: string;
}

const MAX_BRIEF_CHARS = 4_000;
const MAX_SHARED_NOTES = 8;

function makeRunId(): string {
  return `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function cleanLine(text: string): string {
  return text
    .replace(/[`*_#>\[\]()]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function makeLabel(instruction: string, type: TaskType): string {
  const cleaned = cleanLine(instruction);
  if (!cleaned) return type;
  const words = cleaned.split(' ').slice(0, 7).join(' ');
  return words.length > 58 ? `${words.slice(0, 55)}...` : words;
}

function summarizeOutput(output: string): string {
  const line = output
    .split('\n')
    .map(cleanLine)
    .find((part) => part.length > 0);

  if (!line) return 'No summary returned';
  return line.length > 160 ? `${line.slice(0, 157)}...` : line;
}

function truncate(text: string, maxChars: number): string {
  return text.length > maxChars ? `${text.slice(0, maxChars - 3)}...` : text;
}

export class SharedWorkspace {
  readonly runId = makeRunId();
  readonly startedAt = Date.now();
  private updatedAt = this.startedAt;
  private readonly workers: WorkspaceWorker[];
  private readonly sharedNotes: string[] = [];

  constructor(
    private readonly request: string,
    tasks: WorkspaceTask[],
  ) {
    this.workers = tasks.map((task, index) => ({
      id: `w${index + 1}-${task.type}`,
      index,
      type: task.type,
      instruction: task.instruction,
      label: makeLabel(task.instruction, task.type),
      status: 'queued',
    }));
  }

  workerIdAt(index: number): string | undefined {
    return this.workers[index]?.id;
  }

  markRunning(workerId: string): void {
    const worker = this.find(workerId);
    if (!worker) return;
    worker.status = 'running';
    worker.startedAt = Date.now();
    this.updatedAt = worker.startedAt;
  }

  recordResult(workerId: string, result: WorkerResult): void {
    const worker = this.find(workerId);
    if (!worker) return;

    const now = Date.now();
    worker.status = result.partial ? 'failed' : 'done';
    worker.completedAt = now;
    worker.durationMs = result.durationMs;
    worker.summary = summarizeOutput(result.output);
    this.updatedAt = now;

    this.sharedNotes.push(`Worker ${worker.index + 1} (${worker.type}): ${worker.summary}`);
    if (this.sharedNotes.length > MAX_SHARED_NOTES) {
      this.sharedNotes.splice(0, this.sharedNotes.length - MAX_SHARED_NOTES);
    }
  }

  briefFor(workerId: string): string {
    const worker = this.find(workerId);
    const otherWorkers = this.workers
      .filter((item) => item.id !== workerId)
      .map((item) => `- Worker ${item.index + 1} (${item.type}): ${item.label}`)
      .join('\n') || '- None';

    const sharedMemory = this.sharedNotes.length > 0
      ? this.sharedNotes.map((note) => `- ${note}`).join('\n')
      : '- No worker findings yet. Start from the user goal and your assigned scope.';

    const assignment = worker
      ? `Worker ${worker.index + 1} (${worker.type}): ${worker.instruction}`
      : 'Unknown worker assignment';

    return truncate(`Shared AgentOS workspace
Run: ${this.runId}
User goal: ${this.request}

Office room:
${this.workers.map((item) => `- Worker ${item.index + 1} (${item.type}) owns: ${item.label}`).join('\n')}

Your desk:
${assignment}

Other desks:
${otherWorkers}

Shared memory so far:
${sharedMemory}

Operating rules:
1. Stay inside your assigned scope and avoid duplicating another worker's desk.
2. Use the shared memory above as verified context, but re-check local files before code changes.
3. If the work needs current web facts, browser use, or a missing skill/tool, use the available tool or report the exact missing capability.
4. Return concrete findings, changed files, verification, and blockers.`, MAX_BRIEF_CHARS);
  }

  reducerContext(): string {
    const lines = [
      `Run: ${this.runId}`,
      `User goal: ${this.request}`,
      'Worker roster:',
      ...this.workers.map((worker) => {
        const suffix = worker.summary ? ` - ${worker.summary}` : '';
        return `- Worker ${worker.index + 1} (${worker.type}, ${worker.status}): ${worker.label}${suffix}`;
      }),
    ];

    if (this.sharedNotes.length > 0) {
      lines.push('Shared memory:', ...this.sharedNotes.map((note) => `- ${note}`));
    }

    return lines.join('\n');
  }

  toStatus(phase: AgentRunPhase, message: string): AgentRunStatus {
    const workers = this.workers.map((worker): AgentWorkerStatus => {
      const durationMs = worker.durationMs
        ?? (worker.status === 'running' && worker.startedAt ? Date.now() - worker.startedAt : undefined);

      return {
        id: worker.id,
        index: worker.index,
        type: worker.type,
        label: worker.label,
        status: worker.status,
        startedAt: worker.startedAt,
        completedAt: worker.completedAt,
        durationMs,
        summary: worker.summary,
      };
    });

    return {
      runId: this.runId,
      phase,
      message,
      totalCount: workers.length,
      activeCount: workers.filter((worker) => worker.status === 'running').length,
      completedCount: workers.filter((worker) => worker.status === 'done').length,
      failedCount: workers.filter((worker) => worker.status === 'failed').length,
      workers,
    };
  }

  private find(workerId: string): WorkspaceWorker | undefined {
    return this.workers.find((worker) => worker.id === workerId);
  }
}
