import React from 'react';
import { Box, Text } from 'ink';
import { homedir } from 'node:os';
import { execSync } from 'node:child_process';

const LOGO = `    ___   ____  _____   _   __ __
   / _ | / __ \\/ ___/  | | / // /
  / __ |/ /_/ (__  )   | |/ // /_
 /_/ |_|\\____/____/    |___//___/`;

interface GitInfo {
  branch: string;
  dirty: boolean;
  ahead: number;
}

function getGitInfo(): GitInfo | null {
  try {
    const branch = execSync('git branch --show-current 2>/dev/null', { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
    if (!branch) return null;
    const status = execSync('git status --porcelain 2>/dev/null', { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
    const dirty = status.length > 0;
    let ahead = 0;
    try {
      const aheadStr = execSync('git rev-list --count @{u}..HEAD 2>/dev/null', { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
      ahead = parseInt(aheadStr, 10) || 0;
    } catch { /* no upstream */ }
    return { branch, dirty, ahead };
  } catch {
    return null;
  }
}

interface Props {
  projectName: string;
  model: string;
  skillCount: number;
  memoryCount: number;
}

export function WelcomeBanner({ projectName, model, skillCount, memoryCount }: Props): React.ReactElement {
  const cwdShort = process.cwd().replace(homedir(), '~');
  const git = getGitInfo();

  return (
    <Box flexDirection="column" borderStyle="round" borderColor="cyan" padding={1} paddingX={2} marginBottom={1}>
      <Box justifyContent="center" marginBottom={1}>
        <Text bold color="white">AgentOS </Text>
        <Text bold color="cyan">v4</Text>
        <Text color="gray">  straw-hat terminal</Text>
      </Box>

      {/* Logo */}
      <Box justifyContent="center" marginBottom={1}>
        <Box flexDirection="column">
          {LOGO.split('\n').map((line, i) => (
            <Text key={i} color="cyan" bold>{line}</Text>
          ))}
        </Box>
      </Box>

      <Box justifyContent="center" marginBottom={1}>
        <Text dimColor>{'captain '}</Text>
        <Text color="cyan">luffy</Text>
        <Text dimColor>{'  |  crew '}</Text>
        <Text color="white">zoro nami usopp sanji</Text>
      </Box>

      {/* Metadata row 1: project + cwd */}
      <Box justifyContent="center" marginBottom={1}>
        <Text dimColor>{'project '}</Text>
        <Text bold color="white">{projectName}</Text>
        <Text dimColor>{'  |  cwd '}</Text>
        <Text dimColor>{cwdShort}</Text>
      </Box>

      {/* Metadata row 2: model + git + skills + memory */}
      <Box justifyContent="center" marginBottom={1}>
        <Text dimColor>{'model '}</Text>
        <Text color="cyan">{model}</Text>
        {git && (
          <Box>
            <Text dimColor>{'  |  git '}</Text>
            <Text color={git.dirty ? 'yellow' : 'green'}>{git.branch}</Text>
            {git.dirty && <Text color="yellow" bold>{'*'}</Text>}
            {git.ahead > 0 && <Text dimColor>{` ↑${git.ahead}`}</Text>}
          </Box>
        )}
        <Text dimColor>{'  |  skills '}</Text>
        <Text color="white">{String(skillCount)}</Text>
        <Text dimColor>{'  |  memory '}</Text>
        <Text color="white">{String(memoryCount)}</Text>
      </Box>

      {/* Tips */}
      <Box justifyContent="center" borderStyle="single" borderTop={true} borderBottom={false} borderLeft={false} borderRight={false} borderColor="dim" paddingTop={1}>
        <Text dimColor>{'Type a message, or '}</Text>
        <Text color="cyan" bold>/help</Text>
        <Text dimColor>{' for commands. Start with '}</Text>
        <Text color="cyan" bold>/</Text>
        <Text dimColor>{' to see skills.'}</Text>
      </Box>
    </Box>
  );
}
