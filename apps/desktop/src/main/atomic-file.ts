import { rename, writeFile } from "node:fs/promises";

let tmpSeq = 0;

/** Unique temp path — a shared one lets a second instance steal our rename. */
export function tmpPathFor(target: string): string {
  tmpSeq += 1;
  return `${target}.${process.pid}-${tmpSeq}.tmp`;
}

export async function writeFileAtomic(
  target: string,
  data: string,
): Promise<void> {
  const tmp = tmpPathFor(target);
  await writeFile(tmp, data, "utf-8");
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(tmp, target);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      // Windows antivirus/indexers can briefly hold the destination during
      // rename. Retry a few times without deleting the complete temp file;
      // a persistent failure stays observable and recoverable.
      if (
        (code === "EPERM" || code === "EACCES" || code === "EBUSY") &&
        attempt < 5
      ) {
        await new Promise((resolve) => setTimeout(resolve, 25 * 2 ** attempt));
        continue;
      }
      console.error("[atomic-file] atomic replace failed", {
        target: target.split(/[\\/]/).pop(),
        tmp: tmp.split(/[\\/]/).pop(),
        code,
      });
      throw err;
    }
  }
}
