import { spawn } from "child_process";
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

export async function chromeAvailable() {
  return new Promise<boolean>((resolve) => {
    const child = spawn(chromeBin(), ["--version"], { stdio: "ignore" });
    child.on("error", () => resolve(false));
    child.on("exit", (code) => resolve(code === 0));
  });
}

export class ChromeSupplierRuntime {
  private readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  profilePath(organizationId: string, accountId: string) {
    return sessionDir(this.root, organizationId, accountId);
  }

  async get(url: string, organizationId: string, accountId: string): Promise<PageRead> {
    const dir = this.profilePath(organizationId, accountId);
    mkdirSync(dir, { recursive: true });
    const child = spawn(chromeBin(), [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--remote-debugging-port=0",
      "--remote-debugging-address=127.0.0.1",
      `--user-data-dir=${dir}`,
      "--no-first-run",
      "about:blank",
    ], { stdio: ["ignore", "ignore", "pipe"] });
    let debug = "";
    child.stderr.on("data", (chunk) => {
      debug += chunk.toString();
    });
    try {
      const port = await waitForPort(() => debug);
      const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((res) => res.json() as Promise<Array<{ type: string; webSocketDebuggerUrl: string }>>);
      const pageTarget = targets.find((target) => target.type === "page");
      if (!pageTarget) throw new Error("Chrome did not open a page target.");
      const html = await readPage(pageTarget.webSocketDebuggerUrl, url);
      const path = new URL(url).pathname;
      return { finalUrl: url, html, sensitive: path === "/login" || path === "/otp" };
    } finally {
      child.kill("SIGKILL");
    }
  }
}

function waitForPort(read: () => string) {
  return new Promise<string>((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      const match = read().match(/127\.0\.0\.1:(\d+)/);
      if (match?.[1]) {
        clearInterval(timer);
        resolve(match[1]);
      } else if (Date.now() - started > 8000) {
        clearInterval(timer);
        reject(new Error(read() || "Chrome debugging port did not open."));
      }
    }, 50);
  });
}

function readPage(wsUrl: string, url: string) {
  return new Promise<string>((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map<number, (message: { result?: { result?: { value?: string } } }) => void>();
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as { id?: number; result?: { result?: { value?: string } } };
      if (message.id && pending.has(message.id)) pending.get(message.id)?.(message);
    });
    ws.addEventListener("error", () => reject(new Error("Chrome socket failed.")));
    const send = (method: string, params?: object) => new Promise<{ result?: { result?: { value?: string } } }>((done) => {
      const next = ++id;
      pending.set(next, done);
      ws.send(JSON.stringify({ id: next, method, params }));
    });
    ws.addEventListener("open", () => {
      void (async () => {
        await send("Page.enable");
        await send("Page.navigate", { url });
        await new Promise((done) => setTimeout(done, 350));
        const evaluated = await send("Runtime.evaluate", { expression: READ_EXPRESSION, returnByValue: true });
        ws.close();
        const value = evaluated.result?.result?.value;
        if (!value) reject(new Error(`Chrome returned no page text: ${JSON.stringify(evaluated).slice(0, 400)}`));
        else resolve(value);
      })().catch(reject);
    });
  });
}
