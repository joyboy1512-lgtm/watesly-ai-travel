"use client";

import { useMemo, useState } from "react";
import { airportPlaceLabel } from "@/lib/airport-cities";
import { composeFromLegs, composeFromPackage, tripReadyForSelection, type ComposedTrip } from "@/lib/flight-compose";
import { extractLeg, legKey, type SelectedLeg } from "@/lib/flight-leg-selection";
import { airlineLogo, formatClock, layoverMinutes } from "@/lib/flight-search";
import { formatMoneyMinor } from "@/lib/format";
import { useDashI18n } from "@/lib/dashboard-i18n";
import { formatStaffMinutes, type StaffFlightFacts, type StaffFlightOffer, type StaffSegment } from "./staff-flight-read";

type Lang = "ar" | "en";
type LegKind = "out" | "return";
type DetailTab = "itinerary" | "fare" | "bags" | "rules";

type Row = { flight: StaffFlightOffer; facts: StaffFlightFacts };

type RouteBits = {
  origin: string;
  originLabel: string;
  destination: string;
  destinationLabel: string;
  departDate: string;
  returnDate: string;
  tripType: "roundtrip" | "oneway";
};

function cityOf(code: string | undefined, lang: Lang) {
  if (!code) return "";
  const label = airportPlaceLabel(code, lang);
  return label.replace(/\s*\([A-Z0-9]{3}\)$/, "");
}

function headDate(value: string, lang: Lang) {
  if (!value) return "";
  const date = new Date(value.includes("T") ? value : `${value}T12:00:00`);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString(lang === "en" ? "en-GB" : "ar-KW", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

function money(amount: number | undefined, currency: string) {
  if (amount == null) return "—";
  return formatMoneyMinor(amount, currency);
}

function stopCaption(segs: StaffSegment[], stops: number, lang: Lang) {
  if (stops <= 0) return lang === "en" ? "Direct" : "مباشر";
  const parts: string[] = [];
  for (let i = 0; i < segs.length - 1; i += 1) {
    const here = segs[i];
    const next = segs[i + 1];
    if (!here?.to) continue;
    const place = cityOf(here.to, lang) || here.to;
    const wait = next ? layoverMinutes(here.arriveAt, next.departAt) : null;
    parts.push(wait ? `${place} · ${formatStaffMinutes(wait, lang)}` : place);
  }
  if (parts.length) return parts.join(" · ");
  return lang === "en" ? `${stops} stop${stops === 1 ? "" : "s"}` : `${stops} توقف`;
}

function carrier(facts: StaffFlightFacts, leg: LegKind, lang: Lang) {
  const segs = leg === "return" ? facts.returnSegments : facts.segments;
  const first = segs[0];
  const code = first?.airlineCode || (leg === "out" ? facts.airlineCode : "") || "";
  const name = first?.airline || (leg === "out" ? facts.airline : "") || code;
  return { code, name: name || (lang === "en" ? "Airline not sent" : "الناقل غير مرسل"), number: first?.flightNumber || "" };
}

function Plane() {
  return (
    <svg className="staff-ticket-plane" viewBox="0 0 24 24" aria-hidden>
      <path
        d="M21 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5l8 2.5z"
        fill="currentColor"
      />
    </svg>
  );
}

function AirlineName({ name }: { name: string }) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length < 3) return <strong>{name}</strong>;
  const tail = words[words.length - 1];
  return (
    <strong>
      {words.slice(0, -1).join(" ")}
      <br />
      {tail}
    </strong>
  );
}

function RoutePill({
  fromCode,
  toCode,
  fromCity,
  toCity,
  badge,
  date,
}: {
  fromCode: string;
  toCode: string;
  fromCity: string;
  toCity: string;
  badge: string;
  date: string;
}) {
  return (
    <div className="staff-ticket-route">
      <div className="staff-ticket-route-cities">
        <div>
          <strong>{fromCode}</strong>
          <small>{fromCity}</small>
        </div>
        <span className="staff-ticket-arrow" aria-hidden>→</span>
        <div>
          <strong>{toCode}</strong>
          <small>{toCity}</small>
        </div>
      </div>
      <div className="staff-ticket-route-when">
        <em>{badge}</em>
        <span>{date}</span>
      </div>
    </div>
  );
}

function LegGrid({
  facts,
  leg,
  lang,
  selected,
  onPick,
  onDetails,
  detailsOpen,
}: {
  facts: StaffFlightFacts;
  leg: LegKind;
  lang: Lang;
  selected: boolean;
  onPick: () => void;
  onDetails: () => void;
  detailsOpen: boolean;
}) {
  const en = lang === "en";
  const segs = leg === "return" ? facts.returnSegments : facts.segments;
  const first = segs[0];
  const last = segs[segs.length - 1];
  const air = carrier(facts, leg, lang);
  const logo = airlineLogo(air.code, 128);
  const depart = leg === "return" ? facts.returnDepartAt : facts.departAt;
  const arrive = leg === "return" ? facts.returnArriveAt : facts.arriveAt;
  const mins = leg === "return" ? facts.returnDurationMinutes : facts.durationMinutes;
  const stops = leg === "return" ? facts.returnStops : facts.stops;
  const from = first?.from || "";
  const to = last?.to || "";
  return (
    <div className="staff-ticket-leg">
      <div className="staff-ticket-logo">
        {logo ? <img src={logo} alt="" /> : <span className="staff-ticket-mark">{air.code || "—"}</span>}
      </div>
      <div className="staff-ticket-air">
        <AirlineName name={air.name} />
        <span>{air.number || (en ? "Flight number not sent" : "رقم الرحلة غير مرسل")}</span>
      </div>
      <div className="staff-ticket-time">
        <strong>{formatClock(depart)}</strong>
        <small>{cityOf(from, lang) || from}</small>
        <small>{from}</small>
      </div>
      <div className="staff-ticket-dur">
        <bdi>{formatStaffMinutes(mins, lang) || (en ? "Not available" : "غير متوفر")}</bdi>
        <span className="staff-ticket-track">
          <i />
          <Plane />
          <i />
        </span>
        <small>{stopCaption(segs, stops, lang)}</small>
      </div>
      <button type="button" className={`staff-ticket-more${detailsOpen ? " on" : ""}`} aria-expanded={detailsOpen} onClick={onDetails}>
        {leg === "return" ? (en ? "Return details" : "تفاصيل العودة") : en ? "Outbound details" : "تفاصيل الذهاب"}
      </button>
      <div className="staff-ticket-time">
        <strong>{formatClock(arrive)}</strong>
        <small>{cityOf(to, lang) || to}</small>
        <small>{to}</small>
      </div>
      <button
        type="button"
        className={`staff-ticket-pick${selected ? " on" : ""}`}
        aria-pressed={selected}
        aria-label={leg === "return" ? (en ? "Select return" : "اختيار العودة") : en ? "Select outbound" : "اختيار الذهاب"}
        onClick={onPick}
      >
        {selected ? "✓" : ""}
      </button>
    </div>
  );
}

function ItineraryBlock({
  title,
  segs,
  lang,
  missing,
}: {
  title: string;
  segs: StaffSegment[];
  lang: Lang;
  missing: string;
}) {
  const en = lang === "en";
  return (
    <div className="staff-ticket-itin-block">
      {title ? <strong className="staff-ticket-itin-title">{title}</strong> : null}
      {segs.length === 0 ? <p>{en ? "The supplier did not send this direction." : "المورد لم يرسل هذا الاتجاه."}</p> : null}
      {segs.map((seg, index) => {
        const next = segs[index + 1];
        const wait = next ? layoverMinutes(seg.arriveAt, next.departAt) : null;
        const fromCity = cityOf(seg.from, lang) || seg.from;
        const toCity = cityOf(seg.to, lang) || seg.to;
        return (
          <div key={`${seg.flightNumber || index}-${seg.from}-${seg.to}`}>
            <div className="staff-ticket-itin-row">
              <div>
                <strong>{seg.airline || seg.airlineCode || missing}</strong>
                <span>{seg.flightNumber || missing}</span>
                {seg.aircraft ? <span>{seg.aircraft}</span> : null}
              </div>
              <div>
                <strong>{formatClock(seg.departAt)}</strong>
                <span>{fromCity} · {seg.from}</span>
                {seg.departureTerminal ? <span>{en ? "Terminal" : "صالة"} {seg.departureTerminal}</span> : null}
              </div>
              <Plane />
              <div>
                <strong>{formatClock(seg.arriveAt)}</strong>
                <span>{toCity} · {seg.to}</span>
                {seg.arrivalTerminal ? <span>{en ? "Terminal" : "صالة"} {seg.arrivalTerminal}</span> : null}
              </div>
            </div>
            {next ? (
              <p className="staff-ticket-wait">
                {en ? "Stop" : "توقف"} {toCity}
                {": "}
                {en ? "from" : "من"} {formatClock(seg.arriveAt)} {en ? "to" : "إلى"} {formatClock(next.departAt)}
                {wait ? ` · ${formatStaffMinutes(wait, lang)}` : en ? " · the supplier did not send the wait" : " · المورد لم يرسل مدة التوقف"}
              </p>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function DetailPanel({
  facts,
  flight,
  leg,
  tab,
  lang,
  canViewCost,
  onTab,
}: {
  facts: StaffFlightFacts;
  flight: StaffFlightOffer;
  leg: LegKind | "trip";
  tab: DetailTab;
  lang: Lang;
  canViewCost: boolean;
  onTab: (tab: DetailTab) => void;
}) {
  const en = lang === "en";
  const segs = leg === "trip" ? [...facts.segments, ...facts.returnSegments] : leg === "return" ? facts.returnSegments : facts.segments;
  const tabs: Array<[DetailTab, string]> = [
    ["itinerary", en ? "Flight information" : "معلومات الرحلة"],
    ["fare", en ? "Fare and conditions" : "السعر وشروط التذكرة"],
    ["bags", en ? "Baggage" : "الأمتعة"],
    ["rules", en ? "Cancel and change" : "الإلغاء والتعديل"],
  ];
  const missing = en ? "Not available" : "غير متوفر";
  return (
    <div className="staff-ticket-detail">
      <div className="staff-ticket-tabs" role="tablist">
        {tabs.map(([key, label]) => (
          <button key={key} type="button" className={tab === key ? "on" : ""} onClick={() => onTab(key)}>
            {label}
          </button>
        ))}
      </div>
      {tab === "itinerary" ? (
        <div className="staff-ticket-itin">
          {leg === "trip" ? (
            <>
              <ItineraryBlock title={en ? "Outbound" : "الذهاب"} segs={facts.segments} lang={lang} missing={missing} />
              <ItineraryBlock title={en ? "Return" : "العودة"} segs={facts.returnSegments} lang={lang} missing={missing} />
            </>
          ) : (
            <ItineraryBlock title="" segs={segs} lang={lang} missing={missing} />
          )}
        </div>
      ) : null}
      {tab === "fare" ? (
        <div className="staff-ticket-note">
          <p>{en ? "Selling price" : "سعر البيع"}: {money(flight.sellAmountMinor, flight.currency)}</p>
          <p>{en ? "Fare family" : "عائلة الأجرة"}: {facts.fareBrand || missing}</p>
          <p>{en ? "Cabin" : "الدرجة"}: {facts.cabin || missing}</p>
          {canViewCost ? (
            <>
              <p>{en ? "Supplier net" : "صافي المورد"}: {money(flight.costAmountMinor, flight.currency)}</p>
              <p>{en ? "Profit" : "الربح"}: {money(flight.profitAmountMinor, flight.currency)}</p>
            </>
          ) : (
            <p>{en ? "Supplier cost is hidden for this login." : "تكلفة المورد مخفية لهذا الحساب."}</p>
          )}
          <p>{en ? "Base fare and taxes were not sent as separate amounts." : "المورد لم يرسل الأجرة الأساسية والضرائب كمبالغ منفصلة."}</p>
        </div>
      ) : null}
      {tab === "bags" ? (
        <div className="staff-ticket-note">
          {segs.some((seg) => seg.bags) ? (
            segs.map((seg) => (
              <p key={`${seg.flightNumber}-bag`}>
                {seg.from} → {seg.to}: {en ? "cabin" : "يد"} {seg.bags?.carryOn ?? missing} · {en ? "checked" : "مسجلة"} {seg.bags?.checked ?? missing}
              </p>
            ))
          ) : (
            <p>{en ? "The supplier did not send baggage weights for this offer." : "المورد لم يرسل أوزان الأمتعة لهذا العرض."}</p>
          )}
        </div>
      ) : null}
      {tab === "rules" ? (
        <div className="staff-ticket-note">
          <p>
            {en ? "Change" : "التعديل"}: {facts.change.state === "unknown" ? missing : facts.change.state === "yes" ? (en ? "Allowed" : "مسموح") : en ? "Not allowed" : "غير مسموح"}
            {facts.change.penalty ? ` · ${facts.change.penalty} ${facts.change.currency || ""}` : ""}
          </p>
          <p>
            {en ? "Refund" : "الاسترداد"}: {facts.refund.state === "unknown" ? missing : facts.refund.state === "yes" ? (en ? "Allowed" : "مسموح") : en ? "Not allowed" : "غير مسموح"}
            {facts.refund.penalty ? ` · ${facts.refund.penalty} ${facts.refund.currency || ""}` : ""}
          </p>
        </div>
      ) : null}
    </div>
  );
}

function BarLeg({
  kind,
  leg,
  lang,
  onDetails,
}: {
  kind: LegKind;
  leg: SelectedLeg | null;
  lang: Lang;
  onDetails: () => void;
}) {
  const en = lang === "en";
  const title = kind === "out" ? (en ? "Outbound" : "الذهاب") : en ? "Return" : "العودة";
  const detail = kind === "out" ? (en ? "Outbound details" : "تفاصيل الذهاب") : en ? "Return details" : "تفاصيل العودة";
  if (!leg) {
    return (
      <div className="staff-ticket-bar-leg is-empty">
        <div>
          <strong>{title}</strong>
          <span>{en ? "Choose a flight" : "اختر رحلة"}</span>
        </div>
      </div>
    );
  }
  const logo = airlineLogo(leg.airlineCode, 64);
  const stops = leg.stops <= 0 ? (en ? "Direct" : "مباشر") : en ? `${leg.stops} stop${leg.stops === 1 ? "" : "s"}` : leg.stops === 1 ? "توقف واحد" : `${leg.stops} توقفات`;
  return (
    <div className="staff-ticket-bar-leg">
      {logo ? <img src={logo} alt="" /> : <span className="staff-ticket-mark">{leg.airlineCode || "—"}</span>}
      <div className="staff-ticket-bar-air">
        <strong>{leg.airlineName}</strong>
        <span>{title}{leg.flightNumbers ? ` · ${leg.flightNumbers}` : ""}</span>
        <button type="button" className="staff-ticket-bar-link" onClick={onDetails}>{detail}</button>
      </div>
      <div className="staff-ticket-bar-clock">
        <strong><bdi>{formatClock(leg.departAt)}</bdi></strong>
        <small>{cityOf(leg.from, lang) || leg.from}</small>
      </div>
      <div className="staff-ticket-bar-mid">
        <small><bdi>{formatStaffMinutes(leg.durationMinutes, lang) || (en ? "Not available" : "غير متوفر")}</bdi></small>
        <span className="staff-ticket-arrow" aria-hidden>→</span>
        <small>{stops}</small>
      </div>
      <div className="staff-ticket-bar-clock is-arrive">
        <strong><bdi>{formatClock(leg.arriveAt)}</bdi></strong>
        <small>{cityOf(leg.to, lang) || leg.to}</small>
      </div>
    </div>
  );
}

export function StaffFlightTickets({
  rows,
  route,
  canViewCost,
  onBook,
}: {
  rows: Row[];
  route: RouteBits;
  canViewCost: boolean;
  onBook: (flight: StaffFlightOffer) => void;
}) {
  const i18n = useDashI18n();
  const lang: Lang = i18n.lang === "en" ? "en" : "ar";
  const dir = i18n.dir;
  const en = lang === "en";
  const round = route.tripType === "roundtrip";
  const [outKey, setOutKey] = useState<string | null>(null);
  const [retKey, setRetKey] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [open, setOpen] = useState<{ id: string; leg: LegKind | "trip"; tab: DetailTab } | null>(null);

  const byKey = useMemo(() => {
    const out = new Map<string, StaffFlightOffer>();
    const ret = new Map<string, StaffFlightOffer>();
    for (const row of rows) {
      const offer = row.flight;
      const outbound = legKey(offer, "outbound");
      if (outbound) out.set(outbound, offer);
      const inbound = legKey(offer, "return");
      if (inbound) ret.set(inbound, offer);
    }
    return { out, ret };
  }, [rows]);

  const trip = useMemo(() => {
    const outboundOffer = outKey ? byKey.out.get(outKey) : undefined;
    if (!outboundOffer) return null;
    const outbound = extractLeg(outboundOffer, "outbound");
    if (!outbound) return null;
    const returnOffer = retKey ? byKey.ret.get(retKey) : undefined;
    const returnLeg = returnOffer ? extractLeg(returnOffer, "return") : null;
    if (returnOffer && returnOffer.id === outboundOffer.id) return composeFromPackage(outboundOffer);
    return composeFromLegs(outbound, returnLeg);
  }, [byKey, outKey, retKey]);

  function pick(kind: LegKind, flight: StaffFlightOffer) {
    const key = legKey(flight, kind === "out" ? "outbound" : "return");
    if (!key) return;
    const other = kind === "out" ? (retKey ? byKey.ret.get(retKey) : undefined) : outKey ? byKey.out.get(outKey) : undefined;
    if (other && other.currency !== flight.currency) {
      setNote(en ? "These offers use different currencies, so they stay separate." : "العرضان بعملتين مختلفتين، لذلك لا يُجمعان.");
      return;
    }
    setNote("");
    if (kind === "out") setOutKey((current) => (current === key ? null : key));
    else setRetKey((current) => (current === key ? null : key));
  }

  function bookTrip(current: ComposedTrip) {
    if (current.sourcePackage && !current.isMixMatch) {
      const original = rows.find((row) => row.flight.id === current.sourcePackage?.id)?.flight;
      if (original) {
        onBook(original);
        return;
      }
    }
    onBook({
      id: current.id,
      description: `${current.outbound.airlineName} ${current.outbound.from}–${current.outbound.to}`,
      sellAmountMinor: current.totalPriceMinor,
      currency: current.currency,
      details: {
        composed: true,
        isMixMatch: current.isMixMatch,
        segments: current.outbound.segments,
        returnSegments: current.return?.segments || [],
        airline: current.outbound.airlineName,
        airlineCode: current.outbound.airlineCode,
        stops: current.outbound.stops,
        returnStops: current.return?.stops || 0,
        departAt: current.outbound.departAt,
        arriveAt: current.outbound.arriveAt,
        originalOfferId: current.outbound.sourceOfferRef,
        returnOfferId: current.return?.sourceOfferRef,
      },
    });
  }

  const ready = trip ? tripReadyForSelection(trip, round) : false;
  const outboundOffer = outKey ? byKey.out.get(outKey) : undefined;
  const returnOffer = retKey ? byKey.ret.get(retKey) : undefined;
  const outboundLeg = outboundOffer ? extractLeg(outboundOffer, "outbound") : null;
  const returnLeg = returnOffer ? extractLeg(returnOffer, "return") : null;
  const showBar = Boolean(outboundLeg || returnLeg);
  const shownMoney = trip
    ? money(trip.totalPriceMinor, trip.currency)
    : outboundLeg
      ? money(outboundLeg.priceMinor, outboundLeg.currency)
      : returnLeg
        ? money(returnLeg.priceMinor, returnLeg.currency)
        : "—";
  const titles = ["Airlines", "Departure", "Duration", "Arrival"];

  function openLeg(kind: LegKind, offer: StaffFlightOffer | undefined) {
    if (!offer) return;
    setOpen({ id: offer.id, leg: kind, tab: "itinerary" });
    requestAnimationFrame(() => {
      document.getElementById(`staff-ticket-${offer.id}`)?.scrollIntoView({ block: "center" });
    });
  }

  return (
    <div className={`staff-ticket-board${showBar ? " has-pick" : ""}`} dir={dir}>
      <div className={`staff-ticket-cols${round ? "" : " is-oneway"} staff-ticket-head`}>
        <div className="staff-ticket-leg staff-ticket-leg-head">
          <RoutePill
            fromCode={route.origin}
            toCode={route.destination}
            fromCity={route.originLabel || cityOf(route.origin, lang)}
            toCity={route.destinationLabel || cityOf(route.destination, lang)}
            badge={en ? "Outbound" : "الذهاب"}
            date={headDate(route.departDate, lang)}
          />
            <span />
            {titles.map((title) => (
              <span key={`out-${title}`} className="staff-ticket-col">{title}</span>
            ))}
          <span />
        </div>
        {round ? <div className="staff-ticket-rule" /> : null}
        {round ? (
          <div className="staff-ticket-leg staff-ticket-leg-head">
            <RoutePill
              fromCode={route.destination}
              toCode={route.origin}
              fromCity={route.destinationLabel || cityOf(route.destination, lang)}
              toCity={route.originLabel || cityOf(route.origin, lang)}
              badge={en ? "Return" : "العودة"}
              date={headDate(route.returnDate, lang)}
            />
            <span />
            {titles.map((title) => (
              <span key={`ret-${title}`} className="staff-ticket-col">{title}</span>
            ))}
            <span />
          </div>
        ) : null}
        <div className="staff-ticket-price-head">Price</div>
      </div>

      {rows.map(({ flight, facts }) => {
        const outboundKey = legKey(flight, "outbound");
        const returnKey = legKey(flight, "return");
        const hasReturn = facts.returnSegments.length > 0;
        const opened = open?.id === flight.id ? open : null;
        return (
          <article key={flight.id} id={`staff-ticket-${flight.id}`} className="staff-ticket">
            <div className={`staff-ticket-cols${hasReturn ? "" : " is-oneway"}`}>
              <LegGrid
                facts={facts}
                leg="out"
                lang={lang}
                selected={Boolean(outboundKey && outKey === outboundKey)}
                onPick={() => pick("out", flight)}
                detailsOpen={opened?.leg === "out"}
                onDetails={() =>
                  setOpen((current) =>
                    current?.id === flight.id && current.leg === "out" ? null : { id: flight.id, leg: "out", tab: "itinerary" },
                  )
                }
              />
              {hasReturn ? <div className="staff-ticket-rule" /> : null}
              {hasReturn ? (
                <LegGrid
                  facts={facts}
                  leg="return"
                  lang={lang}
                  selected={Boolean(returnKey && retKey === returnKey)}
                  onPick={() => pick("return", flight)}
                  detailsOpen={opened?.leg === "return"}
                  onDetails={() =>
                    setOpen((current) =>
                      current?.id === flight.id && current.leg === "return"
                        ? null
                        : { id: flight.id, leg: "return", tab: "itinerary" },
                    )
                  }
                />
              ) : null}
              <aside className="staff-ticket-stub">
                <span>{hasReturn ? (en ? "Outbound and return total" : "إجمالي الذهاب والعودة") : en ? "Trip total" : "إجمالي الرحلة"}</span>
                <strong>{money(flight.sellAmountMinor, flight.currency)}</strong>
                <button
                  type="button"
                  className={`staff-ticket-stub-more${opened?.leg === "trip" ? " on" : ""}`}
                  onClick={() =>
                    setOpen((current) =>
                      current?.id === flight.id && current.leg === "trip" ? null : { id: flight.id, leg: "trip", tab: "itinerary" },
                    )
                  }
                >
                  {en ? "Booking details" : "تفاصيل الحجز"}
                </button>
                <button type="button" onClick={() => onBook(flight)}>
                  {en ? "Book now" : "احجز الآن"}
                </button>
              </aside>
            </div>
            {opened ? (
              <DetailPanel
                facts={facts}
                flight={flight}
                leg={opened.leg}
                tab={opened.tab}
                lang={lang}
                canViewCost={canViewCost}
                onTab={(tab) => setOpen({ id: flight.id, leg: opened.leg, tab })}
              />
            ) : null}
          </article>
        );
      })}

      {showBar ? (
        <div className="staff-ticket-bar" role="region" aria-label={en ? "Selected flights" : "الرحلات المختارة"}>
          <div className="staff-ticket-bar-group">
            <BarLeg
              kind="out"
              leg={outboundLeg}
              lang={lang}
              onDetails={() => openLeg("out", outboundOffer)}
            />
            {round ? <span className="staff-ticket-bar-split" aria-hidden /> : null}
            {round ? (
              <BarLeg
                kind="return"
                leg={returnLeg}
                lang={lang}
                onDetails={() => openLeg("return", returnOffer)}
              />
            ) : null}
            <span className="staff-ticket-bar-split" aria-hidden />
            <div className="staff-ticket-bar-total">
              <span>{en ? "Trip total" : "إجمالي الرحلة"}</span>
              <strong>{shownMoney}</strong>
            </div>
            <button type="button" className="staff-ticket-bar-book" disabled={!ready || !trip} onClick={() => trip && bookTrip(trip)}>
              {en ? "Book now" : "احجز الآن"}
            </button>
            <button type="button" className="staff-ticket-clear" onClick={() => { setOutKey(null); setRetKey(null); setNote(""); }}>
              {en ? "Clear" : "مسح"}
            </button>
          </div>
        </div>
      ) : null}
      {note ? <p className="staff-ticket-warn">{note}</p> : null}
    </div>
  );
}
