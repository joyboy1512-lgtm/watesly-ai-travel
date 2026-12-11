#!/usr/bin/env node
/**
 * Private Chrome broker for the supplier workspace.
 * Listens on a Unix socket only. Chrome uses the debugging pipe, not a TCP port.
 * The process is meant to run as the unprivileged wgchrome user with the sandbox enabled.
 */
import { spawn, execFile } from "node:child_process";
import { lookup } from "node:dns/promises";
import { createServer } from "node:net";
import { chmodSync, mkdirSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SOCKET = process.env.SUPPLIER_CHROME_SOCKET || "/run/wg-chrome/broker.sock";
const PROFILES = process.env.SUPPLIER_CHROME_PROFILES || "/var/lib/wgchrome/profiles";
const CHROME = process.env.CHROME_PATH || "google-chrome";
function fixtureOrigin() {
  return process.env.SUPPLIER_FIXTURE_ORIGIN || "";
}
const IDLE_MS = 10 * 60 * 1000;
const MAX_RESTARTS = 3;

const READ_EXPRESSION = `(() => {
  const arts = [...document.querySelectorAll("article")].map((el) => el.outerHTML).join("");
  const root = document.body || document.documentElement;
  const session = root?.getAttribute("data-session") || "";
  const account = root?.getAttribute("data-account") || "";
  return "<body data-session=\\"" + session.replace(/"/g, "") + "\\" data-account=\\"" + account.replace(/"/g, "") + "\\">" + arts + "</body>";
})()`;

function safeId(value) {
  return typeof value === "string" && /^[a-zA-Z0-9-]{1,80}$/.test(value);
}

function isPrivateHost(host) {
  const name = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (name === "localhost" || name.endsWith(".local") || name.endsWith(".internal") || name === "metadata" || name === "metadata.google.internal") return true;
  const v4 = name.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const parts = v4.slice(1).map(Number);
    if (parts.some((n) => n > 255)) return true;
    const a = parts[0];
    const b = parts[1];
    if (a === 10 || a === 127 || a === 0 || a >= 224) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (name === "::1" || name === "::" || name.startsWith("fc") || name.startsWith("fd") || name.startsWith("fe80")) return true;
  return false;
}

export function navigationAllowed(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  const fixture = fixtureOrigin();
  if (fixture && url.origin === fixture) return url;
  if (url.protocol !== "https:") return null;
  if (isPrivateHost(url.hostname)) return null;
  return url;
}

async function navigationAllowedResolved(raw) {
  const url = navigationAllowed(raw);
  if (!url) return null;
  const fixture = fixtureOrigin();
  if (fixture && url.origin === fixture) return url;
  try {
    const records = await lookup(url.hostname, { all: true, verbatim: true });
    if (records.length === 0 || records.some((row) => isPrivateHost(row.address))) return null;
  } catch {
    return null;
  }
  return url;
}

function allowedUrl(raw) {
  return navigationAllowed(raw);
}

function chromeArgs(profile) {
  return [
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-sync",
    "--disable-translate",
    "--disable-background-networking",
    "--mute-audio",
    "--disable-dev-shm-usage",
    "--window-size=1100,740",
    "--force-device-scale-factor=1",
    `--user-data-dir=${profile}`,
    "--remote-debugging-pipe",
    "about:blank",
  ];
}

class ChromeSession {
  constructor(organizationId, accountId) {
    this.organizationId = organizationId;
    this.accountId = accountId;
    this.dir = join(PROFILES, organizationId, accountId);
    this.child = null;
    this.buf = Buffer.alloc(0);
    this.pending = new Map();
    this.nextId = 0;
    this.sessionId = "";
    this.lastUsed = Date.now();
    this.restarts = 0;
    this.path = "";
    this.lastUrl = "";
    this.lastHref = "";
    this.tail = Promise.resolve();
  }

  enqueue(work) {
    const run = this.tail.then(work, work);
    this.tail = run.then(() => undefined, () => undefined);
    return run;
  }

  async ensure() {
    if (this.child && this.child.exitCode == null && this.sessionId) return;
    if (this.restarts >= MAX_RESTARTS) throw new Error("browser_restart_limit");
    this.stop();
    mkdirSync(this.dir, { recursive: true });
    const child = spawn(CHROME, chromeArgs(this.dir), {
      stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
      env: { ...process.env, DBUS_SESSION_BUS_ADDRESS: "/dev/null" },
    });
    this.child = child;
    this.buf = Buffer.alloc(0);
    this.pending = new Map();
    this.sessionId = "";
    this.restarts += 1;
    const write = child.stdio[3];
    const read = child.stdio[4];
    const failPipe = () => {
      this.sessionId = "";
      for (const [id, done] of this.pending) {
        this.pending.delete(id);
        done({ error: { message: "chrome_pipe_closed" } });
      }
    };
    read.on("data", (chunk) => this.onData(chunk));
    read.on("error", failPipe);
    write.on("error", failPipe);
    child.on("error", failPipe);
    child.on("exit", () => {
      this.sessionId = "";
      failPipe();
    });
    await this.send("Target.setDiscoverTargets", { discover: true });
    const targets = await this.send("Target.getTargets");
    const page = (targets.result?.targetInfos || []).find((row) => row.type === "page");
    if (!page) throw new Error("chrome_page_missing");
    const attached = await this.send("Target.attachToTarget", { targetId: page.targetId, flatten: true });
    this.sessionId = attached.result?.sessionId || "";
    if (!this.sessionId) throw new Error("chrome_session_missing");
    await this.send("Page.enable", {}, this.sessionId);
    await this.send("Emulation.setDeviceMetricsOverride", {
      width: 1100,
      height: 740,
      deviceScaleFactor: 1,
      mobile: false,
    }, this.sessionId);
  }

  async pointer(type, x, y, buttons, clickCount) {
    await this.send("Input.dispatchMouseEvent", {
      type,
      x,
      y,
      button: "left",
      buttons,
      clickCount,
      pointerType: "mouse",
    }, this.sessionId);
  }

  onData(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    while (true) {
      const end = this.buf.indexOf(0);
      if (end < 0) break;
      const raw = this.buf.subarray(0, end).toString("utf8");
      this.buf = this.buf.subarray(end + 1);
      if (!raw) continue;
      let message;
      try {
        message = JSON.parse(raw);
      } catch {
        continue;
      }
      if (message.id && this.pending.has(message.id)) this.pending.get(message.id)(message);
    }
  }

  send(method, params, sessionId) {
    const id = ++this.nextId;
    const message = { id, method };
    if (params) message.params = params;
    if (sessionId) message.sessionId = sessionId;
    this.child.stdio[3].write(`${JSON.stringify(message)}\0`);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("chrome_timeout")), 12000);
      this.pending.set(id, (msg) => {
        clearTimeout(timer);
        if (msg.error?.message) reject(new Error("chrome_command_failed"));
        else resolve(msg);
      });
    });
  }

  async read(url) {
    this.lastUsed = Date.now();
    await this.ensure();
    await this.send("Page.navigate", { url }, this.sessionId);
    await this.waitReady();
    const evaluated = await this.send("Runtime.evaluate", { expression: READ_EXPRESSION, returnByValue: true }, this.sessionId);
    const html = evaluated.result?.result?.value || "";
    if (!html) throw new Error("chrome_empty");
    const shot = await this.capture();
    this.path = new URL(url).pathname;
    this.lastUrl = url;
    this.lastHref = url;
    this.restarts = 0;
    return { html, image: shot, path: this.path, sensitive: this.path === "/login" || this.path === "/otp" };
  }

  async shot() {
    this.lastUsed = Date.now();
    if (!this.sessionId) {
      if (!this.lastUrl) throw new Error("not_open");
      const page = await this.read(this.lastUrl);
      return { image: page.image, path: page.path, sensitive: page.sensitive };
    }
    const shot = await this.capture();
    const location = await this.send("Runtime.evaluate", { expression: "location.pathname", returnByValue: true }, this.sessionId);
    this.path = location.result?.result?.value || this.path;
    return { image: shot, path: this.path, sensitive: this.path === "/login" || this.path === "/otp" };
  }

  async applyStep(event) {
    const x = Math.max(0, Math.min(4000, Number(event.x) || 0));
    const y = Math.max(0, Math.min(4000, Number(event.y) || 0));
    if (event.type === "down") {
      await this.pointer("mouseMoved", x, y, 0, 0);
      await this.pointer("mousePressed", x, y, 1, 1);
      return;
    }
    if (event.type === "move") {
      await this.pointer("mouseMoved", x, y, 1, 0);
      return;
    }
    if (event.type === "up") {
      await this.pointer("mouseReleased", x, y, 0, 1);
      return;
    }
    if (event.type === "click") {
      await this.pointer("mouseMoved", x, y, 0, 0);
      await this.pointer("mousePressed", x, y, 1, 1);
      await new Promise((resolve) => setTimeout(resolve, 50));
      await this.pointer("mouseReleased", x, y, 0, 1);
      return;
    }
    if (event.type === "wheel") {
      const deltaX = Math.max(-800, Math.min(800, Number(event.deltaX) || 0));
      const deltaY = Math.max(-800, Math.min(800, Number(event.deltaY) || 0));
      await this.send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX, deltaY }, this.sessionId);
      return;
    }
    if (event.type === "text") {
      const text = String(event.text || "").slice(0, 200);
      if (!text) throw new Error("bad_input");
      await this.send("Input.insertText", { text }, this.sessionId);
      return;
    }
    if (event.type === "key") {
      const key = String(event.key || "").slice(0, 32);
      if (!["Enter", "Tab", "Backspace", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Delete"].includes(key)) {
        throw new Error("bad_input");
      }
      await this.send("Input.dispatchKeyEvent", { type: "keyDown", key }, this.sessionId);
      await this.send("Input.dispatchKeyEvent", { type: "keyUp", key }, this.sessionId);
      return;
    }
    throw new Error("bad_input");
  }

  async input(event) {
    this.lastUsed = Date.now();
    await this.ensure();
    const steps = Array.isArray(event.steps) ? event.steps.slice(0, 80) : [event];
    if (steps.length === 0) throw new Error("bad_input");
    for (let index = 0; index < steps.length; index += 1) {
      await this.applyStep(steps[index]);
      if (steps.length > 3 && steps[index]?.type === "move") await new Promise((resolve) => setTimeout(resolve, 8));
    }
    if (event.shot === false) return { image: null, path: this.path, sensitive: false };
    await new Promise((resolve) => setTimeout(resolve, 30));
    const hrefMsg = await this.send("Runtime.evaluate", { expression: "location.href", returnByValue: true }, this.sessionId);
    const href = hrefMsg.result?.result?.value || "";
    if (href && href === this.lastHref) {
      return { image: await this.capture(), path: this.path, sensitive: this.path === "/login" || this.path === "/otp" };
    }
    const allowed = await navigationAllowedResolved(href);
    if (!allowed) {
      if (this.lastUrl) {
        await this.send("Page.navigate", { url: this.lastUrl }, this.sessionId);
        await this.waitReady();
      }
      return { image: await this.capture(), path: this.path, sensitive: true, error: "url_refused" };
    }
    this.lastHref = href;
    this.lastUrl = href;
    this.path = allowed.pathname;
    return { image: await this.capture(), path: this.path, sensitive: this.path === "/login" || this.path === "/otp" };
  }

  async capture() {
    const shot = await this.send("Page.captureScreenshot", { format: "jpeg", quality: 46, optimizeForSpeed: true }, this.sessionId);
    return shot.result?.data || null;
  }

  async waitReady() {
    const started = Date.now();
    while (Date.now() - started < 5000) {
      const state = await this.send("Runtime.evaluate", { expression: "document.readyState", returnByValue: true }, this.sessionId);
      if (state.result?.result?.value === "complete") return;
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
  }

  idle(now) {
    return this.sessionId && now - this.lastUsed > IDLE_MS;
  }

  stop() {
    if (this.child && this.child.exitCode == null) this.child.kill("SIGKILL");
    this.child = null;
    this.sessionId = "";
    this.pending.clear();
  }
}

const sessions = new Map();

function sessionFor(organizationId, accountId) {
  const key = `${organizationId}/${accountId}`;
  let row = sessions.get(key);
  if (!row) {
    row = new ChromeSession(organizationId, accountId);
    sessions.set(key, row);
  }
  return row;
}

async function handle(request) {
  if (request.op === "status") {
    return { ok: true, version: await chromeVersion(), publicPort: false, sandbox: true };
  }
  if (!safeId(request.organizationId) || !safeId(request.accountId)) {
    return { ok: false, error: "bad_account" };
  }
  const row = sessionFor(request.organizationId, request.accountId);
  try {
    if (request.op === "read") {
      const url = allowedUrl(request.url);
      if (!url) return { ok: false, error: "url_refused" };
      const page = await row.enqueue(() => row.read(url.toString()));
      return { ok: true, ...page };
    }
    if (request.op === "shot") {
      const page = await row.enqueue(() => row.shot());
      return { ok: true, ...page };
    }
    if (request.op === "input") {
      const page = await row.enqueue(() => row.input({
        type: request.type,
        x: request.x,
        y: request.y,
        deltaX: request.deltaX,
        deltaY: request.deltaY,
        text: request.text,
        key: request.key,
        shot: request.shot,
        steps: request.steps,
      }));
      return { ok: !page.error, ...page };
    }
    if (request.op === "close") {
      row.stop();
      sessions.delete(`${request.organizationId}/${request.accountId}`);
      return { ok: true };
    }
    return { ok: false, error: "unknown_op" };
  } catch (err) {
    const code = err instanceof Error ? err.message : "browser_error";
    if (code === "browser_restart_limit" || code === "chrome_timeout" || code === "chrome_command_failed") row.stop();
    return { ok: false, error: code.slice(0, 80) };
  }
}

function chromeVersion() {
  return new Promise((resolve) => {
    execFile(CHROME, ["--version"], { timeout: 5000 }, (err, stdout) => {
      resolve(err ? "" : String(stdout).trim());
    });
  });
}

function reply(socket, payload) {
  const body = Buffer.from(JSON.stringify(payload));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  try {
    socket.end(Buffer.concat([header, body]));
  } catch {
    socket.destroy();
  }
}

const directRun = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (!directRun) {
  // Imported by tests. The service process is the only one that opens the socket.
} else {
startBroker();
}

function startBroker() {
mkdirSync(dirname(SOCKET), { recursive: true });
mkdirSync(PROFILES, { recursive: true });
try { unlinkSync(SOCKET); } catch { /* absent */ }

const server = createServer((socket) => {
  let buf = Buffer.alloc(0);
  socket.on("error", () => socket.destroy());
  socket.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    if (buf.length < 4) return;
    const len = buf.readUInt32LE(0);
    if (len < 2 || len > 200_000) {
      reply(socket, { ok: false, error: "bad_request" });
      return;
    }
    if (buf.length < 4 + len) return;
    let request;
    try {
      request = JSON.parse(buf.subarray(4, 4 + len).toString("utf8"));
    } catch {
      reply(socket, { ok: false, error: "bad_request" });
      return;
    }
    void handle(request).then((result) => reply(socket, result)).catch(() => reply(socket, { ok: false, error: "broker_error" }));
  });
});

server.listen(SOCKET, () => {
  chmodSync(SOCKET, 0o600);
});

setInterval(() => {
  const now = Date.now();
  for (const [key, row] of sessions) {
    if (row.idle(now)) {
      row.stop();
      sessions.delete(key);
    }
  }
}, 30_000).unref();

process.on("SIGTERM", () => {
  for (const row of sessions.values()) row.stop();
  server.close();
  process.exit(0);
});
}
