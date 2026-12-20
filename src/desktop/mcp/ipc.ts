import { lstatSync, mkdirSync, unlinkSync } from "node:fs";
import { connect } from "node:net";
import { posix } from "node:path";
import { constants } from "node:crypto";

// macOS TMPDIR can exceed sockaddr_un.sun_path and differs between a GUI
// process and a terminal client. Both ends derive a short path from the UID.
export function socketPath(channel: string, uid: number, darwin: boolean) {
  if (!/^[0-9a-f-]{36}$/.test(channel) || !Number.isSafeInteger(uid) || uid < 0) {
    throw new Error("Invalid IPC address");
  }
  return posix.join(darwin ? "/private/tmp" : "/tmp", "d4t4gent-" + uid, channel + ".sock");
}

// One private IPC endpoint per desktop installation. The channel is a public locator, not a credential.
export function endpoint(channel: string, create = false) {
  if (!/^[0-9a-f-]{36}$/.test(channel)) throw new Error("Invalid channel");
  if (process.platform === "win32") return "\\\\.\\pipe\\D4t4gent-mcp-" + channel;
  const uid = process.getuid!();
  const path = socketPath(channel, uid, process.platform === "darwin");
  const dir = posix.dirname(path);
  if (create) {
    try { mkdirSync(dir, { mode: 0o700 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  }
  const info = lstatSync(dir);
  if (!info.isDirectory() || info.uid !== uid || (info.mode & 0o077) !== 0) throw new Error("Unsafe IPC directory");
  return path;
}

export async function listenEndpoint(channel: string) {
  const path = endpoint(channel, true);
  if (process.platform === "win32") return path;
  const old = lstatSync(path, { throwIfNoEntry: false });
  if (!old) return path;
  if (!old.isSocket() || old.uid !== process.getuid!()) throw new Error("Unsafe IPC entry");
  // Recover only our own stale socket after an abnormal exit. A live
  // instance, symlink or regular file must never be removed.
  const stale = await new Promise<boolean>(resolve => {
    const probe = connect(path);
    probe.setTimeout(1000, () => { probe.destroy(); resolve(false); });
    probe.once("connect", () => { probe.destroy(); resolve(false); });
    probe.once("error", e => resolve((e as NodeJS.ErrnoException).code === "ECONNREFUSED"));
  });
  const current = lstatSync(path, { throwIfNoEntry: false });
  if (!current) return path;
  if (!stale || !current.isSocket() || current.dev !== old.dev || current.ino !== old.ino) throw new Error("IPC in use");
  unlinkSync(path);
  return path;
}

// Node's external PSK callback uses SHA-256. Do not negotiate certificates, plain sockets,
// earlier protocols or session tickets. A fresh handshake authenticates each stdio process.
export const ipcOptions = {
  minVersion: "TLSv1.3",
  maxVersion: "TLSv1.3",
  ciphers: "TLS_AES_128_GCM_SHA256",
  secureOptions: constants.SSL_OP_NO_TICKET,
} as const;
