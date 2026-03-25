import * as vscode from 'vscode';
import { ProjectEntry, SessionRef, DtachSocket } from './types.js';
import { DtachService } from './dtachService.js';
import { toWslPath, toSessionSlug } from './paths.js';

const STORAGE_KEY = 'projectLauncher.projects';
const MIGRATION_KEY = 'projectLauncher.migrationVersion';
const MIME_TYPE = 'application/vnd.code.tree.projectlauncherprojects';
const ORPHAN_MIME_TYPE = 'application/vnd.code.tree.projectlauncherorphaned';

// --- Project node (top level) ---

export class ProjectTreeItem extends vscode.TreeItem {
  constructor(
    public readonly project: ProjectEntry,
    hasAliveSessions: boolean,
    isCurrentProject: boolean,
  ) {
    const collapsible = hasAliveSessions
      ? vscode.TreeItemCollapsibleState.Expanded
      : (project.sessions?.length
        ? vscode.TreeItemCollapsibleState.Collapsed
        : vscode.TreeItemCollapsibleState.None);
    super(project.name, collapsible);

    const sessionCount = project.sessions?.length ?? 0;
    if (sessionCount > 0) {
      this.description = `${sessionCount} session${sessionCount !== 1 ? 's' : ''}`;
    }

    this.tooltip = `${project.name}\n${project.path}`;
    this.contextValue = sessionCount > 0 ? 'projectWithSessions' : 'project';

    if (isCurrentProject) {
      this.iconPath = new vscode.ThemeIcon('folder-opened', new vscode.ThemeColor('terminal.ansiGreen'));
    } else {
      this.iconPath = new vscode.ThemeIcon('folder');
    }
  }
}

// --- Session node (child of project) ---

export class SessionTreeItem extends vscode.TreeItem {
  constructor(
    public readonly session: SessionRef,
    public readonly projectPath: string,
    socket: DtachSocket | undefined,
  ) {
    const displayName = socket?.topic || session.name;
    super(displayName, vscode.TreeItemCollapsibleState.None);

    this.tooltip = `Session: ${session.name}\nID: ${session.id}`;

    const claudeState = socket?.claudeState;
    const alive = socket?.alive ?? false;

    if (!alive) {
      this.description = '(stopped)';
      this.iconPath = new vscode.ThemeIcon('terminal', new vscode.ThemeColor('disabledForeground'));
    } else {
      switch (claudeState) {
        case 'attention':
          this.iconPath = new vscode.ThemeIcon('bell-dot', new vscode.ThemeColor('terminal.ansiYellow'));
          break;
        case 'working':
          this.iconPath = new vscode.ThemeIcon('sync~spin', new vscode.ThemeColor('terminal.ansiGreen'));
          break;
        case 'idle':
          this.iconPath = new vscode.ThemeIcon('terminal-tmux', new vscode.ThemeColor('disabledForeground'));
          break;
        default:
          this.iconPath = new vscode.ThemeIcon('terminal-tmux', new vscode.ThemeColor('terminal.ansiGreen'));
          break;
      }
    }

    this.contextValue = alive ? 'session' : 'sessionDead';

    if (alive) {
      this.command = {
        command: 'projectLauncher.session.switchTo',
        title: 'Switch to Session',
        arguments: [this],
      };
    }
  }
}

export type LauncherTreeItem = ProjectTreeItem | SessionTreeItem;

// --- Unified tree provider ---

export class ProjectTreeProvider
  implements vscode.TreeDataProvider<LauncherTreeItem>, vscode.TreeDragAndDropController<LauncherTreeItem>
{
  private _onDidChangeTreeData = new vscode.EventEmitter<LauncherTreeItem | undefined | null | void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  readonly dropMimeTypes = [MIME_TYPE, ORPHAN_MIME_TYPE];
  readonly dragMimeTypes = [MIME_TYPE];

  private context: vscode.ExtensionContext;
  private dtachService: DtachService;
  private lastState = '';

  constructor(context: vscode.ExtensionContext, dtachService: DtachService) {
    this.context = context;
    this.dtachService = dtachService;
  }

  async runMigrations(): Promise<void> {
    const version = this.context.globalState.get<number>(MIGRATION_KEY, 0);

    if (version < 2) {
      const projects = this.getProjects();
      let changed = false;

      for (const p of projects) {
        const newPath = toWslPath(p.path);
        const newWsPath = p.workspacePath ? toWslPath(p.workspacePath) : undefined;

        if (newPath !== p.path || newWsPath !== p.workspacePath) {
          p.path = newPath;
          if (newWsPath !== undefined) {
            p.workspacePath = newWsPath;
          }
          changed = true;
        }

        // Migrate single tmuxSession to tmuxSessions array
        const legacy = (p as any).tmuxSession;
        if (legacy && !p.tmuxSessions) {
          p.tmuxSessions = [legacy];
          delete (p as any).tmuxSession;
          changed = true;
        }
      }

      if (changed) {
        await this.context.globalState.update(STORAGE_KEY, projects);
      }
      await this.context.globalState.update(MIGRATION_KEY, 2);
    }

    // v3: Remap projects from old mount paths to home directory
    if (version < 3) {
      const home = process.env.HOME || '/home/emersonmccuin';
      const oldBase = '/mnt/e/Claude Code Projects';
      const newBase = `${home}/projects`;

      const pathMap: [string, string][] = [
        [`${oldBase}/HAAS Alert/AI Software Engineering Process`, `${newBase}/Work/AI Software Engineering Process`],
        [`${oldBase}/HAAS Alert/CIA Re-Write`, `${newBase}/Work/CIA Re-Write`],
        [`${oldBase}/HAAS Alert/Data`, `${newBase}/Work/Data`],
        [`${oldBase}/HAAS Alert/HAAS CIA 2.0`, `${newBase}/Work/HAAS CIA 2.0`],
        [`${oldBase}/HAAS Alert/HAAS Customer Intelligence`, `${newBase}/Work/HAAS Customer Intelligence`],
        [`${oldBase}/HAAS Alert/haas-api`, `${newBase}/Work/haas-api`],
        [`${oldBase}/HAAS Alert/sclabs-prototypes`, `${newBase}/Work/sclabs-prototypes`],
        [`${oldBase}/Personal Projects/Camera App`, `${newBase}/Personal/Camera App`],
        [`${oldBase}/Personal Projects/Life Planning`, `${newBase}/Personal/Life Planning`],
        [`${oldBase}/Personal Projects/PDLC in the Age of AI`, `${newBase}/Personal/PDLC in the Age of AI`],
        [`${oldBase}/Personal Projects/VS Code Extensions`, `${newBase}/Personal/VS Code Extensions`],
        [`${oldBase}/Home Base`, `${newBase}/Personal/Home Base`],
        [`${oldBase}/Career Development`, `${newBase}/Personal/Career Development`],
        [`${oldBase}/command-center`, `${newBase}/Personal/command-center`],
        [`${oldBase}/dev-cli`, `${newBase}/Personal/dev-cli`],
        [`${oldBase}/Meeting Transcription Pipeline`, `${newBase}/Personal/Meeting Transcription Pipeline`],
      ];

      const projects = this.getProjects();
      let changed = false;

      for (const p of projects) {
        for (const [oldPrefix, newPrefix] of pathMap) {
          if (p.path.startsWith(oldPrefix)) {
            p.path = newPrefix + p.path.slice(oldPrefix.length);
            changed = true;
          }
          if (p.workspacePath?.startsWith(oldPrefix)) {
            p.workspacePath = newPrefix + p.workspacePath.slice(oldPrefix.length);
            changed = true;
          }
        }
      }

      if (changed) {
        await this.context.globalState.update(STORAGE_KEY, projects);
      }
      await this.context.globalState.update(MIGRATION_KEY, 3);
    }

    // v4: Migrate tmuxSessions string[] to sessions SessionRef[]
    if (version < 4) {
      const projects = this.getProjects();
      let changed = false;

      for (const p of projects) {
        const legacySessions = p.tmuxSessions;
        if (legacySessions && legacySessions.length > 0 && !p.sessions) {
          const projectSlug = toSessionSlug(p.name);
          p.sessions = legacySessions.map((tmuxName, i) => ({
            id: `${projectSlug}-migrated-${i}`,
            name: tmuxName,
            socketPath: '', // pending — socket created on first attach
          }));
          delete p.tmuxSessions;
          changed = true;
        }
      }

      if (changed) {
        await this.context.globalState.update(STORAGE_KEY, projects);
      }
      await this.context.globalState.update(MIGRATION_KEY, 4);
    }
  }

  refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  refreshIfChanged(): boolean {
    const sockets = this.dtachService.listAllSockets();
    const state = JSON.stringify(sockets.map(s => ({
      id: s.id,
      alive: s.alive,
      claudeState: s.claudeState,
      topic: s.topic,
    })));

    if (state !== this.lastState) {
      this.lastState = state;
      this._onDidChangeTreeData.fire();
      return true;
    }
    return false;
  }

  getTreeItem(element: LauncherTreeItem): vscode.TreeItem {
    return element;
  }

  private getCurrentProjectPath(): string | undefined {
    const folders = vscode.workspace.workspaceFolders;
    if (folders && folders.length > 0) {
      return toWslPath(folders[0].uri.fsPath);
    }
    return undefined;
  }

  async getChildren(element?: LauncherTreeItem): Promise<LauncherTreeItem[]> {
    // Root: projects
    if (!element) {
      const projects = this.getProjects();
      const currentPath = this.getCurrentProjectPath();
      const allSockets = this.dtachService.listAllSockets();
      const aliveSocketIds = new Set(allSockets.filter(s => s.alive).map(s => s.id));

      return projects.map(p => {
        const isCurrent = currentPath !== undefined && toWslPath(p.path) === currentPath;
        const hasAlive = (p.sessions ?? []).some(s => aliveSocketIds.has(s.id));
        return new ProjectTreeItem(p, hasAlive, isCurrent);
      });
    }

    // Project children: sessions
    if (element instanceof ProjectTreeItem) {
      const sessions = element.project.sessions ?? [];
      if (sessions.length === 0) {
        return [];
      }

      const allSockets = this.dtachService.listAllSockets();
      const socketMap = new Map(allSockets.map(s => [s.id, s]));

      return sessions.map(session => {
        const socket = socketMap.get(session.id);
        return new SessionTreeItem(session, element.project.path, socket);
      });
    }

    return [];
  }

  // --- Drag & Drop ---

  handleDrag(source: readonly LauncherTreeItem[], dataTransfer: vscode.DataTransfer): void {
    const projectItems = source.filter((item): item is ProjectTreeItem => item instanceof ProjectTreeItem);
    const paths = projectItems.map((item) => item.project.path);
    if (paths.length > 0) {
      dataTransfer.set(MIME_TYPE, new vscode.DataTransferItem(paths));
    }
  }

  async handleDrop(target: LauncherTreeItem | undefined, dataTransfer: vscode.DataTransfer): Promise<void> {
    // Handle orphaned session drop → link to project
    const orphanRaw = dataTransfer.get(ORPHAN_MIME_TYPE);
    if (orphanRaw) {
      let sessionData: SessionRef[];
      const raw = orphanRaw.value;
      if (typeof raw === 'string') {
        try {
          sessionData = JSON.parse(raw);
        } catch {
          return;
        }
      } else if (Array.isArray(raw)) {
        sessionData = raw;
      } else {
        return;
      }

      if (target instanceof ProjectTreeItem && sessionData.length > 0) {
        for (const session of sessionData) {
          await this.addSession(target.project.path, session);
        }
      }
      return;
    }

    // Handle project reorder
    const raw = dataTransfer.get(MIME_TYPE);
    if (!raw) {
      return;
    }
    const draggedPaths: string[] = raw.value;
    const projects = this.getProjects();

    const dragged = projects.filter((p) => draggedPaths.includes(p.path));
    const remaining = projects.filter((p) => !draggedPaths.includes(p.path));

    let targetProject: ProjectEntry | undefined;
    if (target instanceof ProjectTreeItem) {
      targetProject = target.project;
    }

    if (!targetProject) {
      remaining.push(...dragged);
    } else {
      const targetIndex = remaining.findIndex((p) => p.path === targetProject!.path);
      remaining.splice(targetIndex, 0, ...dragged);
    }

    await this.context.globalState.update(STORAGE_KEY, remaining);
    this.refresh();
  }

  // --- Data access ---

  getProjects(): ProjectEntry[] {
    return this.context.globalState.get<ProjectEntry[]>(STORAGE_KEY, []);
  }

  async addProject(entry: ProjectEntry): Promise<void> {
    entry.path = toWslPath(entry.path);
    if (entry.workspacePath) {
      entry.workspacePath = toWslPath(entry.workspacePath);
    }

    const projects = this.getProjects();
    const existing = projects.find((p) => p.path === entry.path);
    if (existing) {
      vscode.window.showInformationMessage(`"${existing.name}" is already registered for that path.`);
      return;
    }
    projects.push(entry);
    await this.context.globalState.update(STORAGE_KEY, projects);
    this.refresh();
  }

  async cleanupInvalidSessions(dtachService: DtachService): Promise<number> {
    const projects = this.getProjects();
    let removed = 0;
    for (const p of projects) {
      if (p.sessions) {
        const before = p.sessions.length;
        p.sessions = p.sessions.filter(s =>
          s.socketPath && dtachService.isSocketAlive(s.socketPath)
        );
        removed += before - p.sessions.length;
        if (p.sessions.length === 0) {
          delete p.sessions;
        }
      }
    }
    if (removed > 0) {
      await this.context.globalState.update(STORAGE_KEY, projects);
      this.refresh();
    }
    return removed;
  }

  async removeProject(path: string): Promise<void> {
    let projects = this.getProjects();
    projects = projects.filter((p) => p.path !== path);
    await this.context.globalState.update(STORAGE_KEY, projects);
    this.refresh();
  }

  async renameProject(path: string, newName: string): Promise<void> {
    const projects = this.getProjects();
    const project = projects.find((p) => p.path === path);
    if (project) {
      project.name = newName;
      await this.context.globalState.update(STORAGE_KEY, projects);
      this.refresh();
    }
  }

  async addSession(projectPath: string, session: SessionRef): Promise<void> {
    const projects = this.getProjects();
    const project = projects.find(p => p.path === projectPath);
    if (project) {
      if (!project.sessions) {
        project.sessions = [];
      }
      if (!project.sessions.find(s => s.id === session.id)) {
        project.sessions.push(session);
        await this.context.globalState.update(STORAGE_KEY, projects);
        this.refresh();
      }
    }
  }

  async removeSession(projectPath: string, sessionId: string): Promise<void> {
    const projects = this.getProjects();
    const project = projects.find(p => p.path === projectPath);
    if (project && project.sessions) {
      project.sessions = project.sessions.filter(s => s.id !== sessionId);
      if (project.sessions.length === 0) {
        delete project.sessions;
      }
      await this.context.globalState.update(STORAGE_KEY, projects);
      this.refresh();
    }
  }

  async clearAllSessions(projectPath: string): Promise<void> {
    const projects = this.getProjects();
    const project = projects.find(p => p.path === projectPath);
    if (project) {
      delete project.sessions;
      await this.context.globalState.update(STORAGE_KEY, projects);
      this.refresh();
    }
  }

  async pruneDeadSessions(): Promise<void> {
    const aliveSocketIds = new Set(
      this.dtachService.listAllSockets().filter(s => s.alive).map(s => s.id),
    );
    const projects = this.getProjects();
    let changed = false;

    for (const project of projects) {
      if (!project.sessions?.length) { continue; }
      const before = project.sessions.length;
      project.sessions = project.sessions.filter(s => aliveSocketIds.has(s.id));
      if (project.sessions.length === 0) {
        delete project.sessions;
      }
      if ((project.sessions?.length ?? 0) !== before) {
        changed = true;
      }
    }

    if (changed) {
      await this.context.globalState.update(STORAGE_KEY, projects);
      this.refresh();
    }
  }

  getLinkedSessionIds(): Set<string> {
    const linked = new Set<string>();
    for (const p of this.getProjects()) {
      for (const s of p.sessions ?? []) {
        linked.add(s.id);
      }
    }
    return linked;
  }

  getCurrentProject(): ProjectEntry | undefined {
    const currentPath = this.getCurrentProjectPath();
    if (!currentPath) {
      return undefined;
    }
    return this.getProjects().find(p => toWslPath(p.path) === currentPath);
  }
}
