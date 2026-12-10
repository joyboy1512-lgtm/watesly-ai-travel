"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import "../../app/staff-flight-desk.css";
import { airlineLogo, formatClock, formatDay } from "@/lib/flight-search";
import { useDashI18n } from "@/lib/dashboard-i18n";
import { currencyMinorFactor } from "@watesly-travel/shared";
import { formatMoneyMinor } from "@/lib/format";
import {
  formatStaffMinutes,
  itineraryKey,
  readStaffFlight,
  recommendScore,
  type SavedStaffSearch,
  type StaffFlightFacts,
  type StaffFlightOffer,
} from "./staff-flight-read";

type ViewMode = "card" | "table" | "compact";
type SortMode = "recommended" | "cheapest" | "fastest" | "depart" | "arrive" | "profit" | "cost";
type DrawerTab = "overview" | "itinerary" | "baggage" | "fare" | "supplier" | "pricing";

const VIEW_KEY = "wg-staff-flight-view";

type RouteInfo = {
  origin: string;
  originLabel: string;
  destination: string;
  destinationLabel: string;
  departDate: string;
  returnDate: string;
  tripType: "roundtrip" | "oneway";
  adults: number;
  children: number;
  infants: number;
  cabinClass: string;
};

type Props = {
  flights: StaffFlightOffer[];
  providerName: string;
  liveMode?: boolean;
  searchMs?: number | null;
  searchedAt?: string | null;
  route: RouteInfo;
  quoteId?: string;
  canViewCost: boolean;
  savedSearches: SavedStaffSearch[];
  onResearch: () => void;
  onEditSearch: () => void;
  onApplySaved: (row: SavedStaffSearch) => void;
  onBook: (flight: StaffFlightOffer) => void;
};

function na(lang: "ar" | "en") {
  return lang === "en" ? "Not available" : "غير متوفر";
}

function cabinText(value: string | undefined, lang: "ar" | "en") {
  if (!value) return na(lang);
  const key = value.toLowerCase().replace(/\s+/g, "_");
  const ar: Record<string, string> = {
    economy: "اقتصادية",
    premium_economy: "اقتصادية مميزة",
    business: "رجال أعمال",
    first: "أولى",
  };
  const en: Record<string, string> = {
    economy: "Economy",
    premium_economy: "Premium economy",
    business: "Business",
    first: "First",
  };
  return (lang === "en" ? en : ar)[key] || value;
}

function flagText(state: "yes" | "no" | "unknown", lang: "ar" | "en") {
  if (state === "unknown") return na(lang);
  if (lang === "en") return state === "yes" ? "Allowed" : "Not allowed";
  return state === "yes" ? "مسموح" : "غير مسموح";
}

function money(amount: number | undefined, currency: string) {
  if (amount == null) return "—";
  return formatMoneyMinor(amount, currency);
}

function hourOf(value?: string) {
  if (!value) return null;
  const match = value.match(/T(\d{2})|:(\d{2}):/);
  const hour = Number(match?.[1] || match?.[2]);
  return Number.isFinite(hour) ? hour : null;
}

function departBucket(hour: number) {
  if (hour < 6) return "night";
  if (hour < 12) return "morning";
  if (hour < 18) return "afternoon";
  return "evening";
}

export function StaffSearchHistory({
  rows,
  onApply,
}: {
  rows: SavedStaffSearch[];
  onApply: (row: SavedStaffSearch) => void;
}) {
  const { lang } = useDashI18n();
  if (!rows.length) return null;
  return (
    <div className="staff-flight-history">
      <span>{lang === "en" ? "Recent searches" : "عمليات بحث سابقة"}</span>
      {rows.map((row) => (
        <button key={row.at} type="button" className="staff-flight-chip" onClick={() => onApply(row)}>
          {row.origin} → {row.destination} · {row.departDate}
          {row.tripType === "roundtrip" && row.returnDate ? ` – ${row.returnDate}` : ""}
        </button>
      ))}
    </div>
  );
}

export function StaffFlightDesk(props: Props) {
  const { lang } = useDashI18n();
  const en = lang === "en";
  const [view, setView] = useState<ViewMode>("card");
  const [sort, setSort] = useState<SortMode>("recommended");
  const [stops, setStops] = useState("any");
  const [airline, setAirline] = useState("");
  const [maxPrice, setMaxPrice] = useState("");
  const [bucket, setBucket] = useState("");
  const [flexibility, setFlexibility] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [tab, setTab] = useState<DrawerTab>("overview");
  const [showProfitCols, setShowProfitCols] = useState(true);

  useEffect(() => {
    const stored = window.localStorage.getItem(VIEW_KEY);
    if (stored === "card" || stored === "table" || stored === "compact") setView(stored);
  }, []);

  useEffect(() => {
    if (!openId) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setOpenId(null);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openId]);

  function chooseView(next: ViewMode) {
    setView(next);
    window.localStorage.setItem(VIEW_KEY, next);
  }

  const facts = useMemo(
    () => props.flights.map((flight) => ({ flight, facts: readStaffFlight(flight.details) })),
    [props.flights],
  );
  const anyCost = props.canViewCost && facts.some((row) => row.flight.costAmountMinor != null);
  const anyFlex = facts.some((row) => row.facts.change.state !== "unknown" || row.facts.refund.state !== "unknown");
  const airlines = useMemo(() => {
    const map = new Map<string, { code: string; name: string; count: number }>();
    for (const row of facts) {
      const code = row.facts.airlineCode || "—";
      const current = map.get(code) || { code, name: row.facts.airline || code, count: 0 };
      current.count += 1;
      map.set(code, current);
    }
    return [...map.values()].sort((a, b) => b.count - a.count);
  }, [facts]);

  const filtered = useMemo(() => {
    const factor = currencyMinorFactor(facts[0]?.flight.currency || "KWD");
    const maxMinor = maxPrice.trim() ? Number(maxPrice) * factor : null;
    return facts.filter((row) => {
      if (stops === "0" && row.facts.stops !== 0) return false;
      if (stops === "1" && row.facts.stops !== 1) return false;
      if (stops === "2" && row.facts.stops < 2) return false;
      if (airline && row.facts.airlineCode !== airline) return false;
      if (maxMinor != null && Number.isFinite(maxMinor) && row.flight.sellAmountMinor > maxMinor) return false;
      if (bucket) {
        const hour = hourOf(row.facts.departAt);
        if (hour == null || departBucket(hour) !== bucket) return false;
      }
      if (flexibility === "change" && row.facts.change.state !== "yes") return false;
      if (flexibility === "refund" && row.facts.refund.state !== "yes") return false;
      return true;
    });
  }, [facts, stops, airline, maxPrice, bucket, flexibility]);

  const sorted = useMemo(() => {
    const rows = [...filtered];
    rows.sort((a, b) => {
      if (sort === "fastest") return a.facts.durationMinutes - b.facts.durationMinutes;
      if (sort === "depart") return String(a.facts.departAt || "").localeCompare(String(b.facts.departAt || ""));
      if (sort === "arrive") return String(a.facts.arriveAt || "").localeCompare(String(b.facts.arriveAt || ""));
      if (sort === "profit" && anyCost) return (b.flight.profitAmountMinor || 0) - (a.flight.profitAmountMinor || 0);
      if (sort === "cost" && anyCost) return (a.flight.costAmountMinor || 0) - (b.flight.costAmountMinor || 0);
      if (sort === "recommended") {
        return (
          recommendScore(a.flight.sellAmountMinor, a.facts.durationMinutes, a.facts.stops) -
          recommendScore(b.flight.sellAmountMinor, b.facts.durationMinutes, b.facts.stops)
        );
      }
      return a.flight.sellAmountMinor - b.flight.sellAmountMinor;
    });
    return rows;
  }, [filtered, sort, anyCost]);

  const cheapest = [...facts].sort((a, b) => a.flight.sellAmountMinor - b.flight.sellAmountMinor)[0];
  const fastest = [...facts].sort((a, b) => a.facts.durationMinutes - b.facts.durationMinutes)[0];
  const best = [...facts].sort(
    (a, b) =>
      recommendScore(a.flight.sellAmountMinor, a.facts.durationMinutes, a.facts.stops) -
      recommendScore(b.flight.sellAmountMinor, b.facts.durationMinutes, b.facts.stops),
  )[0];
  const open = facts.find((row) => row.flight.id === openId) || null;
  const siblings = open
    ? facts.filter((row) => itineraryKey(row.facts) === itineraryKey(open.facts) && row.facts.fareBrand)
    : [];
  const compared = facts.filter((row) => selected.includes(row.flight.id));
  const pax = Math.max(1, props.route.adults + props.route.children + props.route.infants);
  const currency = cheapest?.flight.currency || "KWD";

  function toggle(id: string) {
    setSelected((current) => {
      if (current.includes(id)) return current.filter((item) => item !== id);
      if (current.length >= 3) return current;
      return [...current, id];
    });
  }

  function resetFilters() {
    setStops("any");
    setAirline("");
    setMaxPrice("");
    setBucket("");
    setFlexibility("");
  }

  return (
    <div className="staff-flight-desk">
      <StaffSearchHistory rows={props.savedSearches} onApply={props.onApplySaved} />

      <section className="staff-flight-summary">
        <div>
          <p className="staff-flight-kicker">{en ? "Flight workspace" : "محطة عمل الطيران"}</p>
          <h3>
            {props.route.origin} → {props.route.destination}
            {props.route.tripType === "roundtrip" ? ` → ${props.route.origin}` : ""}
          </h3>
          <p>
            {props.route.departDate}
            {props.route.tripType === "roundtrip" ? ` – ${props.route.returnDate}` : ""}
            {" · "}
            {props.route.adults} {en ? "adults" : "بالغ"}
            {props.route.children ? ` · ${props.route.children} ${en ? "children" : "طفل"}` : ""}
            {props.route.infants ? ` · ${props.route.infants} ${en ? "infants" : "رضيع"}` : ""}
            {" · "}
            {cabinText(props.route.cabinClass, lang)}
            {" · "}
            {props.providerName || na(lang)}
            {props.liveMode ? (en ? " · live" : " · مباشر") : en ? " · test" : " · اختبار"}
          </p>
        </div>
        <div className="staff-flight-summary-actions">
          <button type="button" className="btn secondary" onClick={props.onEditSearch}>
            {en ? "Edit search" : "تعديل البحث"}
          </button>
          <button type="button" className="btn" onClick={props.onResearch}>
            {en ? "Search again" : "إعادة البحث"}
          </button>
        </div>
      </section>

      <section className="staff-flight-kpis" aria-label={en ? "Result summary" : "ملخص النتائج"}>
        <div>
          <span>{en ? "Offers" : "العروض"}</span>
          <strong>
            {sorted.length} / {facts.length}
          </strong>
        </div>
        <div>
          <span>{en ? "Cheapest" : "الأرخص"}</span>
          <strong>{cheapest ? money(cheapest.flight.sellAmountMinor, cheapest.flight.currency) : "—"}</strong>
        </div>
        <div>
          <span>{en ? "Fastest" : "الأسرع"}</span>
          <strong>{fastest ? formatStaffMinutes(fastest.facts.durationMinutes, lang) || na(lang) : "—"}</strong>
        </div>
        <div>
          <span>{en ? "Recommended" : "موصى بها"}</span>
          <strong>{best ? money(best.flight.sellAmountMinor, best.flight.currency) : "—"}</strong>
          <small>{en ? "Price, time, and stops" : "السعر والمدة والتوقفات"}</small>
        </div>
      </section>
      <p className="staff-flight-kicker" style={{ margin: 0 }}>
        {en ? "Supplier" : "المورد"}: {props.providerName || na(lang)}
        {props.searchMs != null ? ` · ${en ? "Search" : "مدة البحث"} ${Math.round(props.searchMs / 100) / 10}s` : ""}
        {props.searchedAt ? ` · ${props.searchedAt}` : ""}
        {` · ${currency}`}
        {props.quoteId ? ` · ${en ? "Draft quote saved" : "تم حفظ مسودة العرض"}` : ""}
      </p>

      <section className="staff-flight-toolbar">
        <div className="staff-flight-views" role="tablist" aria-label={en ? "Result layout" : "طريقة العرض"}>
          {(["card", "table", "compact"] as ViewMode[]).map((item) => (
            <button key={item} type="button" className={view === item ? "on" : ""} onClick={() => chooseView(item)}>
              {item === "card" ? (en ? "Cards" : "بطاقات") : item === "table" ? (en ? "Table" : "جدول") : en ? "Compact" : "مضغوط"}
            </button>
          ))}
        </div>
        <div className="staff-flight-sort">
          {(
            [
              ["recommended", en ? "Recommended" : "موصى بها"],
              ["cheapest", en ? "Cheapest" : "الأرخص"],
              ["fastest", en ? "Fastest" : "الأسرع"],
              ["depart", en ? "Departure" : "وقت المغادرة"],
              ["arrive", en ? "Arrival" : "وقت الوصول"],
              ...(anyCost
                ? ([
                    ["profit", en ? "Highest profit" : "أعلى ربح"],
                    ["cost", en ? "Lowest cost" : "أقل تكلفة"],
                  ] as Array<[SortMode, string]>)
                : []),
            ] as Array<[SortMode, string]>
          ).map(([key, label]) => (
            <button key={key} type="button" className={sort === key ? "on" : ""} onClick={() => setSort(key)}>
              {label}
            </button>
          ))}
        </div>
      </section>

      <section className="staff-flight-filters">
        <label>
          {en ? "Stops" : "التوقفات"}
          <select value={stops} onChange={(e) => setStops(e.target.value)}>
            <option value="any">{en ? `Any (${facts.length})` : `الكل (${facts.length})`}</option>
            <option value="0">{en ? `Direct (${facts.filter((r) => r.facts.stops === 0).length})` : `مباشر (${facts.filter((r) => r.facts.stops === 0).length})`}</option>
            <option value="1">{en ? `1 stop (${facts.filter((r) => r.facts.stops === 1).length})` : `توقف واحد (${facts.filter((r) => r.facts.stops === 1).length})`}</option>
            <option value="2">{en ? `2+ (${facts.filter((r) => r.facts.stops >= 2).length})` : `توقفان أو أكثر (${facts.filter((r) => r.facts.stops >= 2).length})`}</option>
          </select>
        </label>
        <label>
          {en ? "Airline" : "شركة الطيران"}
          <select value={airline} onChange={(e) => setAirline(e.target.value)}>
            <option value="">{en ? "All" : "الكل"}</option>
            {airlines.map((item) => (
              <option key={item.code} value={item.code}>
                {item.name} ({item.count})
              </option>
            ))}
          </select>
        </label>
        <label>
          {en ? "Depart" : "المغادرة"}
          <select value={bucket} onChange={(e) => setBucket(e.target.value)}>
            <option value="">{en ? "Any time" : "أي وقت"}</option>
            <option value="night">{en ? "00–06" : "منتصف الليل"}</option>
            <option value="morning">{en ? "06–12" : "الصباح"}</option>
            <option value="afternoon">{en ? "12–18" : "بعد الظهر"}</option>
            <option value="evening">{en ? "18–24" : "المساء"}</option>
          </select>
        </label>
        <label>
          {en ? `Max price (${currency})` : `أعلى سعر (${currency})`}
          <input value={maxPrice} inputMode="decimal" onChange={(e) => setMaxPrice(e.target.value)} />
        </label>
        {anyFlex ? (
          <label>
            {en ? "Ticket rules" : "شروط التذكرة"}
            <select value={flexibility} onChange={(e) => setFlexibility(e.target.value)}>
              <option value="">{en ? "Any" : "الكل"}</option>
              <option value="change">{en ? "Change allowed" : "التعديل مسموح"}</option>
              <option value="refund">{en ? "Refund allowed" : "الاسترداد مسموح"}</option>
            </select>
          </label>
        ) : null}
        <button type="button" className="staff-flight-quiet" onClick={resetFilters}>
          {en ? "Reset filters" : "إعادة ضبط الفلاتر"}
        </button>
        {anyCost ? (
          <button type="button" className={`staff-flight-quiet${showProfitCols ? " on" : ""}`} onClick={() => setShowProfitCols((v) => !v)}>
            {en ? "Cost columns" : "أعمدة التكلفة"}
          </button>
        ) : null}
      </section>

      {compared.length >= 2 ? (
        <section className="staff-flight-compare">
          <h3>{en ? "Comparison" : "مقارنة العروض"}</h3>
          <div className="staff-flight-table-wrap">
            <table className="staff-flight-table">
              <thead>
                <tr>
                  <th>{en ? "Field" : "البند"}</th>
                  {compared.map((row) => (
                    <th key={row.flight.id}>{row.facts.airlineCode || row.facts.airline}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <CompareRow label={en ? "Sell" : "البيع"} values={compared.map((row) => money(row.flight.sellAmountMinor, row.flight.currency))} />
                {anyCost ? (
                  <>
                    <CompareRow label={en ? "Cost" : "التكلفة"} values={compared.map((row) => money(row.flight.costAmountMinor, row.flight.currency))} />
                    <CompareRow label={en ? "Profit" : "الربح"} values={compared.map((row) => money(row.flight.profitAmountMinor, row.flight.currency))} />
                  </>
                ) : null}
                <CompareRow label={en ? "Duration" : "المدة"} values={compared.map((row) => formatStaffMinutes(row.facts.durationMinutes, lang) || na(lang))} />
                <CompareRow label={en ? "Stops" : "التوقفات"} values={compared.map((row) => String(row.facts.stops))} />
                <CompareRow label={en ? "Fare" : "الأجرة"} values={compared.map((row) => row.facts.fareBrand || na(lang))} />
                <CompareRow label={en ? "Change" : "التعديل"} values={compared.map((row) => flagText(row.facts.change.state, lang))} />
                <CompareRow label={en ? "Refund" : "الاسترداد"} values={compared.map((row) => flagText(row.facts.refund.state, lang))} />
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {sorted.length === 0 ? (
        <div className="staff-flight-empty">
          {facts.length
            ? en
              ? "No offers match these filters."
              : "لا توجد عروض مطابقة لهذه الفلاتر."
            : en
              ? "The supplier returned no flights."
              : "لم يعد المورد أي رحلات."}
        </div>
      ) : view === "table" ? (
        <div className="staff-flight-table-wrap">
          <table className="staff-flight-table">
            <thead>
              <tr>
                <th />
                <th>{en ? "Flight" : "الرحلة"}</th>
                <th>{en ? "Depart" : "المغادرة"}</th>
                <th>{en ? "Arrive" : "الوصول"}</th>
                <th>{en ? "Duration" : "المدة"}</th>
                <th>{en ? "Stops" : "التوقف"}</th>
                <th>{en ? "Cabin" : "الدرجة"}</th>
                <th>{en ? "Sell" : "البيع"}</th>
                {anyCost && showProfitCols ? <th>{en ? "Cost" : "التكلفة"}</th> : null}
                {anyCost && showProfitCols ? <th>{en ? "Profit" : "الربح"}</th> : null}
                <th />
              </tr>
            </thead>
            <tbody>
              {sorted.map(({ flight, facts: row }) => (
                <tr key={flight.id}>
                  <td>
                    <input type="checkbox" checked={selected.includes(flight.id)} onChange={() => toggle(flight.id)} aria-label={en ? "Compare" : "مقارنة"} />
                  </td>
                  <td>
                    <strong>{row.airline || flight.description}</strong>
                    <small>{[row.airlineCode, row.segments[0]?.flightNumber].filter(Boolean).join(" · ") || na(lang)}</small>
                  </td>
                  <td>
                    {formatClock(row.departAt)}
                    <small>{row.segments[0]?.from}</small>
                  </td>
                  <td>
                    {formatClock(row.arriveAt)}
                    <small>{row.segments[row.segments.length - 1]?.to}</small>
                  </td>
                  <td>{formatStaffMinutes(row.durationMinutes, lang) || na(lang)}</td>
                  <td>{row.stops}</td>
                  <td>{row.cabin ? cabinText(row.cabin, lang) : na(lang)}</td>
                  <td>{money(flight.sellAmountMinor, flight.currency)}</td>
                  {anyCost && showProfitCols ? <td>{money(flight.costAmountMinor, flight.currency)}</td> : null}
                  {anyCost && showProfitCols ? <td>{money(flight.profitAmountMinor, flight.currency)}</td> : null}
                  <td>
                    <button type="button" className="staff-flight-quiet" onClick={() => { setOpenId(flight.id); setTab("overview"); }}>
                      {en ? "Details" : "التفاصيل"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="staff-flight-list">
          {sorted.map(({ flight, facts: row }) => (
            <article key={flight.id} className={view === "compact" ? "staff-flight-card staff-flight-compact" : "staff-flight-card"}>
              {view === "compact" ? (
                <>
                  <input type="checkbox" checked={selected.includes(flight.id)} onChange={() => toggle(flight.id)} aria-label={en ? "Compare" : "مقارنة"} />
                  <div>
                    <strong>{row.airline || flight.description}</strong>
                    <small>
                      {formatClock(row.departAt)} {row.segments[0]?.from} → {formatClock(row.arriveAt)} {row.segments.at(-1)?.to}
                      {" · "}
                      {formatStaffMinutes(row.durationMinutes, lang) || na(lang)}
                      {" · "}
                      {row.stops === 0 ? (en ? "Direct" : "مباشر") : `${row.stops} ${en ? "stops" : "توقف"}`}
                    </small>
                  </div>
                  <strong>{money(flight.sellAmountMinor, flight.currency)}</strong>
                  <button type="button" className="btn" onClick={() => props.onBook(flight)}>
                    {en ? "Continue" : "متابعة"}
                  </button>
                </>
              ) : (
                <>
                  <div className="staff-flight-card-main">
                    <Leg facts={row} lang={lang} />
                    {row.returnSegments.length ? <Leg facts={row} lang={lang} returning /> : null}
                    <div className="staff-flight-tags">
                      {row.cabin ? <em>{cabinText(row.cabin, lang)}</em> : null}
                      {row.fareBrand ? <em>{row.fareBrand}</em> : null}
                      {row.change.state !== "unknown" ? <em>{en ? "Change" : "تعديل"}: {flagText(row.change.state, lang)}</em> : null}
                      {row.refund.state !== "unknown" ? <em>{en ? "Refund" : "استرداد"}: {flagText(row.refund.state, lang)}</em> : null}
                      {!row.cabin && !row.fareBrand ? <em className="staff-flight-na">{en ? "Fare details not sent" : "المورد لم يرسل تفاصيل الأجرة"}</em> : null}
                    </div>
                  </div>
                  <aside className="staff-flight-side">
                    <strong>{money(flight.sellAmountMinor, flight.currency)}</strong>
                    <small>
                      {en ? `Total for ${pax}` : `الإجمالي لـ ${pax}`}
                      {pax > 1 ? ` · ${money(Math.round(flight.sellAmountMinor / pax), flight.currency)}` : ""}
                    </small>
                    {anyCost ? (
                      <small>
                        {en ? "Cost" : "التكلفة"} {money(flight.costAmountMinor, flight.currency)}
                        {" · "}
                        {en ? "Profit" : "ربح"} {money(flight.profitAmountMinor, flight.currency)}
                      </small>
                    ) : null}
                    <label className="staff-flight-chip">
                      <input type="checkbox" checked={selected.includes(flight.id)} onChange={() => toggle(flight.id)} /> {en ? "Compare" : "قارن"}
                    </label>
                    <button type="button" className="btn secondary" onClick={() => { setOpenId(flight.id); setTab("overview"); }}>
                      {en ? "Details" : "التفاصيل"}
                    </button>
                    <button type="button" className="btn" onClick={() => props.onBook(flight)}>
                      {en ? "Continue" : "متابعة"}
                    </button>
                  </aside>
                </>
              )}
            </article>
          ))}
        </div>
      )}

      {props.quoteId ? (
        <p className="staff-flight-kicker">
          <Link href="/dashboard/quotes">{en ? "Open the saved draft quote" : "افتح مسودة عرض السعر المحفوظة"}</Link>
        </p>
      ) : null}

      {open ? (
        <>
          <button type="button" className="staff-flight-backdrop" aria-label={en ? "Close" : "إغلاق"} onClick={() => setOpenId(null)} />
          <aside className="staff-flight-drawer" role="dialog" aria-modal="true">
            <header>
              <div>
                <h3>{open.facts.airline || open.flight.description}</h3>
                <p className="staff-flight-kicker">{open.facts.segments[0]?.flightNumber || open.facts.airlineCode}</p>
              </div>
              <button type="button" className="staff-flight-quiet" onClick={() => setOpenId(null)}>
                {en ? "Close" : "إغلاق"}
              </button>
            </header>
            <div className="staff-flight-tabs">
              {(
                [
                  ["overview", en ? "Overview" : "نظرة عامة"],
                  ["itinerary", en ? "Itinerary" : "المسار"],
                  ["baggage", en ? "Baggage" : "الأمتعة"],
                  ["fare", en ? "Fare" : "الأجرة"],
                  ["supplier", en ? "Supplier" : "المورد"],
                  ["pricing", en ? "Pricing" : "التسعير"],
                ] as Array<[DrawerTab, string]>
              ).map(([key, label]) => (
                <button key={key} type="button" className={tab === key ? "on" : ""} onClick={() => setTab(key)}>
                  {label}
                </button>
              ))}
            </div>
            <div className="staff-flight-drawer-body">
              <DrawerBody
                tab={tab}
                flight={open.flight}
                facts={open.facts}
                lang={lang}
                canViewCost={anyCost}
                siblings={siblings.map((row) => row.flight)}
                siblingFacts={siblings.map((row) => row.facts)}
                providerName={props.providerName}
                pax={pax}
              />
            </div>
            <footer>
              <strong>{money(open.flight.sellAmountMinor, open.flight.currency)}</strong>
              <button type="button" className="btn" onClick={() => props.onBook(open.flight)}>
                {en ? "Continue to travelers" : "متابعة إلى المسافرين"}
              </button>
            </footer>
          </aside>
        </>
      ) : null}
    </div>
  );
}

function Leg({ facts, lang, returning = false }: { facts: StaffFlightFacts; lang: "ar" | "en"; returning?: boolean }) {
  const segs = returning ? facts.returnSegments : facts.segments;
  const first = segs[0];
  const last = segs[segs.length - 1];
  const logo = airlineLogo(first?.airlineCode || facts.airlineCode, 64);
  const code = first?.airlineCode || facts.airlineCode;
  return (
    <div className="staff-flight-leg">
      <div className="staff-flight-carrier">
        {logo ? <img src={logo} alt="" /> : <span className="staff-flight-mark">{code || "—"}</span>}
        <div>
          <strong>{returning ? (lang === "en" ? "Return" : "العودة") : facts.airline || code}</strong>
          <span>{first?.flightNumber || (lang === "en" ? "Flight number not sent" : "رقم الرحلة غير مرسل")}</span>
        </div>
      </div>
      <div className="staff-flight-clock">
        <strong>{formatClock(returning ? facts.returnDepartAt : facts.departAt)}</strong>
        <small>{first?.from}</small>
        <small>{formatDay(returning ? facts.returnDepartAt : facts.departAt, lang)}</small>
      </div>
      <div className="staff-flight-path">
        {formatStaffMinutes(returning ? facts.returnDurationMinutes : facts.durationMinutes, lang) || na(lang)}
        <i />
        {(returning ? facts.returnStops : facts.stops) === 0
          ? lang === "en"
            ? "Direct"
            : "مباشر"
          : `${returning ? facts.returnStops : facts.stops} ${lang === "en" ? "stops" : "توقف"}`}
      </div>
      <div className="staff-flight-clock">
        <strong>{formatClock(returning ? facts.returnArriveAt : facts.arriveAt)}</strong>
        <small>{last?.to}</small>
      </div>
    </div>
  );
}

function CompareRow({ label, values }: { label: string; values: string[] }) {
  return (
    <tr>
      <td>{label}</td>
      {values.map((value, index) => (
        <td key={`${label}-${index}`}>{value}</td>
      ))}
    </tr>
  );
}

function DrawerBody({
  tab,
  flight,
  facts,
  lang,
  canViewCost,
  siblings,
  siblingFacts,
  providerName,
  pax,
}: {
  tab: DrawerTab;
  flight: StaffFlightOffer;
  facts: StaffFlightFacts;
  lang: "ar" | "en";
  canViewCost: boolean;
  siblings: StaffFlightOffer[];
  siblingFacts: StaffFlightFacts[];
  providerName: string;
  pax: number;
}) {
  const en = lang === "en";
  const missing = [
    !facts.segments.some((seg) => seg.bags) ? (en ? "Baggage" : "الأمتعة") : null,
    !facts.fareBrand ? (en ? "Fare family" : "عائلة الأجرة") : null,
    !facts.segments.some((seg) => seg.fareBasis) ? (en ? "Fare basis" : "أساس الأجرة") : null,
    !facts.segments.some((seg) => seg.aircraft) ? (en ? "Aircraft" : "نوع الطائرة") : null,
    facts.seats == null ? (en ? "Seats left" : "المقاعد المتاحة") : null,
    facts.change.state === "unknown" ? (en ? "Change rules" : "شروط التعديل") : null,
    facts.refund.state === "unknown" ? (en ? "Refund rules" : "شروط الاسترداد") : null,
  ].filter(Boolean);

  if (tab === "itinerary") {
    return (
      <div className="staff-flight-panel">
        <div className="staff-flight-timeline">
          {[...facts.segments, ...facts.returnSegments].map((seg, index) => (
            <div key={`${seg.flightNumber}-${index}`}>
              <strong>
                {seg.from} {formatClock(seg.departAt)} → {seg.to} {formatClock(seg.arriveAt)}
              </strong>
              <p>
                {[seg.flightNumber, seg.airline, seg.operatingAirline ? `${en ? "Operated by" : "تشغلها"} ${seg.operatingAirline}` : "", seg.aircraft, seg.departureTerminal ? `${en ? "Dep terminal" : "صالة المغادرة"} ${seg.departureTerminal}` : "", seg.arrivalTerminal ? `${en ? "Arr terminal" : "صالة الوصول"} ${seg.arrivalTerminal}` : ""]
                  .filter(Boolean)
                  .join(" · ") || na(lang)}
              </p>
            </div>
          ))}
          {facts.segments.length === 0 ? <p>{na(lang)}</p> : null}
        </div>
      </div>
    );
  }

  if (tab === "baggage") {
    const withBags = [...facts.segments, ...facts.returnSegments].filter((seg) => seg.bags);
    return (
      <div className="staff-flight-panel">
        {withBags.length ? (
          <ul>
            {withBags.map((seg) => (
              <li key={`${seg.flightNumber}-bag`}>
                {seg.from} → {seg.to}: {en ? "cabin" : "يد"} {seg.bags?.carryOn ?? na(lang)} · {en ? "checked" : "مسجلة"} {seg.bags?.checked ?? na(lang)}
              </li>
            ))}
          </ul>
        ) : (
          <p>{en ? "The supplier did not send baggage for this offer." : "المورد لم يرسل الأمتعة لهذا العرض."}</p>
        )}
      </div>
    );
  }

  if (tab === "fare") {
    return (
      <div className="staff-flight-panel">
        <p>{en ? "Brand" : "الاسم"}: {facts.fareBrand || na(lang)}</p>
        <p>{en ? "Change" : "التعديل"}: {flagText(facts.change.state, lang)}{facts.change.penalty ? ` · ${facts.change.penalty} ${facts.change.currency || ""}` : ""}</p>
        <p>{en ? "Refund" : "الاسترداد"}: {flagText(facts.refund.state, lang)}{facts.refund.penalty ? ` · ${facts.refund.penalty} ${facts.refund.currency || ""}` : ""}</p>
        {siblings.length > 1 ? (
          <ul>
            {siblings.map((item, index) => (
              <li key={item.id}>
                {siblingFacts[index]?.fareBrand || na(lang)} · {money(item.sellAmountMinor, item.currency)}
              </li>
            ))}
          </ul>
        ) : (
          <p>{en ? "The supplier returned one fare for this itinerary." : "المورد أعاد أجرة واحدة لهذا المسار."}</p>
        )}
      </div>
    );
  }

  if (tab === "supplier") {
    return (
      <div className="staff-flight-panel">
        <p>{en ? "Supplier" : "المورد"}: {providerName || facts.provider || na(lang)}</p>
        <p>{en ? "Connection" : "نوع الاتصال"}: {facts.connection || na(lang)}</p>
        <p>{en ? "Mode" : "الوضع"}: {facts.mode || na(lang)}</p>
        <p>{en ? "Offer expires" : "صلاحية العرض"}: {flight.expiresAt || na(lang)}</p>
        <p>{en ? "Offer reference" : "مرجع العرض"}: {flight.id}</p>
      </div>
    );
  }

  if (tab === "pricing") {
    const margin =
      flight.sellAmountMinor > 0 && flight.profitAmountMinor != null
        ? `${((flight.profitAmountMinor / flight.sellAmountMinor) * 100).toFixed(1)}%`
        : na(lang);
    return (
      <div className="staff-flight-panel">
        <p>{en ? "Selling price" : "سعر البيع"}: {money(flight.sellAmountMinor, flight.currency)}</p>
        <p>
          {en ? `Share of the total for one of ${pax}` : `حصة مسافر واحد من الإجمالي (${pax})`}: {money(Math.round(flight.sellAmountMinor / pax), flight.currency)}
        </p>
        {canViewCost ? (
          <>
            <p>{en ? "Supplier net" : "صافي المورد"}: {money(flight.costAmountMinor, flight.currency)}</p>
            <p>{en ? "Markup / profit" : "الربح"}: {money(flight.profitAmountMinor, flight.currency)}</p>
            <p>{en ? "Margin" : "هامش الربح"}: {margin}</p>
          </>
        ) : (
          <p>{en ? "Supplier cost is hidden for this login." : "تكلفة المورد مخفية لهذا الحساب."}</p>
        )}
        <p>{en ? "Base fare, taxes, and discounts were not sent as separate amounts." : "المورد لم يرسل الأجرة الأساسية والضرائب والخصم كمبالغ منفصلة."}</p>
      </div>
    );
  }

  return (
    <div className="staff-flight-panel">
      <h4>{en ? "What the supplier sent" : "ما أرسله المورد"}</h4>
      <p>
        {facts.segments[0]?.from || "—"} → {facts.segments.at(-1)?.to || "—"} · {formatStaffMinutes(facts.durationMinutes, lang) || na(lang)} · {facts.stops} {en ? "stops" : "توقف"}
      </p>
      {missing.length ? (
        <p>
          {en ? "Not sent" : "غير مرسل"}: {missing.join(en ? ", " : "، ")}
        </p>
      ) : (
        <p>{en ? "The main fare fields are present." : "حقول الأجرة الأساسية موجودة."}</p>
      )}
      <p>
        {en
          ? "Hold, a new PNR, a payment link, and ticket issue are not on this screen. Continue opens the existing traveler step and does not send a booking."
          : "الحجز المعلق وإنشاء PNR ورابط الدفع وإصدار التذكرة ليست على هذه الشاشة. المتابعة تفتح خطوة المسافرين الحالية ولا ترسل حجزًا."}
      </p>
    </div>
  );
}
