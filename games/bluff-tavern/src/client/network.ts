import type { Command, Reply } from "../shared/protocol.ts";
export function connect(
  receive: (data: Reply) => void,
  offline: (reconnecting: boolean) => void,
) {
  let socket: WebSocket | undefined,
    retry: number | undefined,
    resume: Command | undefined;
  let timeout: number | undefined;
  let delay = 500,
    pending = false;
  function close() {
    window.clearTimeout(timeout);
    window.clearTimeout(retry);
    resume = undefined;
    pending = false;
    const old = socket;
    socket = undefined;
    old?.close();
  }
  function send(command: Command) {
    if (pending) return;
    pending = true;
    timeout = window.setTimeout(() => socket?.close(), 8500);
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(command));
      return;
    }
    window.clearTimeout(retry);
    const ws = new WebSocket(
      new URL("/room", location.href.replace(/^http/, "ws")),
    );
    socket = ws;
    if (command.op === "poll") resume = command;
    ws.onopen = () => {
      if (socket === ws) ws.send(JSON.stringify(command));
    };
    ws.onmessage = (event) => {
      if (socket !== ws) return;
      window.clearTimeout(timeout);
      pending = false;
      delay = 500;
      const data: Reply = JSON.parse(event.data);
      if ("id" in data) resume = { op: "poll", id: data.id, key: command.key };
      receive(data);
    };
    ws.onclose = () => {
      if (socket !== ws) return;
      window.clearTimeout(timeout);
      socket = undefined;
      pending = false;
      offline(!!resume);
      if (resume) {
        retry = window.setTimeout(() => {
          if (resume) send(resume);
        }, delay);
        delay = Math.min(8000, delay * 2);
      }
    };
  }
  return {
    send,
    close,
    get busy() {
      return pending;
    },
  };
}
