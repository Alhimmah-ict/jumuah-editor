// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Label } from "../../src/renderer/screens/Label";

const PID = "a".repeat(32);
const AID = "b".repeat(32);
const PROJECTS = [{ project_id: PID, friday_date: "2026-12-04", artifacts: [{ artifact_id: AID, kind: "source" }] }];

type Invoke = (channel: string, args: unknown) => Promise<unknown>;
let calls: string[];
let saveError: string | null;
let labelGet: unknown;

beforeEach(() => {
  calls = [];
  saveError = null;
  labelGet = { friday: "2026-12-04", split: "dev", label: null, proposal: null };
  const invoke: Invoke = (channel) => {
    calls.push(channel);
    switch (channel) {
      case "projects.list":
        return Promise.resolve(PROJECTS);
      case "media.url":
        return Promise.resolve(`jmedia://media/${PID}/${AID}`);
      case "labels.get":
        return Promise.resolve(labelGet);
      case "labels.save":
        return saveError ? Promise.reject(new Error(saveError)) : Promise.resolve({ label: {} });
      default:
        return Promise.reject(new Error(`unexpected channel ${channel}`));
    }
  };
  (window as unknown as { jumuah: unknown }).jumuah = { invoke: vi.fn(invoke), on: vi.fn() };
});
afterEach(cleanup);

const setTime = (t: number) => {
  const v = document.querySelector("video") as HTMLVideoElement;
  Object.defineProperty(v, "currentTime", { value: t, writable: true, configurable: true });
  return v;
};

describe("Label view", () => {
  it("heldout label view never requests proposal", async () => {
    // Even a misbehaving engine that sends a proposal for a heldout Friday must not reach the screen.
    labelGet = { friday: "2026-12-04", split: "heldout", label: null, proposal: { p1_start: 12.3456 } };
    render(<Label projectId={PID} />);
    await screen.findByText(/held out for testing/);
    expect(calls.filter((c) => /propos/i.test(c))).toEqual([]);
    expect(calls.sort()).toEqual(["labels.get", "media.url", "projects.list"]);
    expect(screen.queryByText(/12\.3456/)).toBeNull();
    expect(screen.queryByRole("region", { name: "Proposal" })).toBeNull();
  });

  it("dev label view does show a proposal (so the blind test can fail)", async () => {
    labelGet = { friday: "2026-12-04", split: "dev", label: null, proposal: { p1_start: 12.3456 } };
    render(<Label projectId={PID} />);
    expect(await screen.findByRole("region", { name: "Proposal" })).toBeTruthy();
    expect(screen.getByText(/12\.3456/)).toBeTruthy();
  });

  it("plays the source via jmedia and marks the video's current time", async () => {
    render(<Label projectId={PID} />);
    await waitFor(() => expect(document.querySelector("video")?.getAttribute("src")).toBe(`jmedia://media/${PID}/${AID}`));
    setTime(12.5);
    fireEvent.click(screen.getByRole("button", { name: "Imam seated" }));
    expect(screen.getByLabelText("Imam seated time").textContent).toBe("12.50 s");
    fireEvent.click(screen.getByRole("button", { name: "Imam seated +0.5 s" }));
    expect(screen.getByLabelText("Imam seated time").textContent).toBe("13.00 s");
    fireEvent.click(screen.getByRole("button", { name: "Imam seated -1 s" }));
    expect(screen.getByLabelText("Imam seated time").textContent).toBe("12.00 s");
    for (const name of ["First word of opening", "Starts standing", "Last word of du'a"]) {
      expect(screen.getByRole("button", { name })).toBeTruthy();
    }
  });

  it("saves marked events with the chosen variant and shows validation errors as text", async () => {
    render(<Label projectId={PID} />);
    await screen.findByLabelText("Source recording");
    setTime(5);
    fireEvent.click(screen.getByRole("button", { name: "First word of opening" }));
    fireEvent.change(screen.getByLabelText("Variant"), { target: { value: "guest_single_language" } });
    saveError = "events out of order";
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert")).textContent).toBe("events out of order");
    saveError = null;
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Saved.");
    const invoke = (window as unknown as { jumuah: { invoke: ReturnType<typeof vi.fn> } }).jumuah.invoke;
    const save = invoke.mock.calls.filter((c) => c[0] === "labels.save").at(-1)?.[1] as Record<string, unknown>;
    expect(save).toMatchObject({
      projectId: PID,
      variant: "guest_single_language",
      events: { open_first_word: 5, seated: null, stand_start: null, dua_last_word: null },
    });
  });
});
