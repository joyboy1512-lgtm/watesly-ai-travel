import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  bookingMatchFromQuote,
  customerLabel,
  primaryQuoteAction,
  quoteExpiryDeadline,
  remainingLabel,
  routeLabel,
  type QuoteDeskRow,
} from "./quotes-desk";

const created = "2026-12-08T20:00:00.000Z";
const now = new Date("2026-12-09T20:00:00.000Z").getTime();

function inquiryQuote(status: QuoteDeskRow["status"], extra: Partial<QuoteDeskRow> = {}): QuoteDeskRow {
  return {
    id: "quote-noura",
    status,
    currency: "KWD",
    totalSellAmount: 125_500,
    totalCostAmount: 100_000,
    totalProfitAmount: 25_500,
    createdAt: created,
    expiresAt: "2026-12-11T20:00:00.000Z",
    inquiry: { origin: "KWI", destination: "DXB" },
    contact: { name: "نورة العلي", waId: "96550001122", email: "noura@example.com" },
    items: [
      {
        description: "كويت — دبي، ذهاب 12 ديسمبر",
        serviceType: "flight",
        sellAmount: 125_500,
      },
    ],
    ...extra,
  };
}

describe("quotes desk", () => {
  it("keeps customer, route, currency, and sell price from the inquiry into the booking", () => {
    const quote = inquiryQuote("draft");
    const booking = bookingMatchFromQuote(quote);
    assert.equal(booking.customer, customerLabel(quote));
    assert.equal(booking.customer, "نورة العلي");
    assert.equal(booking.route, routeLabel(quote));
    assert.equal(booking.route, "KWI → DXB");
    assert.equal(booking.currency, "KWD");
    assert.equal(booking.sellAmount, quote.totalSellAmount);
    assert.equal(booking.sellAmount, 125_500);
  });

  it("highlights send for a draft and book after the quote is sent", () => {
    assert.equal(primaryQuoteAction(inquiryQuote("draft"), now), "send");
    assert.equal(primaryQuoteAction(inquiryQuote("sent"), now), "book");
    assert.equal(primaryQuoteAction(inquiryQuote("accepted"), now), "book");
    assert.equal(primaryQuoteAction(inquiryQuote("booked"), now), null);
    assert.equal(primaryQuoteAction(inquiryQuote("archived"), now), null);
    assert.equal(primaryQuoteAction(inquiryQuote("expired"), now), null);
  });

  it("shows remaining time only while the system expiry policy applies", () => {
    const active = inquiryQuote("draft");
    const deadline = quoteExpiryDeadline(active);
    assert.ok(deadline);
    assert.equal(deadline!.toISOString(), "2026-12-11T20:00:00.000Z");
    assert.match(remainingLabel(deadline!.getTime() - now, "ar"), /يتبقى/);
    assert.equal(quoteExpiryDeadline(inquiryQuote("booked")), null);
    assert.equal(quoteExpiryDeadline(inquiryQuote("archived")), null);
    assert.equal(
      quoteExpiryDeadline(inquiryQuote("draft", { createdAt: null, expiresAt: null })),
      null,
    );
    assert.equal(remainingLabel(-1, "ar"), "انتهت المهلة");
  });
});
