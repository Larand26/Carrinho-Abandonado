/**
 * Envio de logs ao Painel de Logs de Automações (API de ingestão).
 *
 * - Um registro por execução (job); os pontos instrumentados viram `details.events`.
 * - Só envia com LOGS_ENABLED=true e LOGS_API_URL/LOGS_INGEST_KEY definidos.
 * - Nunca lança erro, nunca bloqueia além do timeout: falhas vão só para o console.error.
 *
 * Uso:
 *   await withLog("carrinho-abandonado-processar", async (log) => { ... });
 *   // Em funções internas, sem passar `log` por parâmetro:
 *   currentLog()?.error("rd.tarefa.criar", err, { dealId });
 */
import axios, { type AxiosInstance } from "axios";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

import { logsConfig } from "../config/logsConfig.js";

export type LogLevel = "info" | "warn" | "error";
export type FinalStatus = "success" | "warning" | "error";
type Metadata = Record<string, unknown>;

export interface SerializedError {
  name: string;
  message: string;
  code?: string | number | undefined;
  httpStatus?: number | undefined;
  method?: string | undefined;
  url?: string | undefined;
  responseBody?: string | undefined;
  stack?: string | undefined;
}

export interface LogEvent {
  timestamp: string;
  level: LogLevel;
  event: string;
  status?: string | undefined;
  durationMs?: number | undefined;
  metadata?: Metadata | undefined;
  error?: SerializedError | undefined;
}

interface EventInput {
  level?: LogLevel | undefined;
  status?: string | undefined;
  durationMs?: number | undefined;
  metadata?: Metadata | undefined;
  error?: unknown;
}

interface ExecutionOptions {
  correlationId?: string | undefined;
  metadata?: Metadata | undefined;
  twoPhase?: boolean | undefined;
}

const MAX_DETAILS_BYTES = 60 * 1024; // abaixo do DETAILS_MAX_KB (64) da API
const MAX_EVENTS = 200;
const MAX_STRING = 1000;
const MAX_ARRAY = 50;

// ---------------------------------------------------------------- sanitização

const SENSITIVE_KEY =
  /pass(word|wd)?|senha|token|secret|authori[sz]ation|api[-_]?key|cookie|credential|private[-_]?key|session|cpf|cnpj|cartao|card[-_]?number|cvv|telefone|telphone|phone|celular|cellphone|email/i;

const truncate = (s: string, max = MAX_STRING): string =>
  s.length > max ? `${s.slice(0, max)}…` : s;
// Remove a query string e mascara sequências longas de dígitos no caminho
// (CNPJ/CPF/telefone em rotas como /api/get-client/{cnpj}).
const stripQuery = (url?: string): string | undefined =>
  url?.split("?")[0]?.replace(/\d{11,}/g, "***");

export function sanitize(
  value: unknown,
  depth = 0,
  seen = new WeakSet<object>(),
): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") return truncate(value);
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) return serializeError(value);
  if (Buffer.isBuffer(value)) return `[buffer ${value.length} bytes]`;
  if (typeof value !== "object") return String(value);
  if (depth >= 6) return "[profundidade máxima]";
  if (seen.has(value)) return "[circular]";
  seen.add(value);

  if (Array.isArray(value)) {
    const items = value
      .slice(0, MAX_ARRAY)
      .map((v) => sanitize(v, depth + 1, seen));
    if (value.length > MAX_ARRAY)
      items.push(`… +${value.length - MAX_ARRAY} itens`);
    return items;
  }
  const out: Metadata = {};
  for (const [k, v] of Object.entries(value)) {
    if (v === undefined) continue; // campos vazios não vão no payload
    out[k] = SENSITIVE_KEY.test(k) ? "***" : sanitize(v, depth + 1, seen);
  }
  return out;
}

export function serializeError(err: unknown): SerializedError {
  if (axios.isAxiosError(err)) {
    const body = err.response?.data;
    return {
      name: "AxiosError",
      message: truncate(err.message),
      code: err.code,
      httpStatus: err.response?.status,
      method: err.config?.method?.toUpperCase(),
      // nunca headers/config inteiro (contêm tokens)
      url: stripQuery(`${err.config?.baseURL ?? ""}${err.config?.url ?? ""}`),
      responseBody:
        body === undefined
          ? undefined
          : truncate(JSON.stringify(sanitize(body)) ?? "", 500),
      stack: err.stack?.slice(0, 4000),
    };
  }
  if (err instanceof Error) {
    const code = (err as { code?: unknown }).code;
    return {
      name: err.name,
      message: truncate(err.message),
      code:
        typeof code === "string" || typeof code === "number" ? code : undefined,
      stack: err.stack?.slice(0, 4000),
    };
  }
  return { name: "NonError", message: truncate(String(err)) };
}

// ---------------------------------------------------------------- envio (Axios)

let client: AxiosInstance | null = null;
function getClient(): AxiosInstance {
  // Instância dedicada: nunca compartilhar com as outras APIs do projeto.
  client ??= axios.create({
    baseURL: logsConfig.baseURL,
    timeout: logsConfig.timeoutMs,
    headers: {
      "Content-Type": "application/json",
      "X-Ingest-Key": logsConfig.key,
    },
  });
  return client;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Nunca rejeita. Retorna `data` da API ou null (desligado/falha). */
async function send(
  method: "post" | "patch",
  url: string,
  body: Metadata,
): Promise<{ id_log: number; status: string } | null> {
  try {
    // LOGS_ENABLED desligado (ou sem URL/chave) = no-op
    if (!logsConfig.enabled || !logsConfig.baseURL || !logsConfig.key)
      return null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const res = await getClient().request({ method, url, data: body });
        return res.data?.data ?? null;
      } catch (err) {
        const status = axios.isAxiosError(err)
          ? err.response?.status
          : undefined;
        const retryable = status === undefined || status === 429 || status >= 500;
        if (retryable && attempt === 1) {
          await sleep(1000);
          continue;
        }
        // 409 = log já finalizado. Nunca logar o erro inteiro (contém o header com a chave).
        if (status !== 409) {
          const reason = axios.isAxiosError(err)
            ? (err.response?.data?.error?.code ?? err.code)
            : String(err);
          console.error(
            `[logs-painel] ${method.toUpperCase()} ${url} falhou: ${status ?? ""} ${reason ?? ""}`,
          );
        }
        return null;
      }
    }
  } catch (err) {
    console.error(`[logs-painel] erro interno: ${(err as Error)?.message}`);
  }
  return null;
}

// ---------------------------------------------------------------- execução

const storage = new AsyncLocalStorage<LogExecution>();

/** Execução corrente (dentro de `withLog`), para instrumentar funções internas sem mudar assinaturas. */
export const currentLog = (): LogExecution | undefined => storage.getStore();

export class LogExecution {
  readonly correlationId: string;
  private readonly startedAt = new Date();
  private readonly t0 = performance.now();
  private readonly metadata: Metadata = {};
  private readonly events: LogEvent[] = [];
  private droppedEvents = 0;
  private alerts = 0;
  private finished = false;
  private readonly startPromise: Promise<number | null>;

  constructor(
    readonly jobName: string,
    opts: ExecutionOptions = {},
  ) {
    this.correlationId = opts.correlationId ?? randomUUID();
    if (opts.metadata) this.set(opts.metadata);
    // POST "running" em segundo plano: não atrasa o fluxo principal.
    this.startPromise =
      opts.twoPhase === false
        ? Promise.resolve(null)
        : send("post", "/ingest/logs", {
            job_name: jobName,
            environment: logsConfig.environment,
            status: "running",
            started_at: this.startedAt.toISOString(),
            details: this.buildDetails(),
          }).then((r) => r?.id_log ?? null);
  }

  /** Mescla atributos da execução (contadores, parâmetros, escopo). */
  set(metadata: Metadata): this {
    Object.assign(this.metadata, metadata);
    return this;
  }

  /** Soma `n` a um contador numérico em `metadata`. */
  increment(key: string, n = 1): this {
    const current = Number(this.metadata[key] ?? 0);
    this.metadata[key] = current + n;
    return this;
  }

  /** Valor atual de um contador numérico em `metadata` (0 se ausente). */
  counter(key: string): number {
    return Number(this.metadata[key] ?? 0);
  }

  /** Registra um ponto/evento relevante (integração, transição de estado, falha tratada). */
  event(event: string, input: EventInput = {}): this {
    try {
      const level = input.level ?? (input.error ? "error" : "info");
      if (level !== "info") this.alerts++;
      if (this.events.length >= MAX_EVENTS) {
        this.droppedEvents++;
        return this;
      }
      this.events.push({
        timestamp: new Date().toISOString(),
        level,
        event,
        status: input.status,
        durationMs: input.durationMs,
        metadata: input.metadata,
        error:
          input.error === undefined ? undefined : serializeError(input.error),
      });
    } catch {
      /* logging nunca quebra o fluxo */
    }
    return this;
  }

  /** Atalho para blocos catch: registra a falha tratada (a execução termina como warning). */
  error(event: string, err: unknown, metadata?: Metadata): this {
    return this.event(event, {
      level: "error",
      status: "failed",
      error: err,
      metadata,
    });
  }

  /** Mede uma chamada, registra sucesso ou falha e repassa resultado/erro intactos. */
  async track<T>(
    event: string,
    fn: () => Promise<T>,
    metadata?: Metadata,
  ): Promise<T> {
    const t = performance.now();
    try {
      const result = await fn();
      this.event(event, {
        status: "ok",
        durationMs: Math.round(performance.now() - t),
        metadata,
      });
      return result;
    } catch (err) {
      this.event(event, {
        level: "error",
        status: "failed",
        durationMs: Math.round(performance.now() - t),
        metadata,
        error: err,
      });
      throw err;
    }
  }

  /**
   * Finaliza a execução. Status: o informado; senão "warning" se houve eventos warn/error; senão "success".
   * Idempotente e nunca rejeita.
   */
  async finish(
    opts: { status?: FinalStatus; message?: string; metadata?: Metadata } = {},
  ): Promise<void> {
    if (this.finished) return;
    this.finished = true;
    try {
      if (opts.metadata) this.set(opts.metadata);
      const status: FinalStatus =
        opts.status ?? (this.alerts > 0 ? "warning" : "success");
      const message =
        opts.message ??
        (status === "success"
          ? "Concluído"
          : `Concluído com ${this.alerts} alerta(s)`);
      await this.sendFinal(status, message);
    } catch (err) {
      console.error(`[logs-painel] finish falhou: ${(err as Error)?.message}`);
    }
  }

  /** Finaliza como "error" (a execução não cumpriu o objetivo). Não relança: quem chama decide. */
  async fail(err: unknown, message?: string): Promise<void> {
    if (this.finished) return;
    this.finished = true;
    try {
      const e = serializeError(err);
      await this.sendFinal(
        "error",
        truncate(message ?? `${e.name}: ${e.message}`, 500),
        e,
      );
    } catch (inner) {
      console.error(`[logs-painel] fail falhou: ${(inner as Error)?.message}`);
    }
  }

  private async sendFinal(
    status: FinalStatus,
    message: string,
    error?: SerializedError,
  ): Promise<void> {
    const body = {
      status,
      finished_at: new Date().toISOString(),
      message,
      details: this.buildDetails(error),
    };
    const idLog = await this.startPromise;
    if (idLog) {
      await send("patch", `/ingest/logs/${idLog}`, body);
    } else {
      // Fase única, ou o POST inicial falhou: registra a execução completa para ela não sumir do painel.
      await send("post", "/ingest/logs", {
        job_name: this.jobName,
        environment: logsConfig.environment,
        started_at: this.startedAt.toISOString(),
        ...body,
      });
    }
  }

  /** Schema base padronizado dentro de `details`. */
  private buildDetails(error?: SerializedError): Metadata {
    const base: Metadata = {
      schemaVersion: 1,
      service: logsConfig.service,
      correlationId: this.correlationId,
      durationMs: Math.round(performance.now() - this.t0),
      metadata: this.metadata,
      events: this.events,
      ...(this.droppedEvents ? { droppedEvents: this.droppedEvents } : {}),
      ...(error ? { error } : {}),
    };
    return fitSize(sanitize(base) as Metadata);
  }
}

/** Garante que `details` caiba no limite da API, cortando eventos e depois o resto. */
function fitSize(details: Metadata): Metadata {
  const size = (d: Metadata) => Buffer.byteLength(JSON.stringify(d), "utf8");
  if (size(details) <= MAX_DETAILS_BYTES) return details;

  const events = (details.events as unknown[]) ?? [];
  const trimmed: Metadata = {
    ...details,
    events: [...events.slice(0, 10), ...events.slice(-10)],
    droppedEvents:
      Number(details.droppedEvents ?? 0) + Math.max(0, events.length - 20),
  };
  if (size(trimmed) <= MAX_DETAILS_BYTES) return trimmed;

  const text = JSON.stringify(trimmed);
  return {
    schemaVersion: details.schemaVersion,
    service: details.service,
    correlationId: details.correlationId,
    durationMs: details.durationMs,
    error: details.error,
    truncated: true,
    originalBytes: Buffer.byteLength(text, "utf8"),
    preview: text.slice(0, 8000),
  };
}

// ---------------------------------------------------------------- atalhos

/**
 * Envolve uma execução inteira (job/cron).
 * Sucesso -> finish(); exceção -> fail(err) e a MESMA exceção é relançada.
 */
export async function withLog<T>(
  jobName: string,
  fn: (log: LogExecution) => Promise<T>,
  opts: ExecutionOptions = {},
): Promise<T> {
  const log = new LogExecution(jobName, opts);
  return storage.run(log, async () => {
    try {
      const result = await fn(log);
      await log.finish();
      return result;
    } catch (err) {
      await log.fail(err);
      throw err;
    }
  });
}
