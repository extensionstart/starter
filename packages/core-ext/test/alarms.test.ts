import { describe, expect, it } from "vitest";
import { defineAlarm } from "../src/alarms";
import { chromeMock } from "../src/testing/setup";

let alarmId = 0;
const nextName = () => `alarm-${++alarmId}`;

describe("defineAlarm", () => {
  it("creates the alarm and dispatches onAlarm to the right handler", async () => {
    const name = nextName();
    const fired: string[] = [];
    defineAlarm(name, { periodInMinutes: 1 }, (alarm) => {
      fired.push(alarm.name);
    });
    await new Promise((r) => setTimeout(r, 0));

    expect(chromeMock.alarms.has(name)).toBe(true);
    chromeMock.fireAlarm(name);
    expect(fired).toEqual([name]);
  });

  it("keeps an alarm that already exists (a worker restart doesn't reschedule it)", async () => {
    const name = nextName();
    const existing = { name, scheduledTime: 42, periodInMinutes: 5 };
    chromeMock.alarms.set(name, existing);
    defineAlarm(name, { periodInMinutes: 5 }, () => {});
    await new Promise((r) => setTimeout(r, 0));
    expect(chromeMock.alarms.get(name)).toBe(existing);
  });
});
