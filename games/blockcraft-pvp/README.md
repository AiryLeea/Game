# Blockcraft PvP

浏览器方块竞技射击游戏（电脑 + 手机，支持人机对战、单机和联机）。

## 运行

单机直接打开 `index.html`。

开发需要 Node.js 24+。运行 `npm start`，Windows 下也可以双击 `start.bat`。

本机访问 [localhost:8080](http://localhost:8080)，其他设备使用终端显示的局域网地址。

## 联机

创建房间后，把房间码发给其他玩家。大家需要连接同一个协调服务。开发版之间可以联机，发行版需要版本号一致。

开发时可以只启动前端，连接公网协调服务。

```sh
npm start -- --signal wss://isp.leea.top:8445/sig
```

也可以运行 `npm start`，另开一个终端运行 `npm run signal`（Python 3.10+）。同一局域网内只需一台电脑启动这两个服务，其他人用浏览器访问即可。

## 构建

```sh
npm run build
npm run preview
```

构建产物位于 `dist/`，预览地址为 [localhost:8081](http://localhost:8081)。

## 自部署

将 `dist/` 的内容部署到静态网站根目录。每次构建都会替换整个目录。

运行协调服务（Python 3.10+）。

```sh
npm run signal
```

游戏默认连接本站的 `/sig`。公网部署使用 HTTPS，将 `/sig` 及其子路径反向代理到 `http://127.0.0.1:8765`，保留请求路径和查询参数，启用 WebSocket。访问 `/sig/health` 可检查服务状态。

服务默认将存档写入 `data/rooms.sqlite`，从 `dist/release.json` 读取版本信息。可通过环境变量 `BC_ARCHIVE` 和 `BC_RELEASE_FILE` 指定路径。

信令、STUN 和 MQTT 地址见 [net-config.js](net-config.js)。

## 测试

```sh
npm test
npm run test:server
```

浏览器测试使用 Chromium 或 Edge，分别运行 `npm run test:boot`、`npm run test:ui` 和 `npm run test:lan`。联机测试会启动临时协调服务，需要 Python 3.10+。

## 许可

[MIT](LICENSE) · [Three.js](assets/vendor/LICENSE.txt) · [音频素材](assets/audio/LICENCES.md)
