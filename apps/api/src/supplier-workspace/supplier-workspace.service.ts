import { Injectable, OnModuleInit } from "@nestjs/common";
import { randomBytes } from "crypto";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { PrismaService } from "../prisma/prisma.service";
import { ChromeSupplierRuntime } from "./chrome-runtime";
import { SupplierEngine, type SupplierAccount } from "./supplier-engine";
import { startFixture, type FixtureHandle } from "./fixture-server";
import { MAIL_OTP_UNCONFIGURED, SupplierDenied, type LockState } from "./supplier-policy";

function sessionKey() {
  const raw = process.env.SUPPLIER_SESSION_KEY || "";
  if (!raw) return null;
  const key = Buffer.from(raw, "base64");
  return key.length === 32 ? key : null;
}

@Injectable()
export class SupplierWorkspaceService implements OnModuleInit {
  readonly engine: SupplierEngine;
  private readonly chrome: ChromeSupplierRuntime;
  private fixture: FixtureHandle | null = null;
  private sweep: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly prisma: PrismaService) {
    const sessionRoot = process.env.SUPPLIER_SESSION_DIR || join(process.cwd(), "..", "..", "var", "supplier-sessions");
    const socketPath = process.env.SUPPLIER_CHROME_SOCKET || "";
    this.chrome = new ChromeSupplierRuntime(sessionRoot, { socketPath });
    const chrome = this.chrome;
    this.engine = new SupplierEngine({
      now: () => new Date(),
      runtime: {
        async get(url: string, account) {
          try {
            return await chrome.get(url, account.organizationId, account.id);
          } catch {
            // The restricted HTTP read remains when Chrome cannot open.
          }
          const res = await fetch(url, { method: "GET", redirect: "manual" });
          if (res.status >= 300 && res.status < 400) {
            return { finalUrl: url, html: "", redirect: res.headers.get("location"), sensitive: true };
          }
          return {
            finalUrl: url,
            html: await res.text(),
            sensitive: /\/login|\/otp/.test(url),
          };
        },
      },
      sessionKey: sessionKey(),
      sessionRoot,
      mail: MAIL_OTP_UNCONFIGURED,
    });
  }

  async onModuleInit() {
    const port = Number(process.env.SUPPLIER_FIXTURE_PORT || "");
    if (Number.isInteger(port) && port > 0 && port < 65536) {
      const origin = `http://127.0.0.1:${port}`;
      try {
        const stateFile = join(process.env.SUPPLIER_SESSION_DIR || "/var/www/weekendgate/var/supplier-sessions", "fixture-state");
        this.fixture = await startFixture(port, stateFile);
      } catch {
        this.fixture = null;
      }
      if (await this.probeFixture(origin)) {
        this.fixture = this.fixture || {
          origin,
          port,
          signIn() {},
          expire() {},
          calls: [],
          close: async () => undefined,
        };
        this.engine.bindFixture(origin, {
          activate: () => fetch(`${origin}/__fixture/activate`, { method: "POST" }).then(() => undefined),
          expire: () => fetch(`${origin}/__fixture/expire`, { method: "POST" }).then(() => undefined),
        });
      }
    }
    try {
      const rows = await this.prisma.supplierBrowserAccount.findMany();
      this.engine.hydrate(rows.map((row) => this.toAccount(row)));
    } catch {
      // The table arrives with the migration. The desk still reports the gap.
    }
    this.sweep = setInterval(() => {
      void this.idleSweep();
    }, 60_000);
    this.sweep.unref?.();
  }

  async capabilities() {
    const browser = await this.chrome.status();
    return {
      ...this.engine.capabilities(),
      browser,
      sessionEncryption: sessionKey() ? "configured" : "unconfigured",
      fixture: this.fixture ? "configured" : "not_configured",
      fixtureOrigin: this.fixture?.origin || null,
      fixtureLabel: this.fixture ? "مورد تجريبي معزول على هذا الخادم. النتائج ليست أسعاراً حية." : null,
      realSupplier: "needs_setup",
      mailOtp: MAIL_OTP_UNCONFIGURED,
    };
  }

  async input(
    organizationId: string,
    accountId: string,
    holder: string,
    event: { type?: string; x?: number; y?: number; deltaX?: number; deltaY?: number; text?: string; key?: string; shot?: boolean; steps?: Array<{ type?: string; x?: number; y?: number; deltaX?: number; deltaY?: number; text?: string; key?: string }> },
  ) {
    await this.reloadOrg(organizationId);
    const account = this.engine.get(organizationId, accountId);
    const lock = this.engine.lockState(organizationId, accountId);
    if (!lock || lock.kind !== "staff" || lock.holder !== holder) {
      throw new SupplierDenied("lock_busy", "Take control before using the supplier browser.");
    }
    const allowed = new Set(["click", "down", "move", "up", "wheel", "text", "key"]);
    const clean = (step: { type?: string; x?: number; y?: number; deltaX?: number; deltaY?: number; text?: string; key?: string }) => ({
      type: allowed.has(step.type || "") ? step.type : "click",
      x: step.x,
      y: step.y,
      deltaX: step.deltaX,
      deltaY: step.deltaY,
      text: step.type === "text" && typeof step.text === "string" ? step.text.slice(0, 200) : undefined,
      key: step.type === "key" && typeof step.key === "string" ? step.key.slice(0, 32) : undefined,
    });
    const shot = await this.chrome.input(organizationId, accountId, {
      ...clean(event),
      shot: event.shot,
      steps: Array.isArray(event.steps) ? event.steps.slice(0, 80).map(clean) : undefined,
    });
    return {
      path: shot.path,
      capturedAt: new Date().toISOString(),
      image: shot.image,
      sensitive: true,
      live: false,
      label: account.profileKey === "local-fixture"
        ? "المورد التجريبي المعزول — ليست نتيجة حية"
        : "جلسة الموظف على موقع المورد. ليست نتيجة بحث آلية.",
      lock: account.lock,
      status: account.status,
      error: shot.error,
    };
  }

  async frame(organizationId: string, accountId: string) {
    await this.reloadOrg(organizationId);
    const account = this.engine.get(organizationId, accountId);
    const shot = await this.chrome.shot(organizationId, accountId);
    return {
      path: shot.path,
      capturedAt: new Date().toISOString(),
      image: shot.image,
      sensitive: shot.sensitive,
      live: false,
      label: account.profileKey === "local-fixture"
        ? "المورد التجريبي المعزول — ليست نتيجة حية"
        : "عرض المتصفح المحفوظ",
      lock: account.lock,
      status: account.status,
      error: "error" in shot ? shot.error : null,
    };
  }

  private async probeFixture(origin: string) {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try {
        const response = await fetch(`${origin}/login`);
        if (response.ok) return true;
      } catch {
        // The other API process may still be opening the port.
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return false;
  }

  private async reloadOrg(organizationId: string) {
    const rows = await this.prisma.supplierBrowserAccount.findMany({ where: { organizationId } });
    const runs = await this.prisma.supplierSearchRun.findMany({
      where: { organizationId },
      orderBy: { createdAt: "desc" },
      take: 40,
    });
    this.engine.replaceOrg(
      organizationId,
      rows.map((row) => {
        const account = this.toAccount(row);
        account.lock = this.readLock(organizationId, row.id);
        return account;
      }),
      runs.map((row) => ({
        id: row.id,
        organizationId: row.organizationId,
        accountId: row.accountId,
        conversationId: row.conversationId,
        inquiryId: row.inquiryId,
        kind: row.kind === "flight" ? "flight" as const : "hotel" as const,
        status: row.status,
        source: row.source,
        live: false as const,
        label: row.source === "local-test" ? "نتيجة اختبار محلية وليست سعراً حياً" : "لا يوجد مسار بحث معتمد لهذا المورد",
        query: (row.query && typeof row.query === "object" ? row.query : {}) as Record<string, string>,
        results: row.results,
        extractedAt: (row.extractedAt || row.createdAt).toISOString(),
        handoffId: row.handoffId,
      })),
    );
  }

  private lockPath(organizationId: string, accountId: string) {
    return this.engine.sessionFile(organizationId, accountId).replace(/\.bin$/, ".lock.json");
  }

  private readLock(organizationId: string, accountId: string): LockState {
    try {
      const parsed = JSON.parse(readFileSync(this.lockPath(organizationId, accountId), "utf8")) as { kind?: string; holder?: string };
      if (
        parsed.holder &&
        (parsed.kind === "staff" || parsed.kind === "agent" || parsed.kind === "timer" || parsed.kind === "form" || parsed.kind === "otp")
      ) {
        return { kind: parsed.kind, holder: parsed.holder };
      }
    } catch {
      // No lock file means the session is free.
    }
    return null;
  }

  private writeLock(organizationId: string, accountId: string, lock: LockState) {
    const file = this.lockPath(organizationId, accountId);
    if (!lock) {
      if (existsSync(file)) unlinkSync(file);
      return;
    }
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ kind: lock.kind, holder: lock.holder }));
  }

  private async idleSweep() {
    const orgs = await this.prisma.supplierBrowserAccount.findMany({
      where: { status: "connected" },
      select: { organizationId: true },
      distinct: ["organizationId"],
    });
    for (const org of orgs) await this.reloadOrg(org.organizationId);
    const due = this.engine.idleDue(Date.now());
    for (const account of due) {
      try {
        await this.operate(account.organizationId, "idle_refresh", { accountId: account.id, holder: "timer" });
      } catch {
        // The account keeps the error status from the engine.
      }
    }
  }

  async list(organizationId: string) {
    await this.reloadOrg(organizationId);
    return this.engine.list(organizationId);
  }

  async create(organizationId: string, input: { name: string; loginUrl: string; kind: "hotel" | "flight"; idleMinutes?: number }) {
    const account = this.engine.create(organizationId, input);
    await this.persist(account);
    return account;
  }

  async operate(organizationId: string, operation: string, input: {
    accountId?: string;
    holder?: string;
    query?: Record<string, string>;
    conversationId?: string | null;
    inquiryId?: string | null;
  }) {
    await this.reloadOrg(organizationId);
    const result = await this.engine.run(organizationId, operation, input);
    if (input.accountId) {
      await this.persist(this.engine.get(organizationId, input.accountId));
      this.writeLock(organizationId, input.accountId, this.engine.lockState(organizationId, input.accountId));
    }
    if (result && typeof result === "object" && "id" in result && "results" in result) {
      const run = result as { id: string; accountId: string; kind: string; status: string; source: string; live: boolean; query: object; results: unknown; extractedAt: string; conversationId: string | null; inquiryId: string | null };
      await this.prisma.supplierSearchRun.create({
        data: {
          id: run.id,
          organizationId,
          accountId: run.accountId,
          conversationId: run.conversationId,
          inquiryId: run.inquiryId,
          kind: run.kind,
          status: run.status,
          source: run.source,
          live: run.live,
          query: run.query,
          results: run.results as object,
          extractedAt: new Date(run.extractedAt),
        },
      }).catch(() => undefined);
    }
    return result;
  }

  setIdle(organizationId: string, accountId: string, minutes: number) {
    const account = this.engine.setIdle(organizationId, accountId, minutes);
    return this.persist(account);
  }

  auditSince(organizationId: string) {
    return this.engine.audit.filter((event) => event.organizationId === organizationId);
  }

  private async persist(account: ReturnType<SupplierEngine["get"]>) {
    await this.prisma.supplierBrowserAccount.upsert({
      where: { id: account.id },
      create: {
        id: account.id,
        organizationId: account.organizationId,
        name: account.name,
        kind: account.kind,
        loginUrl: account.loginUrl,
        profileKey: account.profileKey,
        maskedLogin: account.maskedLogin,
        status: account.status,
        idleMinutes: account.idleMinutes,
        lastActivityAt: account.lastActivityAt ? new Date(account.lastActivityAt) : null,
        lastCheckAt: account.lastCheckAt ? new Date(account.lastCheckAt) : null,
        lastError: account.lastError,
      },
      update: {
        maskedLogin: account.maskedLogin,
        status: account.status,
        idleMinutes: account.idleMinutes,
        lastActivityAt: account.lastActivityAt ? new Date(account.lastActivityAt) : null,
        lastCheckAt: account.lastCheckAt ? new Date(account.lastCheckAt) : null,
        lastError: account.lastError,
      },
    }).catch(() => undefined);
    return account;
  }

  private toAccount(row: {
    id: string;
    organizationId: string;
    name: string;
    kind: string;
    loginUrl: string;
    profileKey: string;
    maskedLogin: string;
    status: string;
    idleMinutes: number;
    lastActivityAt: Date | null;
    lastCheckAt: Date | null;
    lastError: string | null;
  }): SupplierAccount {
    return {
      id: row.id,
      organizationId: row.organizationId,
      name: row.name,
      kind: row.kind === "flight" ? "flight" : "hotel",
      loginUrl: row.loginUrl,
      profileKey: row.profileKey,
      maskedLogin: row.maskedLogin,
      status: row.status as SupplierAccount["status"],
      idleMinutes: row.idleMinutes === 5 ? 5 : 10,
      lastActivityAt: row.lastActivityAt?.toISOString() || null,
      lastCheckAt: row.lastCheckAt?.toISOString() || null,
      lastError: row.lastError,
      lock: null,
      refreshAttempts: 0,
      backoffUntil: null,
    };
  }
}

export function newSessionKey() {
  return randomBytes(32).toString("base64");
}

export function deniedStatus(err: unknown) {
  if (err instanceof SupplierDenied) return err;
  return null;
}
