import { describe, it, expect } from "vitest";
import { blockReason, type ObsStatus } from "../../src/main/guard/schedule";

const idle: ObsStatus = { configured: true, connected: true, streaming: false, recording: false };
const none: ObsStatus = { configured: false, connected: false, streaming: false, recording: false };

describe("blockReason", () => {
  const tue = new Date("2026-12-01T12:00:00Z");
  it("blocks when streaming", () => {
    expect(blockReason(tue, { ...idle, streaming: true })).toBe("obs_active");
  });
  it("blocks when recording", () => {
    expect(blockReason(tue, { ...idle, recording: true })).toBe("obs_active");
  });
  it("configured but unreachable -> obs_unknown", () => {
    expect(blockReason(tue, { ...idle, connected: false })).toBe("obs_unknown");
  });
  it("not configured, Tuesday -> null", () => {
    expect(blockReason(tue, none)).toBeNull();
  });
  it("2026-12-04T11:00:00Z (Fri 12:00 CET) -> friday_window", () => {
    expect(blockReason(new Date("2026-12-04T11:00:00Z"), none)).toBe("friday_window");
  });
  it("Friday 16:00 local -> null", () => {
    expect(blockReason(new Date("2026-12-04T15:00:00Z"), none)).toBeNull();
  });
  it("2027-03-26T10:30:00Z (11:30 CET) blocked", () => {
    expect(blockReason(new Date("2027-03-26T10:30:00Z"), none)).toBe("friday_window");
  });
  it("2027-04-02T09:30:00Z (11:30 CEST) blocked", () => {
    expect(blockReason(new Date("2027-04-02T09:30:00Z"), none)).toBe("friday_window");
  });
  it("2027-04-02T08:59:00Z (10:59 CEST) -> null", () => {
    expect(blockReason(new Date("2027-04-02T08:59:00Z"), none)).toBeNull();
  });
  it("Thursday -> null", () => {
    expect(blockReason(new Date("2026-12-03T12:00:00Z"), none)).toBeNull();
  });
  it("obs_active wins over friday_window", () => {
    expect(blockReason(new Date("2026-12-04T11:00:00Z"), { ...idle, streaming: true })).toBe("obs_active");
  });
  it("is independent of the machine timezone", () => {
    const prev = process.env.TZ;
    process.env.TZ = "UTC";
    try {
      expect(blockReason(new Date("2027-04-02T08:59:00Z"), none)).toBeNull();
      expect(blockReason(new Date("2027-04-02T09:00:00Z"), none)).toBe("friday_window");
    } finally {
      if (prev === undefined) delete process.env.TZ;
      else process.env.TZ = prev;
    }
  });
});
