"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import "./quotes-page.css";
import { AppShell } from "@/components/AppShell";
import { DashLtr, useDashI18n } from "@/lib/dashboard-i18n";
import { apiFetch, getSession } from "@/lib/api";
import { formatMoneyMinor } from "@/lib/format";
import type { CmsState } from "@watesly-travel/shared";
import {
  customerDetail,
  customerLabel,
  primaryQuoteAction,
  quoteCurrency,
  quoteExpiryDeadline,
  quoteServices,
  remainingLabel,
  routeLabel,
} from "./quotes-desk";

type QuoteItem = {
  description: string;
  providerKey: string;
  serviceType: string;
};

type QuoteContact = {
  id?: string;
  waId?: string | null;
  name?: string | null;
  email?: string | null;
};

type Quote = {
  id: string;
  status: string;
  currency: string;
  totalSellAmount: number;
  totalCostAmount?: number;
  totalProfitAmount?: number;
  expiresAt?: string;
  createdAt?: string;
  inquiry?: {
    origin?: string | null;
    destination?: string | null;
    adults?: number;
  };
  contact?: QuoteContact | null;
  items?: QuoteItem[];
};

const CMS_TO_SERVICE: Record<string, string> = {
  flights: "flight",
  stays: "hotel",
  cars: "transfer",
  activities: "activity",
};

const COL_KEYS = [
  "customer",
  "service",
  "route",
  "description",
  "currency",
  "sell",
  "cost",
  "profit",
  "status",
  "created",
] as const;

type ColKey = (typeof COL_KEYS)[number];
const COLS_STORAGE = "watesly_quotes_columns";
const COLS_VERSION = 1;
const DEFAULT_COLS: ColKey[] = [...COL_KEYS];

function validCols(keys: unknown): ColKey[] {
  if (!Array.isArray(keys)) return [];
  return keys.filter((key): key is ColKey => COL_KEYS.includes(key as ColKey));
}

function persistCols(cols: ColKey[]) {
  localStorage.setItem(
    COLS_STORAGE,
    JSON.stringify({ v: COLS_VERSION, cols }),
  );
}

function quoteCreatedLabel(value?: string) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("ar-KW-u-nu-latn", {
    timeZone: "Asia/Kuwait",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function readStoredCols(): ColKey[] {
  if (typeof window === "undefined") return DEFAULT_COLS;
  try {
    const raw = localStorage.getItem(COLS_STORAGE);
    if (!raw) return DEFAULT_COLS;
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && "cols" in parsed) {
      const cols = validCols((parsed as { cols?: unknown }).cols);
      return cols.length ? cols : DEFAULT_COLS;
    }
    return DEFAULT_COLS;
  } catch {
    return DEFAULT_COLS;
  }
}

export default function QuotesPage() {
  const i18n = useDashI18n();
  const en = i18n.lang === "en";
  const [rows, setRows] = useState<Quote[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");
  const [serviceFilter, setServiceFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [visibleCols, setVisibleCols] = useState<ColKey[]>(DEFAULT_COLS);
  const [colsOpen, setColsOpen] = useState(false);
  const colsRef = useRef<HTMLDivElement>(null);
  const [enabledServices, setEnabledServices] = useState<string[]>([
    "flight",
    "hotel",
    "transfer",
    "activity",
  ]);
  const [now, setNow] = useState(() => Date.now());
  const canViewCost =
    getSession()?.permissions?.includes("pricing.view_cost") ?? false;
  const canBulk =
    getSession()?.permissions?.includes("quotes.create") ?? false;

  async function load() {
    setError("");
    try {
      const params = new URLSearchParams();
      if (statusFilter === "archived") params.set("status", "archived");
      const qs = params.toString();
      const data = await apiFetch<Quote[]>(`/quotes${qs ? `?${qs}` : ""}`);
      const next = Array.isArray(data) ? data : [];
      setRows(next);
      setSelected((prev) => prev.filter((id) => next.some((row) => row.id === id)));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    setVisibleCols(readStoredCols());
    apiFetch<CmsState>("/shop/platform/cms")
      .then((cms) => {
        const enabled = (cms.heroServices || [])
          .filter((s) => s.enabled && CMS_TO_SERVICE[s.key])
          .map((s) => CMS_TO_SERVICE[s.key]!);
        if (enabled.length) setEnabledServices(Array.from(new Set(enabled)));
      })
      .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    load().catch((err: Error) => setError(err.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusFilter]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    function onDoc(e: MouseEvent) {
      if (!colsRef.current?.contains(e.target as Node)) setColsOpen(false);
    }
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, []);

  const visible = useMemo(() => {
    return rows.filter((row) => {
      const services = quoteServices(row);
      if (!services.some((s) => enabledServices.includes(s))) return false;
      if (serviceFilter !== "all" && !services.includes(serviceFilter)) return false;
      return true;
    });
  }, [rows, enabledServices, serviceFilter]);

  const colLabel: Record<ColKey, string> = {
    customer: i18n.c("customer"),
    service: en ? "Service" : "الخدمة",
    route: i18n.c("route"),
    description: en ? "Description" : "الوصف",
    currency: en ? "Currency" : "العملة",
    sell: en ? "Sell" : "البيع",
    cost: en ? "Cost" : "التكلفة",
    profit: en ? "Profit" : "الربح",
    status: i18n.c("status"),
    created: i18n.c("created"),
  };

  function pickerKeys() {
    return COL_KEYS.filter((key) => key !== "cost" || canViewCost);
  }

  function show(key: ColKey) {
    if (key === "cost" && !canViewCost) return false;
    return visibleCols.includes(key);
  }

  function toggleCol(key: ColKey) {
    if (key === "cost" && !canViewCost) return;
    setVisibleCols((prev) => {
      const allowed = prev.filter((item) => item !== "cost" || canViewCost);
      if (allowed.includes(key) && allowed.length <= 1) return prev;
      const next = allowed.includes(key)
        ? allowed.filter((item) => item !== key)
        : [...allowed, key];
      persistCols(next);
      return next;
    });
  }

  function resetCols() {
    const next = canViewCost
      ? DEFAULT_COLS
      : DEFAULT_COLS.filter((key) => key !== "cost");
    setVisibleCols(next);
    persistCols(next);
  }

  function toggleAll(on: boolean) {
    setSelected(on ? visible.map((row) => row.id) : []);
  }

  function toggleOne(id: string, on: boolean) {
    setSelected((prev) =>
      on ? Array.from(new Set([...prev, id])) : prev.filter((x) => x !== id),
    );
  }

  async function send(id: string) {
    try {
      await apiFetch(`/quotes/${id}/send`, { method: "POST" });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "فشل الإرسال");
    }
  }

  async function book(id: string) {
    try {
      const result = await apiFetch<{ status: string; message?: string }>(
        `/bookings/from-quote/${id}`,
        { method: "POST", body: JSON.stringify({}) },
      );
      setError(result.message || `نتيجة الحجز: ${result.status}`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "فشل إنشاء الحجز");
    }
  }

  async function remove(id: string) {
    const okConfirm = window.confirm("حذف عرض السعر هذا نهائياً؟ لا يمكن التراجع.");
    if (!okConfirm) return;
    try {
      setError("");
      await apiFetch(`/quotes/${id}`, { method: "DELETE" });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "فشل الحذف");
    }
  }

  async function bulk(action: "archive" | "unarchive" | "delete") {
    if (!selected.length) {
      setError(en ? "Select quotes first" : "حدّد عروض أسعار أولاً");
      return;
    }
    if (action === "delete") {
      const sure = window.confirm(
        en
          ? `Permanently delete ${selected.length} quotes?`
          : `حذف ${selected.length} عرض سعر نهائياً؟`,
      );
      if (!sure) return;
    }
    setBusy(true);
    setError("");
    try {
      await apiFetch("/quotes/bulk", {
        method: "POST",
        body: JSON.stringify({ ids: selected, action }),
      });
      setSelected([]);
      setOk(
        action === "delete"
          ? en
            ? "Quotes deleted"
            : "تم حذف العروض"
          : action === "archive"
            ? en
              ? "Quotes archived"
              : "تمت أرشفة العروض"
            : en
              ? "Quotes restored"
              : "تمت استعادة العروض",
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : en ? "Action failed" : "فشل الإجراء");
    } finally {
      setBusy(false);
    }
  }

  async function saveContact(row: Quote) {
    const phone = row.contact?.waId?.trim();
    const email = row.contact?.email?.trim();
    const name = row.contact?.name?.trim();
    if (!phone && !email) {
      setError("لا توجد بيانات عميل كافية للحفظ");
      return;
    }
    try {
      setError("");
      await apiFetch("/contacts", {
        method: "POST",
        body: JSON.stringify({
          waId: phone || email,
          name: name || undefined,
          email: email || undefined,
          source: "quote",
          stage: "lead",
        }),
      });
      setOk("تم حفظ العميل في قائمة العملاء");
    } catch (err) {
      setError(err instanceof Error ? err.message : "فشل حفظ العميل");
    }
  }

  function isExpired(row: Quote) {
    if (!row.expiresAt) return false;
    return new Date(row.expiresAt).getTime() < Date.now();
  }

  const serviceTabs = [
    { key: "all", label: i18n.service("all") },
    ...enabledServices.map((key) => ({
      key,
      label: i18n.service(key),
    })),
  ];

  const allOn = visible.length > 0 && visible.every((row) => selected.includes(row.id));
  const showTrip = show("customer") || show("service") || show("route");
  const showMoney = show("currency") || show("sell") || show("cost") || show("profit");

  return (
    <AppShell title="عروض الأسعار">
      <div className="quotes-suite">
        {error ? <p className="error">{error}</p> : null}
        {ok ? <p className="quotes-ok">{ok}</p> : null}

        <section className="quotes-hero">
          <h3>{en ? "Quotes desk" : "عروض الأسعار"}</h3>
          <p>
            {en
              ? `${visible.length} of ${rows.length} quotes`
              : `${visible.length} من ${rows.length} عرض`}
          </p>
        </section>

        <section className="quotes-card">
          <div className="quotes-filter-stack">
            <label className="quotes-field quotes-field-status">
              <span>{i18n.c("status")}</span>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
              >
                <option value="">{en ? "Active" : "النشطة"}</option>
                <option value="archived">{en ? "Archived" : "مؤرشف"}</option>
              </select>
            </label>
            <label className="quotes-field quotes-field-service">
              <span>{en ? "Service" : "الخدمة"}</span>
              <select
                value={serviceFilter}
                onChange={(e) => setServiceFilter(e.target.value)}
              >
                {serviceTabs.map((tab) => (
                  <option key={tab.key} value={tab.key}>
                    {tab.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="quotes-toolbar">
            <p className="quotes-hint">
              العروض تُحذف تلقائياً بعد 3 أيام ما لم تتحول إلى حجز أو تُأرشف.
            </p>
            <div className="quotes-cols" ref={colsRef}>
              <button
                type="button"
                className="btn secondary"
                aria-expanded={colsOpen}
                onClick={() => setColsOpen((v) => !v)}
              >
                {en ? "Columns" : "الأعمدة"}{" "}
                {pickerKeys().filter(show).length}/{pickerKeys().length}
              </button>
              {colsOpen ? (
                <div className="quotes-cols-menu" role="menu">
                  <p>{en ? "Show or hide report columns" : "إظهار أو إخفاء أعمدة التقرير"}</p>
                  {pickerKeys().map((key) => (
                    <label key={key}>
                      <input
                        type="checkbox"
                        checked={show(key)}
                        onChange={() => toggleCol(key)}
                      />
                      <span>{colLabel[key]}</span>
                    </label>
                  ))}
                  <button type="button" className="btn secondary" onClick={resetCols}>
                    {en ? "Show all" : "إظهار الكل"}
                  </button>
                </div>
              ) : null}
            </div>
          </div>

          <div className="quotes-bulk">
            <label className="quotes-bulk-count">
              <input
                type="checkbox"
                checked={allOn}
                onChange={(e) => toggleAll(e.target.checked)}
              />
              <span>
                {en
                  ? `Selected ${selected.length}`
                  : `محدد ${selected.length}`}
              </span>
            </label>
            {canBulk ? (
              <>
                <button
                  type="button"
                  className="btn secondary"
                  disabled={busy || !selected.length}
                  onClick={() =>
                    void bulk(statusFilter === "archived" ? "unarchive" : "archive")
                  }
                >
                  {statusFilter === "archived"
                    ? en
                      ? "Restore"
                      : "استعادة"
                    : i18n.c("archive")}
                </button>
                <button
                  type="button"
                  className="btn secondary"
                  disabled={busy || !selected.length}
                  onClick={() => void bulk("delete")}
                >
                  {i18n.c("delete")}
                </button>
              </>
            ) : null}
          </div>
        </section>

        <div className="quotes-panel">
          {loading ? (
            <p className="quotes-empty" role="status">
              {en ? "Loading quotes…" : "جارٍ تحميل العروض…"}
            </p>
          ) : visible.length === 0 ? (
            <p className="quotes-empty">
              {rows.length
                ? en
                  ? "No quotes match this filter."
                  : "لا توجد عروض مطابقة للفلتر المحدد."
                : en
                  ? "No quotes yet."
                  : "لا توجد عروض أسعار بعد."}
            </p>
          ) : (
            <div className="quotes-table-scroll">
              <table className="quotes-table">
                <thead>
                  <tr>
                    <th className="quotes-check">
                      <input
                        type="checkbox"
                        checked={allOn}
                        onChange={(e) => toggleAll(e.target.checked)}
                        aria-label={en ? "Select all" : "تحديد الكل"}
                      />
                    </th>
                    {showTrip ? <th>{en ? "Customer and route" : "العميل والمسار"}</th> : null}
                    {show("description") ? <th>{colLabel.description}</th> : null}
                    {showMoney ? <th>{en ? "Price" : "السعر"}</th> : null}
                    {show("status") ? <th>{colLabel.status}</th> : null}
                    {show("created") ? <th>{colLabel.created}</th> : null}
                    <th>{i18n.c("actions")}</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((row) => {
                    const services = quoteServices(row);
                    const currency = quoteCurrency(row);
                    const primary = primaryQuoteAction(row, now);
                    const deadline = quoteExpiryDeadline(row);
                    const remain = deadline
                      ? remainingLabel(deadline.getTime() - now, en ? "en" : "ar")
                      : "";
                    const money = (label: string, amount?: number | null, kind?: string) =>
                      show(kind as "sell") || kind === undefined ? (
                        <div className={`quotes-money-line ${kind || ""}`}>
                          <span>{label}</span>
                          <b dir="ltr">{amount != null ? formatMoneyMinor(amount, currency) : "—"}</b>
                        </div>
                      ) : null;
                    return (
                      <tr
                        key={row.id}
                        className={selected.includes(row.id) ? "is-selected" : undefined}
                      >
                        <td className="quotes-check" data-label={en ? "Select" : "تحديد"}>
                          <input
                            type="checkbox"
                            checked={selected.includes(row.id)}
                            onChange={(e) => toggleOne(row.id, e.target.checked)}
                            aria-label={en ? "Select quote" : "تحديد العرض"}
                          />
                        </td>
                        {showTrip ? (
                          <td className="quotes-trip" data-label={en ? "Customer and route" : "العميل والمسار"}>
                            {show("customer") ? (
                              <div className="quotes-trip-customer">
                                <strong>{customerLabel(row)}</strong>
                                <small className="dash-ltr" dir="ltr">{customerDetail(row)}</small>
                              </div>
                            ) : null}
                            {show("service") ? (
                              <div className="quotes-services">
                                {services.map((service) => (
                                  <span key={service}>{i18n.service(service)}</span>
                                ))}
                              </div>
                            ) : null}
                            {show("route") ? (
                              <div className="route">
                                <DashLtr>{routeLabel(row)}</DashLtr>
                              </div>
                            ) : null}
                          </td>
                        ) : null}
                        {show("description") ? (
                          <td className="desc" data-label={colLabel.description}>
                            {row.items?.[0]?.description || "—"}
                          </td>
                        ) : null}
                        {showMoney ? (
                          <td className="quotes-money" data-label={en ? "Price" : "السعر"}>
                            {show("currency") && !show("sell") && !show("cost") && !show("profit") ? (
                              <div className="quotes-ccy">{currency}</div>
                            ) : null}
                            {show("sell") ? money(colLabel.sell, row.totalSellAmount, "sell") : null}
                            {show("cost") ? money(colLabel.cost, row.totalCostAmount, "cost") : null}
                            {show("profit")
                              ? money(colLabel.profit, row.totalProfitAmount, "profit")
                              : null}
                          </td>
                        ) : null}
                        {show("status") ? (
                          <td data-label={colLabel.status}>
                            <span className={`quotes-status${isExpired(row) ? " expired" : ""}`}>
                              {isExpired(row) ? i18n.status("expired") : i18n.status(row.status)}
                            </span>
                            {remain ? <small className="quotes-remain">{remain}</small> : null}
                          </td>
                        ) : null}
                        {show("created") ? (
                          <td data-label={colLabel.created}>{quoteCreatedLabel(row.createdAt)}</td>
                        ) : null}
                        <td data-label={i18n.c("actions")}>
                          <div className="quotes-actions">
                            {primary === "send" ? (
                              <button type="button" className="btn quotes-primary" onClick={() => void send(row.id)}>
                                {i18n.c("send")}
                              </button>
                            ) : null}
                            {primary === "book" ? (
                              <button type="button" className="btn quotes-primary" onClick={() => void book(row.id)}>
                                {i18n.c("book")}
                              </button>
                            ) : null}
                            <button
                              type="button"
                              className="btn secondary"
                              onClick={() => void saveContact(row)}
                            >
                              {i18n.c("saveCustomer")}
                            </button>
                            {primary !== "send" ? (
                              <button type="button" className="btn secondary" onClick={() => void send(row.id)}>
                                {i18n.c("send")}
                              </button>
                            ) : null}
                            {primary !== "book" ? (
                              <button type="button" className="btn secondary" onClick={() => void book(row.id)}>
                                {i18n.c("book")}
                              </button>
                            ) : null}
                            <details className="quotes-more">
                              <summary>{en ? "More" : "المزيد"}</summary>
                              <button
                                type="button"
                                className="btn danger"
                                onClick={() => void remove(row.id)}
                              >
                                {i18n.c("delete")}
                              </button>
                            </details>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </AppShell>
  );
}
