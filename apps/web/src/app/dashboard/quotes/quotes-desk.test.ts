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
    assert.equal(remainingLabel(deadline!.getTime() - now, "ar"), "يتبقى يومان");
    assert.equal(quoteExpiryDeadline(inquiryQuote("booked")), null);
    assert.equal(quoteExpiryDeadline(inquiryQuote("archived")), null);
    assert.equal(
      quoteExpiryDeadline(inquiryQuote("draft", { createdAt: null, expiresAt: null })),
      null,
    );
    assert.equal(remainingLabel(-1, "ar"), "انتهت المهلة");
    assert.equal(remainingLabel(0, "ar"), "انتهت المهلة");
  });

  it("uses the earlier deadline and the Arabic dual at the boundaries", () => {
    const base = new Date("2026-12-08T20:00:00.000Z").getTime();
    const keepUntil = base + 3 * 24 * 60 * 60 * 1000;
    const soonerOffer = inquiryQuote("draft", {
      createdAt: new Date(base).toISOString(),
      expiresAt: new Date(base + 36 * 60 * 60 * 1000).toISOString(),
    });
    assert.equal(quoteExpiryDeadline(soonerOffer)!.getTime(), base + 36 * 60 * 60 * 1000);
    const laterOffer = inquiryQuote("draft", {
      createdAt: new Date(base).toISOString(),
      expiresAt: new Date(keepUntil + 86_400_000).toISOString(),
    });
    assert.equal(quoteExpiryDeadline(laterOffer)!.getTime(), keepUntil);
    assert.equal(
      quoteExpiryDeadline(inquiryQuote("draft", { expiresAt: "not-a-date" }))!.getTime(),
      keepUntil,
    );
    assert.equal(
      quoteExpiryDeadline(
        inquiryQuote("sent", { createdAt: null, expiresAt: new Date(keepUntil).toISOString() }),
      )!.getTime(),
      keepUntil,
    );

    const open = inquiryQuote("sent", {
      createdAt: new Date(base).toISOString(),
      expiresAt: new Date(keepUntil).toISOString(),
    });
    assert.equal(primaryQuoteAction(open, keepUntil - 1), "book");
    assert.equal(primaryQuoteAction(open, keepUntil), null);
    assert.equal(remainingLabel(1, "ar"), "يتبقى دقيقة");
    assert.equal(remainingLabel(2 * 60_000, "ar"), "يتبقى دقيقتان");
    assert.equal(remainingLabel(2 * 3_600_000, "ar"), "يتبقى ساعتان");
    assert.equal(remainingLabel(2 * 86_400_000 + 2 * 3_600_000, "ar"), "يتبقى يومان و ساعتان");
    assert.equal(remainingLabel(3 * 86_400_000, "ar"), "يتبقى 3 أيام");
    assert.equal(remainingLabel(11 * 86_400_000, "ar"), "يتبقى 11 يوم");
    assert.equal(remainingLabel(11 * 60_000, "ar"), "يتبقى 11 دقيقة");
  });
});
