import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { ProjectTreeProvider, ProjectTreeItem, SessionTreeItem } from './projectTreeProvider.js';
import { OrphanedSessionProvider } from './orphanedSessionProvider.js';
import { DtachService } from './dtachService.js';
import { toWslPath, toSessionSlug } from './paths.js';
import { SessionRef } from './types.js';

/**
 * Find an existing .code-workspace file in a folder, or create one.
 */
function findOrCreateWorkspace(folderPath: string, projectName: string): string {
  const entries = fs.readdirSync(folderPath);
  const existing = entries.find((e) => e.endsWith('.code-workspace'));

  if (existing) {
    return path.join(folderPath, existing);
  }

  const wsFileName = `${projectName}.code-workspace`;
  const wsPath = path.join(folderPath, wsFileName);
  const wsContent = JSON.stringify(
    {
      folders: [{ path: '.' }],
      settings: {},
    },
    null,
    2,
  );
  fs.writeFileSync(wsPath, wsContent, 'utf-8');
  return wsPath;
}

// Track all attached dtach terminals: session ID → Terminal
const activeTerminals = new Map<string, vscode.Terminal>();

function attachToSession(
  dtachService: DtachService,
  session: SessionRef,
  show: boolean = true,
): vscode.Terminal {
  const existing = activeTerminals.get(session.id);
  if (existing && existing.exitStatus === undefined) {
    if (show) { existing.show(); }
    return existing;
  }

  const terminal = vscode.window.createTerminal({
    name: session.name,
    shellPath: dtachService.getDtachPath(),
    shellArgs: dtachService.getAttachArgs(session.socketPath),
  });

  activeTerminals.set(session.id, terminal);
  if (show) { terminal.show(); }
  return terminal;
}

function createNewSession(
  dtachService: DtachService,
  session: SessionRef,
  cwd: string,
): vscode.Terminal {
  const terminal = vscode.window.createTerminal({
    name: session.name,
    shellPath: dtachService.getDtachPath(),
    shellArgs: dtachService.getCreateArgs(session.socketPath, session.id),
    cwd,
  });

  activeTerminals.set(session.id, terminal);
  return terminal;
}

export function activate(context: vscode.ExtensionContext) {
  const config = vscode.workspace.getConfiguration('projectLauncher');

  if (config.get<boolean>('focusClaudeCodeOnOpen', true)) {
    setTimeout(() => {
      vscode.commands.executeCommand('claude-vscode.focus');
    }, 1500);
  }

  const dtachService = new DtachService();
  const provider = new ProjectTreeProvider(context, dtachService);

  provider.runMigrations();

  const treeView = vscode.window.createTreeView('projectLauncherProjects', {
    treeDataProvider: provider,
    dragAndDropController: provider,
    showCollapseAll: true,
  });
  context.subscriptions.push(treeView);

  // Orphaned sessions panel
  const orphanedProvider = new OrphanedSessionProvider(dtachService, provider);
  const orphanedTreeView = vscode.window.createTreeView('projectLauncherOrphaned', {
    treeDataProvider: orphanedProvider,
    dragAndDropController: orphanedProvider,
    showCollapseAll: true,
  });
  context.subscriptions.push(orphanedTreeView);

  // Clean up terminal tracking when terminals close
  context.subscriptions.push(
    vscode.window.onDidCloseTerminal(closedTerminal => {
      for (const [id, terminal] of activeTerminals) {
        if (terminal === closedTerminal) {
          activeTerminals.delete(id);
          break;
        }
      }
    }),
  );

  // Auto-attach: reattach all alive sessions for current project
  if (config.get<boolean>('session.autoAttach', true) && dtachService.isDtachAvailable()) {
    const currentProject = provider.getCurrentProject();
    const sessions = currentProject?.sessions ?? [];
    let first = true;
    for (const session of sessions) {
      if (session.socketPath && dtachService.isSocketAlive(session.socketPath)) {
        attachToSession(dtachService, session, first);
        first = false;
      }
    }
  }

  // ===========================================
  // Project commands
  // ===========================================

  context.subscriptions.push(
    vscode.commands.registerCommand('projectLauncher.addProject', async () => {
      const workspaceFolders = vscode.workspace.workspaceFolders;
      if (!workspaceFolders || workspaceFolders.length === 0) {
        return vscode.commands.executeCommand('projectLauncher.addProjectFromFolder');
      }

      const folderPath = toWslPath(workspaceFolders[0].uri.fsPath);
      const defaultName = path.basename(folderPath);

      const name = await vscode.window.showInputBox({
        prompt: 'Project name',
        value: defaultName,
        validateInput: (v) => (v.trim() ? null : 'Name cannot be empty'),
      });

      if (name) {
        const trimmedName = name.trim();
        const workspacePath = findOrCreateWorkspace(folderPath, trimmedName);
        await provider.addProject({ name: trimmedName, path: folderPath, workspacePath });
      }
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('projectLauncher.addProjectFromFolder', async () => {
      const uris = await vscode.window.showOpenDialog({
        canSelectFolders: true,
        canSelectFiles: false,
        canSelectMany: false,
        openLabel: 'Select Project Folder',
      });

      if (!uris || uris.length === 0) {
        return;
      }

      const folderPath = toWslPath(uris[0].fsPath);
      const defaultName = path.basename(folderPath);

      const name = await vscode.window.showInputBox({
        prompt: 'Project name',
        value: defaultName,
        validateInput: (v) => (v.trim() ? null : 'Name cannot be empty'),
      });

      if (name) {
        const trimmedName = name.trim();
        const workspacePath = findOrCreateWorkspace(folderPath, trimmedName);
        await provider.addProject({ name: trimmedName, path: folderPath, workspacePath });
      }
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('projectLauncher.openProject', (item: ProjectTreeItem) => {
      if (item?.project) {
        const target = item.project.workspacePath ?? item.project.path;
        const uri = vscode.Uri.file(target);
        vscode.commands.executeCommand('vscode.openFolder', uri, { forceNewWindow: true });
      }
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('projectLauncher.removeProject', async (item: ProjectTreeItem) => {
      if (item?.project) {
        const confirm = await vscode.window.showWarningMessage(
          `Remove "${item.project.name}" from Project Launcher?`,
          { modal: true },
          'Remove',
        );
        if (confirm === 'Remove') {
          await provider.removeProject(item.project.path);
        }
      }
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('projectLauncher.renameProject', async (item: ProjectTreeItem) => {
      if (item?.project) {
        const newName = await vscode.window.showInputBox({
          prompt: 'New project name',
          value: item.project.name,
          validateInput: (v) => (v.trim() ? null : 'Name cannot be empty'),
        });
        if (newName) {
          await provider.renameProject(item.project.path, newName.trim());
        }
      }
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('projectLauncher.cleanupSessions', async () => {
      dtachService.cleanupDeadSockets();
      const removed = await provider.cleanupInvalidSessions(dtachService);
      vscode.window.showInformationMessage(`Cleaned up ${removed} invalid session links.`);
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('projectLauncher.refresh', () => {
      provider.refresh();
    }),
  );

  // ===========================================
  // Session commands
  // ===========================================

  // Link an existing session or create a new one
  context.subscriptions.push(
    vscode.commands.registerCommand('projectLauncher.session.linkToProject', async (item: ProjectTreeItem) => {
      if (!item?.project) {
        return;
      }

      if (!dtachService.isDtachAvailable()) {
        vscode.window.showErrorMessage('dtach is not available. Install with: sudo apt install dtach');
        return;
      }

      const projectSlug = toSessionSlug(item.project.name);

      // Find orphaned sockets (not linked to any project)
      const allLinkedIds = new Set<string>();
      for (const p of provider.getProjects()) {
        for (const s of p.sessions ?? []) {
          allLinkedIds.add(s.id);
        }
      }

      const allSockets = dtachService.listAllSockets().filter(s => s.alive && !allLinkedIds.has(s.id));

      const items: vscode.QuickPickItem[] = [
        { label: '$(add) Create new session', description: 'Create a new persistent session' },
        ...allSockets.map(s => ({
          label: s.topic || s.id,
          description: `${s.projectSlug}/`,
        })),
      ];

      const picked = await vscode.window.showQuickPick(items, {
        placeHolder: 'Select a session to link, or create a new one',
      });

      if (!picked) {
        return;
      }

      if (picked.label.startsWith('$(add)')) {
        const id = `${projectSlug}-${Date.now()}`;
        const socketPath = dtachService.getSocketPath(projectSlug, id);
        const session: SessionRef = { id, name: 'claude', socketPath };
        await provider.addSession(item.project.path, session);
      } else {
        // Link existing orphaned socket
        const socket = allSockets.find(s => (s.topic || s.id) === picked.label);
        if (socket) {
          const session: SessionRef = { id: socket.id, name: socket.topic || socket.id, socketPath: socket.socketPath };
          await provider.addSession(item.project.path, session);
        }
      }
    }),
  );

  // Unlink a specific session
  context.subscriptions.push(
    vscode.commands.registerCommand('projectLauncher.session.unlinkSession', async (item: SessionTreeItem) => {
      await provider.removeSession(item.projectPath, item.session.id);
    }),
  );

  // Unlink all sessions from a project
  context.subscriptions.push(
    vscode.commands.registerCommand('projectLauncher.session.unlinkAllFromProject', async (item: ProjectTreeItem) => {
      if (item?.project) {
        const confirm = await vscode.window.showWarningMessage(
          `Unlink all sessions from "${item.project.name}"?`,
          { modal: true },
          'Unlink All',
        );
        if (confirm === 'Unlink All') {
          await provider.clearAllSessions(item.project.path);
        }
      }
    }),
  );

  // Open project with session
  context.subscriptions.push(
    vscode.commands.registerCommand('projectLauncher.openWithSession', async (item: ProjectTreeItem) => {
      if (!item?.project) {
        return;
      }

      // If no sessions linked, create one first
      if (!item.project.sessions?.length) {
        const projectSlug = toSessionSlug(item.project.name);
        const id = `${projectSlug}-${Date.now()}`;
        const socketPath = dtachService.getSocketPath(projectSlug, id);
        const session: SessionRef = { id, name: 'claude', socketPath };
        await provider.addSession(item.project.path, session);
      }

      const target = item.project.workspacePath ?? item.project.path;
      const uri = vscode.Uri.file(target);
      vscode.commands.executeCommand('vscode.openFolder', uri, { forceNewWindow: false });
    }),
  );

  // New session for a project
  context.subscriptions.push(
    vscode.commands.registerCommand('projectLauncher.session.newForProject', async (item: ProjectTreeItem) => {
      if (!item?.project) {
        return;
      }

      if (!dtachService.isDtachAvailable()) {
        vscode.window.showErrorMessage('dtach is not available. Install with: sudo apt install dtach');
        return;
      }

      try {
        const projectSlug = toSessionSlug(item.project.name);
        const id = `${projectSlug}-${Date.now()}`;
        const socketPath = dtachService.getSocketPath(projectSlug, id);
        const session: SessionRef = { id, name: 'claude', socketPath };

        // Create the dtach session and VS Code terminal
        const terminal = createNewSession(dtachService, session, item.project.path);
        terminal.show();

        // Auto-run command after shell init
        const autoRun = config.get<string>('session.autoRunCommand', 'claude --dangerously-skip-permissions');
        if (autoRun) {
          await new Promise(resolve => setTimeout(resolve, 500));
          terminal.sendText(autoRun);
        }

        await provider.addSession(item.project.path, session);
      } catch (e: any) {
        vscode.window.showErrorMessage(`Failed to create session: ${e.message}`);
      }
    }),
  );

  // Switch to a session (click in tree)
  context.subscriptions.push(
    vscode.commands.registerCommand('projectLauncher.session.switchTo', (item: SessionTreeItem) => {
      dtachService.clearAttentionState(item.session.id);
      attachToSession(dtachService, item.session, true);
    }),
  );

  // Kill a session
  context.subscriptions.push(
    vscode.commands.registerCommand('projectLauncher.session.kill', async (item: SessionTreeItem) => {
      const answer = await vscode.window.showWarningMessage(
        `Kill session "${item.session.name}"?`,
        { modal: true },
        'Kill',
      );
      if (answer !== 'Kill') {
        return;
      }

      try {
        // Dispose terminal (works even if process already exited / "(stopped)")
        const terminal = activeTerminals.get(item.session.id);
        if (terminal) {
          terminal.dispose();
        }
        activeTerminals.delete(item.session.id);

        dtachService.killSession(item.session.socketPath);
        await provider.removeSession(item.projectPath, item.session.id);
        orphanedProvider.refresh();
      } catch (e: any) {
        vscode.window.showErrorMessage(`Failed to kill session: ${e.message}`);
      }
    }),
  );

  // New standalone session (not linked to a project)
  context.subscriptions.push(
    vscode.commands.registerCommand('projectLauncher.session.new', async () => {
      try {
        const id = `standalone-${Date.now()}`;
        const socketPath = dtachService.getSocketPath('standalone', id);
        const session: SessionRef = { id, name: 'claude', socketPath };
        const terminal = createNewSession(dtachService, session, process.env.HOME || '/home');
        terminal.show();
        provider.refresh();
        orphanedProvider.refresh();
      } catch (e: any) {
        vscode.window.showErrorMessage(`Failed to create session: ${e.message}`);
      }
    }),
  );

  // Kill all sessions
  context.subscriptions.push(
    vscode.commands.registerCommand('projectLauncher.session.killAll', async () => {
      if (!dtachService.isDtachAvailable()) {
        vscode.window.showErrorMessage('dtach is not available.');
        return;
      }

      const sockets = dtachService.listAllSockets().filter(s => s.alive);
      if (sockets.length === 0) {
        vscode.window.showInformationMessage('No sessions running.');
        return;
      }

      const answer = await vscode.window.showWarningMessage(
        `Kill ALL ${sockets.length} session(s)? This will terminate every process running in them.`,
        { modal: true },
        'Kill All',
      );
      if (answer !== 'Kill All') {
        return;
      }

      try {
        // Dispose all tracked terminals
        for (const [id, terminal] of activeTerminals) {
          terminal.dispose();
        }
        activeTerminals.clear();

        dtachService.killAll();

        provider.refresh();
        orphanedProvider.refresh();
        vscode.window.showInformationMessage(`Killed ${sockets.length} session(s).`);
      } catch (e: any) {
        vscode.window.showErrorMessage(`Failed to kill sessions: ${e.message}`);
      }
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('projectLauncher.session.refresh', () => {
      provider.refresh();
      orphanedProvider.refresh();
    }),
  );

  // ===========================================
  // Polling
  // ===========================================

  const pollInterval = config.get<number>('session.pollInterval', 5000);
  const intervalHandle = setInterval(() => {
    // Auto-dispose terminals whose dtach process has exited (shows as "(stopped)")
    for (const [id, terminal] of activeTerminals) {
      if (terminal.exitStatus !== undefined) {
        terminal.dispose();
        activeTerminals.delete(id);
      }
    }
    provider.pruneDeadSessions();
    provider.refreshIfChanged();
    orphanedProvider.refreshIfChanged();
  }, pollInterval);
  context.subscriptions.push({ dispose: () => clearInterval(intervalHandle) });
}

export function deactivate() {
  activeTerminals.clear();
}
