import React, { useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type { PermissionDecision } from '@agent-os-core/shared';

interface Props {
  toolName: string;
  input: Record<string, unknown>;
  preview: string;
  onDecision: (decision: PermissionDecision) => void;
}

const TOOL_ICONS: Record<string, string> = {
  bash: '❯',
  edit: '✎',
  write_file: '◉',
};

interface PermissionOption {
  key: PermissionDecision;
  label: string;
  shortcut: string;
  color: string;
}

function getPermissionNotes(toolName: string, input: Record<string, unknown>): { risk: string; memory: string } {
  if (toolName === 'bash') {
    const command = typeof input['command'] === 'string' ? input['command'] : '';
    const packageInstall = /\b(npm|pnpm|yarn|bun)\s+(install|add)\b/.test(command);
    const gitCommand = /^\s*git\s+/.test(command);

    return {
      risk: packageInstall
        ? 'Package install: may change lockfiles, node_modules, and run lifecycle scripts.'
        : gitCommand
          ? 'Git command: may change repository state or publish code.'
          : 'Shell command: can read/write files, install packages, or start processes.',
      memory: 'Remember this stores only this exact command for the current session.',
    };
  }

  if (toolName === 'edit') {
    return {
      risk: 'File edit: review the diff before granting access.',
      memory: 'Remember this stores this exact file path and edit payload for the current session.',
    };
  }

  if (toolName === 'write_file') {
    return {
      risk: 'File write: can create or overwrite file content.',
      memory: 'Remember this stores this exact path and content payload for the current session.',
    };
  }

  return {
    risk: 'Tool request: review the preview before granting access.',
    memory: 'Remember this stores only this exact request for the current session.',
  };
}

const OPTIONS: PermissionOption[] = [
  { key: 'allow', label: 'Allow once', shortcut: 'y/1', color: 'green' },
  { key: 'remember', label: 'Remember this', shortcut: 'm/2', color: 'cyan' },
  { key: 'always', label: 'Always tool', shortcut: 'a/3', color: 'magenta' },
  { key: 'deny', label: 'Deny', shortcut: 'n/4', color: 'red' },
];

export function PermissionPrompt({ toolName, input, preview, onDecision }: Props): React.ReactElement {
  const [selected, setSelected] = useState(0);
  const notes = getPermissionNotes(toolName, input);

  useInput((typed, key) => {
    if (key.leftArrow) {
      setSelected((s) => (s === 0 ? OPTIONS.length - 1 : s - 1));
      return;
    }
    if (key.rightArrow) {
      setSelected((s) => (s === OPTIONS.length - 1 ? 0 : s + 1));
      return;
    }
    if (key.return) {
      onDecision(OPTIONS[selected]?.key ?? 'deny');
      return;
    }
    if (typed === 'y') { onDecision('allow'); return; }
    if (typed === 'm') { onDecision('remember'); return; }
    if (typed === 'a') { onDecision('always'); return; }
    if (typed === 'n') { onDecision('deny'); return; }
    if (key.escape) { onDecision('deny'); return; }
    if (typed === '1') { onDecision('allow'); return; }
    if (typed === '2') { onDecision('remember'); return; }
    if (typed === '3') { onDecision('always'); return; }
    if (typed === '4') { onDecision('deny'); return; }
  });

  const icon = TOOL_ICONS[toolName] ?? '⚙';
  const previewLines = preview.split('\n');
  const visiblePreview = previewLines.slice(0, 12);

  return (
    <Box flexDirection="column" marginTop={1} marginBottom={1} paddingX={2} paddingY={1} borderStyle="round" borderColor="yellow">
      <Box marginBottom={1}>
        <Text bold color="yellow">{'⚠ Permission required'}</Text>
        <Text color="gray">  review before this tool runs</Text>
      </Box>

      <Box marginBottom={1}>
        <Text color="cyan">{icon} </Text>
        <Text bold color="white">{toolName}</Text>
      </Box>

      <Box flexDirection="column" marginLeft={2} marginBottom={1}
        borderStyle="single" borderColor="gray" paddingX={1}>
        {visiblePreview.map((line, i) => {
          const isRemoved = line.startsWith('-') && !line.startsWith('---');
          const isAdded = line.startsWith('+') && !line.startsWith('+++');
          const isHunk = line.startsWith('@@');
          return (
            <Text
              key={i}
              color={isRemoved ? 'red' : isAdded ? 'green' : isHunk ? 'cyan' : undefined}
              dimColor={!isRemoved && !isAdded && !isHunk}
            >
              {line}
            </Text>
          );
        })}
        {previewLines.length > visiblePreview.length && (
          <Text color="gray">{`… ${previewLines.length - visiblePreview.length} more line${previewLines.length - visiblePreview.length === 1 ? '' : 's'}`}</Text>
        )}
      </Box>

      <Box flexDirection="column" marginBottom={1}>
        <Text color="yellow" bold>Notes</Text>
        <Text color="white">{notes.risk}</Text>
        <Text color="cyan">{notes.memory}</Text>
        <Text color="magenta">Always tool skips every future {toolName} prompt until you quit aos.</Text>
      </Box>

      <Box flexDirection="row" marginTop={1}>
        {OPTIONS.map((opt, i) => (
          <Box key={opt.key} marginRight={1}>
            <Text
              inverse={i === selected}
              color={i === selected ? opt.color : 'white'}
            >
              {` ${opt.label} [${opt.shortcut}] `}
            </Text>
          </Box>
        ))}
      </Box>

      <Box marginTop={1}>
        <Text color="gray">{'← → select  ·  Enter confirm  ·  Esc deny'}</Text>
      </Box>
    </Box>
  );
}
