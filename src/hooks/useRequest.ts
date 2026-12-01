import { useCallback, useEffect, useRef, useState } from "react";

export interface RequestError {
  message: string;
  status: number;
  code?: string;
  details?: unknown;
}

export interface UseRequestOptions {
  requiresAuth?: boolean;
  cache?: boolean;
  immediate?: boolean;
}

export interface ExecuteOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  headers?: HeadersInit;
  force?: boolean;
}

const requestCache = new Map<string, { data: unknown; updatedAt: number }>();

function apiUrl(endpoint: string) {
  const baseUrl = import.meta.env.VITE_API_BASE_URL?.replace(/\/$/, "") ?? "";
  return `${baseUrl}${endpoint.startsWith("/") ? endpoint : `/${endpoint}`}`;
}

function cacheKey(endpoint: string, requiresAuth: boolean) {
  return `${requiresAuth ? "private" : "public"}:${endpoint}`;
}

function toRequestError(value: unknown, status: number): RequestError {
  if (value && typeof value === "object") {
    const body = value as {
      error?: { message?: unknown; code?: unknown; details?: unknown };
      message?: unknown;
      code?: unknown;
      details?: unknown;
    };
    const error = body.error ?? body;
    return {
      message: typeof error.message === "string" ? error.message : "The request failed.",
      status,
      ...(typeof error.code === "string" ? { code: error.code } : {}),
      ...(error.details !== undefined ? { details: error.details } : {}),
    };
  }
  return { message: "The request failed.", status };
}

export function clearRequestCache() {
  requestCache.clear();
}

export function useRequest<T>(
  endpoint: string,
  options: UseRequestOptions = {},
) {
  const {
    requiresAuth = true,
    cache = false,
    immediate = true,
  } = options;
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(immediate);
  const [error, setError] = useState<RequestError | null>(null);
  const controllerRef = useRef<AbortController | null>(null);

  const execute = useCallback(
    async (request: ExecuteOptions = {}): Promise<T | null> => {
      const method = request.method ?? "GET";
      const key = cacheKey(endpoint, requiresAuth);
      const canCache = cache && method === "GET";

      const cached = canCache && !request.force ? requestCache.get(key) : undefined;
      if (cached) {
        const cachedData = cached.data as T;
        setData(cachedData);
        setError(null);
        if (Date.now() - cached.updatedAt < 30_000) {
          setLoading(false);
          return cachedData;
        }
      }

      controllerRef.current?.abort();
      const controller = new AbortController();
      controllerRef.current = controller;
      setLoading(true);
      setError(null);

      try {
        const headers = new Headers(request.headers);
        const isFormData = typeof FormData !== "undefined" && request.body instanceof FormData;
        let body: BodyInit | undefined;
        if (request.body !== undefined) {
          if (isFormData || typeof request.body === "string") {
            body = request.body as BodyInit;
          } else {
            headers.set("Content-Type", "application/json");
            body = JSON.stringify(request.body);
          }
        }

        const response = await fetch(apiUrl(endpoint), {
          method,
          headers,
          body,
          credentials: requiresAuth ? "include" : "omit",
          signal: controller.signal,
        });
        const text = await response.text();
        const payload = text ? JSON.parse(text) as T | { data?: T } : null;

        if (!response.ok) {
          const requestError = toRequestError(payload, response.status);
          setError(requestError);
          if (!cached) setData(null);
          return null;
        }

        const responseData = payload && typeof payload === "object" && "data" in payload
          ? payload.data ?? null
          : payload as T | null;
        if (canCache) requestCache.set(key, { data: responseData, updatedAt: Date.now() });
        if (method !== "GET") requestCache.clear();
        setData(responseData);
        setError(null);
        return responseData;
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === "AbortError") return null;
        const requestError: RequestError = {
          message: cause instanceof Error ? cause.message : "Unable to reach the server.",
          status: 0,
          code: "NETWORK_ERROR",
        };
        setError(requestError);
        if (!cached) setData(null);
        return null;
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    },
    [cache, endpoint, requiresAuth],
  );

  useEffect(() => {
    if (!immediate) {
      setLoading(false);
      return () => controllerRef.current?.abort();
    }
    void execute();
    return () => controllerRef.current?.abort();
  }, [execute, immediate]);

  return { data, loading, error, execute };
}
