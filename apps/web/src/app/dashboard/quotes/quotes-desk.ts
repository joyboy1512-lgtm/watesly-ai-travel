/** Display rules for the quotes desk. No network, no booking, no message. */

export const QUOTE_KEEP_MS = 3 * 24 * 60 * 60 * 1000;

export type QuoteDeskItem = {
  description: string;
  serviceType: string;
  sellAmount?: number;
};

export type QuoteDeskContact = {
  name?: string | null;
  waId?: string | null;
  email?: string | null;
};

export type QuoteDeskRow = {
  id: string;
  status: string;
  currency: string;
  totalSellAmount: number;
  totalCostAmount?: number;
  totalProfitAmount?: number;
  expiresAt?: string | null;
  createdAt?: string | null;
  inquiry?: {
    origin?: string | null;
    destination?: string | null;
  } | null;
  contact?: QuoteDeskContact | null;
  items?: QuoteDeskItem[];
};

export type QuotePrimaryAction = "send" | "book";

const CLOSED = new Set(["archived", "booked"]);

export function quoteServices(quote: QuoteDeskRow) {
  const types = Array.from(
    new Set((quote.items || []).map((item) => item.serviceType).filter(Boolean)),
  );
  return types.length ? types : ["flight"];
}

export function customerLabel(quote: QuoteDeskRow) {
  const contact = quote.contact;
  return contact?.name || contact?.waId || contact?.email || "بدون بيانات";
}

export function customerDetail(quote: QuoteDeskRow) {
  const contact = quote.contact;
  return [contact?.name, contact?.waId, contact?.email].filter(Boolean).join(" · ") || "—";
}

export function routeLabel(quote: QuoteDeskRow) {
  return `${quote.inquiry?.origin || "؟"} → ${quote.inquiry?.destination || "؟"}`;
}

export function quoteCurrency(quote: QuoteDeskRow) {
  return quote.currency || "KWD";
}

function validDate(value?: string | null) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** The purge deadline, only when the system expiry policy applies to this quote. */
export function quoteExpiryDeadline(quote: QuoteDeskRow): Date | null {
  if (CLOSED.has(quote.status)) return null;
  const created = validDate(quote.createdAt);
  const offer = validDate(quote.expiresAt);
  const keepUntil = created ? new Date(created.getTime() + QUOTE_KEEP_MS) : null;
  if (keepUntil && offer) return keepUntil < offer ? keepUntil : offer;
  return keepUntil || offer;
}

export function primaryQuoteAction(
  quote: QuoteDeskRow,
  now = Date.now(),
): QuotePrimaryAction | null {
  if (CLOSED.has(quote.status) || quote.status === "expired") return null;
  const deadline = quoteExpiryDeadline(quote);
  if (deadline && deadline.getTime() <= now) return null;
  if (quote.status === "sent" || quote.status === "accepted") return "book";
  return "send";
}

function arabicCount(
  count: number,
  forms: { one: string; two: string; few: string; many: string },
) {
  if (count === 1) return forms.one;
  if (count === 2) return forms.two;
  if (count >= 3 && count <= 10) return `${count} ${forms.few}`;
  return `${count} ${forms.many}`;
}

export function remainingLabel(ms: number, lang: "ar" | "en" = "ar") {
  if (ms <= 0) return lang === "en" ? "Deadline passed" : "انتهت المهلة";
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  if (lang === "en") {
    if (days) return `${days}d ${hours}h left`;
    if (hours) return `${hours}h ${mins}m left`;
    return `${mins}m left`;
  }
  const parts: string[] = [];
  if (days) {
    parts.push(arabicCount(days, { one: "يوم", two: "يومان", few: "أيام", many: "يوم" }));
  }
  if (hours) {
    parts.push(arabicCount(hours, { one: "ساعة", two: "ساعتان", few: "ساعات", many: "ساعة" }));
  }
  if (!days && mins) {
    parts.push(arabicCount(mins, { one: "دقيقة", two: "دقيقتان", few: "دقائق", many: "دقيقة" }));
  }
  return `يتبقى ${parts.join(" و ")}`;
}

/** Fields that must stay the same from the inquiry quote into a booking. */
export function bookingMatchFromQuote(quote: QuoteDeskRow) {
  const item = quote.items?.[0];
  return {
    customer: customerLabel(quote),
    route: routeLabel(quote),
    currency: quoteCurrency(quote),
    sellAmount: item?.sellAmount ?? quote.totalSellAmount,
  };
}
