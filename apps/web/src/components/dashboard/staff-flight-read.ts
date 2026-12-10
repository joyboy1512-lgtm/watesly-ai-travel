export type StaffFareState = "yes" | "no" | "unknown";

export type StaffBags = {
  carryOn?: number;
  checked?: number;
};

export type StaffSegment = {
  from: string;
  to: string;
  departAt?: string;
  arriveAt?: string;
  flightNumber?: string;
  airline?: string;
  airlineCode?: string;
  operatingAirline?: string;
  aircraft?: string;
  departureTerminal?: string;
  arrivalTerminal?: string;
  durationMinutes?: number;
  bags?: StaffBags;
  cabin?: string;
  fareBasis?: string;
  bookingClass?: string;
};

export type StaffCondition = {
  state: StaffFareState;
  penalty?: string;
  currency?: string;
};

export type StaffFlightFacts = {
  airline: string;
  airlineCode: string;
  cabin?: string;
  fareBrand?: string;
  stops: number;
  returnStops: number;
  durationMinutes: number;
  returnDurationMinutes: number;
  departAt?: string;
  arriveAt?: string;
  returnDepartAt?: string;
  returnArriveAt?: string;
  segments: StaffSegment[];
  returnSegments: StaffSegment[];
  change: StaffCondition;
  refund: StaffCondition;
  provider?: string;
  /** Only set when the integration is known. */
  connection?: "Aggregator";
  mode?: string;
  seats?: number;
};

export type StaffFlightOffer = {
  id: string;
  description: string;
  sellAmountMinor: number;
  costAmountMinor?: number;
  profitAmountMinor?: number;
  currency: string;
  expiresAt?: string;
  details: Record<string, unknown>;
};

export type SavedStaffSearch = {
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
  at: string;
};

const SEARCH_KEY = "wg-staff-flight-searches";

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function text(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

function count(value: unknown): number | undefined {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) return undefined;
  return n;
}

function bagsFrom(value: unknown): StaffBags | undefined {
  const list = Array.isArray(value) ? value : [];
  const bags: StaffBags = {};
  for (const item of list) {
    const row = asRecord(item);
    if (!row) continue;
    const qty = count(row.quantity);
    if (qty == null) continue;
    const type = text(row.type) || "";
    if (type === "carry_on") bags.carryOn = qty;
    if (type === "checked") bags.checked = qty;
  }
  return bags.carryOn != null || bags.checked != null ? bags : undefined;
}

function passengerOf(segment: Record<string, unknown> | null) {
  const passengers = segment && Array.isArray(segment.passengers) ? segment.passengers : [];
  return asRecord(passengers[0]);
}

function readCondition(value: unknown): StaffCondition {
  const row = asRecord(value);
  if (!row || typeof row.allowed !== "boolean") return { state: "unknown" };
  return {
    state: row.allowed ? "yes" : "no",
    penalty: text(row.penalty_amount),
    currency: text(row.penalty_currency),
  };
}

function readMappedSegment(value: unknown, nested?: Record<string, unknown> | null): StaffSegment | null {
  const row = asRecord(value);
  if (!row) return null;
  const from = text(row.from);
  const to = text(row.to);
  if (!from || !to) return null;
  const passenger = passengerOf(nested || null);
  const duration = count(row.durationMinutes);
  return {
    from,
    to,
    departAt: text(row.departAt) || text(row.departTime),
    arriveAt: text(row.arriveAt) || text(row.arriveTime),
    flightNumber: text(row.flightNumber),
    airline: text(row.airline),
    airlineCode: text(row.airlineCode) || text(row.marketingAirlineCode),
    operatingAirline: text(row.operatingAirlineName),
    aircraft: text(row.aircraft),
    departureTerminal: text(row.departureTerminal) || text(nested?.origin && asRecord(nested.origin)?.terminal),
    arrivalTerminal: text(row.arrivalTerminal) || text(nested?.destination && asRecord(nested.destination)?.terminal),
    durationMinutes: duration,
    bags: bagsFrom(passenger?.baggages),
    cabin: text(passenger?.cabin_class_marketing_name) || text(passenger?.cabin_class) || text(row.cabin),
    fareBasis: text(passenger?.fare_basis_code),
    bookingClass: text(passenger?.booking_class) || text(passenger?.cabin_class),
  };
}

function nestedSegments(details: Record<string, unknown>, sliceIndex: number) {
  const offer = asRecord(details.offer);
  const slices = offer && Array.isArray(offer.slices) ? offer.slices : [];
  const slice = asRecord(slices[sliceIndex]);
  return slice && Array.isArray(slice.segments) ? slice.segments.map((item) => asRecord(item)) : [];
}

function readSegments(details: Record<string, unknown>, key: "segments" | "returnSegments", sliceIndex: number) {
  const mapped = Array.isArray(details[key]) ? details[key] : [];
  const nested = nestedSegments(details, sliceIndex);
  return mapped
    .map((item, index) => readMappedSegment(item, nested[index] || null))
    .filter((item): item is StaffSegment => Boolean(item));
}

export function readStaffFlight(details: Record<string, unknown> | null | undefined): StaffFlightFacts {
  const source = details || {};
  const segments = readSegments(source, "segments", 0);
  const returnSegments = readSegments(source, "returnSegments", 1);
  const conditions = asRecord(source.fareConditions) || asRecord(asRecord(source.offer)?.conditions) || {};
  const policies = asRecord(source.policies);
  const change = readCondition(conditions.change_before_departure);
  const refund = readCondition(conditions.refund_before_departure);
  if (change.state === "unknown" && typeof policies?.changeable === "boolean") {
    change.state = policies.changeable ? "yes" : "no";
  }
  if (refund.state === "unknown" && typeof policies?.refundable === "boolean") {
    refund.state = policies.refundable ? "yes" : "no";
  }
  const provider = text(source.provider);
  const stops = count(source.stops);
  const returnStops = count(source.returnStops);
  const durationMinutes = count(source.durationMinutes) ?? 0;
  const returnDurationMinutes = count(source.returnDurationMinutes) ?? 0;
  const seats = count(source.seatsRemaining) ?? count(source.availableSeats);
  return {
    airline: text(source.airlineAr) || text(source.airline) || segments[0]?.airline || "",
    airlineCode: text(source.airlineCode) || segments[0]?.airlineCode || "",
    cabin: text(source.cabin) || segments[0]?.cabin,
    fareBrand: text(source.fareBrand),
    stops: stops ?? Math.max(0, segments.length - 1),
    returnStops: returnStops ?? (returnSegments.length ? Math.max(0, returnSegments.length - 1) : 0),
    durationMinutes,
    returnDurationMinutes,
    departAt: text(source.departAt) || segments[0]?.departAt,
    arriveAt: text(source.arriveAt) || segments[segments.length - 1]?.arriveAt,
    returnDepartAt: returnSegments[0]?.departAt,
    returnArriveAt: returnSegments[returnSegments.length - 1]?.arriveAt,
    segments,
    returnSegments,
    change,
    refund,
    provider,
    connection: provider === "duffel" ? "Aggregator" : undefined,
    mode: text(source.mode),
    seats,
  };
}

/** Lower is better. Price, time, and stops only — profit is not part of the score. */
export function recommendScore(sellAmountMinor: number, durationMinutes: number, stops: number) {
  const duration = Number.isFinite(durationMinutes) && durationMinutes > 0 ? durationMinutes : 0;
  const stopCount = Number.isFinite(stops) && stops > 0 ? stops : 0;
  return sellAmountMinor + duration * 50 + stopCount * 4000;
}

export function itineraryKey(facts: StaffFlightFacts) {
  const parts = [...facts.segments, ...facts.returnSegments].map(
    (seg) => `${seg.flightNumber || ""}|${seg.departAt || ""}|${seg.from}|${seg.to}`,
  );
  return parts.join(">");
}

export function formatStaffMinutes(mins: number, lang: "ar" | "en") {
  if (!mins) return "";
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (lang === "en") {
    return [h ? `${h}h` : "", m ? `${m}m` : ""].filter(Boolean).join(" ");
  }
  const parts: string[] = [];
  if (h) parts.push(`\u2066${h}س\u2069`);
  if (m || h === 0) parts.push(`\u2066${m}د\u2069`);
  return parts.join(" ");
}

export function readSavedSearches(): SavedStaffSearch[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = JSON.parse(window.localStorage.getItem(SEARCH_KEY) || "[]");
    if (!Array.isArray(raw)) return [];
    return raw.filter((row) => row && typeof row.origin === "string" && typeof row.destination === "string").slice(0, 8);
  } catch {
    return [];
  }
}

export function rememberSearch(row: SavedStaffSearch): SavedStaffSearch[] {
  const prev = readSavedSearches().filter(
    (item) =>
      !(
        item.origin === row.origin &&
        item.destination === row.destination &&
        item.departDate === row.departDate &&
        item.returnDate === row.returnDate &&
        item.tripType === row.tripType &&
        item.adults === row.adults &&
        item.cabinClass === row.cabinClass
      ),
  );
  const next = [row, ...prev].slice(0, 8);
  window.localStorage.setItem(SEARCH_KEY, JSON.stringify(next));
  return next;
}
