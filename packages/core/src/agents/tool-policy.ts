import type { ToolDefinition } from '@agent-os-core/shared';
import type { TaskType } from './task-queue.js';

const ALWAYS_BLOCKED_FOR_WORKERS = new Set([
  'delegate_task',
  'batch_delegate',
  'propose_plan',
]);

const READ_ONLY_TOOLS = new Set([
  'read_file',
  'glob',
  'grep',
  'ls',
  'web_fetch',
  'web_search',
  'session_search',
  'analyze_image',
  'describe_screenshot',
  'browser_navigate',
  'browser_snapshot',
  'browser_screenshot',
  'browser_close',
]);

function isAllowedForTask(type: TaskType, toolName: string): boolean {
  if (ALWAYS_BLOCKED_FOR_WORKERS.has(toolName)) return false;

  if (type === 'code') {
    return true;
  }

  if (type === 'research' || type === 'plan' || type === 'general') {
    return READ_ONLY_TOOLS.has(toolName);
  }

  return false;
}

export function getWorkerTools(type: TaskType, tools: ToolDefinition[]): ToolDefinition[] {
  return tools.filter((tool) => isAllowedForTask(type, tool.name));
}

export function getBlockedWorkerToolNames(): string[] {
  return [...ALWAYS_BLOCKED_FOR_WORKERS].sort();
}
