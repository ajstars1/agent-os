import { describe, expect, it } from 'vitest';
import type { ToolDefinition } from '@agent-os-core/shared';
import { getWorkerTools } from '../agents/tool-policy.js';

const tools: ToolDefinition[] = [
  { name: 'read_file', description: 'read', inputSchema: {} },
  { name: 'bash', description: 'shell', inputSchema: {} },
  { name: 'edit', description: 'edit', inputSchema: {} },
  { name: 'delegate_task', description: 'spawn', inputSchema: {} },
  { name: 'batch_delegate', description: 'spawn many', inputSchema: {} },
  { name: 'browser_snapshot', description: 'snapshot', inputSchema: {} },
  { name: 'browser_type', description: 'type', inputSchema: {} },
  { name: 'web_search', description: 'search', inputSchema: {} },
];

describe('worker tool policy', () => {
  it('blocks recursive delegation for code workers while keeping edit tools', () => {
    const names = getWorkerTools('code', tools).map((tool) => tool.name);

    expect(names).toContain('read_file');
    expect(names).toContain('bash');
    expect(names).toContain('edit');
    expect(names).not.toContain('delegate_task');
    expect(names).not.toContain('batch_delegate');
  });

  it('keeps plan workers read-only', () => {
    const names = getWorkerTools('plan', tools).map((tool) => tool.name);

    expect(names).toEqual(['read_file', 'browser_snapshot', 'web_search']);
  });
});
