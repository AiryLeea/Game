import { createServer } from "node:http";
import { readFileSync, readdirSync } from "node:fs";
import { extname, relative } from "node:path";
import { attach } from "./websocket.ts";
const dev = process.argv.includes("--dev");
const server = createServer();
if (dev) {
  const { createServer: createVite } = await import("vite");
  const vite = await createVite({
    server: {
      fs: {
        deny: [
          ".env",
          ".env.*",
          "*.{crt,pem}",
          "**/.git/**",
          "**/data/**",
          "**/.cache/**",
          "**/*.sqlite*",
          "**/*.db*",
        ],
      },
      middlewareMode: true,
      hmr: { server, path: "/@vite-hmr" },
    },
  });
  server.on("request", vite.middlewares);
} else {
  const mime: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css",
    ".js": "text/javascript",
    ".svg": "image/svg+xml",
    ".webmanifest": "application/manifest+json",
  };
  const files = new Map<string, Buffer>();
  for (const file of readdirSync("dist", {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!file.isFile() || !mime[extname(file.name)]) continue;
    const path = file.parentPath + "/" + file.name;
    files.set(
      "/" + relative("dist", path).replaceAll("\\", "/"),
      readFileSync(path),
    );
  }
  server.on("request", (req, res) => {
    const path = req.url?.split("?")[0] || "/";
    const file = path === "/" ? "/index.html" : path;
    const body = files.get(file);
    if (!body) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, {
      "Content-Type": mime[extname(file)],
      "Cache-Control": "no-cache",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(body);
  });
}
const close = attach(server, process.env.DB_PATH || "data/rooms.sqlite", dev);
const host = process.env.HOST || "127.0.0.1";
const port = Number(process.env.PORT || 3000);
server.listen(port, host, () =>
  console.log("Bluff Tavern http://" + host + ":" + port),
);
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () => {
    close();
    server.close();
  });
