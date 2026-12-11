import { randomUUID } from "crypto";
import { existsSync, mkdirSync, writeFileSync } from "fs";
import { dirname } from "path";
import {
  AGENT_TOOLS,
  MAIL_OTP_UNCONFIGURED,
  SupplierDenied,
  acquireLock,
  assertIdleMinutes,
  assertOperation,
  assertRedirect,
  assertSupplierUrl,
  tidySupplierUrl,
  buildHandoff,
  describeSource,
  extractFlights,
  extractHotels,
  maskAccount,
  openSession,
  planIdleRefresh,
  profileForAccount,
  profileKeyForUrl,
  readSessionMarker,
  redact,
  releaseLock,
  sealSession,
  sessionDir,
  toolOperation,
  type FixtureAllow,
  type LockState,
  type MailOtpConnector,
} from "./supplier-policy";

export type AccountStatus =
  | "unconfigured"
  | "connected"
  | "searching"
  | "needs_verification"
  | "expired"
  | "error";

export type SupplierAccount = {
  id: string;
  organizationId: string;
  name: string;
  kind: "hotel" | "flight";
  loginUrl: string;
  profileKey: string;
  maskedLogin: string;
  status: AccountStatus;
  idleMinutes: 5 | 10;
  lastActivityAt: string | null;
  lastCheckAt: string | null;
  lastError: string | null;
  lock: LockState;
  refreshAttempts: number;
  backoffUntil: number | null;
};

export type SearchRun = {
  id: string;
  organizationId: string;
  accountId: string;
  conversationId: string | null;
  inquiryId: string | null;
  kind: "hotel" | "flight";
  status: string;
  source: string;
  live: false;
  label: string;
  query: Record<string, string>;
  results: unknown;
  extractedAt: string;
  handoffId: string | null;
};

export type PageRead = {
  finalUrl: string;
  html: string;
  redirect?: string | null;
  sensitive: boolean;
  image?: string | null;
};

export type SupplierRuntime = {
  get(url: string, account: { organizationId: string; id: string }): Promise<PageRead>;
};

export type AuditEvent = { action: string; organizationId: string; accountId?: string; detail: unknown };

type Store = {
  accounts: SupplierAccount[];
  runs: SearchRun[];
  sessions: Map<string, Buffer>;
};

function statusFromMarker(marker: string | null): AccountStatus {
  if (marker === "active") return "connected";
  if (marker === "expired") return "expired";
  if (marker === "needs_verification" || marker === "signed-out") return "needs_verification";
  return "needs_verification";
}

export class SupplierEngine {
  private readonly store: Store = { accounts: [], runs: [], sessions: new Map() };
  readonly audit: AuditEvent[] = [];
  private readonly opts: {
    now: () => Date;
    runtime: SupplierRuntime;
    sessionKey: Buffer | null;
    sessionRoot: string;
    fixtureOrigin?: string | null;
    allowFixture?: FixtureAllow;
    mail?: MailOtpConnector;
    resolve?: (host: string) => string[];
    fixtureControl?: { activate: () => void | Promise<void>; expire: () => void | Promise<void> };
  };

  constructor(opts: SupplierEngine["opts"]) {
    this.opts = opts;
  }

  capabilities() {
    return {
      agentTools: AGENT_TOOLS.map((tool) => tool.name),
      browserTools: [] as string[],
      mailOtp: this.opts.mail || MAIL_OTP_UNCONFIGURED,
      registeredProfiles: ["local-fixture"],
      note: "An arbitrary supplier URL is not a search integration. Only the local test profile has a search path.",
    };
  }

  hydrate(accounts: SupplierAccount[]) {
    this.store.accounts.push(...accounts);
  }

  list(organizationId: string) {
    return this.store.accounts
      .filter((row) => row.organizationId === organizationId)
      .map((row) => this.publicAccount(row));
  }

  get(organizationId: string, id: string) {
    return this.publicAccount(this.must(organizationId, id));
  }

  create(organizationId: string, input: { name: string; loginUrl: string; kind: "hotel" | "flight"; idleMinutes?: number }) {
    const url = assertSupplierUrl(tidySupplierUrl(input.loginUrl), { resolve: this.opts.resolve, allowFixture: this.opts.allowFixture });
    if (input.kind !== "hotel" && input.kind !== "flight") {
      throw new SupplierDenied("unknown_operation", "Kind must be hotel or flight.");
    }
    const account: SupplierAccount = {
      id: randomUUID(),
      organizationId,
      name: input.name.trim(),
      kind: input.kind,
      loginUrl: url.toString(),
      profileKey: profileKeyForUrl(url, this.opts.fixtureOrigin || null),
      maskedLogin: "",
      status: "unconfigured",
      idleMinutes: assertIdleMinutes(input.idleMinutes ?? 10),
      lastActivityAt: null,
      lastCheckAt: null,
      lastError: null,
      lock: null,
      refreshAttempts: 0,
      backoffUntil: null,
    };
    this.store.accounts.push(account);
    this.log("supplier.account.create", organizationId, account.id, { name: account.name, kind: account.kind, profileKey: account.profileKey });
    return this.publicAccount(account);
  }

  async run(organizationId: string, operation: string, input: {
    accountId?: string;
    holder?: string;
    query?: Record<string, string>;
    conversationId?: string | null;
    inquiryId?: string | null;
    idleMinutes?: number;
  } = {}) {
    const allowed = assertOperation(operation);
    if (allowed === "search") return this.search(organizationId, input.accountId || "", input.query || {}, input.holder || "agent", input.conversationId, input.inquiryId);
    if (allowed === "read_results") return this.runs(organizationId, input.accountId || "");
    if (allowed === "open_login") return this.openLogin(organizationId, input.accountId || "", input.holder || "staff");
    if (allowed === "complete_otp") return this.completeOtp(organizationId, input.accountId || "", input.holder || "staff");
    if (allowed === "check_session" || allowed === "idle_refresh") return this.refresh(organizationId, input.accountId || "", allowed);
    if (allowed === "take_control") return this.control(organizationId, input.accountId || "", "take", input.holder || "staff");
    if (allowed === "release_control") return this.control(organizationId, input.accountId || "", "release", input.holder || "staff");
    if (allowed === "request_staff") {
      return this.requestStaff(organizationId, input.accountId || "", input.conversationId, input.inquiryId);
    }
    if (allowed === "fixture_activate" || allowed === "fixture_expire") {
      return this.fixtureSwitch(organizationId, input.accountId || "", allowed);
    }
    throw new SupplierDenied("unknown_operation", "Unknown supplier operation.");
  }

  agentRun(organizationId: string, toolName: string, input: { accountId: string; query?: Record<string, string>; conversationId?: string | null; inquiryId?: string | null }) {
    const operation = toolOperation(toolName);
    return this.run(organizationId, operation, { ...input, holder: "agent" });
  }

  async openLogin(organizationId: string, accountId: string, holder: string) {
    assertOperation("open_login");
    const account = this.must(organizationId, accountId);
    if (account.lock && account.lock.holder !== holder) {
      throw new SupplierDenied("lock_busy", "The supplier session is already in use.");
    }
    const owned = !account.lock;
    if (owned) account.lock = acquireLock(account.lock, { kind: "form", holder });
    try {
      const profile = profileForAccount(account.profileKey);
      const target = profile ? new URL(profile.loginPath, account.loginUrl) : new URL(account.loginUrl);
      const page = await this.readApproved(account, target);
      account.status = statusFromMarker(readSessionMarker(page.html));
      if (account.status === "connected") account.status = "needs_verification";
      const marker = readSessionMarker(page.html);
      const masked = marker && marker.includes("@") ? maskAccount(marker) : "";
      if (masked) account.maskedLogin = masked;
      account.lastActivityAt = this.opts.now().toISOString();
      account.lastError = null;
      this.log("supplier.login.open", organizationId, account.id, { status: account.status });
      return { account: this.publicAccount(account), frame: this.frame(page, true) };
    } catch (err) {
      account.status = "error";
      account.lastError = err instanceof SupplierDenied ? err.code : "error";
      throw err;
    } finally {
      if (owned) account.lock = releaseLock(account.lock, holder);
    }
  }

  async completeOtp(organizationId: string, accountId: string, holder: string) {
    assertOperation("complete_otp");
    const account = this.must(organizationId, accountId);
    if (account.lock && account.lock.holder !== holder) {
      throw new SupplierDenied("lock_busy", "The supplier session is already in use.");
    }
    const owned = !account.lock;
    if (owned) account.lock = acquireLock(account.lock, { kind: "otp", holder });
    try {
      const profile = profileForAccount(account.profileKey);
      if (!profile) throw new SupplierDenied("unknown_profile", "This supplier has no approved login check.");
      const page = await this.readApproved(account, new URL(profile.refreshPath, account.loginUrl));
      const marker = readSessionMarker(page.html);
      account.lastCheckAt = this.opts.now().toISOString();
      account.lastActivityAt = account.lastCheckAt;
      if (marker === "active" && this.opts.sessionKey) {
        account.status = "connected";
        account.refreshAttempts = 0;
        account.backoffUntil = null;
        const accountName = page.html.match(/\bdata-account=["']([^"']+)["']/i)?.[1];
        if (accountName) account.maskedLogin = maskAccount(accountName);
        this.persistSession(account);
      } else if (marker === "active") {
        account.status = "needs_verification";
        account.lastError = "session_key_unconfigured";
      } else {
        account.status = "needs_verification";
      }
      this.log("supplier.otp.complete", organizationId, account.id, { status: account.status });
      return this.publicAccount(account);
    } finally {
      if (owned) account.lock = releaseLock(account.lock, holder);
    }
  }

  async search(
    organizationId: string,
    accountId: string,
    query: Record<string, string>,
    holder: string,
    conversationId?: string | null,
    inquiryId?: string | null,
  ) {
    assertOperation("search");
    const account = this.must(organizationId, accountId);
    const profile = profileForAccount(account.profileKey);
    if (!profile) throw new SupplierDenied("unknown_profile", "No tested search path is registered for this supplier.");
    if (account.status !== "connected") throw new SupplierDenied("session_expired", "The supplier session is not connected.");
    const lockKind = holder === "agent" ? "agent" : "staff";
    const owned = !account.lock;
    account.lock = acquireLock(account.lock, { kind: lockKind, holder });
    account.status = "searching";
    try {
      const path = account.kind === "hotel" ? profile.hotelSearch : profile.flightSearch;
      const target = new URL(path, account.loginUrl);
      for (const [key, value] of Object.entries(query)) target.searchParams.set(key, value);
      const page = await this.readApproved(account, target);
      const source = describeSource(account.profileKey);
      const results = account.kind === "hotel" ? extractHotels(page.html) : extractFlights(page.html);
      const run: SearchRun = {
        id: randomUUID(),
        organizationId,
        accountId: account.id,
        conversationId: conversationId || null,
        inquiryId: inquiryId || null,
        kind: account.kind,
        status: "ready",
        source: source.source,
        live: source.live,
        label: source.label,
        query,
        results,
        extractedAt: this.opts.now().toISOString(),
        handoffId: null,
      };
      this.store.runs.push(run);
      account.status = "connected";
      account.lastActivityAt = run.extractedAt;
      account.lastError = null;
      this.log("supplier.search", organizationId, account.id, { runId: run.id, source: run.source, live: run.live });
      return run;
    } catch (err) {
      account.status = err instanceof SupplierDenied && err.code === "session_expired" ? "expired" : "error";
      account.lastError = err instanceof SupplierDenied ? err.code : "error";
      throw err;
    } finally {
      if (owned) account.lock = releaseLock(account.lock, holder);
    }
  }

  runs(organizationId: string, accountId: string) {
    this.must(organizationId, accountId);
    return this.store.runs.filter((run) => run.organizationId === organizationId && run.accountId === accountId);
  }

  control(organizationId: string, accountId: string, action: "take" | "release", holder: string) {
    const account = this.must(organizationId, accountId);
    if (action === "take") {
      assertOperation("take_control");
      account.lock = acquireLock(account.lock, { kind: "staff", holder });
      this.log("supplier.control.take", organizationId, account.id, { holder });
    } else {
      assertOperation("release_control");
      account.lock = releaseLock(account.lock, holder);
      this.log("supplier.control.release", organizationId, account.id, { holder });
    }
    return this.publicAccount(account);
  }

  async refresh(organizationId: string, accountId: string, operation: "check_session" | "idle_refresh") {
    assertOperation(operation);
    const account = this.must(organizationId, accountId);
    const profile = profileForAccount(account.profileKey);
    if (!profile) throw new SupplierDenied("unknown_profile", "No approved refresh page for this supplier.");
    const plan = planIdleRefresh({
      status: account.status,
      lock: account.lock?.kind || null,
      path: profile.refreshPath,
      approvedPath: profile.refreshPath,
      attempts: account.refreshAttempts,
      maxAttempts: 3,
      backoffUntil: account.backoffUntil,
      now: this.opts.now().getTime(),
      intervalMs: account.idleMinutes * 60_000,
    });
    if (plan.action !== "refresh") {
      if (plan.action === "stop" && plan.reason === "attempt_limit") account.status = "needs_verification";
      this.log("supplier.refresh.skip", organizationId, account.id, plan);
      return { account: this.publicAccount(account), plan };
    }
    account.lock = acquireLock(account.lock, { kind: "timer", holder: "timer" });
    try {
      const page = await this.readApproved(account, new URL(profile.refreshPath, account.loginUrl));
      const marker = readSessionMarker(page.html);
      account.lastCheckAt = this.opts.now().toISOString();
      if (marker === "active") {
        account.status = "connected";
        account.refreshAttempts = 0;
        account.backoffUntil = null;
      } else if (marker === "expired") {
        account.status = "expired";
        account.refreshAttempts += 1;
        account.backoffUntil = this.opts.now().getTime() + (plan.nextBackoffMs || 0);
      } else {
        account.status = "needs_verification";
        account.refreshAttempts += 1;
        account.backoffUntil = this.opts.now().getTime() + (plan.nextBackoffMs || 0);
      }
      this.log("supplier.refresh", organizationId, account.id, { status: account.status, plan: redact(plan) });
      return { account: this.publicAccount(account), plan };
    } finally {
      account.lock = releaseLock(account.lock, "timer");
    }
  }

  requestStaff(organizationId: string, accountId: string, conversationId?: string | null, inquiryId?: string | null) {
    assertOperation("request_staff");
    const account = this.must(organizationId, accountId);
    const run = [...this.runs(organizationId, accountId)].reverse()[0];
    if (!run) throw new SupplierDenied("unknown_operation", "There is no search result to hand to staff.");
    const summary = JSON.stringify(run.results);
    const payload = buildHandoff({
      accountName: account.name,
      source: run.source,
      live: run.live,
      searchedAt: run.extractedAt,
      summary,
      conversationId,
    });
    this.log("supplier.handoff", organizationId, account.id, {
      conversationId: conversationId || null,
      inquiryId: inquiryId || null,
      runId: run.id,
      source: run.source,
      live: run.live,
    });
    return { payload, runId: run.id };
  }

  setIdle(organizationId: string, accountId: string, minutes: number) {
    const account = this.must(organizationId, accountId);
    account.idleMinutes = assertIdleMinutes(minutes);
    return this.publicAccount(account);
  }

  sessionFile(organizationId: string, accountId: string) {
    return `${sessionDir(this.opts.sessionRoot, organizationId, accountId)}.bin`;
  }

  savedSession(organizationId: string, accountId: string): Buffer | null {
    this.must(organizationId, accountId);
    const blob = this.store.sessions.get(this.sessionFile(organizationId, accountId));
    if (!blob || !this.opts.sessionKey) return null;
    return openSession(this.opts.sessionKey, blob);
  }

  private persistSession(account: SupplierAccount) {
    if (!this.opts.sessionKey) {
      account.lastError = "session_key_unconfigured";
      return;
    }
    const blob = sealSession(
      this.opts.sessionKey,
      Buffer.from(`organization=${account.organizationId}\naccount=${account.id}\nstate=active`),
    );
    const file = this.sessionFile(account.organizationId, account.id);
    this.store.sessions.set(file, blob);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, blob);
  }

  private async readApproved(account: SupplierAccount, target: URL): Promise<PageRead> {
    assertSupplierUrl(target.toString(), { resolve: this.opts.resolve, allowFixture: this.opts.allowFixture });
    const page = await this.opts.runtime.get(target.toString(), account);
    if (page.redirect) {
      const next = assertRedirect(target, page.redirect, { resolve: this.opts.resolve, allowFixture: this.opts.allowFixture });
      const profile = profileForAccount(account.profileKey);
      const approved = profile ? new Set([profile.loginPath, profile.otpPath, profile.refreshPath, profile.hotelSearch, profile.flightSearch]) : new Set<string>();
      if (!approved.has(next.pathname)) throw new SupplierDenied("redirect_blocked", "Redirect path is not approved.");
      return this.opts.runtime.get(next.toString(), account);
    }
    return page;
  }

  replaceOrg(organizationId: string, accounts: SupplierAccount[], runs: SearchRun[]) {
    this.store.accounts = [
      ...this.store.accounts.filter((account) => account.organizationId !== organizationId),
      ...accounts,
    ];
    this.store.runs = [
      ...this.store.runs.filter((run) => run.organizationId !== organizationId),
      ...runs,
    ];
  }

  lockState(organizationId: string, id: string) {
    return this.must(organizationId, id).lock;
  }

  idleDue(now: number) {
    return this.store.accounts.filter((account) => {
      if (account.status !== "connected" || account.lock) return false;
      const last = account.lastCheckAt ? Date.parse(account.lastCheckAt) : 0;
      return now - last >= account.idleMinutes * 60_000;
    }).map((account) => ({ organizationId: account.organizationId, id: account.id }));
  }

  bindFixture(origin: string, control: { activate: () => void; expire: () => void }) {
    const url = new URL(origin);
    this.opts.fixtureOrigin = origin;
    this.opts.allowFixture = { host: url.hostname, port: Number(url.port) };
    this.opts.fixtureControl = control;
  }

  private async fixtureSwitch(organizationId: string, accountId: string, operation: "fixture_activate" | "fixture_expire") {
    const account = this.must(organizationId, accountId);
    if (account.profileKey !== "local-fixture" || !this.opts.fixtureControl) {
      throw new SupplierDenied("unknown_profile", "Only the isolated test supplier accepts this session switch.");
    }
    if (operation === "fixture_activate") await this.opts.fixtureControl.activate();
    else await this.opts.fixtureControl.expire();
    this.log("supplier.fixture.switch", organizationId, account.id, { operation });
    return this.publicAccount(account);
  }

  private frame(page: PageRead, sensitive: boolean) {
    return {
      path: new URL(page.finalUrl).pathname,
      sensitive,
      capturedAt: this.opts.now().toISOString(),
      image: page.image ?? null,
    };
  }

  private must(organizationId: string, id: string) {
    const account = this.store.accounts.find((row) => row.id === id && row.organizationId === organizationId);
    if (!account) throw new SupplierDenied("not_found", "Supplier account was not found for this company.");
    return account;
  }

  private publicAccount(account: SupplierAccount) {
    return {
      id: account.id,
      organizationId: account.organizationId,
      name: account.name,
      kind: account.kind,
      loginUrl: account.loginUrl,
      profileKey: account.profileKey,
      maskedLogin: account.maskedLogin,
      status: account.status,
      idleMinutes: account.idleMinutes,
      lastActivityAt: account.lastActivityAt,
      lastCheckAt: account.lastCheckAt,
      lastError: account.lastError,
      lock: account.lock ? account.lock.kind : null,
      sessionStored: this.hasSession(account),
    };
  }

  private hasSession(account: SupplierAccount) {
    const file = this.sessionFile(account.organizationId, account.id);
    return this.store.sessions.has(file) || existsSync(file);
  }

  private log(action: string, organizationId: string, accountId: string, detail: unknown) {
    this.audit.push({ action, organizationId, accountId, detail: redact(detail) });
  }
}

export function assertNoDeniedTool(name: string) {
  return toolOperation(name);
}
