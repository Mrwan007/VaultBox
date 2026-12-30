// VaultBox local runtime: serves the built frontend (dist/) and the local API
// on 127.0.0.1 only, then opens the app in a chromeless Edge/Chrome app window
// (falling back to the default browser). No external network access is used.

import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import nodeCrypto from "node:crypto";
import { createBackend } from "./app.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DIST = path.join(ROOT, "dist");

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const opt = (name, fallback) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};

const HOST = "127.0.0.1";
const START_PORT = Number(opt("port", process.env.VAULTBOX_PORT || 17890));
const NO_OPEN = flag("no-open") || process.env.VAULTBOX_NO_OPEN === "1";
const DATA_DIR = path.resolve(
  opt(
    "data-dir",
    process.env.VAULTBOX_DATA_DIR ||
      path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "com.vaultbox.app"),
  ),
);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

const LOOPBACK_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i;

function isLoopbackOrigin(origin) {
  return !origin || LOOPBACK_ORIGIN.test(origin);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error("请求内容过大"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

function createServer(backend, token) {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      const pathname = url.pathname;
      const origin = req.headers.origin;

      // ---- API -----------------------------------------------------------
      if (pathname === "/api/ping") {
        sendJson(res, 200, { app: "vaultbox", version: backend.meta.version });
        return;
      }

      if (pathname === "/api/token") {
        // The token is only handed to loopback pages (or non-browser local
        // clients with no Origin header). Remote websites get 403.
        if (req.method !== "GET" || !isLoopbackOrigin(origin)) {
          sendJson(res, 403, { ok: false, error: "forbidden" });
          return;
        }
        sendJson(res, 200, { ok: true, token });
        return;
      }

      if (pathname === "/api/cmd") {
        if (req.method !== "POST") {
          sendJson(res, 405, { ok: false, error: "method not allowed" });
          return;
        }
        const supplied = req.headers["x-vaultbox-token"];
        const expected = token;
        const ok =
          typeof supplied === "string" &&
          supplied.length === expected.length &&
          nodeCrypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
        if (!ok || !isLoopbackOrigin(origin)) {
          sendJson(res, 403, { ok: false, error: "未授权的本地请求" });
          return;
        }
        let body;
        try {
          body = JSON.parse((await readBody(req, 64 * 1024 * 1024)).toString("utf8"));
        } catch {
          sendJson(res, 400, { ok: false, error: "请求格式无效" });
          return;
        }
        const cmd = body && typeof body.cmd === "string" ? body.cmd : "";
        try {
          const result = await backend.invoke(cmd, body.args && typeof body.args === "object" ? body.args : {});
          sendJson(res, 200, { ok: true, result: result === undefined ? null : result });
        } catch (e) {
          sendJson(res, 200, { ok: false, error: e && e.message ? e.message : String(e) });
        }
        return;
      }

      if (pathname.startsWith("/api/")) {
        sendJson(res, 404, { ok: false, error: "not found" });
        return;
      }

      // ---- Static frontend ----------------------------------------------
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Method Not Allowed");
        return;
      }

      let rel;
      try {
        rel = decodeURIComponent(pathname);
      } catch {
        res.writeHead(400);
        res.end();
        return;
      }
      if (rel === "/") rel = "/index.html";
      const target = path.resolve(DIST, `.${rel}`);
      const inside = target === DIST || target.startsWith(DIST + path.sep);
      let file = inside && fs.existsSync(target) && fs.statSync(target).isFile() ? target : null;
      if (!file) {
        // Single-page app fallback for extension-less routes.
        if (path.extname(rel) === "") file = path.join(DIST, "index.html");
      }
      if (!file || !fs.existsSync(file)) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end(
          fs.existsSync(path.join(DIST, "index.html"))
            ? "Not Found"
            : "前端尚未构建：请先运行 npm run build（或 npm run app）。",
        );
        return;
      }
      const ext = path.extname(file).toLowerCase();
      const data = fs.readFileSync(file);
      const headers = {
        "Content-Type": MIME[ext] || "application/octet-stream",
        "Content-Length": data.length,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
      };
      if (ext === ".html") {
        headers["Content-Security-Policy"] =
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
          "img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; " +
          "object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
      }
      res.writeHead(200, headers);
      res.end(req.method === "HEAD" ? undefined : data);
    } catch (e) {
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: "服务器内部错误" });
      else res.end();
    }
  });
}

function pingExisting(port) {
  return new Promise((resolve) => {
    const req = http.get(
      { host: HOST, port, path: "/api/ping", timeout: 1200 },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          try {
            const j = JSON.parse(Buffer.concat(chunks).toString("utf8"));
            resolve(j && j.app === "vaultbox");
          } catch {
            resolve(false);
          }
        });
      },
    );
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
    req.on("error", () => resolve(false));
  });
}

function listen(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (e) => {
      server.removeListener("listening", onListening);
      reject(e);
    };
    const onListening = () => {
      server.removeListener("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, HOST);
  });
}

function findBrowser() {
  const candidates = [
    process.env["ProgramFiles(x86)"] && path.join(process.env["ProgramFiles(x86)"], "Microsoft", "Edge", "Application", "msedge.exe"),
    process.env["ProgramFiles"] && path.join(process.env["ProgramFiles"], "Microsoft", "Edge", "Application", "msedge.exe"),
    process.env["ProgramFiles"] && path.join(process.env["ProgramFiles"], "Google", "Chrome", "Application", "chrome.exe"),
    process.env["ProgramFiles(x86)"] && path.join(process.env["ProgramFiles(x86)"], "Google", "Chrome", "Application", "chrome.exe"),
    process.env["LOCALAPPDATA"] && path.join(process.env["LOCALAPPDATA"], "Google", "Chrome", "Application", "chrome.exe"),
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function openWindow(url) {
  if (process.platform !== "win32") {
    console.log(`请在浏览器中打开: ${url}`);
    return;
  }
  const browser = findBrowser();
  if (browser) {
    const profileDir = path.join(os.tmpdir(), "vaultbox-app-window");
    try {
      const child = spawn(
        browser,
        [
          `--app=${url}`,
          `--user-data-dir=${profileDir}`,
          "--window-size=1380,900",
          "--no-first-run",
          "--no-default-browser-check",
          "--disable-features=Translate,msEdgeSidebarV2",
        ],
        { detached: true, stdio: "ignore", windowsHide: false },
      );
      child.unref();
      return;
    } catch {
      /* fall through to default browser */
    }
  }
  try {
    const child = spawn("cmd.exe", ["/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true });
    child.unref();
  } catch {
    console.log(`请在浏览器中打开: ${url}`);
  }
}

async function main() {
  const backend = createBackend({ dataDir: DATA_DIR });
  const token = nodeCrypto.randomBytes(24).toString("base64url");

  let port = START_PORT;
  let server = null;
  for (let i = 0; i < 20; i++) {
    const candidate = createServer(backend, token);
    try {
      await listen(candidate, port);
      server = candidate;
      break;
    } catch (e) {
      if (e.code === "EADDRINUSE") {
        if (await pingExisting(port)) {
          const url = `http://${HOST}:${port}/`;
          console.log(`VaultBox 已在运行: ${url}`);
          if (!NO_OPEN) openWindow(url);
          backend.dispose();
          return;
        }
        port += 1;
        continue;
      }
      console.error(`启动本地服务失败: ${e.message}`);
      process.exit(1);
    }
  }
  if (!server) {
    console.error("启动本地服务失败：端口均被占用");
    process.exit(1);
  }

  const url = `http://${HOST}:${port}/`;
  console.log(`VaultBox 本地服务已启动: ${url}`);
  console.log(`数据目录: ${DATA_DIR}`);
  console.log("关闭此窗口或按 Ctrl+C 可退出 VaultBox。");
  if (!NO_OPEN) openWindow(url);

  const shutdown = () => {
    try {
      server.close();
    } catch {
      /* ignore */
    }
    backend.dispose();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
