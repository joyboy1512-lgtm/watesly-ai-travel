import { createCipheriv, createDecipheriv, randomBytes } from "crypto";

export const DENIED_OPERATIONS = [
  "book",
  "confirm",
  "issue",
  "cancel",
  "pay",
  "refund",
  "void",
  "ticket",
] as const;

export const ALLOWED_OPERATIONS = [
  "open_login",
  "complete_otp",
  "check_session",
  "search",
  "read_results",
  "idle_refresh",
  "take_control",
  "release_control",
  "request_staff",
  "fixture_activate",
  "fixture_expire",
] as const;

export type AllowedOperation = (typeof ALLOWED_OPERATIONS)[number];

export const AGENT_TOOLS = [
  { name: "supplier.search", operation: "search" },
  { name: "supplier.read_results", operation: "read_results" },
  { name: "supplier.request_staff", operation: "request_staff" },
] as const;

const ALLOWED = new Set<string>(ALLOWED_OPERATIONS);
const DENIED = new Set<string>(DENIED_OPERATIONS);

export class SupplierDenied extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "SupplierDenied";
    this.code = code;
  }
}

export function assertOperation(operation: string): AllowedOperation {
  const name = operation.trim().toLowerCase();
  if (DENIED.has(name) || !ALLOWED.has(name)) {
    throw new SupplierDenied(
      DENIED.has(name) ? "operation_denied" : "unknown_operation",
      DENIED.has(name)
        ? "Booking, ticketing, payment, and cancellation are refused."
        : "Unknown supplier operation.",
    );
  }
  return name as AllowedOperation;
}

export function toolOperation(toolName: string): AllowedOperation {
  const tool = AGENT_TOOLS.find((row) => row.name === toolName);
  if (!tool) {
    throw new SupplierDenied("unknown_operation", "This tool is not available to the agent.");
  }
  return assertOperation(tool.operation);
}

export type FixtureAllow = { host: string; port: number };

const BLOCKED_HOSTS = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata",
  "metadata.google.internal",
  "0.0.0.0",
]);

export function tidySupplierUrl(raw: string) {
  return raw
    .trim()
    .replace(/^(?:https?:\/\/)(?=https?:\/\/)/i, "")
    .replace(/^https?:\/\/https\/\//i, "https://");
}

export function assertSupplierUrl(
  raw: string,
  opts: { resolve?: (host: string) => string[]; allowFixture?: FixtureAllow } = {},
): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SupplierDenied("ssrf", "Supplier address is not a URL.");
  }
  if (url.username || url.password) {
    throw new SupplierDenied("ssrf", "Supplier address cannot carry credentials.");
  }
  const fixture =
    opts.allowFixture &&
    url.hostname === opts.allowFixture.host &&
    Number(url.port) === opts.allowFixture.port;
  if (url.protocol !== "https:" && !(fixture && url.protocol === "http:")) {
    throw new SupplierDenied("ssrf", "Supplier address must be HTTPS.");
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!fixture && (BLOCKED_HOSTS.has(host) || host.endsWith(".local") || host.endsWith(".internal"))) {
    throw new SupplierDenied("ssrf", "Supplier address is not public.");
  }
  if (!fixture && isPrivateIp(host)) {
    throw new SupplierDenied("ssrf", "Supplier address is not public.");
  }
  if (!fixture && !host.includes(".")) {
    throw new SupplierDenied("ssrf", "Supplier address must be a public site.");
  }
  if (!fixture && opts.resolve) {
    for (const ip of opts.resolve(host)) {
      if (isPrivateIp(ip)) throw new SupplierDenied("ssrf", "Supplier address resolves to a private network.");
    }
  }
  return url;
}

export function assertRedirect(from: URL, location: string, opts: { resolve?: (host: string) => string[]; allowFixture?: FixtureAllow } = {}): URL {
  const next = assertSupplierUrl(new URL(location, from).toString(), opts);
  if (next.origin !== from.origin) {
    throw new SupplierDenied("redirect_blocked", "Supplier redirect left the approved origin.");
  }
  return next;
}

export function isPrivateIp(ip: string): boolean {
  const host = ip.toLowerCase().replace(/^\[|\]$/g, "");
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const parts = v4.slice(1).map(Number);
    if (parts.some((n) => n > 255)) return true;
    const a = parts[0] ?? 0;
    const b = parts[1] ?? 0;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (host === "::1" || host === "::") return true;
  if (host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80") || host.startsWith("ff")) return true;
  return false;
}

export function maskAccount(value: string): string {
  const text = value.trim();
  if (!text) return "";
  const at = text.indexOf("@");
  if (at > 0) return `${text.slice(0, 1)}***${text.slice(at)}`;
  if (text.length <= 2) return "***";
  return `${text.slice(0, 1)}***${text.slice(-1)}`;
}

export type LockKind = "staff" | "agent" | "timer" | "form" | "otp";
export type LockState = { kind: LockKind; holder: string } | null;

export function acquireLock(current: LockState, next: { kind: LockKind; holder: string }): LockState {
  if (!current) return next;
  if (current.holder === next.holder && current.kind === next.kind) return current;
  throw new SupplierDenied("lock_busy", "The supplier session is already in use.");
}

export function releaseLock(current: LockState, holder: string): LockState {
  if (!current || current.holder !== holder) return current;
  return null;
}

export type IdlePlan = {
  action: "refresh" | "skip" | "stop";
  reason: string;
  method: "GET";
  extendsMaxAge: false;
  guaranteesNoOtp: false;
  nextBackoffMs?: number;
};

export function planIdleRefresh(input: {
  status: string;
  lock: LockKind | null;
  path: string;
  approvedPath: string;
  attempts: number;
  maxAttempts: number;
  backoffUntil: number | null;
  now: number;
  intervalMs: number;
}): IdlePlan {
  const base = { method: "GET" as const, extendsMaxAge: false as const, guaranteesNoOtp: false as const };
  if (input.intervalMs !== 5 * 60_000 && input.intervalMs !== 10 * 60_000) {
    return { ...base, action: "skip", reason: "interval_not_allowed" };
  }
  if (input.status === "expired" || input.status === "needs_verification" || input.status === "unconfigured") {
    return { ...base, action: "stop", reason: "session_expired" };
  }
  if (input.lock) return { ...base, action: "skip", reason: "busy" };
  if (input.path !== input.approvedPath) return { ...base, action: "skip", reason: "path_not_approved" };
  if (input.attempts >= input.maxAttempts) return { ...base, action: "stop", reason: "attempt_limit" };
  if (input.backoffUntil != null && input.now < input.backoffUntil) {
    return { ...base, action: "skip", reason: "backoff" };
  }
  const nextBackoffMs = Math.min(input.intervalMs * 2 ** Math.max(0, input.attempts), 30 * 60_000);
  return { ...base, action: "refresh", reason: "due", nextBackoffMs };
}

export function assertIdleMinutes(value: number): 5 | 10 {
  if (value !== 5 && value !== 10) {
    throw new SupplierDenied("unknown_operation", "Idle check must be 5 or 10 minutes.");
  }
  return value;
}

export type HotelResult = {
  name: string | null;
  room: string | null;
  occupancy: string | null;
  children: number | null;
  childAges: number[] | null;
  meals: string | null;
  nights: number | null;
  currency: string | null;
  total: string | null;
  tax: "included" | "excluded" | "unknown";
  cancel: string | null;
};

export type FlightResult = {
  from: string | null;
  to: string | null;
  depart: string | null;
  arrive: string | null;
  stops: number | null;
  bags: string | null;
  fareRules: string | null;
};

function field(tag: string, name: string): string | null {
  const match = tag.match(new RegExp(`\\b${name}=["']([^"']*)["']`, "i"));
  if (!match) return null;
  const value = (match[1] || "").trim();
  return value ? value : null;
}

function articles(html: string, marker: string): string[] {
  return html.match(new RegExp(`<article\\b[^>]*\\b${marker}=["'][^"']*["'][^>]*>`, "gi")) || [];
}

function whole(value: string | null): number | null {
  if (!value || !/^\d+$/.test(value)) return null;
  return Number(value);
}

export function extractHotels(html: string): HotelResult[] {
  return articles(html, "data-hotel").map((tag) => {
    const tax = field(tag, "data-tax");
    const ages = field(tag, "data-child-ages");
    return {
      name: field(tag, "data-hotel"),
      room: field(tag, "data-room"),
      occupancy: field(tag, "data-occupancy"),
      children: whole(field(tag, "data-children")),
      childAges: ages ? ages.split(",").map((part) => Number(part)).filter((n) => Number.isInteger(n)) : null,
      meals: field(tag, "data-meals"),
      nights: whole(field(tag, "data-nights")),
      currency: field(tag, "data-currency"),
      total: field(tag, "data-total"),
      tax: tax === "included" || tax === "excluded" ? tax : "unknown",
      cancel: field(tag, "data-cancel"),
    };
  });
}

export function extractFlights(html: string): FlightResult[] {
  return articles(html, "data-flight").map((tag) => ({
    from: field(tag, "data-from"),
    to: field(tag, "data-to"),
    depart: field(tag, "data-depart"),
    arrive: field(tag, "data-arrive"),
    stops: whole(field(tag, "data-stops")),
    bags: field(tag, "data-bags"),
    fareRules: field(tag, "data-fare"),
  }));
}

export function readSessionMarker(html: string): string | null {
  const match = html.match(/\bdata-session=["']([^"']+)["']/i);
  return match?.[1] || null;
}

export function describeSource(profileKey: string): { source: string; live: false; label: string } {
  if (profileKey === "local-fixture") {
    return {
      source: "local-test",
      live: false,
      label: "نتيجة اختبار محلية وليست سعراً حياً",
    };
  }
  return {
    source: "unregistered",
    live: false,
    label: "لا يوجد مسار بحث معتمد لهذا المورد",
  };
}

const LOCAL_PROFILE = {
  key: "local-fixture",
  loginPath: "/login",
  otpPath: "/otp",
  refreshPath: "/session",
  hotelSearch: "/hotels/search",
  flightSearch: "/flights/search",
} as const;

export function profileForAccount(profileKey: string) {
  if (profileKey !== LOCAL_PROFILE.key) return null;
  return LOCAL_PROFILE;
}

export function profileKeyForUrl(url: URL, fixtureOrigin: string | null): string {
  if (!fixtureOrigin) return "unregistered";
  try {
    const fixture = new URL(fixtureOrigin);
    if (url.origin === fixture.origin) return "local-fixture";
  } catch {
    return "unregistered";
  }
  return "unregistered";
}

const SECRET_KEY = /password|passwd|otp|cookie|set-cookie|authorization|secret|token|session/i;

export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => redact(item));
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    out[key] = SECRET_KEY.test(key) ? "[redacted]" : redact(item);
  }
  return out;
}

export type MailOtpInput = {
  purpose: string;
  sender: string;
  expectedSender: string;
  receivedAt: number;
  now: number;
  maxAgeMs: number;
  attemptId: string;
  expectedAttemptId: string;
  accountId: string;
  expectedAccountId: string;
  code: string;
};

export function acceptMailOtp(input: MailOtpInput, used: Set<string>): string {
  if (input.purpose !== "login") {
    throw new SupplierDenied("otp_rejected", "Only a login code can be read.");
  }
  if (input.sender.trim().toLowerCase() !== input.expectedSender.trim().toLowerCase()) {
    throw new SupplierDenied("otp_rejected", "The mailbox sender does not match.");
  }
  if (input.now - input.receivedAt > input.maxAgeMs || input.receivedAt > input.now) {
    throw new SupplierDenied("otp_rejected", "The login code is not fresh.");
  }
  if (input.attemptId !== input.expectedAttemptId || input.accountId !== input.expectedAccountId) {
    throw new SupplierDenied("otp_rejected", "The login code does not match this attempt.");
  }
  const useKey = `${input.accountId}:${input.attemptId}:${input.code}`;
  if (used.has(useKey)) throw new SupplierDenied("otp_rejected", "The login code was already used.");
  used.add(useKey);
  return input.code;
}

export type MailOtpConnector = {
  configured: boolean;
  reason?: string;
};

export const MAIL_OTP_UNCONFIGURED: MailOtpConnector = {
  configured: false,
  reason: "no_mailbox_connector",
};

export function buildHandoff(input: {
  accountName: string;
  source: string;
  live: boolean;
  searchedAt: string;
  summary: string;
  conversationId?: string | null;
}) {
  return {
    reason: "العميل طلب الحجز بعد الاطلاع على نتيجة البحث",
    contextSummary: [
      `المورد: ${input.accountName}`,
      `المصدر: ${input.source}`,
      `سعر حي: ${input.live ? "نعم" : "لا"}`,
      `وقت البحث: ${input.searchedAt}`,
      input.summary,
    ].join("\n"),
    conversationId: input.conversationId || null,
    actions: ["request_staff"] as const,
  };
}

export function sealSession(key: Buffer, plaintext: Buffer): Buffer {
  if (key.length !== 32) throw new SupplierDenied("session_key_unconfigured", "Session key must be 32 bytes.");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]);
}

export function openSession(key: Buffer, blob: Buffer): Buffer {
  if (key.length !== 32 || blob.length < 29) {
    throw new SupplierDenied("session_key_unconfigured", "Session blob cannot be opened.");
  }
  const iv = blob.subarray(0, 12);
  const tag = blob.subarray(12, 28);
  const enc = blob.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]);
}

export function sessionDir(root: string, organizationId: string, accountId: string): string {
  return `${root}/${organizationId}/${accountId}`;
}
