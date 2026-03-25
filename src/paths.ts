import { execFileSync } from 'child_process';

/**
 * Convert a Windows path to a WSL path. No-op if already a WSL/posix path.
 * e.g. "/home/emersonmccuin/projects/foo" -> "/home/emersonmccuin/projects/foo"
 */
export function toWslPath(p: string): string {
  const winMatch = p.match(/^([A-Za-z]):[\\\/](.*)/);
  if (winMatch) {
    const drive = winMatch[1].toLowerCase();
    const rest = winMatch[2].replace(/\\/g, '/');
    return `/mnt/${drive}/${rest}`;
  }
  return p;
}

/**
 * Convert a WSL path to a Windows path.
 * e.g. "/home/emersonmccuin/projects/foo" -> "/home/emersonmccuin/projects/foo"
 */
export function toWindowsPath(p: string): string {
  const wslMatch = p.match(/^\/mnt\/([a-z])\/(.*)/);
  if (wslMatch) {
    const drive = wslMatch[1].toUpperCase();
    const rest = wslMatch[2].replace(/\//g, '\\');
    return `${drive}:\\${rest}`;
  }
  return p;
}

/**
 * Sanitize a project name into a valid session slug.
 * Replaces non-alphanumeric chars (except hyphens) with hyphens, lowercased.
 */
export function toSessionSlug(projectName: string): string {
  return projectName
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}
