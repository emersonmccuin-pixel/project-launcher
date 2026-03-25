export interface ProjectEntry {
  name: string;
  path: string;
  workspacePath?: string;
  sessions?: SessionRef[];
  /** @deprecated Use sessions instead. Kept for migration. */
  tmuxSessions?: string[];
}

export interface SessionRef {
  id: string;
  name: string;
  socketPath: string;
}

export interface DtachSocket {
  id: string;
  name: string;
  socketPath: string;
  projectSlug?: string;
  alive: boolean;
  claudeState?: ClaudeState;
  topic?: string;
}

export type ClaudeState = 'working' | 'idle' | 'attention';
