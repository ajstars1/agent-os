import { describe, expect, it } from 'vitest';
import { SharedWorkspace } from '../agents/shared-workspace.js';

describe('SharedWorkspace', () => {
  it('tracks worker lifecycle and shares completed summaries', () => {
    const workspace = new SharedWorkspace('Improve the agent runtime', [
      { type: 'code', instruction: 'Inspect the orchestrator and status UI' },
      { type: 'plan', instruction: 'Design the next implementation steps' },
    ]);

    expect(workspace.toStatus('decomposed', 'ready')).toMatchObject({
      totalCount: 2,
      activeCount: 0,
      completedCount: 0,
      failedCount: 0,
    });

    const firstWorkerId = workspace.workerIdAt(0);
    expect(firstWorkerId).toBeTruthy();
    workspace.markRunning(firstWorkerId!);

    expect(workspace.toStatus('running', 'started')).toMatchObject({
      activeCount: 1,
      completedCount: 0,
    });

    workspace.recordResult(firstWorkerId!, {
      type: 'code',
      output: 'Found orchestrator and CLI status integration points.\nMore detail follows.',
      partial: false,
      durationMs: 1234,
    });

    const done = workspace.toStatus('running', 'finished');
    expect(done.activeCount).toBe(0);
    expect(done.completedCount).toBe(1);
    expect(done.workers[0]?.summary).toContain('Found orchestrator');

    const secondBrief = workspace.briefFor(workspace.workerIdAt(1)!);
    expect(secondBrief).toContain('Shared memory so far');
    expect(secondBrief).toContain('Worker 1 (code): Found orchestrator');

    expect(workspace.reducerContext()).toContain('Worker roster');
    expect(workspace.reducerContext()).toContain('Improve the agent runtime');
  });
});
