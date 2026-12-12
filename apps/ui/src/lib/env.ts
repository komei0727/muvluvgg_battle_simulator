export interface ApiBaseUrlSuccess {
  readonly ok: true;
  readonly url: string;
}

export interface ApiBaseUrlFailure {
  readonly ok: false;
  readonly reason: "INVALID_URL" | "NOT_HTTPS";
}

export type ApiBaseUrlResult = ApiBaseUrlSuccess | ApiBaseUrlFailure;

export interface ResolveApiBaseUrlOptions {
  readonly requireHttps: boolean;
}

// The served image reaches the API on the same origin (`/api/v1/*`), so an
// unset value means "same origin" and resolves to an empty prefix. An
// explicit value (dev server, E2E mock origin) must still be a well-formed
// URL, and HTTPS in production, rather than sending traffic to an
// unintended origin.
export function resolveApiBaseUrl(
  rawValue: string | undefined,
  options: ResolveApiBaseUrlOptions,
): ApiBaseUrlResult {
  const trimmed = rawValue?.trim();
  if (!trimmed) {
    return { ok: true, url: "" };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: "INVALID_URL" };
  }

  if (options.requireHttps && parsed.protocol !== "https:") {
    return { ok: false, reason: "NOT_HTTPS" };
  }

  const normalized = trimmed.replace(/\/+$/, "");
  return { ok: true, url: normalized };
}
