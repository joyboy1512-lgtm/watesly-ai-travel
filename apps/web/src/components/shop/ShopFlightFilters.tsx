"use client";

import { useState } from "react";
import { currencyExponent } from "@watesly-travel/shared";
import {
  DEPARTURE_BUCKETS,
  type FlightSearchFilters,
  type DepartureBucket,
} from "@/lib/flight-search";
import { useShopI18n } from "@/components/shop/ShopI18nProvider";
import type { ShopUiKey } from "@watesly-travel/shared";
import { airlineName } from "@/lib/flight-airlines";

type Facets = {
  stops: {
    any: number;
    direct: number;
    one: number;
    minAny: number;
    minDirect: number;
    minOne: number;
    currency: string;
  };
  airlines: Array<{
    code: string;
    name: string;
    count: number;
    minPrice: number;
    currency: string;
  }>;
  departureCounts: Record<DepartureBucket, number>;
  returnDepartureCounts: Record<DepartureBucket, number>;
  hasReturn: boolean;
  priceMaxMajor: number;
  durationMaxHours: number;
};

type Props = {
  filters: FlightSearchFilters;
  facets: Facets;
  originLabel?: string;
  destinationLabel?: string;
  onChange: (next: FlightSearchFilters) => void;
  /** Staff desk: slider ceilings and choices follow this result set. */
  matchProvider?: boolean;
};

const BUCKET_COPY: Record<
  DepartureBucket,
  { label: ShopUiKey; hint: ShopUiKey }
> = {
  night: { label: "bucketNight", hint: "bucketNightHint" },
  morning: { label: "bucketMorning", hint: "bucketMorningHint" },
  afternoon: { label: "bucketAfternoon", hint: "bucketAfternoonHint" },
  evening: { label: "bucketEvening", hint: "bucketEveningHint" },
};

function moneyOrEmpty(
  minor: number,
  currency: string,
  fromLabel: string,
  formatMoney: (amountMinor?: number | null, fromCurrency?: string) => string,
) {
  if (!Number.isFinite(minor) || minor >= Number.MAX_SAFE_INTEGER) return "";
  return `${fromLabel} ${formatMoney(minor, currency)}`;
}

export function ShopFlightFilters({
  filters,
  facets,
  originLabel,
  destinationLabel,
  onChange,
  matchProvider = false,
}: Props) {
  const { t, locale, currency: displayCurrency, formatMoney } = useShopI18n();
  const fromWord = t("fromPrice");
  const resolvedOrigin = originLabel || t("departure");
  const resolvedDestination = destinationLabel || t("destination");
  const [timeTab, setTimeTab] = useState<"depart" | "return">("depart");
  const durationCap = matchProvider ? Math.max(1, facets.durationMaxHours) : Math.max(facets.durationMaxHours, 8);
  const priceCap = matchProvider ? Math.max(1, facets.priceMaxMajor) : Math.max(facets.priceMaxMajor, 50);
  const durationValue = Number(filters.maxDurationHours) || durationCap;
  const priceValue = Number(filters.maxPrice) || priceCap;

  function toggleBucket(
    field: "departureTimes" | "returnDepartureTimes",
    key: DepartureBucket,
  ) {
    const list = filters[field];
    const checked = list.includes(key);
    onChange({
      ...filters,
      [field]: checked ? list.filter((k) => k !== key) : [...list, key],
    });
  }

  function toggleAirline(code: string) {
    const checked = filters.airlines.includes(code);
    onChange({
      ...filters,
      airlines: checked
        ? filters.airlines.filter((c) => c !== code)
        : [...filters.airlines, code],
    });
  }

  const activeCounts =
    timeTab === "depart" ? facets.departureCounts : facets.returnDepartureCounts;
  const activeField = timeTab === "depart" ? "departureTimes" : "returnDepartureTimes";

  return (
    <aside className="shop-flight-filters-panel">
      <div className="shop-flight-filters-head">
        <strong className="shop-flight-filter-title">{t("filterResults")}</strong>
        <button
          type="button"
          className="shop-flight-filters-reset"
          onClick={() =>
            onChange({
              stops: "any",
              airlines: [],
              departureTimes: [],
              returnDepartureTimes: [],
              maxDurationHours: "",
              maxPrice: "",
            })
          }
        >
          {t("resetFilters")}
        </button>
      </div>

      <section className="shop-flight-filter-section" data-display-currency={displayCurrency}>
        <strong className="shop-flight-filter-title">{t("stops")}</strong>
        <div className="shop-flight-filter-options">
          <label className="shop-flight-filter-radio">
            <em className="shop-flight-filter-price">
              {moneyOrEmpty(facets.stops.minAny, facets.stops.currency, fromWord, formatMoney)}
            </em>
            <span>{t("allCount", { n: facets.stops.any })}</span>
            <input
              type="radio"
              name="shop-stops"
              checked={filters.stops === "any"}
              onChange={() => onChange({ ...filters, stops: "any" })}
            />
          </label>
          {matchProvider && facets.stops.direct === 0 ? null : (
          <label className="shop-flight-filter-radio">
            <em className="shop-flight-filter-price">
              {moneyOrEmpty(facets.stops.minDirect, facets.stops.currency, fromWord, formatMoney)}
            </em>
            <span>{t("directOnlyCount", { n: facets.stops.direct })}</span>
            <input
              type="radio"
              name="shop-stops"
              checked={filters.stops === "0"}
              onChange={() => onChange({ ...filters, stops: "0" })}
            />
          </label>
          )}
          {matchProvider && facets.stops.one === 0 ? null : (
          <label className="shop-flight-filter-radio">
            <em className="shop-flight-filter-price">
              {moneyOrEmpty(facets.stops.minOne, facets.stops.currency, fromWord, formatMoney)}
            </em>
            <span>{t("oneStopMax", { n: facets.stops.one })}</span>
            <input
              type="radio"
              name="shop-stops"
              checked={filters.stops === "1"}
              onChange={() => onChange({ ...filters, stops: "1" })}
            />
          </label>
          )}
        </div>
      </section>

      <section className="shop-flight-filter-section">
        <strong className="shop-flight-filter-title">{t("airlines")}</strong>
        <div className="shop-flight-filter-options">
          {facets.airlines.map((a) => {
            const checked = filters.airlines.includes(a.code);
            return (
              <label key={a.code} className="shop-flight-filter-check">
                <em className="shop-flight-filter-price">
                  {moneyOrEmpty(a.minPrice, a.currency, fromWord, formatMoney)}
                </em>
                <span>
                  {airlineName(a.code, a.name, locale)} ({a.count})
                </span>
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleAirline(a.code)}
                />
              </label>
            );
          })}
          {!facets.airlines.length ? <small>{t("noAirlines")}</small> : null}
        </div>
      </section>

      <section className="shop-flight-filter-section">
        <strong className="shop-flight-filter-title">{t("flightTimes")}</strong>
        {facets.hasReturn ? (
          <div className="shop-flight-time-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              className={timeTab === "depart" ? "on" : undefined}
              aria-selected={timeTab === "depart"}
              onClick={() => setTimeTab("depart")}
            >
              {resolvedOrigin}
            </button>
            <button
              type="button"
              role="tab"
              className={timeTab === "return" ? "on" : undefined}
              aria-selected={timeTab === "return"}
              onClick={() => setTimeTab("return")}
            >
              {resolvedDestination}
            </button>
          </div>
        ) : null}
        <p className="shop-flight-time-hint">
          {t("departsFrom", {
            place: timeTab === "depart" ? resolvedOrigin : resolvedDestination,
          })}
        </p>
        <div className="shop-flight-filter-options shop-flight-filter-times">
          {DEPARTURE_BUCKETS.map((bucket) => {
            const checked = filters[activeField].includes(bucket.key);
            const count = activeCounts[bucket.key] || 0;
            if (matchProvider && count === 0) return null;
            const copy = BUCKET_COPY[bucket.key];
            return (
              <label
                key={`${activeField}-${bucket.key}`}
                className="shop-flight-filter-time"
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleBucket(activeField, bucket.key)}
                />
                <span className="shop-flight-filter-time-label">
                  {t(copy.label)} ({count})
                </span>
                <em className="shop-flight-filter-time-range">{t(copy.hint)}</em>
              </label>
            );
          })}
        </div>
      </section>

      <section className="shop-flight-filter-section">
        <strong className="shop-flight-filter-title">{t("maxDuration")}</strong>
        <input
          type="range"
          min={matchProvider ? 1 : 2}
          max={durationCap}
          value={durationValue}
          onChange={(e) =>
            onChange({
              ...filters,
              maxDurationHours:
                Number(e.target.value) >= facets.durationMaxHours ? "" : e.target.value,
            })
          }
        />
        <small>{t("upToHours", { n: durationValue })}</small>
      </section>

      <section className="shop-flight-filter-section">
        <strong className="shop-flight-filter-title">{t("price")}</strong>
        <input
          type="range"
          min={matchProvider ? 1 : 10}
          max={priceCap}
          value={priceValue}
          onChange={(e) =>
            onChange({
              ...filters,
              maxPrice:
                Number(e.target.value) >= facets.priceMaxMajor ? "" : e.target.value,
            })
          }
        />
        <small>
          <span className="shop-flight-filter-price">
            {t("upToPriceTrip", {
              n: priceValue.toFixed(currencyExponent(facets.stops.currency)),
              currency: facets.stops.currency,
            })}
          </span>
        </small>
      </section>
    </aside>
  );
}
