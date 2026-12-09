import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assistantNextLabel,
  bookingNextAction,
  conversationNextLabel,
  formatDeskStamp,
  inquiryNextLabel,
  kuwaitDayKey,
} from "./sales-desk";

describe("sales desk", () => {
  it("points a hold at issue and an unpaid issued booking at payment", () => {
    assert.equal(bookingNextAction("on_hold", 0), "issue");
    assert.equal(bookingNextAction("draft", 10), "issue");
    assert.equal(bookingNextAction("issued", 1), "pay");
    assert.equal(bookingNextAction("completed", 500), "pay");
    assert.equal(bookingNextAction("issued", 0), "open");
    assert.equal(bookingNextAction("cancelled", 20), "open");
  });

  it("names the next step for an inquiry, a conversation, and the assistant", () => {
    assert.equal(inquiryNextLabel("new"), "ابحث عن عرض");
    assert.equal(inquiryNextLabel("quoted"), "راجع العرض");
    assert.equal(inquiryNextLabel("booked"), "افتح الحجز");
    assert.equal(conversationNextLabel({ status: "open", lastDirection: "inbound" }), "رد على العميل");
    assert.equal(conversationNextLabel({ status: "closed", lastDirection: "inbound" }), "مغلقة");
    assert.equal(assistantNextLabel({ waitingReply: true }), "رد على العميل");
    assert.equal(assistantNextLabel({ status: "handed_off" }), "راجع التحويل");
    assert.equal(assistantNextLabel({ exhausted: true, waitingReply: true }), "أعد الرصيد");
  });

  it("shows booking timestamps in Kuwait", () => {
    const stamp = new Date("2026-12-08T21:30:00.000Z");
    assert.equal(kuwaitDayKey(stamp), "2026-12-09");
    assert.match(formatDeskStamp(stamp), /9 ديسمبر 2026/);
    assert.match(formatDeskStamp(stamp), /12:30/);
  });
});
