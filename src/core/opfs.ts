/** Penyimpanan file lokal memakai OPFS (Origin Private File System) dengan fallback IndexedDB. */
const FILE_DIR = 'files';

type DirHandle = FileSystemDirectoryHandle;

async function dir(create = true): Promise<DirHandle | null> {
  try {
    const storage = navigator.storage as StorageManager & { getDirectory?: () => Promise<DirHandle> };
    if (!storage?.getDirectory) return null;
    const root = await storage.getDirectory();
    return await root.getDirectoryHandle(FILE_DIR, { create });
  } catch {
    return null;
  }
}

export async function opfsAvailable(): Promise<boolean> {
  return (await dir(true)) !== null;
}

export async function opfsWrite(name: string, blob: Blob): Promise<boolean> {
  const d = await dir();
  if (!d) return false;
  try {
    const fh = await d.getFileHandle(name, { create: true });
    const w = await fh.createWritable();
    await w.write(blob);
    await w.close();
    return true;
  } catch {
    return false;
  }
}

export async function opfsRead(name: string): Promise<Blob | null> {
  const d = await dir(false);
  if (!d) return null;
  try {
    const fh = await d.getFileHandle(name);
    const f = await fh.getFile();
    return f;
  } catch {
    return null;
  }
}

export async function opfsDelete(name: string): Promise<void> {
  const d = await dir(false);
  if (!d) return;
  try {
    await d.removeEntry(name);
  } catch {
    /* file mungkin tidak ada */
  }
}

export async function opfsList(): Promise<string[]> {
  const d = await dir(false);
  if (!d) return [];
  const out: string[] = [];
  try {
    for await (const [name] of (d as unknown as { entries: () => AsyncIterable<[string, unknown]> }).entries()) out.push(name);
  } catch { /* */ }
  return out;
}

export async function opfsClear(): Promise<void> {
  try {
    const storage = navigator.storage as StorageManager & { getDirectory?: () => Promise<DirHandle> };
    if (!storage?.getDirectory) return;
    const root = await storage.getDirectory();
    await root.removeEntry(FILE_DIR, { recursive: true });
  } catch {
    /* tidak ada folder */
  }
}
