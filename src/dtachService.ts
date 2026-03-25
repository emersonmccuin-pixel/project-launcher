import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { ClaudeState, DtachSocket } from './types.js';

const STATE_DIR = '/tmp/claude-dtach-state';
const STALE_THRESHOLD_MS = 60_000;

export class DtachService {
  private dtachPath: string;
  private socketBaseDir: string;

  constructor() {
    this.dtachPath = this.resolveDtachPath();
    this.socketBaseDir = path.join(os.homedir(), '.project-launcher', 'sockets');
    fs.mkdirSync(this.socketBaseDir, { recursive: true });
  }

  private resolveDtachPath(): string {
    try {
      return execFileSync('which', ['dtach'], { encoding: 'utf-8', timeout: 5000 }).trim();
    } catch {
      return '/usr/bin/dtach';
    }
  }

  getDtachPath(): string {
    return this.dtachPath;
  }

  isDtachAvailable(): boolean {
    try {
      // dtach with no args exits non-zero but prints usage — that means it's available
      execFileSync(this.dtachPath, [], { encoding: 'utf-8', timeout: 5000, stdio: 'pipe' });
      return true;
    } catch (e: any) {
      if (e.status !== undefined) {
        return true;
      }
      return false;
    }
  }

  getSocketDir(projectSlug: string): string {
    const dir = path.join(this.socketBaseDir, projectSlug);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  getSocketPath(projectSlug: string, sessionId: string): string {
    return path.join(this.getSocketDir(projectSlug), `${sessionId}.sock`);
  }

  isSocketAlive(socketPath: string): boolean {
    try {
      const stat = fs.statSync(socketPath);
      return stat.isSocket();
    } catch {
      return false;
    }
  }

  /**
   * List all sockets across all project directories.
   */
  listAllSockets(): DtachSocket[] {
    const sockets: DtachSocket[] = [];
    try {
      const slugDirs = fs.readdirSync(this.socketBaseDir, { withFileTypes: true });
      for (const dir of slugDirs) {
        if (!dir.isDirectory()) { continue; }
        const projectSlug = dir.name;
        const dirPath = path.join(this.socketBaseDir, projectSlug);
        const files = fs.readdirSync(dirPath);
        for (const file of files) {
          if (!file.endsWith('.sock')) { continue; }
          const socketPath = path.join(dirPath, file);
          const id = file.replace(/\.sock$/, '');
          const alive = this.isSocketAlive(socketPath);
          sockets.push({
            id,
            name: id,
            socketPath,
            projectSlug,
            alive,
            claudeState: alive ? this.detectClaudeState(id) : undefined,
            topic: this.detectSessionTopic(id),
          });
        }
      }
    } catch {
      // Socket dir doesn't exist yet or unreadable
    }
    return sockets;
  }

  /**
   * List sockets for a specific project.
   */
  listProjectSockets(projectSlug: string): DtachSocket[] {
    return this.listAllSockets().filter(s => s.projectSlug === projectSlug);
  }

  /**
   * Build the shell args for creating a new dtach session.
   * Uses dtach -A (create or attach) with a bash shell that exports DTACH_SESSION_ID.
   */
  getCreateArgs(socketPath: string, sessionId: string): string[] {
    return [
      '-A', socketPath, '-z',
      '/bin/bash', '-c',
      `export DTACH_SESSION_ID=${sessionId}; exec bash`,
    ];
  }

  /**
   * Build the shell args for attaching to an existing dtach session.
   */
  getAttachArgs(socketPath: string): string[] {
    return ['-a', socketPath];
  }

  /**
   * Kill the process behind a dtach socket.
   */
  killSession(socketPath: string): void {
    try {
      const pid = execFileSync('fuser', [socketPath], {
        encoding: 'utf-8',
        timeout: 5000,
        stdio: ['pipe', 'pipe', 'pipe'],
      }).trim();
      if (pid) {
        execFileSync('kill', [pid], { timeout: 5000 });
      }
    } catch {
      // Process may already be dead
    }
    try {
      fs.unlinkSync(socketPath);
    } catch {
      // Already gone
    }
  }

  /**
   * Kill all dtach sessions.
   */
  killAll(): void {
    const sockets = this.listAllSockets();
    for (const socket of sockets) {
      this.killSession(socket.socketPath);
    }
  }

  /**
   * Clean up dead socket files (socket file exists but process is gone).
   */
  cleanupDeadSockets(): void {
    const sockets = this.listAllSockets();
    for (const socket of sockets) {
      if (!socket.alive) {
        try { fs.unlinkSync(socket.socketPath); } catch { /* ignore */ }
      }
    }
  }

  /**
   * Detect Claude Code state from hook-written state files.
   */
  detectClaudeState(sessionId: string): ClaudeState | undefined {
    const filePath = path.join(STATE_DIR, sessionId);
    try {
      const content = fs.readFileSync(filePath, 'utf-8').trim();
      if (content === 'attention') {
        return 'attention';
      }
      if (content === 'idle') {
        return 'idle';
      }
      if (content === 'working') {
        const stat = fs.statSync(filePath);
        const ageMs = Date.now() - stat.mtimeMs;
        return ageMs > STALE_THRESHOLD_MS ? 'idle' : 'working';
      }
    } catch {
      // No state file
    }
    return undefined;
  }

  /**
   * Read the session topic written by the rename hook.
   */
  detectSessionTopic(sessionId: string): string | undefined {
    const filePath = path.join(STATE_DIR, `${sessionId}.topic`);
    try {
      return fs.readFileSync(filePath, 'utf-8').trim() || undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Clear the attention state (called when user switches to a session).
   */
  clearAttentionState(sessionId: string): void {
    try {
      const filePath = path.join(STATE_DIR, sessionId);
      const content = fs.readFileSync(filePath, 'utf-8').trim();
      if (content === 'attention') {
        fs.unlinkSync(filePath);
      }
    } catch {
      // ignore
    }
  }
}
