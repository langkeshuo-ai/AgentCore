import { rename, unlink, writeFile } from "node:fs/promises";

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
  try {
    await writeFile(tmp, data, "utf-8");
    await rename(tmp, target);
  } catch (err) {
    await unlink(tmp).catch(() => undefined);
    throw err;
  }
}
