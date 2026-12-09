import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MockFlightProvider } from "@watesly-travel/provider-sdk";
import { BookingsService } from "./bookings.service";

type Row = Record<string, unknown> & { id: string; createdAt: Date };

class MemoryDb {
  private seq = 1;
  readonly rows: Record<string, Row[]> = {
    travelInquiry: [],
    quote: [],
    quoteItem: [],
    bookingRequest: [],
    booking: [],
    contact: [],
    pricingRule: [],
    auditLog: [],
  };
  readonly replies: string[] = [];

  private nextId() {
    this.seq += 1;
    return `mem-${this.seq}`;
  }

  private insert(table: string, data: Record<string, unknown>) {
    const row = {
      id: this.nextId(),
      createdAt: new Date(),
      ...data,
    } as Row;
    this.rows[table]!.push(row);
    return row;
  }

  private matches(row: Row, where?: Record<string, unknown>) {
    if (!where) return true;
    return Object.entries(where).every(([key, value]) => {
      if (key === "organizationId_waId") {
        const compound = value as { organizationId: string; waId: string };
        return row.organizationId === compound.organizationId && row.waId === compound.waId;
      }
      return row[key] === value;
    });
  }

  private itemsFor(quoteId: string) {
    return this.rows.quoteItem!
      .filter((item) => item.quoteId === quoteId)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  }

  readonly travelInquiry = {
    create: async ({ data }: { data: Record<string, unknown> }) => this.insert("travelInquiry", data),
  };

  readonly quote = {
    create: async ({
      data,
      include,
    }: {
      data: Record<string, unknown>;
      include?: { items?: boolean };
    }) => {
      const nested = data.items as { create?: Array<Record<string, unknown>> } | undefined;
      const quoteData = { ...data };
      delete quoteData.items;
      const quote = this.insert("quote", quoteData);
      for (const item of nested?.create || []) {
        this.insert("quoteItem", { ...item, quoteId: quote.id });
      }
      return include?.items ? { ...quote, items: this.itemsFor(quote.id) } : quote;
    },
    findFirst: async ({
      where,
      include,
    }: {
      where: Record<string, unknown>;
      include?: { items?: boolean | { orderBy?: unknown } };
    }) => {
      const quote = this.rows.quote!.find((row) => this.matches(row, where));
      if (!quote) return null;
      if (!include?.items) return quote;
      return { ...quote, items: this.itemsFor(quote.id) };
    },
    update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      const quote = this.rows.quote!.find((row) => row.id === where.id);
      if (!quote) throw new Error("quote missing");
      Object.assign(quote, data);
      return quote;
    },
  };

  readonly bookingRequest = {
    findFirst: async ({ where }: { where: Record<string, unknown> }) =>
      [...this.rows.bookingRequest!].reverse().find((row) => this.matches(row, where)) || null,
    create: async ({ data }: { data: Record<string, unknown> }) => this.insert("bookingRequest", data),
    update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      const row = this.rows.bookingRequest!.find((item) => item.id === where.id);
      if (!row) throw new Error("request missing");
      Object.assign(row, data);
      return row;
    },
  };

  readonly booking = {
    create: async ({ data }: { data: Record<string, unknown> }) => this.insert("booking", data),
    findFirst: async ({ where }: { where: Record<string, unknown> }) =>
      this.rows.booking!.find((row) => this.matches(row, where)) || null,
    update: async ({
      where,
      data,
      include,
    }: {
      where: { id: string };
      data: Record<string, unknown>;
      include?: { quote?: { include?: { items?: boolean } }; bookingRequest?: boolean; payments?: boolean };
    }) => {
      const row = this.rows.booking!.find((item) => item.id === where.id);
      if (!row) throw new Error("booking missing");
      Object.assign(row, data);
      const quote = this.rows.quote!.find((item) => item.id === row.quoteId);
      return {
        ...row,
        quote: quote ? { ...quote, items: this.itemsFor(quote.id) } : null,
        bookingRequest: include?.bookingRequest
          ? this.rows.bookingRequest!.find((item) => item.id === row.bookingRequestId) || null
          : undefined,
        payments: include?.payments ? [] : undefined,
      };
    },
  };

  readonly contact = {
    upsert: async ({
      where,
      update,
      create,
    }: {
      where: { organizationId_waId: { organizationId: string; waId: string } };
      update: Record<string, unknown>;
      create: Record<string, unknown>;
    }) => {
      const existing = this.rows.contact!.find((row) => this.matches(row, where));
      if (existing) {
        Object.assign(existing, update);
        return existing;
      }
      return this.insert("contact", create);
    },
  };

  readonly pricingRule = {
    findMany: async () => [],
  };

  readonly auditLog = {
    create: async ({ data }: { data: Record<string, unknown> }) => this.insert("auditLog", data),
  };
}

describe("inquiry to quote to booking", () => {
  it("keeps the customer, route, currency, and sell price through a mock provider", async () => {
    const provider = new MockFlightProvider();
    const offers = await provider.searchFlights({
      origin: "KWI",
      destination: "DXB",
      departDate: "2026-12-20",
      adults: 1,
      currency: "KWD",
    });
    const offer = offers.find(
      (row) => !/PRICE-CHANGE|SOLD-OUT|PROVIDER-FAIL/.test(row.providerOfferRef),
    );
    assert.ok(offer, "mock provider returned a bookable offer");
    assert.equal(offer.providerKey, "mock");
    assert.equal(offer.currency, "KWD");

    const sellAmount = offer.costAmountMinor + 5_500;
    const db = new MemoryDb();
    const audit = {
      log: async (input: { action: string }) => {
        await db.auditLog.create({ data: { action: input.action } });
      },
    };
    const pipeline = {
      replyToConversation: async () => {
        db.replies.push("sent");
        throw new Error("customer message must not be sent");
      },
    };
    const service = new BookingsService(db as never, audit as never, pipeline as never);
    const organizationId = "org-fixture";

    const drafted = await service.createFromDraft({
      organizationId,
      canManagePayments: false,
      serviceType: "flight",
      offer: {
        description: offer.description,
        sellAmountMinor: sellAmount,
        currency: offer.currency,
        providerKey: offer.providerKey,
        providerOfferRef: offer.providerOfferRef,
        details: { ...(offer.raw || {}), costAmountMinor: offer.costAmountMinor },
      },
      verifiedPricing: {
        costAmountMinor: offer.costAmountMinor,
        sellAmountMinor: sellAmount,
      },
      route: { origin: "KWI", destination: "DXB", departDate: "2026-12-20" },
      adults: 1,
      travelers: [{ firstName: "نورة", lastName: "العلي" }],
      contact: { email: "noura@example.com", phone: "96550001122" },
    });

    const inquiry = db.rows.travelInquiry![0];
    const quote = db.rows.quote![0];
    const item = db.rows.quoteItem![0];
    const contact = db.rows.contact![0];
    assert.equal(inquiry?.origin, "KWI");
    assert.equal(inquiry?.destination, "DXB");
    assert.equal(quote?.inquiryId, inquiry?.id);
    assert.equal(quote?.currency, "KWD");
    assert.equal(quote?.totalSellAmount, sellAmount);
    assert.equal(item?.providerKey, "mock");
    assert.equal(item?.sellAmount, sellAmount);
    assert.equal(contact?.name, "نورة العلي");
    assert.equal(contact?.waId, "96550001122");
    assert.equal(quote?.contactId, contact?.id);
    assert.equal(drafted.booking.totalSellAmount, sellAmount);
    assert.equal(drafted.payment, null);
    const draftDetails = drafted.booking.passengerDetails as { route?: { origin?: string } };
    assert.equal(draftDetails.route?.origin, "KWI");

    const booked = await service.createFromQuote({
      organizationId,
      quoteId: String(quote?.id),
      notifyCustomer: false,
      selectedItemId: String(item?.id),
    });

    assert.equal(booked.status, "ready");
    assert.equal(booked.booking.quoteId, quote?.id);
    assert.equal(booked.booking.totalSellAmount, sellAmount);
    assert.equal(booked.booking.totalCostAmount, offer.costAmountMinor);
    assert.equal(quote?.totalSellAmount, sellAmount);
    assert.equal(quote?.currency, "KWD");
    assert.equal(quote?.status, "accepted");
    assert.deepEqual(db.replies, []);
    assert.ok(db.rows.auditLog!.some((row) => row.action === "quotes.revalidate"));
    assert.equal(db.rows.booking!.length, 2);
  });
});
