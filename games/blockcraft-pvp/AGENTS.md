# Blockcraft PvP

- `src/` 下的经典脚本共享全局作用域，加载顺序由 `index.html` 中的 `SOURCES` 决定。增删脚本后运行 `npm run check`。
- `npm start` 直接加载源码。发布时用 `npm run build -- YYYYMMDD-N` 指定版本，N 为 1 至 8 位数字。同一版本号只对应一份发行包。
- 改动战斗或移动规则时，同步核对客户端和房主的判定。
- 修改持握或装填动作后，检查电脑与手机横屏的第一、第三人称视角，附取弹、送弹和回握的关键帧截图。

## 浏览器测试

只在隔离的无头浏览器中运行。禁止抢占前台焦点、锁定鼠标或键盘、进入全屏。

- 每个测试上下文在载入游戏前注入并验证 [tests/isolation.cjs](tests/isolation.cjs)。Playwright 使用 `context.addInitScript`，CDP 使用 `Page.addScriptToEvaluateOnNewDocument`。
- 用 `tests/harness.cjs` 的 `play()` 模拟输入。不要点击「开始对战」「继续游戏」，也不要调用 `lockPointer()`、`bringToFront()` 或 `window.focus()`。
- 发生意外捕获时立即释放并关闭测试页。在 `finally` 中关闭测试上下文和浏览器。
