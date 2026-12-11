import { Injectable, OnModuleInit } from "@nestjs/common";
import { randomBytes } from "crypto";
import { join } from "path";
import { PrismaService } from "../prisma/prisma.service";
import { chromeAvailable, ChromeSupplierRuntime } from "./chrome-runtime";
import { SupplierEngine, type SupplierAccount } from "./supplier-engine";
import { MAIL_OTP_UNCONFIGURED, SupplierDenied } from "./supplier-policy";

function sessionKey() {
  const raw = process.env.SUPPLIER_SESSION_KEY || "";
  if (!raw) return null;
  const key = Buffer.from(raw, "base64");
  return key.length === 32 ? key : null;
}

@Injectable()
export class SupplierWorkspaceService implements OnModuleInit {
  readonly engine: SupplierEngine;
  private browserReady: boolean | null = null;

  constructor(private readonly prisma: PrismaService) {
    const fixtureOrigin = process.env.SUPPLIER_FIXTURE_ORIGIN || null;
    let allowFixture: { host: string; port: number } | undefined;
    if (fixtureOrigin) {
      const url = new URL(fixtureOrigin);
      allowFixture = { host: url.hostname, port: Number(url.port) };
    }
    const sessionRoot = process.env.SUPPLIER_SESSION_DIR || join(process.cwd(), "..", "..", "var", "supplier-sessions");
    const chrome = new ChromeSupplierRuntime(sessionRoot);
    this.engine = new SupplierEngine({
      now: () => new Date(),
      runtime: {
        async get(url: string, account) {
          if (fixtureOrigin && url.startsWith(fixtureOrigin)) {
            try {
              if (await chromeAvailable()) return chrome.get(url, account.organizationId, account.id);
            } catch {
              // The restricted HTTP read remains when Chrome cannot open.
            }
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
      fixtureOrigin,
      allowFixture,
      mail: MAIL_OTP_UNCONFIGURED,
    });
  }

  async onModuleInit() {
    this.browserReady = await chromeAvailable();
    try {
      const rows = await this.prisma.supplierBrowserAccount.findMany();
      this.engine.hydrate(rows.map((row) => this.toAccount(row)));
    } catch {
      // The table arrives with the migration. The desk still reports the gap.
    }
  }

  async capabilities() {
    return {
      ...this.engine.capabilities(),
      browser: this.browserReady
        ? { available: true, mode: "local-chrome", publicPort: false }
        : { available: false, reason: "chrome_not_installed" },
      sessionEncryption: sessionKey() ? "configured" : "unconfigured",
      fixture: process.env.SUPPLIER_FIXTURE_ORIGIN ? "configured" : "not_configured",
    };
  }

  list(organizationId: string) {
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
    const result = await this.engine.run(organizationId, operation, input);
    if (input.accountId) await this.persist(this.engine.get(organizationId, input.accountId));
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
