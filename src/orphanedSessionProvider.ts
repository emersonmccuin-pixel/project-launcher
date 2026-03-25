import * as vscode from 'vscode';
import { DtachService } from './dtachService.js';
import { DtachSocket, SessionRef } from './types.js';
import { ProjectTreeProvider, SessionTreeItem } from './projectTreeProvider.js';

const ORPHAN_MIME_TYPE = 'application/vnd.code.tree.projectlauncherorphaned';

/**
 * Shows dtach sessions that are NOT linked to any project.
 * Flat list of sessions, draggable onto projects to link.
 */
export class OrphanedSessionProvider
  implements vscode.TreeDataProvider<SessionTreeItem>, vscode.TreeDragAndDropController<SessionTreeItem>
{
  private _onDidChangeTreeData = new vscode.EventEmitter<SessionTreeItem | undefined | null | void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  readonly dropMimeTypes: string[] = [];
  readonly dragMimeTypes = [ORPHAN_MIME_TYPE];

  private lastState = '';

  constructor(
    private dtachService: DtachService,
    private projectProvider: ProjectTreeProvider,
  ) {}

  refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  refreshIfChanged(): boolean {
    const linked = this.projectProvider.getLinkedSessionIds();
    const orphaned = this.dtachService.listAllSockets().filter(s => s.alive && !linked.has(s.id));

    const state = JSON.stringify(orphaned.map(s => ({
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

  getTreeItem(element: SessionTreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(element?: SessionTreeItem): SessionTreeItem[] {
    if (element) {
      return [];
    }

    if (!this.dtachService.isDtachAvailable()) {
      return this.makePlaceholder('dtach not available');
    }

    const linked = this.projectProvider.getLinkedSessionIds();
    const orphaned = this.dtachService.listAllSockets().filter(s => s.alive && !linked.has(s.id));

    if (orphaned.length === 0) {
      return this.makePlaceholder('No orphaned sessions');
    }

    return orphaned.map(socket => {
      const sessionRef: SessionRef = {
        id: socket.id,
        name: socket.topic || socket.id,
        socketPath: socket.socketPath,
      };
      return new SessionTreeItem(sessionRef, '', socket);
    });
  }

  // --- Drag support ---

  handleDrag(source: readonly SessionTreeItem[], dataTransfer: vscode.DataTransfer): void {
    const sessions: SessionRef[] = source.map(item => item.session);
    if (sessions.length > 0) {
      dataTransfer.set(ORPHAN_MIME_TYPE, new vscode.DataTransferItem(JSON.stringify(sessions)));
    }
  }

  // --- Helpers ---

  private makePlaceholder(message: string): SessionTreeItem[] {
    const dummyRef: SessionRef = { id: '', name: message, socketPath: '' };
    const placeholder = new SessionTreeItem(dummyRef, '', undefined);
    placeholder.iconPath = new vscode.ThemeIcon('info');
    placeholder.contextValue = 'placeholder';
    placeholder.command = undefined;
    return [placeholder];
  }
}
