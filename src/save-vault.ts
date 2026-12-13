/**
 * The browser's side of the save vault (scripts/save-vault.mjs): a copy of
 * each save on disk, in the checkout's `.local/saves`, so the record survives
 * a cleared browser, another browser and another address. The browser stores
 * stay the first copy; the vault is best effort and never blocks a save.
 */
export interface VaultEntry {
  serial: number;
  data: string;
}
export type VaultWrite = VaultEntry & { base?: number; force?: boolean };
export interface VaultTransport {
  /** The stored entry, null when there is none; throws when unreachable. */
  get(name: string): Promise<VaultEntry | null>;
  /** "conflict" when the vault holds a newer save than `base`. */
  put(name: string, entry: VaultWrite): Promise<"ok" | "conflict">;
}

/** The vault holds a file for this name that it cannot read. A forced write
 * replaces it, keeping the damaged file in history. */
export class DamagedVaultCopy extends Error {
  constructor() {
    super("The save vault's copy is damaged");
  }
}

const validEntry = (value: unknown): value is VaultEntry =>
  !!value &&
  typeof value === "object" &&
  Number.isSafeInteger((value as VaultEntry).serial) &&
  (value as VaultEntry).serial >= 0 &&
  typeof (value as VaultEntry).data === "string";

/** The vault through the app's own `/api` (the bridge, same origin). */
export function httpVault(
  base = "/api/vault",
  timeoutMs = 4000,
  fetcher: typeof fetch = (...args) => fetch(...args),
): VaultTransport {
  const call = async (path: string, init?: RequestInit) => {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), timeoutMs);
    try {
      return await fetcher(`${base}/${path}`, {
        ...init,
        signal: abort.signal,
        cache: "no-store",
      });
    } finally {
      clearTimeout(timer);
    }
  };
  return {
    async get(name) {
      const response = await call(name);
      if (response.status === 404) {
        // Only the vault's own "nothing stored" counts; any other 404 (an
        // older bridge without the vault) means it cannot be asked.
        const body = await response.json().catch(() => null);
        if (body?.error === "No save on disk") return null;
        throw Error("Save vault unavailable");
      }
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        if (body?.damaged === true) throw new DamagedVaultCopy();
        throw Error(`Save vault answered ${response.status}`);
      }
      const body: unknown = await response.json();
      if (!validEntry(body)) throw Error("Save vault reply is not a save");
      return { serial: body.serial, data: body.data };
    },
    async put(name, entry) {
      const response = await call(name, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(entry),
      });
      if (response.status === 409) return "conflict";
      if (!response.ok) throw Error(`Save vault answered ${response.status}`);
      return "ok";
    },
  };
}
