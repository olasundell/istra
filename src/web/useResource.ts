import { useCallback, useEffect, useRef, useState } from "react";

export interface ResourceState<T> {
  data: T | null;
  error: Error | null;
  loading: boolean;
  reload: () => Promise<void>;
}

export function useResource<T>(loader: () => Promise<T>, dependencies: readonly unknown[]): ResourceState<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [loading, setLoading] = useState(true);
  // Responses can settle out of order; only the most recent request may update state.
  const latestRequest = useRef(0);

  const reload = useCallback(async () => {
    const request = ++latestRequest.current;
    setLoading(true);
    setError(null);
    try {
      const next = await loader();
      if (request === latestRequest.current) setData(next);
    } catch (cause) {
      if (request === latestRequest.current) setError(cause instanceof Error ? cause : new Error("Something went wrong"));
    } finally {
      if (request === latestRequest.current) setLoading(false);
    }
    // The caller controls loader invalidation through the primitive dependency list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, dependencies);

  useEffect(() => {
    void reload();
    return () => {
      latestRequest.current += 1;
    };
  }, [reload]);

  return { data, error, loading, reload };
}
