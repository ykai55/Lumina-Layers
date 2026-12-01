import type { LocalBackendWorkerRequest } from "./localBackendWorker";

export type LocalBackendResponse = {
  status: number;
  headers: [string, string][];
  body: ArrayBuffer;
  bodyLength: number;
  durationMs: number;
  runtimeMs: number;
  error: string | null;
  traceback: string | null;
};

type PendingRequest = {
  resolve: (response: LocalBackendResponse) => void;
  reject: (error: Error) => void;
};

function nextRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `local-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

/**
 * One worker, one runtime. Requests are serialized because Pyodide is a single
 * Python interpreter; the backend still sees the same request shapes.
 */
export class LocalBackendClient {
  private worker: Worker | null = null;
  private pending = new Map<string, PendingRequest>();
  private bootError: Error | null = null;
  private fileUrls = new Map<string, Promise<string>>();

  private ensureWorker(): Worker {
    if (this.bootError) throw this.bootError;
    if (this.worker) return this.worker;
    try {
      this.worker = new Worker(new URL("./localBackendWorker.ts", import.meta.url), {
        type: "module",
        name: "lumina-local-backend",
      });
    } catch (error) {
      this.bootError = error instanceof Error ? error : new Error(String(error));
      throw this.bootError;
    }
    this.worker.onmessage = (event: MessageEvent) => this.handleMessage(event.data);
    this.worker.onerror = (event) => {
      const error = new Error(event.message || "Local backend worker failed");
      this.bootError = error;
      for (const pending of this.pending.values()) pending.reject(error);
      this.pending.clear();
    };
    return this.worker;
  }

  private handleMessage(raw: unknown): void {
    if (!raw || typeof raw !== "object") return;
    const message = raw as Record<string, unknown>;
    if (message.type === "progress") {
      console.debug("[local-backend]", message.text);
      return;
    }
    if (message.type === "ready") {
      console.info("[local-backend] ready", {
        bootMs: message.boot_ms,
        packageLoadMs: message.package_load_ms,
        appImportMs: message.app_import_ms,
        appArchiveBytes: message.app_archive_bytes,
        dataArchiveBytes: message.data_archive_bytes,
        dataFileCount: message.data_file_count,
      });
      return;
    }
    if (message.type !== "response" && message.type !== "error") return;
    const id = typeof message.id === "string" ? message.id : "";
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    if (message.type === "error") {
      if (typeof message.traceback === "string") {
        console.error("[local-backend]", message.traceback);
      }
      pending.reject(
        new Error(
          typeof message.message === "string"
            ? message.message
            : "Local backend request failed",
        ),
      );
      return;
    }
    pending.resolve({
      status: Number(message.status) || 500,
      headers: Array.isArray(message.headers)
        ? (message.headers as [string, string][])
        : [],
      body: message.body instanceof ArrayBuffer ? message.body : new ArrayBuffer(0),
      bodyLength: Number(message.body_length) || 0,
      durationMs: Number(message.duration_ms) || 0,
      runtimeMs: Number(message.runtime_ms) || 0,
      error: typeof message.error === "string" ? message.error : null,
      traceback: typeof message.traceback === "string" ? message.traceback : null,
    });
  }

  async request(request: Omit<LocalBackendWorkerRequest, "type" | "id">): Promise<LocalBackendResponse> {
    const worker = this.ensureWorker();
    const id = nextRequestId();
    const transfer: Transferable[] = [];
    if (request.body) transfer.push(request.body);
    for (const file of request.files ?? []) transfer.push(file.data);
    const payload: LocalBackendWorkerRequest = { ...request, type: "request", id };
    return new Promise<LocalBackendResponse>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        worker.postMessage(payload, transfer);
      } catch (error) {
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  /**
   * Resolve a backend file URL to a browser blob URL. This is the generic
   * replacement for `/api/files/<id>` resources in the LOCAL_ONLY page.
   */
  async fileUrl(path: string, contentType?: string): Promise<string> {
    const cached = this.fileUrls.get(path);
    if (cached) return cached;
    const [pathOnly, query = ""] = path.split("?", 2);
    const promise = this.request({
      method: "GET",
      path: pathOnly,
      query,
      headers: [["accept", contentType || "*/*"]],
    }).then((response) => {
      if (response.status < 200 || response.status >= 300) {
        throw new Error(`Local file request failed: ${response.status} ${path}`);
      }
      const type =
        contentType ||
        response.headers.find(([name]) => name.toLowerCase() === "content-type")?.[1] ||
        "application/octet-stream";
      return URL.createObjectURL(new Blob([response.body], { type }));
    });
    this.fileUrls.set(path, promise);
    promise.catch(() => this.fileUrls.delete(path));
    return promise;
  }

  clearFileUrls(): void {
    for (const promise of this.fileUrls.values()) {
      promise.then((url) => URL.revokeObjectURL(url)).catch(() => undefined);
    }
    this.fileUrls.clear();
  }

  dispose(): void {
    this.clearFileUrls();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    for (const pending of this.pending.values()) {
      pending.reject(new Error("Local backend worker disposed"));
    }
    this.pending.clear();
  }
}

export const localBackendClient = new LocalBackendClient();
