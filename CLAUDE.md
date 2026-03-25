# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Build & Development

```bash
npm run compile      # Build (tsc → out/)
npm run watch        # Watch mode for development
npm run deploy       # Build + package + install (use this after changes)
```

No linter or test suite configured. Compiling alone does NOT update the running extension — VS Code loads from `~/.vscode-server/extensions/`, not the source directory. Always use `npm run deploy` then reload the VS Code window.

## Architecture

VS Code extension that bookmarks project folders and manages tmux sessions per project. Runs on WSL (paths are converted between Windows ↔ WSL formats).

**Entry point:** `extension.ts` — registers all commands, sets up tree views, starts tmux polling, handles auto-attach on workspace open.

**Tree views (activity bar sidebar):**
- `ProjectTreeProvider` (`projectTreeProvider.ts`) — "Projects" panel. Top-level = `ProjectTreeItem` (bookmarked folders). Children = `TmuxWindowTreeItem` (windows across all linked sessions). Supports drag-and-drop reorder and drop-to-link orphaned sessions. Persists project list to VS Code `globalState`.
- `OrphanedTmuxTreeProvider` (`tmuxTreeProvider.ts`) — "Orphaned Sessions" panel. Shows tmux sessions not linked to any project. Supports drag onto projects to link.

**Services:**
- `TmuxService` (`tmuxService.ts`) — synchronous wrapper around `tmux` CLI via `execFileSync`. All tmux operations (list/create/kill sessions and windows, send-keys) go through here.

**Utilities:**
- `paths.ts` — WSL ↔ Windows path conversion, project name → tmux session name sanitization.
- `types.ts` — shared interfaces (`ProjectEntry`, `TmuxSession`, `TmuxWindow`).

## Key Design Details

- **State storage:** Project list lives in `vscode.ExtensionContext.globalState` under key `projectLauncher.projects`. No files on disk.
- **Tmux polling:** A `setInterval` (default 5s, configurable) calls `refreshIfChanged()` on both tree providers, diffing JSON-serialized tmux state to avoid unnecessary re-renders.
- **Single terminal model:** One VS Code terminal per window tracks the attached tmux session (`activeTerminal` / `activeSessionName` module globals in `extension.ts`). Switching sessions disposes the old terminal.
- **Auto-run:** New tmux windows auto-execute a configurable command (default: `claude --dangerously-skip-permissions`) after a 500ms shell init delay.
- **Migration system:** `migratePathsToWsl()` runs versioned migrations (v2: Windows→WSL paths + single→array tmux sessions; v3: old mount paths→home directory).

## Configuration Keys

Defined in `package.json` under `contributes.configuration`:
- `projectLauncher.focusClaudeCodeOnOpen` — focus Claude Code panel on workspace open
- `projectLauncher.tmux.autoAttach` — auto-attach to linked tmux session on open
- `projectLauncher.tmux.pollInterval` — tmux state polling interval (ms)
- `projectLauncher.tmux.autoRunCommand` — command to run in new tmux windows
