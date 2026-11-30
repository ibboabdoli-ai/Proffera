import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { PublicBusinessTrackedLink, sessionKey } from "@/components/public-business/public-business-tracking";

describe("public-business session key", () => {
  let items: Map<string, string>;
  let nextByte: number;
  let fillBytes: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    items = new Map<string, string>();
    nextByte = 171;
    fillBytes = vi.fn((bytes: Uint8Array) => { bytes.fill(nextByte); return bytes; });
    vi.stubGlobal("window", {
      crypto: {
        randomUUID: undefined,
        getRandomValues: fillBytes,
      },
      sessionStorage: {
        getItem: (key: string) => items.get(key) ?? null,
        setItem: (key: string, value: string) => { items.set(key, value); },
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("uses fresh secure random bytes for separate sessions", () => {
    expect(sessionKey()).toBe("ab".repeat(16));
    items.clear();
    nextByte = 205;
    expect(sessionKey()).toBe("cd".repeat(16));
    expect(fillBytes).toHaveBeenCalledTimes(2);
  });

  it("returns empty when secure random generation is unavailable", () => {
    Object.assign(window, { crypto: {} });
    expect(sessionKey()).toBe("");
  });

  it("does not send an event when secure random generation is unavailable", () => {
    Object.assign(window, { crypto: {} });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const link = PublicBusinessTrackedLink({
      workspaceId: "workspace-test",
      eventKey: "book_clicked",
      href: "#booking",
      children: "Book",
    });
    (link.props.onClick as () => void)();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not track when reading session storage fails", () => {
    window.sessionStorage.getItem = vi.fn(() => { throw new Error("storage blocked"); });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    expect(sessionKey()).toBe("");
    const link = PublicBusinessTrackedLink({ workspaceId: "workspace-test", eventKey: "book_clicked", href: "#booking", children: "Book" });
    (link.props.onClick as () => void)();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not track when writing session storage fails", () => {
    window.sessionStorage.setItem = vi.fn(() => { throw new Error("storage blocked"); });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    expect(sessionKey()).toBe("");
    const link = PublicBusinessTrackedLink({ workspaceId: "workspace-test", eventKey: "book_clicked", href: "#booking", children: "Book" });
    (link.props.onClick as () => void)();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
