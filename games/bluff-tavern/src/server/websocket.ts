import type { Server } from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import { view, type Game } from "../game/engine.ts";
import type { Command, Reply } from "../shared/protocol.ts";
import { openRooms, seat } from "./rooms.ts";
type Client = { socket: WebSocket; key: string; id: string; alive: boolean };
function reply(client: Client, data: Reply) {
  const ws = client.socket;
  if (ws.bufferedAmount > 65536) ws.terminate();
  else if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data));
}
export function attach(server: Server, path: string, dev = false) {
  const rooms = openRooms(path);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 2048 });
  const clients = new Set<Client>();
  const listeners = new Map<string, Set<Client>>();
  const timers = new Map<string, NodeJS.Timeout>();
  function cancel(id: string) {
    clearTimeout(timers.get(id));
    timers.delete(id);
  }
  function detach(c: Client) {
    const room = listeners.get(c.id);
    room?.delete(c);
    if (room?.size === 0) {
      cancel(c.id);
      listeners.delete(c.id);
    }
    c.id = "";
  }
  function deliver(c: Client, id: string, game: Game) {
    const i = seat(game, c.key);
    if (i < 0) {
      detach(c);
      reply(c, { left: true });
    } else reply(c, view(game, i, id, Date.now()));
  }
  function processCommand(c: Client, a: Command) {
    try {
      const { id, game, changed } = rooms.run(a);
      if (c.id !== id || c.key !== a.key) {
        detach(c);
        c.id = id;
        c.key = a.key;
        if (!listeners.has(id)) listeners.set(id, new Set());
        listeners.get(id)!.add(c);
      }
      if (changed)
        for (const player of listeners.get(id)!) deliver(player, id, game);
      else deliver(c, id, game);
      if (changed || !timers.has(id)) schedule(id, game);
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      reply(c, {
        error: /^[\u4e00-\u9fff]/.test(message) ? message : "连接失败，请重试",
      });
    }
  }
  function schedule(id: string, game: Game) {
    cancel(id);
    if (!listeners.has(id) || !["show", "play"].includes(game.phase)) return;
    timers.set(
      id,
      setTimeout(
        () => {
          timers.delete(id);
          const client = listeners.get(id)?.values().next().value;
          if (client)
            processCommand(client, { op: "poll", key: client.key, id });
        },
        Math.max(1, game.until - Date.now()),
      ),
    );
  }
  server.on("upgrade", (req, socket, head) => {
    if (req.url !== "/room") {
      if (!dev || !req.url?.startsWith("/@vite-hmr")) socket.destroy();
      return;
    }
    const origin = req.headers.origin;
    if (
      origin &&
      origin !== "http://" + req.headers.host &&
      origin !== "https://" + req.headers.host
    ) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const client: Client = { socket: ws, id: "", key: "", alive: true };
      clients.add(client);
      ws.on("pong", () => {
        client.alive = true;
      });
      ws.on("close", () => {
        detach(client);
        clients.delete(client);
      });
      ws.on("error", () => ws.terminate());
      let tokens = 16,
        last = Date.now();
      ws.on("message", (raw, binary) => {
        const now = Date.now();
        tokens = Math.min(16, tokens + (now - last) / 200);
        last = now;
        if (binary || tokens < 1) {
          ws.close(1008);
          return;
        }
        tokens--;
        try {
          processCommand(client, JSON.parse(raw.toString()));
        } catch {
          ws.close(1007);
        }
      });
    });
  });
  const heartbeat = setInterval(() => {
    for (const c of clients) {
      if (!c.alive) c.socket.terminate();
      else {
        c.alive = false;
        c.socket.ping();
      }
    }
  }, 25000);
  return () => {
    clearInterval(heartbeat);
    for (const id of timers.keys()) cancel(id);
    for (const c of clients) c.socket.terminate();
    wss.close();
    rooms.close();
  };
}
