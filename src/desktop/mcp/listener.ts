import { createServer, type Server, type TLSSocket } from "node:tls";
import { serveStdio, StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { listenEndpoint, ipcOptions } from "./ipc.js";
import { active, type Client, type McpStore } from "./store.js";
import { McpTools, protocol } from "./tools.js";

export class McpListener {
  private server?: Server;
  private generation = 0;
  private readonly sessions = new Map<TLSSocket, Client>();
  private readonly verified = new WeakMap<TLSSocket, Client>();
  private readonly monitor: NodeJS.Timeout;
  constructor(
    private readonly store: McpStore,
    private readonly tools: McpTools,
    private readonly notify: () => void
  ) {
    this.monitor = setInterval(() => this.refresh(), 1000);
    this.monitor.unref();
  }

  get listening() {
    return !!this.server?.listening;
  }
  connected(id: string) {
    return [...this.sessions.values()].filter(c => c.id === id).length;
  }

  refresh() {
    this.tools.recheck();
    for (const [socket, client] of this.sessions) {
      if (!this.store.state.enabled || !active(client) || !this.store.state.clients.includes(client))
        socket.destroy();
    }
  }

  async start() {
    if (this.listening) return;
    const generation = ++this.generation;
    const path = await listenEndpoint(this.store.state.channel);
    // A Unix socket probe may have yielded to a stop or a shutdown.
    if (generation !== this.generation) throw new Error("MCP startup cancelled");
    const server = createServer(
      {
        ...ipcOptions,
        handshakeTimeout: 5000,
        pskCallback: (socket, identity) => {
          const state = this.store.state;
          const client = state.clients.find(c => c.id === identity);
          if (server !== this.server || !state.enabled || !client || !active(client)) return null;
          this.verified.set(socket, client);
          return Buffer.from(client.key, "hex");
        },
      },
      socket => {
        socket.on("error", () => socket.destroy());
        const client = this.verified.get(socket);
        if (
          server !== this.server ||
          !client ||
          !active(client) ||
          !this.store.state.enabled ||
          !this.store.state.clients.includes(client) ||
          this.connected(client.id) >= 6
        )
          return socket.destroy();
        this.sessions.set(socket, client);
        const controller = new AbortController();
        const transport = new StdioServerTransport(socket, socket, { maxBufferSize: 96 * 1024 });
        const handle = serveStdio(() => protocol(client, this.tools, controller.signal), {
          transport,
          maxSubscriptions: 4,
          onerror: () => socket.destroy(),
        });
        socket.once("close", () => {
          controller.abort();
          this.sessions.delete(socket);
          this.notify();
          void handle.close().catch(() => undefined);
        });
        this.store.log({ client: client.name, clientId: client.id, action: "connect", status: "OK" });
        this.notify();
      }
    );
    server.maxConnections = 32;
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(path, () => {
        server.off("error", reject);
        server.on("error", () => {
          if (this.server === server) this.stop();
        });
        resolve();
      });
    });
  }

  stop() {
    ++this.generation;
    const server = this.server;
    this.server = undefined;
    if (server?.listening) server.close();
    for (const socket of this.sessions.keys()) socket.destroy();
    if (server) this.notify();
  }

  shutdown() {
    clearInterval(this.monitor);
    this.tools.shutdown();
    this.stop();
  }
}
