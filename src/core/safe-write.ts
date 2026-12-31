/**
 * Shared safe-file-write primitives.
 *
 * Owns the filesystem safety mechanics used by anchored editing: dev/ino
 * file identity, same-node unlink, and fsync'd exclusive-create temporary
 * files for atomic renames. Callers keep their own error types and codes by
 * supplying a `fail` factory and code strings; this module owns no feature
 * policy.
 */

import { constants as fsConstants, type Stats } from "node:fs";
import { lstat, open, unlink } from "node:fs/promises";

/** Builds the caller's typed error for one code; the message must stay bounded. */
export type SafeWriteFail = (code: string, message: string) => Error;

export interface SafeWriteIdentityCodes {
  /** Code for a path that is a symlink. */
  readonly escaped: string;
  /** Code for a path that is not a regular file. */
  readonly invalid: string;
}

export interface FileIdentity {
  readonly dev: bigint | number;
  readonly ino: bigint | number;
  readonly birthtimeMs: number;
  readonly mtimeMs: number;
  readonly size: number;
}

export function identityOf(stats: Stats): FileIdentity {
  return {
    dev: stats.dev,
    ino: stats.ino,
    birthtimeMs: stats.birthtimeMs,
    mtimeMs: stats.mtimeMs,
    size: stats.size,
  };
}

export function sameNodeIdentity(left: FileIdentity, right: FileIdentity): boolean {
  return left.dev === right.dev
    && left.ino === right.ino
    && left.birthtimeMs === right.birthtimeMs;
}

/** Regular-file identity, or undefined when the path does not exist. */
async function regularFileIdentity(
  fail: SafeWriteFail,
  path: string,
  label: string,
  codes: SafeWriteIdentityCodes,
): Promise<FileIdentity | undefined> {
  try {
    const stats = await lstat(path, { bigint: false });
    if (stats.isSymbolicLink()) {
      throw fail(codes.escaped, `${label} '${path}' is a symlink`);
    }
    if (!stats.isFile()) {
      throw fail(codes.invalid, `${label} '${path}' is not a regular file`);
    }
    return identityOf(stats);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** Unlinks `path` only when it still names the same inode the caller saw. */
export async function unlinkIfSameNode(
  fail: SafeWriteFail,
  path: string,
  expected: FileIdentity,
  codes: SafeWriteIdentityCodes,
): Promise<boolean> {
  const current = await regularFileIdentity(fail, path, "path", codes);
  if (!current || !sameNodeIdentity(current, expected)) return false;
  try {
    await unlink(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/**
 * Creates an exclusive temporary file with the given content and mode,
 * fsyncs it, and returns its identity for pre-rename verification. Raw
 * filesystem errors propagate after same-node cleanup.
 */
export async function createAtomicTempFile(
  fail: SafeWriteFail,
  codes: SafeWriteIdentityCodes,
  tempPath: string,
  content: string,
  mode: number,
): Promise<FileIdentity> {
  const file = await open(tempPath, fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY, mode);
  let initialIdentity: FileIdentity | undefined;
  let closed = false;
  try {
    initialIdentity = identityOf(await file.stat());
    await file.writeFile(content, "utf8");
    await file.sync();
    await file.chmod(mode);
    const identity = identityOf(await file.stat());
    await file.close();
    closed = true;
    return identity;
  } catch (error) {
    if (!closed) {
      try {
        await file.close();
      } catch {
        // Preserve the write error; cleanup still checks the created file identity.
      }
      closed = true;
    }
    if (initialIdentity) await unlinkIfSameNode(fail, tempPath, initialIdentity, codes);
    throw error;
  } finally {
    if (!closed) await file.close();
  }
}
