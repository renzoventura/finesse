import { schedule } from "node-cron";
import { type JobDeps, runTick } from "./jobs.js";

export function startCron(deps: JobDeps, isActive: () => boolean): void {
  let running = false;
  schedule(
    "*/15 * * * *",
    () => {
      if (running || !isActive()) {
        return;
      }
      running = true;
      runTick(deps)
        .then((log) => console.log(`[cron] ${log.join(" · ")}`))
        .catch((error: unknown) => console.error("[cron] tick", error))
        .finally(() => {
          running = false;
        });
    },
    { timezone: deps.config.tz },
  );
}
