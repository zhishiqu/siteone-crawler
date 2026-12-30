#!/usr/bin/env node
// 用无头 Chrome 打开线上页面，捕获运行时请求的静态资源（如 data/*.bin、*.json），
// 补齐 siteone-crawler 静态抓取发现不了的资源。用法：
//   node scripts/capture-runtime-assets.mjs <url> <site-dir> [--click <selector>]...
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const argv = process.argv.slice(2);
const url = argv.shift();
const siteDir = argv.shift();
const clicks = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--click" && argv[i + 1]) clicks.push(argv[++i]);
}
if (!url || !siteDir) {
  console.error(
    "用法: node scripts/capture-runtime-assets.mjs <url> <site-dir> [--click <selector>]..."
  );
  process.exit(1);
}

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
].filter(Boolean);
const chromePath = CHROME_CANDIDATES.find((p) => fs.existsSync(p));
if (!chromePath) {
  console.log("⚠ 未找到 Chrome，跳过运行时资源补充");
  process.exit(0);
}

const origin = new URL(url).origin;
const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "capture-assets-"));
const chrome = spawn(
  chromePath,
  [
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${profileDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--mute-audio",
    "--window-size=1280,900",
    "about:blank",
  ],
  { stdio: "ignore" }
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let ws;
let cleaned = false;
const cleanup = () => {
  if (cleaned) return;
  cleaned = true;
  try {
    ws?.close();
  } catch {}
  try {
    chrome.kill();
  } catch {}
  try {
    fs.rmSync(profileDir, { recursive: true, force: true });
  } catch {}
};
process.on("exit", cleanup);

// 等待 Chrome 把调试端口写入 DevToolsActivePort
const portFile = path.join(profileDir, "DevToolsActivePort");
let port = null;
for (let i = 0; i < 100 && !port; i++) {
  if (fs.existsSync(portFile)) {
    const [p] = fs.readFileSync(portFile, "utf8").split("\n");
    port = Number(p);
  } else {
    await sleep(150);
  }
}
if (!port) {
  console.error("⚠ Chrome 调试端口未就绪，跳过运行时资源补充");
  chrome.kill();
  process.exit(0);
}

const page = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, {
  method: "PUT",
}).then((r) => r.json());

ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = reject;
});

let seq = 0;
const pending = new Map();
const responses = new Map();
ws.onmessage = (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
    return;
  }
  if (msg.method === "Network.responseReceived") {
    responses.set(msg.params.requestId, msg.params.response);
  }
};
// 每个 CDP 调用都加超时，避免某个事件不返回时卡死整个流程
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`${method} timeout`));
    }, 20000);
    pending.set(id, {
      resolve: (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      reject: (e) => {
        clearTimeout(timer);
        reject(e);
      },
    });
    ws.send(JSON.stringify({ id, method, params }));
  });

const saved = [];
const failedDownloads = [];
try {
  await send("Network.enable");
  await send("Page.enable");
  await send("Page.navigate", { url });

  // 等页面加载并让首屏资源请求完成，再滚动一次触发懒加载
  await sleep(10000);
  try {
    await send("Runtime.evaluate", {
      expression:
        "window.scrollTo(0, document.body.scrollHeight); setTimeout(() => window.scrollTo(0, 0), 500);",
    });
  } catch {
    // 页面可能禁止滚动，忽略
  }
  await sleep(3000);

  // 按需触发页面交互（例如点击「引爆奇点」），让懒加载资源发出请求。
  // 用真实鼠标事件而不是 JS click()，否则浏览器不会把点击当成用户手势，音频等资源不会加载。
  for (const selector of clicks) {
    try {
      const rect = await send("Runtime.evaluate", {
        expression: `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
        returnByValue: true,
      });
      const point = rect.result.value;
      if (point) {
        for (const type of ["mousePressed", "mouseReleased"]) {
          await send("Input.dispatchMouseEvent", {
            type,
            x: Math.round(point.x),
            y: Math.round(point.y),
            button: "left",
            clickCount: 1,
          });
        }
      }
    } catch {
      // 交互失败不影响已捕获的资源
    }
    await sleep(3000);
  }
  // 交互后可能还有延迟加载的资源（如音频），多等一会
  await sleep(20000);

  const download = async (target) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch(target);
        if (res.ok) return Buffer.from(await res.arrayBuffer());
      } catch {
        // 网络抖动，重试
      }
      await sleep(500);
    }
    return null;
  };

  for (const res of responses.values()) {
    if (!res.url.startsWith(origin + "/") || res.status !== 200) continue;
    if (/text\/html/i.test(res.mimeType || "")) continue;

    const localPath = path.join(siteDir, decodeURIComponent(new URL(res.url).pathname));
    if (fs.existsSync(localPath)) continue;
    // 直接用 Node 重新下载，避免大型响应体在 CDP 里取不到
    const buffer = await download(res.url);
    if (!buffer) {
      failedDownloads.push(res.url);
      continue;
    }
    fs.mkdirSync(path.dirname(localPath), { recursive: true });
    fs.writeFileSync(localPath, buffer);
    saved.push(path.relative(siteDir, localPath));
  }
} finally {
  cleanup();
}

const badResponses = [...responses.values()].filter((r) => r.status >= 400);
if (saved.length) {
  console.log(`✓ 补充运行时资源 ${saved.length} 个:`);
  for (const file of saved) console.log(`  + ${file}`);
} else {
  console.log("✓ 未发现需要补充的运行时资源");
}
const sameOrigin = [...responses.values()].filter((r) => r.url.startsWith(origin + "/"));
console.log(`  页面共请求同源资源 ${sameOrigin.length} 个`);
for (const r of sameOrigin.slice(0, 40)) {
  console.log(`  · ${r.status} ${new URL(r.url).pathname}`);
}
const missing = badResponses.filter((r) => r.url.startsWith(origin + "/"));
if (missing.length) {
  console.log("⚠ 线上仍返回错误的同源请求:");
  for (const r of missing.slice(0, 10)) console.log(`  - ${r.status} ${r.url}`);
}
if (failedDownloads.length) {
  console.error("⚠ 以下资源下载失败，克隆可能不完整:");
  for (const url of failedDownloads) console.error(`  - ${url}`);
  process.exitCode = 1;
}
