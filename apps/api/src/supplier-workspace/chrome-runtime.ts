import { spawn, type ChildProcess } from "child_process";
import { createConnection } from "net";
import { mkdirSync } from "fs";
import { sessionDir } from "./supplier-policy";
import type { PageRead } from "./supplier-engine";

const READ_EXPRESSION = `(() => {
  const arts = [...document.querySelectorAll("article")].map((el) => el.outerHTML).join("");
  const root = document.body || document.documentElement;
  const session = root?.getAttribute("data-session") || "";
  const account = root?.getAttribute("data-account") || "";
  return "<body data-session=\\"" + session.replace(/"/g, "") + "\\" data-account=\\"" + account.replace(/"/g, "") + "\\">" + arts + "</body>";
})()`;

export function chromeBin() {
  return process.env.CHROME_PATH || "google-chrome";
}

export function chromeSocketPath() {
  return process.env.SUPPLIER_CHROME_SOCKET || "";
}

export async function chromeAvailable() {
  return new Promise<boolean>((resolve) => {
    const child = spawn(chromeBin(), ["--version"], { stdio: "ignore" });
    child.on("error", () => resolve(false));
    child.on("exit", (code) => resolve(code === 0));
  });
}

type BrokerReply = {
  ok?: boolean;
  html?: string;
  image?: string | null;
  path?: string;
  version?: string;
  error?: string;
  sensitive?: boolean;
};

export function brokerCall(socketPath: string, payload: object): Promise<BrokerReply> {
  return new Promise((resolve, reject) => {
    const sock = createConnection(socketPath);
    const body = Buffer.from(JSON.stringify(payload));
    const header = Buffer.alloc(4);
    header.writeUInt32LE(body.length, 0);
    let buf = Buffer.alloc(0);
    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error("Chrome broker timed out."));
    }, 20000);
    sock.on("connect", () => sock.write(Buffer.concat([header, body])));
    sock.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (buf.length < 4) return;
      const len = buf.readUInt32LE(0);
      if (len < 0 || len > 3_000_000 || buf.length < 4 + len) return;
      clearTimeout(timer);
      sock.end();
      try {
        resolve(JSON.parse(buf.subarray(4, 4 + len).toString("utf8")) as BrokerReply);
      } catch {
        reject(new Error("Chrome broker returned an unreadable reply."));
      }
    });
    sock.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

export class ChromeSupplierRuntime {
  private readonly root: string;
  private readonly socketPath: string;

  constructor(root: string, opts: { socketPath?: string | null } = {}) {
    this.root = root;
    this.socketPath = opts.socketPath || "";
  }

  profilePath(organizationId: string, accountId: string) {
    return sessionDir(this.root, organizationId, accountId);
  }

  async status() {
    if (this.socketPath) {
      try {
        const reply = await brokerCall(this.socketPath, { op: "status" });
        if (!reply.ok) return { available: false, reason: reply.error || "broker_down", sandbox: true, publicPort: false, user: "wgchrome" };
        return {
          available: true,
          mode: "broker",
          version: reply.version || null,
          sandbox: true,
          publicPort: false,
          user: "wgchrome",
        };
      } catch {
        return { available: false, reason: "broker_down", sandbox: true, publicPort: false, user: "wgchrome" };
      }
    }
    const ready = await chromeAvailable();
    return ready
      ? { available: true, mode: "direct", sandbox: true, publicPort: false }
      : { available: false, reason: "chrome_not_installed", sandbox: true, publicPort: false };
  }

  async input(organizationId: string, accountId: string, event: { type?: string; x?: number; y?: number; deltaX?: number; deltaY?: number; text?: string; key?: string; shot?: boolean; steps?: Array<{ type?: string; x?: number; y?: number; deltaX?: number; deltaY?: number; text?: string; key?: string }> }) {
    if (!this.socketPath) return { image: null as string | null, path: "", sensitive: false, error: "broker_down" };
    const reply = await brokerCall(this.socketPath, {
      op: "input",
      organizationId,
      accountId,
      type: event.type,
      x: event.x,
      y: event.y,
      deltaX: event.deltaX,
      deltaY: event.deltaY,
      text: event.text,
      key: event.key,
      shot: event.shot,
      steps: event.steps,
    });
    return {
      image: reply.image || null,
      path: reply.path || "",
      sensitive: Boolean(reply.sensitive),
      error: reply.ok ? null : reply.error || "input_failed",
    };
  }

  async shot(organizationId: string, accountId: string) {
    if (!this.socketPath) return { image: null as string | null, path: "", sensitive: false };
    const reply = await brokerCall(this.socketPath, { op: "shot", organizationId, accountId });
    if (!reply.ok) return { image: null, path: reply.path || "", sensitive: Boolean(reply.sensitive), error: reply.error || "not_open" };
    return { image: reply.image || null, path: reply.path || "", sensitive: Boolean(reply.sensitive) };
  }

  async get(url: string, organizationId: string, accountId: string): Promise<PageRead> {
    const path = new URL(url).pathname;
    const sensitive = path === "/login" || path === "/otp";
    if (this.socketPath) {
      const reply = await brokerCall(this.socketPath, { op: "read", organizationId, accountId, url });
      if (!reply.ok || !reply.html) throw new Error(reply.error || "Chrome broker could not read the page.");
      return { finalUrl: url, html: reply.html, sensitive, image: reply.image || null };
    }
    if (process.env.NODE_ENV === "production") {
      throw new Error("broker_down");
    }
    const dir = this.profilePath(organizationId, accountId);
    mkdirSync(dir, { recursive: true });
    const page = await readWithPipe(chromeBin(), dir, url);
    return { finalUrl: url, html: page.html, sensitive, image: page.image };
  }
}

type PipeMessage = {
  id?: number;
  sessionId?: string;
  result?: { result?: { value?: string }; data?: string; targetInfos?: Array<{ type: string; targetId: string }>; sessionId?: string; frameId?: string };
  error?: { message?: string };
};

export function readWithPipe(bin: string, profile: string, url: string) {
  return new Promise<{ html: string; image: string | null }>((resolve, reject) => {
    const child = spawn(bin, chromeArgs(profile), { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] });
    const write = child.stdio[3];
    const read = child.stdio[4];
    if (!write || !read || !("write" in write) || !("on" in read)) {
      child.kill("SIGKILL");
      reject(new Error("Chrome pipe was not opened."));
      return;
    }
    const session = new PipeSession(child, write, read);
    session.run(url).then(resolve, reject).finally(() => child.kill("SIGKILL"));
  });
}

export function chromeArgs(profile: string) {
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
    `--user-data-dir=${profile}`,
    "--remote-debugging-pipe",
    "about:blank",
  ];
}

class PipeSession {
  private buf = Buffer.alloc(0);
  private nextId = 0;
  private readonly pending = new Map<number, (message: PipeMessage) => void>();
  private readonly child: ChildProcess;
  private readonly write: { write: (chunk: string) => void };

  constructor(
    child: ChildProcess,
    write: { write: (chunk: string) => void },
    read: { on: (event: "data", listener: (chunk: Buffer) => void) => void },
  ) {
    this.child = child;
    this.write = write;
    read.on("data", (chunk: Buffer) => {
      this.buf = Buffer.concat([this.buf, chunk]);
      while (true) {
        const end = this.buf.indexOf(0);
        if (end < 0) break;
        const raw = this.buf.subarray(0, end).toString("utf8");
        this.buf = this.buf.subarray(end + 1);
        if (!raw) continue;
        const message = JSON.parse(raw) as PipeMessage;
        if (message.id && this.pending.has(message.id)) this.pending.get(message.id)?.(message);
      }
    });
  }

  private send(method: string, params?: object, sessionId?: string) {
    const id = ++this.nextId;
    const message: { id: number; method: string; params?: object; sessionId?: string } = { id, method };
    if (params) message.params = params;
    if (sessionId) message.sessionId = sessionId;
    this.write.write(`${JSON.stringify(message)}\0`);
    return new Promise<PipeMessage>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Chrome timed out during ${method}.`)), 12000);
      this.pending.set(id, (msg) => {
        clearTimeout(timer);
        if (msg.error?.message) reject(new Error(msg.error.message));
        else resolve(msg);
      });
    });
  }

  async run(url: string) {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Chrome did not start.")), 8000);
      this.child.once("error", reject);
      this.child.stderr?.once("data", () => {
        clearTimeout(timer);
        resolve(undefined);
      });
      this.child.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`Chrome exited before the pipe was ready (${code ?? "unknown"}).`));
      });
    });
    await this.send("Target.setDiscoverTargets", { discover: true });
    const targets = await this.send("Target.getTargets");
    const page = targets.result?.targetInfos?.find((row) => row.type === "page");
    if (!page) throw new Error("Chrome did not open a page target.");
    const attached = await this.send("Target.attachToTarget", { targetId: page.targetId, flatten: true });
    const sessionId = attached.result?.sessionId;
    if (!sessionId) throw new Error("Chrome did not attach to the page.");
    await this.send("Page.enable", {}, sessionId);
    await this.send("Page.navigate", { url }, sessionId);
    await this.waitReady(sessionId);
    const evaluated = await this.send("Runtime.evaluate", { expression: READ_EXPRESSION, returnByValue: true }, sessionId);
    const html = evaluated.result?.result?.value || "";
    if (!html) throw new Error("Chrome returned no page text.");
    const shot = await this.send("Page.captureScreenshot", { format: "png" }, sessionId);
    return { html, image: shot.result?.data || null };
  }

  private async waitReady(sessionId: string) {
    const started = Date.now();
    while (Date.now() - started < 5000) {
      const state = await this.send("Runtime.evaluate", { expression: "document.readyState", returnByValue: true }, sessionId);
      if (state.result?.result?.value === "complete") return;
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
  }
}
