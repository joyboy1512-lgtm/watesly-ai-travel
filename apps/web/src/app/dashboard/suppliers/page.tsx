"use client";

import "../../wa-suite.css";
import "../../supplier-workspace.css";

import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { AppShell } from "@/components/AppShell";
import { apiFetch } from "@/lib/api";

type Kind = "hotel" | "flight";
type Status = "unconfigured" | "connected" | "searching" | "needs_verification" | "expired" | "error";

type Account = {
  id: string;
  name: string;
  kind: Kind;
  loginUrl: string;
  profileKey: string;
  maskedLogin: string;
  status: Status;
  idleMinutes: 5 | 10;
  lastActivityAt: string | null;
  lastCheckAt: string | null;
  lastError: string | null;
  lock: string | null;
  sessionStored?: boolean;
};

type HotelResult = {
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

type FlightResult = {
  from: string | null;
  to: string | null;
  depart: string | null;
  arrive: string | null;
  stops: number | null;
  bags: string | null;
  fareRules: string | null;
};

type SearchRun = {
  id: string;
  kind: Kind;
  source: string;
  live: boolean;
  label: string;
  extractedAt: string;
  results: HotelResult[] | FlightResult[];
};

type Capabilities = {
  note?: string;
  browser?: { available: boolean; reason?: string; version?: string | null; sandbox?: boolean; publicPort?: boolean };
  mailOtp?: { configured: boolean; reason?: string };
  sessionEncryption?: string;
  fixture?: string;
  fixtureOrigin?: string | null;
  fixtureLabel?: string | null;
  realSupplier?: string;
};

type Frame = {
  path?: string;
  capturedAt?: string;
  image?: string | null;
  label?: string;
  lock?: string | null;
  error?: string | null;
};

const STATUS_LABEL: Record<Status, string> = {
  unconfigured: "غير مهيأ",
  connected: "متصل",
  searching: "يبحث",
  needs_verification: "يحتاج تحقق",
  expired: "منتهية",
  error: "خطأ",
};

function when(value: string | null) {
  if (!value) return "—";
  return new Intl.DateTimeFormat("ar-KW", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

function missing(value: string | number | null | undefined) {
  return value == null || value === "" ? "غير متوفر" : String(value);
}

export default function SupplierWorkspacePage() {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [caps, setCaps] = useState<Capabilities | null>(null);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("all");
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [loginUrl, setLoginUrl] = useState("https://");
  const [kind, setKind] = useState<Kind>("hotel");
  const [idle, setIdle] = useState<5 | 10>(10);
  const [openId, setOpenId] = useState<string | null>(null);
  const [runs, setRuns] = useState<SearchRun[]>([]);
  const [busy, setBusy] = useState("");
  const [frame, setFrame] = useState<Frame | null>(null);
  const [showTests, setShowTests] = useState(false);
  const [draft, setDraft] = useState("");
  const formOnce = useRef(false);
  const wheelAt = useRef(0);
  const held = useRef<string | null>(null);
  const gesture = useRef<{ origin: { x: number; y: number }; last: { x: number; y: number }; dragged: boolean } | null>(null);
  const cursorEl = useRef<HTMLElement | null>(null);
  const chain = useRef(Promise.resolve());
  const pending = useRef<Array<{ type: string; x: number; y: number }>>([]);
  const flushTimer = useRef(0);
  const liveShot = useRef(0);
  const painting = useRef(false);
  const frameQueued = useRef(false);
  const inputBusy = useRef(0);

  async function load() {
    const [rows, info] = await Promise.all([
      apiFetch<Account[]>("/supplier-workspace/accounts"),
      apiFetch<Capabilities>("/supplier-workspace/capabilities"),
    ]);
    setAccounts(rows);
    setCaps(info);
  }

  useEffect(() => {
    load().catch((err: Error) => setError(err.message));
  }, []);

  useEffect(() => {
    if (!openId || busy) return;
    let stop = false;
    async function pull() {
      if (painting.current) return;
      try {
        const next = await apiFetch<Frame>(`/supplier-workspace/accounts/${openId}/frame`, { timeoutMs: 30000 });
        if (!stop) setFrame((prev) => (next.image ? next : { ...next, image: prev?.image ?? null }));
      } catch {
        if (!stop) setFrame(null);
      }
    }
    void pull();
    const timer = window.setInterval(() => void pull(), 2000);
    return () => {
      stop = true;
      window.clearInterval(timer);
    };
  }, [openId, busy]);

  const visible = useMemo(() => {
    const query = q.trim().toLowerCase();
    return accounts.filter((row) => {
      if (status !== "all" && row.status !== status) return false;
      if (!query) return true;
      return [row.name, row.maskedLogin, row.kind, row.profileKey].join(" ").toLowerCase().includes(query);
    });
  }, [accounts, q, status]);
  const workAccounts = accounts.filter((row) => row.profileKey !== "local-fixture");
  const realAccounts = visible.filter((row) => row.profileKey !== "local-fixture");
  const testAccounts = visible.filter((row) => row.profileKey === "local-fixture");

  useEffect(() => {
    if (!caps || formOnce.current) return;
    if (accounts.every((row) => row.profileKey === "local-fixture")) {
      formOnce.current = true;
      setAdding(true);
    }
  }, [accounts, caps]);

  const open = accounts.find((row) => row.id === openId) || null;

  async function act(operation: string, accountId: string, extra: Record<string, unknown> = {}) {
    setBusy(operation);
    setError("");
    try {
      const result = await apiFetch<SearchRun | { account?: Account; runs?: SearchRun[] } | SearchRun[]>("/supplier-workspace/run", {
        method: "POST",
        body: JSON.stringify({ operation, accountId, ...extra }),
        timeoutMs: 45000,
      });
      if (operation === "read_results" && Array.isArray(result)) setRuns(result as SearchRun[]);
      if (result && typeof result === "object" && "results" in result) setRuns([result as SearchRun]);
      if (result && typeof result === "object" && "frame" in result) {
        const next = (result as { frame?: Frame }).frame;
        if (next) setFrame(next);
      }
      await load();
      setOk(operation === "request_staff" ? "حُوّل الطلب إلى الموظف مع نتيجة البحث." : "");
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذر تنفيذ العملية");
    } finally {
      setBusy("");
    }
  }

  async function createAccount() {
    setBusy("create");
    setError("");
    try {
      const created = await apiFetch<Account>("/supplier-workspace/accounts", {
        method: "POST",
        body: JSON.stringify({ name, loginUrl, kind, idleMinutes: idle }),
      });
      setAdding(false);
      setName("");
      setOpenId(created.id);
      setOk(created.profileKey === "local-fixture" ? "أُضيف الحساب التجريبي المحلي." : "حُفظ الرابط. سجّل الدخول بنفسك داخل المتصفح.");
      await load();
      if (created.profileKey !== "local-fixture") {
        await act("open_login", created.id);
        await act("take_control", created.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذر إضافة المورد");
    } finally {
      setBusy("");
    }
  }

  async function sendInput(accountId: string, event: { type?: string; x?: number; y?: number; deltaX?: number; deltaY?: number; text?: string; key?: string; shot?: boolean; steps?: Array<{ type: string; x: number; y: number; deltaX?: number; deltaY?: number }> }, quiet = false) {
    if (!quiet) setBusy("input");
    setError("");
    try {
      if (held.current !== accountId) {
        await apiFetch("/supplier-workspace/run", {
          method: "POST",
          body: JSON.stringify({ operation: "take_control", accountId }),
          timeoutMs: 20000,
        });
        held.current = accountId;
      }
      const next = await apiFetch<Frame>(`/supplier-workspace/accounts/${accountId}/input`, {
        method: "POST",
        body: JSON.stringify(event),
        timeoutMs: 20000,
      });
      if (next.image || !quiet) setFrame((prev) => (next.image ? next : { ...next, image: prev?.image ?? null }));
      if (event.text) setDraft("");
    } catch (err) {
      held.current = null;
      setError(err instanceof Error ? err.message : "تعذر التحكم بالمتصفح");
    } finally {
      if (!quiet) setBusy("");
    }
  }

  function enqueue(accountId: string, event: { type?: string; x?: number; y?: number; deltaX?: number; deltaY?: number; text?: string; key?: string; shot?: boolean; steps?: Array<{ type: string; x: number; y: number }> }) {
    inputBusy.current += 1;
    chain.current = chain.current.then(() => sendInput(accountId, event, true)).catch(() => undefined).finally(() => {
      inputBusy.current = Math.max(0, inputBusy.current - 1);
    });
  }

  function queueFrame(accountId: string) {
    if (frameQueued.current) return;
    frameQueued.current = true;
    chain.current = chain.current.then(async () => {
      frameQueued.current = false;
      try {
        const next = await apiFetch<Frame>(`/supplier-workspace/accounts/${accountId}/frame`, { timeoutMs: 20000 });
        if (next.image) setFrame((prev) => (next.image ? next : { ...next, image: prev?.image ?? null }));
      } catch {
        /* keep the last picture while the next one is late */
      }
    }).catch(() => undefined);
  }

  function flushSteps(accountId: string, shot: boolean) {
    if (!pending.current.length) {
      if (shot) queueFrame(accountId);
      return;
    }
    while (pending.current.length) {
      const last = pending.current.length <= 78;
      const steps = pending.current.splice(0, 78);
      enqueue(accountId, { steps, shot: shot && last });
    }
  }

  function scheduleFlush(accountId: string) {
    if (flushTimer.current) return;
    flushTimer.current = window.setTimeout(() => {
      flushTimer.current = 0;
      flushSteps(accountId, false);
    }, 25);
  }

  function placeCursor(event: MouseEvent<HTMLImageElement>) {
    const mark = cursorEl.current;
    if (!mark) return;
    mark.style.display = "block";
    mark.style.left = `${event.nativeEvent.offsetX}px`;
    mark.style.top = `${event.nativeEvent.offsetY}px`;
  }

  function hideCursor() {
    if (cursorEl.current) cursorEl.current.style.display = "none";
  }

  function screenPoint(event: MouseEvent<HTMLImageElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const width = event.currentTarget.naturalWidth || rect.width;
    const height = event.currentTarget.naturalHeight || rect.height;
    return {
      x: ((event.clientX - rect.left) / rect.width) * width,
      y: ((event.clientY - rect.top) / rect.height) * height,
    };
  }

  return (
    <AppShell title="مساحة الموردين">
      <div className="wa-suite supplier-desk">
        <section className="wa-hero">
          <div>
            <p className="wa-kicker">لوحة التحكم</p>
            <h3>مساحة عمل الموردين</h3>
            <p>
              أضف موقع المورد وافتح المتصفح هنا. تسجيل الدخول ورمز التحقق تكتبهما أنت. الوكيل لا يكتب ولا يحجز ولا يدفع.
            </p>
          </div>
          <div className="wa-hero-actions">
            <button type="button" className="btn" onClick={() => setAdding((value) => !value)}>إضافة مورد</button>
            {caps?.fixtureOrigin ? (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setName("مورد تجريبي معزول");
                  setLoginUrl(caps.fixtureOrigin || "https://");
                  setKind("hotel");
                  setAdding(true);
                }}
              >
                إضافة المورد التجريبي
              </button>
            ) : null}
          </div>
        </section>

        <section className="wa-stats">
          <article className="wa-stat"><span>حسابات العمل</span><strong>{workAccounts.length}</strong></article>
          <article className="wa-stat"><span>متصل</span><strong>{workAccounts.filter((row) => row.status === "connected").length}</strong></article>
          <article className="wa-stat"><span>بانتظار الدخول</span><strong>{workAccounts.filter((row) => row.status === "needs_verification" || row.status === "unconfigured" || row.status === "expired").length}</strong></article>
          <article className="wa-stat"><span>اختبارات مخفية</span><strong>{accounts.filter((row) => row.profileKey === "local-fixture").length}</strong></article>
        </section>

        {caps ? (
          <p className="supplier-warn">
            المتصفح: {caps.browser?.available ? `جاهز${caps.browser.version ? ` (${caps.browser.version})` : ""}` : "غير متاح في هذه البيئة"}
            {caps.browser?.sandbox ? " · العزل مفعّل" : ""}
            {caps.browser?.publicPort === false ? " · منفذ التصحيح غير منشور" : ""}
            {" · "}
            بريد رمز الدخول: {caps.mailOtp?.configured ? "مجهز" : "غير موصول، أكمل الرمز يدوياً"}
            {" · "}
            تشفير الجلسة: {caps.sessionEncryption === "configured" ? "مجهز" : "بانتظار مفتاح الخادم"}
            {" · "}
            مسار البحث الآلي: المورد التجريبي فقط، وموقع المورد الفعلي يُتصفح يدوياً حتى يُعتمد مساره
          </p>
        ) : null}
        {error ? <p className="cust-error">{error}</p> : null}
        {ok ? <p className="wa-ok">{ok}</p> : null}

        {adding ? (
          <section className="supplier-form">
            <h4>إضافة مورد</h4>
            <p className="supplier-note">الرابط العام يجب أن يكون HTTPS. بعد الحفظ يفتح المتصفح لتكتب بيانات الدخول بنفسك. لا يوجد مسار بحث آلي لهذا الموقع إلى أن يُعتمد.</p>
            <label className="cust-field"><span>الاسم</span><input value={name} onChange={(e) => setName(e.target.value)} /></label>
            <label className="cust-field"><span>رابط HTTPS</span><input value={loginUrl} onChange={(e) => setLoginUrl(e.target.value)} dir="ltr" /></label>
            <label className="cust-field">
              <span>النوع</span>
              <select value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
                <option value="hotel">فنادق</option>
                <option value="flight">طيران</option>
              </select>
            </label>
            <label className="cust-field">
              <span>فحص الخمول</span>
              <select value={idle} onChange={(e) => setIdle(Number(e.target.value) === 5 ? 5 : 10)}>
                <option value={5}>5 دقائق</option>
                <option value={10}>10 دقائق</option>
              </select>
            </label>
            <button type="button" className="primary" disabled={busy === "create"} onClick={() => void createAccount()}>حفظ وفتح تسجيل الدخول</button>
          </section>
        ) : null}

        <div className="supplier-toolbar">
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="بحث بالاسم أو الحساب" />
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="all">كل الحالات</option>
            {Object.entries(STATUS_LABEL).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </div>

        {realAccounts.length === 0 ? <p className="supplier-note">لا يوجد حساب عمل بعد. أضف موقع المورد أعلاه ليبدأ تسجيل الدخول اليدوي.</p> : null}
        <div className="supplier-grid">
          {realAccounts.map((row) => (
            <article key={row.id} className={`supplier-card${openId === row.id ? " is-open" : ""}`}>
              <div className="supplier-card-top">
                <h4>{row.name}</h4>
                <span className={`supplier-pill ${row.status}`}>{STATUS_LABEL[row.status]}</span>
              </div>
              <p>{row.kind === "hotel" ? "فنادق" : "طيران"} · {row.maskedLogin || "الحساب غير ظاهر بعد"}</p>
              <p>آخر نشاط {when(row.lastActivityAt)} · آخر فحص {when(row.lastCheckAt)}</p>
              <div className="supplier-actions">
                <button type="button" className="primary" onClick={() => { setOpenId(row.id); void act("open_login", row.id).then(() => act("take_control", row.id)); }}>فتح المتصفح</button>
                <button type="button" onClick={() => { setOpenId(row.id); void act("read_results", row.id); }}>النتائج</button>
              </div>
            </article>
          ))}
        </div>
        <button type="button" className="supplier-tests-toggle" onClick={() => setShowTests((value) => !value)}>
          {showTests ? "إخفاء الاختبارات" : `اختبارات معزولة (${testAccounts.length})`}
        </button>
        {showTests ? (
          <div className="supplier-grid">
            {testAccounts.map((row) => (
              <article key={row.id} className="supplier-card is-test">
                <div className="supplier-card-top">
                  <h4>{row.name}</h4>
                  <span className={`supplier-pill ${row.status}`}>{STATUS_LABEL[row.status]}</span>
                </div>
                <p>اختبار محلي · ليست أسعاراً حية</p>
                <div className="supplier-actions">
                  <button type="button" onClick={() => { setOpenId(row.id); void act("open_login", row.id); }}>فتح المتصفح</button>
                  <button type="button" onClick={() => { setOpenId(row.id); void act("search", row.id, { query: {} }); }}>بحث تجريبي</button>
                </div>
              </article>
            ))}
          </div>
        ) : null}

        {open ? (
          <section className="supplier-work">
            <div className="supplier-pane">
              <h4>متصفح المورد</h4>
              <div
                className={`supplier-screen${frame?.image ? " has-frame" : ""}`}
                tabIndex={0}
                onKeyDown={(event) => {
                  event.preventDefault();
                  if (event.key.length === 1) enqueue(open.id, { type: "text", text: event.key, shot: true });
                  else if (["Enter", "Tab", "Backspace", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Delete"].includes(event.key)) {
                    enqueue(open.id, { type: "key", key: event.key, shot: true });
                  }
                }}
              >
                {frame?.image ? (
                  <div className="supplier-view">
                  <img
                    alt="متصفح المورد"
                    draggable={false}
                    src={`data:image/jpeg;base64,${frame.image}`}
                    onDragStart={(event) => event.preventDefault()}
                    onPointerDown={(event) => {
                      event.preventDefault();
                      try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* the gesture still continues */ }
                      const screen = event.currentTarget.closest(".supplier-screen");
                      if (screen instanceof HTMLElement) screen.focus();
                      const point = screenPoint(event);
                      painting.current = true;
                      gesture.current = { origin: point, last: point, dragged: false };
                      pending.current = [];
                      placeCursor(event);
                      if (!liveShot.current) {
                        liveShot.current = window.setInterval(() => {
                          if (!painting.current || inputBusy.current > 0 || pending.current.length > 0) return;
                          queueFrame(open.id);
                        }, 450);
                      }
                    }}
                    onPointerMove={(event) => {
                      const current = gesture.current;
                      if (!current) return;
                      placeCursor(event);
                      const point = screenPoint(event);
                      if (Math.hypot(point.x - current.last.x, point.y - current.last.y) < 2) return;
                      current.last = point;
                      if (!current.dragged) {
                        if (Math.hypot(point.x - current.origin.x, point.y - current.origin.y) < 14) return;
                        current.dragged = true;
                        pending.current.push({ type: "down", x: current.origin.x, y: current.origin.y });
                      }
                      pending.current.push({ type: "move", x: point.x, y: point.y });
                      scheduleFlush(open.id);
                    }}
                    onPointerUp={(event) => {
                      const current = gesture.current;
                      if (!current) return;
                      const end = screenPoint(event);
                      gesture.current = null;
                      painting.current = false;
                      if (flushTimer.current) {
                        window.clearTimeout(flushTimer.current);
                        flushTimer.current = 0;
                      }
                      if (liveShot.current) {
                        window.clearInterval(liveShot.current);
                        liveShot.current = 0;
                      }
                      hideCursor();
                      if (!current.dragged) {
                        pending.current = [];
                        enqueue(open.id, { steps: [{ type: "click", x: end.x, y: end.y }], shot: true });
                        return;
                      }
                      pending.current.push({ type: "up", x: end.x, y: end.y });
                      flushSteps(open.id, true);
                    }}
                    onPointerCancel={() => {
                      const current = gesture.current;
                      gesture.current = null;
                      painting.current = false;
                      if (liveShot.current) {
                        window.clearInterval(liveShot.current);
                        liveShot.current = 0;
                      }
                      hideCursor();
                      if (current?.dragged) {
                        pending.current.push({ type: "up", x: current.last.x, y: current.last.y });
                        flushSteps(open.id, true);
                      } else {
                        pending.current = [];
                      }
                    }}
                    onWheel={(event) => {
                      event.preventDefault();
                      const now = Date.now();
                      if (now - wheelAt.current < 140) return;
                      wheelAt.current = now;
                      const point = screenPoint(event);
                      enqueue(open.id, { type: "wheel", x: point.x, y: point.y, deltaX: event.deltaX, deltaY: event.deltaY, shot: true });
                    }}
                  />
                  <i ref={cursorEl} className="supplier-cursor" />
                  </div>
                ) : (
                  <span>المتصفح لم يفتح صفحة بعد. اضغط فتح المتصفح، ثم انقر الصورة لتسجيل الدخول.</span>
                )}
                <p>
                  الحالة: {STATUS_LABEL[open.status]}
                  {open.lock === "staff" ? " · التحكم عند الموظف" : open.lock ? ` · القفل: ${open.lock}` : " · اضغط الصورة لاستلام التحكم"}
                  {open.sessionStored ? " · الجلسة محفوظة" : ""}
                  {frame?.path ? ` · ${frame.path}` : ""}
                  {frame?.label ? ` · ${frame.label}` : ""}
                </p>
              </div>
              <form
                className="supplier-type"
                onSubmit={(event) => {
                  event.preventDefault();
                  const text = draft;
                  if (!text) return;
                  setDraft("");
                  enqueue(open.id, { type: "text", text, shot: true });
                }}
              >
                <input
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  autoComplete="off"
                  placeholder="نص يُرسل إلى الصفحة، ثم يُمسح من هنا"
                />
                <button type="submit">إرسال</button>
              </form>
              <p className="supplier-note">نقرة ثابتة تضغط الزر. اسحب داخل الصورة لإمساك شريط التحقق وتحريكه. الكتابة لا تُحفظ في السجلات، والحجز والدفع مرفوضان على الخادم.</p>
              <div className="supplier-actions">
                <button type="button" onClick={() => void act("take_control", open.id)}>استلام الموظف</button>
                <button type="button" onClick={() => { held.current = null; void act("release_control", open.id); }}>إعادة التحكم</button>
                <button type="button" onClick={() => void act("complete_otp", open.id)}>أكملت التحقق</button>
                {open.profileKey === "local-fixture" ? (
                  <>
                    <button type="button" onClick={() => void act("fixture_activate", open.id)}>تفعيل الجلسة التجريبية</button>
                    <button type="button" onClick={() => void act("fixture_expire", open.id)}>إنهاء الجلسة التجريبية</button>
                  </>
                ) : null}
              </div>
              <label className="cust-field">
                <span>مؤقت الخمول</span>
                <select
                  value={open.idleMinutes}
                  onChange={(e) => {
                    const minutes = Number(e.target.value) === 5 ? 5 : 10;
                    void apiFetch(`/supplier-workspace/accounts/${open.id}/idle`, {
                      method: "POST",
                      body: JSON.stringify({ minutes }),
                    }).then(() => load()).catch((err: Error) => setError(err.message));
                  }}
                >
                  <option value={5}>5 دقائق</option>
                  <option value={10}>10 دقائق</option>
                </select>
              </label>
              <p className="supplier-note">الفحص يفتح صفحة الجلسة المعتمدة فقط، ويتوقف أثناء البحث أو التحقق. لا يمدد عمر الجلسة ولا يمنع طلب رمز جديد.</p>
            </div>
            <div className="supplier-pane">
              <h4>النتائج</h4>
              {open.profileKey === "local-fixture" ? (
                <button type="button" onClick={() => void act("search", open.id, { query: {} })}>بحث تجريبي</button>
              ) : (
                <p className="supplier-note">لا يوجد مسار بحث معتمد لهذا الموقع. تصفح النتائج بعينك داخل المتصفح، ولا تُسجَّل هنا كسعر حي.</p>
              )}
              {runs.length === 0 ? <p>لا توجد نتيجة آلية بعد.</p> : null}
              {runs.map((run) => (
                <div key={run.id} className="supplier-result">
                  <div className="supplier-result-meta">
                    <strong>{run.label}</strong>
                    <span>{when(run.extractedAt)}</span>
                  </div>
                  <p>المصدر {run.source} · حي: {run.live ? "نعم" : "لا"}</p>
                  {run.kind === "hotel"
                    ? (run.results as HotelResult[]).map((hotel) => (
                      <p key={`${run.id}-${hotel.name}`}>
                        {missing(hotel.name)} · {missing(hotel.room)} · إشغال {missing(hotel.occupancy)} · أطفال {missing(hotel.children)}
                        {hotel.childAges?.length ? ` (${hotel.childAges.join("،")})` : ""} · {missing(hotel.meals)} · {missing(hotel.nights)} ليال
                        · {missing(hotel.total)} {missing(hotel.currency)} · ضريبة {hotel.tax === "included" ? "مشمولة" : hotel.tax === "excluded" ? "غير مشمولة" : "غير معروفة"}
                        · إلغاء {missing(hotel.cancel)}
                      </p>
                    ))
                    : (run.results as FlightResult[]).map((flight) => (
                      <p key={`${run.id}-${flight.from}-${flight.depart}`}>
                        {missing(flight.from)} → {missing(flight.to)} · {missing(flight.depart)}–{missing(flight.arrive)} · توقفات {missing(flight.stops)}
                        · أمتعة {missing(flight.bags)} · شروط {missing(flight.fareRules)}
                      </p>
                    ))}
                  <button type="button" className="primary" onClick={() => void act("request_staff", open.id)}>تحويل للموظف</button>
                </div>
              ))}
            </div>
          </section>
        ) : null}
      </div>
    </AppShell>
  );
}
