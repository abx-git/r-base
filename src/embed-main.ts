import { connectWorkspaceRoot, startApp } from "./app";
import {
  attachHostRootListener,
  notifyHostMutated,
  notifyHostReady,
  parseEmbedBoot,
} from "./lib/host-embed";

const root = document.getElementById("app");
if (!root) throw new Error("#app fehlt");

const boot = parseEmbedBoot();
if (!boot) {
  root.replaceChildren();
  const msg = document.createElement("p");
  msg.className = "embed-boot-error";
  msg.textContent =
    "Embed-Modus: Aufruf mit ?embed=1&parentOrigin=… erforderlich (z. B. aus fsidx).";
  root.append(msg);
  throw new Error("embed boot params missing");
}

const pendingLocId = boot.locId ?? null;

startApp(root, {
  embedMode: true,
  onHostMutate: (reason) => notifyHostMutated(boot.parentOrigin, reason),
});

notifyHostReady(boot.parentOrigin);

attachHostRootListener(boot.parentOrigin, (handle, locId) => {
  const targetLoc = locId ?? pendingLocId;
  void connectWorkspaceRoot(handle, {
    locId: targetLoc,
    message: "Workspace vom Host verbunden.",
  });
});