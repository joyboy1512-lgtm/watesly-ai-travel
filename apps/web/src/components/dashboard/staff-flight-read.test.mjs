import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatStaffMinutes, itineraryKey, readStaffFlight, recommendScore } from "./staff-flight-read.ts";

describe("readStaffFlight", () => {
  it("reads supplier segments, bags, and conditions without inventing missing fields", () => {
    const facts = readStaffFlight({
      provider: "duffel",
      mode: "test",
      airline: "Kuwait Airways",
      airlineAr: "الخطوط الكويتية",
      airlineCode: "KU",
      cabin: "economy",
      fareBrand: "Economy Flex",
      durationMinutes: 150,
      stops: 0,
      segments: [
        {
          from: "KWI",
          to: "DXB",
          departAt: "2027-01-09T08:54:00",
          arriveAt: "2027-01-09T11:24:00",
          flightNumber: "KU671",
          airline: "Kuwait Airways",
          airlineCode: "KU",
          aircraft: "Airbus A320",
        },
      ],
      offer: {
        conditions: {
          refund_before_departure: { allowed: false },
          change_before_departure: {
            allowed: true,
            penalty_amount: "15.000",
            penalty_currency: "KWD",
          },
        },
        slices: [
          {
            segments: [
              {
                passengers: [
                  {
                    cabin_class: "economy",
                    fare_basis_code: "YFLEX",
                    baggages: [
                      { type: "carry_on", quantity: 1 },
                      { type: "checked", quantity: 1 },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    });

    assert.equal(facts.airline, "الخطوط الكويتية");
    assert.equal(facts.connection, "Aggregator");
    assert.equal(facts.fareBrand, "Economy Flex");
    assert.equal(facts.segments[0]?.aircraft, "Airbus A320");
    assert.equal(facts.segments[0]?.bags?.carryOn, 1);
    assert.equal(facts.segments[0]?.bags?.checked, 1);
    assert.equal(facts.segments[0]?.fareBasis, "YFLEX");
    assert.equal(facts.change.state, "yes");
    assert.equal(facts.change.penalty, "15.000");
    assert.equal(facts.refund.state, "no");
    assert.equal(facts.seats, undefined);
  });

  it("leaves unknown supplier fields unknown", () => {
    const facts = readStaffFlight({});
    assert.equal(facts.change.state, "unknown");
    assert.equal(facts.refund.state, "unknown");
    assert.equal(facts.fareBrand, undefined);
    assert.equal(facts.connection, undefined);
    assert.equal(facts.segments.length, 0);
  });

  it("does not use profit in the recommended score", () => {
    const cheapLong = recommendScore(10000, 400, 1);
    const dearShort = recommendScore(18000, 90, 0);
    assert.ok(cheapLong > 10000);
    assert.ok(dearShort < cheapLong);
    assert.equal(
      itineraryKey(
        readStaffFlight({
          segments: [{ from: "KWI", to: "DXB", flightNumber: "KU1", departAt: "2027-01-09T08:00:00" }],
        }),
      ),
      "KU1|2027-01-09T08:00:00|KWI|DXB",
    );
  });

  it("keeps Arabic hours before minutes inside one direction run", () => {
    assert.equal(formatStaffMinutes(103, "ar"), "\u20661س 43د\u2069");
    assert.equal(formatStaffMinutes(43, "ar"), "\u206643د\u2069");
  });
});
