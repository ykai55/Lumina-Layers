import {
  AxiosError,
  AxiosHeaders,
  CanceledError,
  type AxiosAdapter,
  type AxiosResponse,
  type InternalAxiosRequestConfig,
} from "axios";

import { localBackendClient, type LocalBackendResponse } from "./localBackendClient";

const API_FILE_URL = /^\/api\/files\/[^?#]+/;

function splitRequestUrl(config: InternalAxiosRequestConfig): { path: string; query: string } {
  const rawUrl = config.url ?? "";
  const baseUrl = config.baseURL ?? "";
  let target: string;
  if (/^[a-z][a-z0-9+.-]*:/i.test(rawUrl)) {
    target = rawUrl;
  } else {
    target = baseUrl
      ? `${baseUrl.replace(/\/+$/, "")}/${rawUrl.replace(/^\/+/, "")}`
      : rawUrl;
  }
  const parsed = new URL(target.startsWith("/") ? target : `/${target}`, "http://local");
  const params = new URLSearchParams(parsed.search);
  for (const [name, value] of Object.entries(config.params ?? {})) {
    if (value === null || value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) params.append(name, String(item));
    } else if (typeof value === "object") {
      params.append(name, JSON.stringify(value));
    } else {
      params.append(name, String(value));
    }
  }
  return {
    path: parsed.pathname.startsWith("/api/") || parsed.pathname === "/api"
      ? parsed.pathname
      : `/api${parsed.pathname.startsWith("/") ? "" : "/"}${parsed.pathname}`,
    query: params.toString(),
  };
}

function requestHeaders(config: InternalAxiosRequestConfig): [string, string][] {
  const headers = config.headers as unknown as {
    toJSON?: () => Record<string, unknown>;
  };
  const source =
    headers && typeof headers.toJSON === "function"
      ? headers.toJSON()
      : (config.headers as unknown as Record<string, unknown>);
  const result: [string, string][] = [];
  for (const [rawName, rawValue] of Object.entries(source ?? {})) {
    if (rawValue === null || rawValue === undefined) continue;
    const name = rawName.toLowerCase();
    if (["host", "connection", "accept-encoding", "user-agent"].includes(name)) continue;
    const value = Array.isArray(rawValue) ? rawValue.join(", ") : String(rawValue);
    result.push([name, value]);
  }
  return result;
}

function isFormData(value: unknown): value is FormData {
  return typeof FormData !== "undefined" && value instanceof FormData;
}

function isBlob(value: unknown): value is Blob {
  return typeof Blob !== "undefined" && value instanceof Blob;
}

function bytesOf(value: ArrayBuffer | ArrayBufferView): ArrayBuffer {
  if (value instanceof ArrayBuffer) return value;
  return value.buffer.slice(
    value.byteOffset,
    value.byteOffset + value.byteLength,
  ) as ArrayBuffer;
}

async function encodeBody(
  data: unknown,
): Promise<{
  body?: ArrayBuffer;
  fields?: [string, string][];
  files?: { field: string; filename: string; contentType: string; data: ArrayBuffer }[];
}> {
  if (data === null || data === undefined) return {};
  if (isFormData(data)) {
    const fields: [string, string][] = [];
    const files: { field: string; filename: string; contentType: string; data: ArrayBuffer }[] = [];
    for (const [field, value] of data.entries()) {
      if (isBlob(value)) {
        files.push({
          field,
          filename: isFile(value) ? value.name : field,
          contentType: value.type || "application/octet-stream",
          data: await value.arrayBuffer(),
        });
      } else {
        fields.push([field, String(value)]);
      }
    }
    return { fields, files };
  }
  if (typeof data === "string") {
    return { body: new TextEncoder().encode(data).buffer };
  }
  if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
    return { body: bytesOf(data) };
  }
  if (typeof URLSearchParams !== "undefined" && data instanceof URLSearchParams) {
    return { body: new TextEncoder().encode(data.toString()).buffer };
  }
  return { body: new TextEncoder().encode(JSON.stringify(data)).buffer };
}

function isFile(value: Blob): value is File {
  return typeof File !== "undefined" && value instanceof File;
}

function parseBody(
  response: LocalBackendResponse,
  responseType: string | undefined,
): unknown {
  const headers = new AxiosHeaders();
  for (const [name, value] of response.headers) headers.set(name, value);
  const contentType = headers.get("content-type");
  if (responseType === "arraybuffer") return response.body;
  if (responseType === "blob") {
    return new Blob([response.body], {
      type: typeof contentType === "string" ? contentType : undefined,
    });
  }
  const text = new TextDecoder().decode(response.body);
  if (responseType === "text") return text;
  if (responseType === "json") {
    return text ? JSON.parse(text) : null;
  }
  if (typeof contentType === "string" && contentType.toLowerCase().includes("json")) {
    return text ? JSON.parse(text) : null;
  }
  return text;
}

async function rewriteFileUrls(value: unknown): Promise<unknown> {
  if (typeof value === "string") {
    if (!API_FILE_URL.test(value)) return value;
    const parsed = new URL(value, "http://local");
    const path = parsed.pathname;
    if (parsed.search) {
      return localBackendClient.fileUrl(`${path}?${parsed.search.slice(1)}`);
    }
    return localBackendClient.fileUrl(path);
  }
  if (Array.isArray(value)) {
    return Promise.all(value.map((item) => rewriteFileUrls(item)));
  }
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    const entries = await Promise.all(
      Object.entries(value).map(async ([key, item]) => [key, await rewriteFileUrls(item)] as const),
    );
    return Object.fromEntries(entries);
  }
  return value;
}

function detailMessage(data: unknown, status: number): string {
  if (data && typeof data === "object" && "detail" in data) {
    const detail = (data as { detail?: unknown }).detail;
    if (typeof detail === "string" && detail.trim()) return detail;
    if (Array.isArray(detail)) {
      return detail
        .map((item) => (item && typeof item === "object" && "msg" in item ? String(item.msg) : ""))
        .filter(Boolean)
        .join("; ") || `Request failed with status code ${status}`;
    }
  }
  return `Request failed with status code ${status}`;
}

/**
 * Axios adapter that sends the existing API client calls to the local ASGI app.
 * The URL, method, headers, multipart fields/files and response shape match the
 * server path, so stores and pages do not branch per feature.
 */
export function createLocalBackendAdapter(): AxiosAdapter {
  return async (config: InternalAxiosRequestConfig): Promise<AxiosResponse> => {
    if (config.signal?.aborted) {
      throw new CanceledError(undefined, config);
    }
    const { path, query } = splitRequestUrl(config);
    const encoded = await encodeBody(config.data);
    const response = await localBackendClient.request({
      method: (config.method ?? "get").toUpperCase(),
      path,
      query,
      headers: requestHeaders(config),
      ...encoded,
    });
    if (response.traceback) {
      console.error("[local-backend] route error", response.traceback);
    }
    const headers = new AxiosHeaders();
    for (const [name, value] of response.headers) headers.set(name, value);
    const data = await rewriteFileUrls(parseBody(response, config.responseType));
    const axiosResponse: AxiosResponse = {
      data,
      status: response.status,
      statusText: "",
      headers,
      config,
      request: {},
    };
    const status = response.status;
    const accepted = config.validateStatus
      ? config.validateStatus(status)
      : status >= 200 && status < 300;
    if (!accepted) {
      throw new AxiosError(
        detailMessage(data, status),
        status >= 500 ? AxiosError.ERR_BAD_RESPONSE : AxiosError.ERR_BAD_REQUEST,
        config,
        {},
        axiosResponse,
      );
    }
    config.onDownloadProgress?.({
      loaded: response.bodyLength,
      total: response.bodyLength,
      bytes: response.bodyLength,
      lengthComputable: true,
    });
    return axiosResponse;
  };
}
