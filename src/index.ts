import App from "./App.js";
import nodeCron from "node-cron";
import { appConfig } from "./config/appConfig.js";
const app = new App();

nodeCron.schedule(appConfig.intervalCron, async () => {
  app.start();
});

nodeCron.schedule("0 21 * * *", async () => {
  await app.clearDatabase();
});

app.start();

// Como PID 1 no container, o Node não encerra com SIGTERM/SIGINT por padrão:
// sem estes handlers o `docker stop` esperaria o timeout e mataria com SIGKILL.
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    console.log(`Recebido ${signal}, encerrando.`);
    process.exit(0);
  });
}
