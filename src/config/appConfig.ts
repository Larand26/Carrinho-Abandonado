import dotenv from "dotenv";
dotenv.config({ quiet: true });

export const appConfig = {
  timeToProcessCart: Number(process.env.CART_ABANDON_THRESHOLD_MINUTES) || 120,
  // Remove aspas que sobrem do .env: dependendo de como o Docker lê o arquivo,
  // `"0 10-20 * * *"` chega com as aspas, e o node-cron aceita a expressão mas
  // quebra com "RangeError: Invalid time value" ao calcular a próxima execução.
  intervalCron:
    (process.env.CHECK_INTERVAL_CRON ?? "").trim().replace(/^(["'])(.*)\1$/, "$2").trim() ||
    "*/15 * * * *",
  mode: process.env.MODE || "development",
};
