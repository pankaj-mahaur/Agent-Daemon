// Small files ad writes for itself (a "told the user today" stamp, the hook log) must not follow
// a link: a repo or another user could plant a symlink at the path, and a plain write would
// overwrite whatever it points at. A link (or anything that is not a regular file) at the path is
// refused; a new file is written whole to a fresh name opened exclusively with O_NOFOLLOW, then
// renamed into place (a rename replaces the name, never the target). Imports only built-ins.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;

/** The path is absent or a regular file (not a link, directory or device). */
export function plainOrAbsent(file) {
  try {
    return fs.lstatSync(file).isFile();
  } catch (e) {
    return e?.code === "ENOENT";
  }
}

/** lstat's answer for the path (null when absent); a link is returned as a link, never followed. */
export function lstatOrNull(file) {
  try {
    return fs.lstatSync(file);
  } catch {
    return null;
  }
}

/**
 * Write `text` as the whole content of `file` without following a link there.
 * @returns {boolean} false when the path holds a link or other non-file (nothing written)
 */
export function writeFileNoFollow(file, text) {
  if (!plainOrAbsent(file)) return false;
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`);
  let fd;
  try {
    fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NOFOLLOW, 0o600);
    fs.writeFileSync(fd, text);
    fs.closeSync(fd);
    fd = undefined;
    // (A link planted since the check is replaced as a name by the rename, not written through.)
    fs.renameSync(tmp, file);
    return true;
  } catch (e) {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // already closed
      }
    }
    try {
      fs.unlinkSync(tmp);
    } catch {
      // no temp file left
    }
    throw e;
  }
}

/**
 * Append `text` to `file` without following a link there (O_NOFOLLOW; a link is refused first).
 * @returns {boolean} false when the path holds a link or other non-file (nothing written)
 */
export function appendFileNoFollow(file, text) {
  if (!plainOrAbsent(file)) return false;
  const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | NOFOLLOW, 0o600);
  try {
    fs.writeFileSync(fd, text);
  } finally {
    fs.closeSync(fd);
  }
  return true;
}
