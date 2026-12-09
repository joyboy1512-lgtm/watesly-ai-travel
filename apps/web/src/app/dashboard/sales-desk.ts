/** Display rules for the internal sales desks. No network and no booking. */

export type BookingNextAction = "issue" | "pay" | "open";

export function bookingNextAction(status: string, remaining: number): BookingNextAction {
  if (status === "on_hold" || status === "draft") return "issue";
  if ((status === "issued" || status === "completed") && remaining > 0) return "pay";
  return "open";
}

export function inquiryNextLabel(status: string, lang: "ar" | "en" = "ar") {
  const en = lang === "en";
  if (status === "quoted" || status === "sent" || status === "accepted") {
    return en ? "Review the quote" : "راجع العرض";
  }
  if (status === "booked") return en ? "Open the booking" : "افتح الحجز";
  if (status === "closed" || status === "cancelled" || status === "archived") {
    return en ? "Closed" : "مغلق";
  }
  return en ? "Search an offer" : "ابحث عن عرض";
}

export function conversationNextLabel(input: {
  status?: string;
  lastDirection?: string | null;
  lang?: "ar" | "en";
}) {
  const en = input.lang === "en";
  if (input.status === "closed") return en ? "Closed" : "مغلقة";
  if (input.status === "pending" || input.lastDirection === "inbound") {
    return en ? "Reply to the customer" : "رد على العميل";
  }
  return en ? "Open" : "مفتوحة";
}

export function assistantNextLabel(input: {
  status?: string;
  waitingReply?: boolean;
  exhausted?: boolean;
  lang?: "ar" | "en";
}) {
  const en = input.lang === "en";
  if (input.exhausted || input.status === "exhausted") return en ? "Add credit" : "أعد الرصيد";
  if (input.status === "handed_off") return en ? "Review the handoff" : "راجع التحويل";
  if (input.waitingReply) return en ? "Reply to the customer" : "رد على العميل";
  return en ? "Continue the chat" : "تابع المحادثة";
}

export function kuwaitDayKey(value: Date) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kuwait",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(value);
  const read = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value || "";
  return `${read("year")}-${read("month")}-${read("day")}`;
}

export function formatDeskStamp(value?: string | Date | null, lang: "ar" | "en" = "ar") {
  if (!value) return "—";
  const date = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString(lang === "en" ? "en-GB" : "ar-KW-u-nu-latn", {
    timeZone: "Asia/Kuwait",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}
