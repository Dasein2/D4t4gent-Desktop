// Executed by an external MCP client using the bundled Node runtime. No database drivers,
// settings files, shell commands or HTTP credentials. Reserve stdout exclusively for MCP.
import { connect } from "node:net";
import { connect as tlsConnect } from "node:tls";
import { endpoint, ipcOptions } from "./ipc.js";

const token = process.env.D4T4GENT_MCP_TOKEN;
delete process.env.D4T4GENT_MCP_TOKEN;
const match = /^d4v1\.([0-9a-f-]{36})\.([0-9a-f-]{36})\.([a-f0-9]{64})$/.exec(token ?? "");
if (!match) {
  process.stderr.write("D4t4gent MCP: missing or invalid D4T4GENT_MCP_TOKEN.\n");
  process.exit(1);
}
let path: string;
try {
  path = endpoint(match[1]!);
} catch {
  process.stderr.write("D4t4gent MCP: local service directory unavailable. Check the desktop app and user account.\n");
  process.exit(1);
}
const raw = connect(path);
let open = false;
const failed = () => {
  if (!open && !process.exitCode) {
    process.stderr.write(
      "D4t4gent MCP unavailable. Start the desktop app and check service, client and credential.\n"
    );
    process.exitCode = 1;
  }
  raw.destroy();
};
raw.on("error", failed);
const socket = tlsConnect({
  ...ipcOptions,
  socket: raw,
  pskCallback: () => ({ identity: match[2]!, psk: Buffer.from(match[3]!, "hex") }),
  checkServerIdentity: (_host, cert) => (cert.raw ? new Error("Certificate authentication not accepted") : undefined),
});
const timer = setTimeout(failed, 8000);
socket.once("secureConnect", () => {
  clearTimeout(timer);
  // OpenSSL reports an external TLS 1.3 PSK as a reused session even on the first connection.
  if (!socket.authorized || socket.getPeerCertificate()?.raw) return failed();
  open = true;
  process.stdin.pipe(socket).pipe(process.stdout, { end: false });
});
socket.on("error", failed);
process.stdout.on("error", () => socket.destroy());
process.stdin.on("error", () => socket.destroy());
raw.once("close", () => {
  clearTimeout(timer);
  if (!open) failed();
  process.stdin.pause();
  process.stdin.destroy();
});
