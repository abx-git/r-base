/** Host-Protokoll für fsidx-Einbettung (Parität zu fsidx rbase-embed.ts). */
export const HOST_PROTOCOL_VERSION = 1;

export const HOST_READY_MESSAGE = "r-base/host-ready";
export const HOST_ROOT_MESSAGE = "r-base/host-root";
export const HOST_MUTATED_MESSAGE = "r-base/host-mutated";

export type EmbedBoot = {
  parentOrigin: string;
  locId?: string | null;
};

export function parseEmbedBoot(): EmbedBoot | null {
  const params = new URLSearchParams(window.location.search);
  if (params.get("embed") !== "1") return null;
  const parentOrigin = params.get("parentOrigin")?.trim();
  if (!parentOrigin) return null;
  try {
    new URL(parentOrigin);
  } catch {
    return null;
  }
  const locIdRaw = params.get("locId");
  const locId = locIdRaw?.trim() ? locIdRaw.trim() : null;
  return { parentOrigin, locId };
}

export function postToHost(parentOrigin: string, payload: Record<string, unknown>): void {
  if (window.parent === window) return;
  window.parent.postMessage(payload, parentOrigin);
}

export function notifyHostReady(parentOrigin: string): void {
  postToHost(parentOrigin, {
    type: HOST_READY_MESSAGE,
    hostProtocol: HOST_PROTOCOL_VERSION,
  });
}

export function notifyHostMutated(parentOrigin: string, reason?: string): void {
  postToHost(parentOrigin, {
    type: HOST_MUTATED_MESSAGE,
    ...(reason ? { reason } : {}),
  });
}

export function attachHostRootListener(
  parentOrigin: string,
  onRoot: (handle: FileSystemDirectoryHandle, locId: string | null) => void,
): () => void {
  const listener = (event: MessageEvent) => {
    if (event.origin !== parentOrigin) return;
    const data = event.data;
    if (!data || typeof data !== "object") return;
    const msg = data as Record<string, unknown>;
    if (msg.type !== HOST_ROOT_MESSAGE) return;
    const protocol = typeof msg.hostProtocol === "number" ? msg.hostProtocol : 0;
    if (protocol < HOST_PROTOCOL_VERSION) return;
    const handle = msg.rootHandle;
    if (!handle || typeof handle !== "object") return;
    const locId =
      typeof msg.locId === "string" && msg.locId.trim()
        ? msg.locId.trim()
        : msg.locId === null
          ? null
          : null;
    onRoot(handle as FileSystemDirectoryHandle, locId);
  };
  window.addEventListener("message", listener);
  return () => window.removeEventListener("message", listener);
}