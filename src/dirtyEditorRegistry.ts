import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

function targetKey(filename: string, canonical = true) {
  let target = path.resolve(filename);
  try {
    if (canonical) target = fs.realpathSync.native(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return createHash("sha256").update(target).digest("hex");
}

function missing(error: unknown) {
  return (error as NodeJS.ErrnoException)?.code === "ENOENT";
}

// Extension hosts sharing this storage publish only hashes of dirty workspace
// paths. Each host atomically replaces its own snapshot; no editor text is read.
export class DirtyEditorRegistry {
  private readonly snapshot = `${process.pid}-${randomUUID()}.json`;
  private readonly dirty = new Map<string, string>();
  constructor(private readonly directory: string) {}

  setDirty(filename: string, dirty: boolean, workspaceFile = true) {
    if (this.dirty.has(filename) === dirty) return;
    const next = new Map(this.dirty);
    if (dirty) next.set(filename, targetKey(filename, workspaceFile));
    else next.delete(filename);
    if (next.size) {
      fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 });
      const temporary = path.join(this.directory, this.snapshot + ".tmp");
      fs.writeFileSync(temporary, JSON.stringify([...new Set(next.values())]), { mode: 0o600 });
      fs.renameSync(temporary, path.join(this.directory, this.snapshot));
    } else this.dispose();
    if (dirty) this.dirty.set(filename, next.get(filename)!);
    else this.dirty.delete(filename);
  }

  assertWritable(filename: string) {
    const keys = new Set([targetKey(filename), targetKey(filename, false)]);
    let files: string[];
    try {
      files = fs.readdirSync(this.directory);
    } catch (error) {
      if (missing(error)) return;
      throw error;
    }
    for (const file of files) {
      const match = /^(\d+)-[0-9a-f-]{36}\.json$/.exec(file);
      if (!match) continue;
      // A crashed extension host has no live editor buffers. Ignore its snapshot
      // only when the OS confirms that its process no longer exists.
      try {
        process.kill(Number(match[1]), 0);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") continue;
      }
      let snapshot;
      try {
        snapshot = JSON.parse(fs.readFileSync(path.join(this.directory, file), "utf8"));
      } catch (error) {
        if (missing(error)) continue;
        throw error;
      }
      if (!Array.isArray(snapshot) || snapshot.some((id) => typeof id !== "string"))
        throw new Error("Cannot verify open editor state.");
      if (snapshot.some((id) => keys.has(id)))
        throw new Error(
          "The output file has unsaved editor changes in an open VS Code window. Save or discard them before retrying."
        );
    }
  }

  dispose() {
    try {
      fs.unlinkSync(path.join(this.directory, this.snapshot));
    } catch (error) {
      if (!missing(error)) throw error;
    }
    this.dirty.clear();
  }
}
