import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useResource } from "./useResource";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

afterEach(() => {
  cleanup();
});

describe("useResource", () => {
  it("keeps the newest response when a superseded request resolves last", async () => {
    const requests = new Map([["first", deferred<string>()], ["second", deferred<string>()]]);
    const { result, rerender } = renderHook(({ key }) => useResource(() => requests.get(key)!.promise, [key]), { initialProps: { key: "first" } });

    rerender({ key: "second" });
    await act(async () => requests.get("second")!.resolve("second result"));
    await act(async () => requests.get("first")!.resolve("first result"));

    expect(result.current.data).toBe("second result");
    expect(result.current.loading).toBe(false);
  });

  it("ignores a superseded failure and stays loading until the current request settles", async () => {
    const requests = new Map([["first", deferred<string>()], ["second", deferred<string>()]]);
    const { result, rerender } = renderHook(({ key }) => useResource(() => requests.get(key)!.promise, [key]), { initialProps: { key: "first" } });

    rerender({ key: "second" });
    await act(async () => requests.get("first")!.reject(new Error("first failed")));

    expect(result.current.error).toBeNull();
    expect(result.current.loading).toBe(true);

    await act(async () => requests.get("second")!.resolve("second result"));
    await waitFor(() => expect(result.current.data).toBe("second result"));
    expect(result.current.error).toBeNull();
  });
});
