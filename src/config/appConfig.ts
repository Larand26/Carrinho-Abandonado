import dotenv from "dotenv";
dotenv.config({ quiet: true });

export const appConfig = {
  timeToProcessCart: Number(process.env.CART_ABANDON_THRESHOLD_MINUTES) || 120,
  intervalCron: process.env.CHECK_INTERVAL_CRON || "*/15 * * * *",
  mode: process.env.MODE || "development",
};
