import dotenv from "dotenv";
dotenv.config({ quiet: true });

const TRUE_VALUES = new Set(["true", "1", "yes", "sim", "on"]);
const timeoutMs = Number(process.env.LOGS_TIMEOUT_MS);

// Painel de Logs de Automações. Desligado por padrão: só envia com
// LOGS_ENABLED=true e LOGS_API_URL/LOGS_INGEST_KEY preenchidos.
export const logsConfig = {
  enabled: TRUE_VALUES.has(
    (process.env.LOGS_ENABLED ?? "").trim().toLowerCase(),
  ),
  baseURL: (process.env.LOGS_API_URL ?? "").replace(/\/+$/, ""),
  key: process.env.LOGS_INGEST_KEY ?? "",
  environment: (process.env.LOGS_ENVIRONMENT === "development"
    ? "development"
    : "production") as "production" | "development",
  service: process.env.LOGS_SERVICE_NAME || "carrinho-abandonado",
  timeoutMs: timeoutMs > 0 ? timeoutMs : 3000,
};
