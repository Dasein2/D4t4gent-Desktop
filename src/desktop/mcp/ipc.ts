import { tmpdir } from "node:os";
import { join } from "node:path";
import { constants } from "node:crypto";

// One private IPC endpoint per desktop installation. The channel is a public locator, not a credential.
export function endpoint(channel: string) {
  if (!/^[0-9a-f-]{36}$/.test(channel)) throw new Error("Invalid channel");
  return process.platform === "win32"
    ? "\\\\.\\pipe\\D4t4gent-mcp-" + channel
    : join(tmpdir(), "d4-" + channel + ".sock");
}

// Node's external PSK callback uses SHA-256. Do not negotiate certificates, plain sockets,
// earlier protocols or session tickets. A fresh handshake authenticates each stdio process.
export const ipcOptions = {
  minVersion: "TLSv1.3",
  maxVersion: "TLSv1.3",
  ciphers: "TLS_AES_128_GCM_SHA256",
  secureOptions: constants.SSL_OP_NO_TICKET,
} as const;
