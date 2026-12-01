import { serve } from "@hono/node-server";
import type { Hono } from "hono";

export function startHttpServer(app: Hono, port: number): void {
  serve({ fetch: app.fetch, port });
  console.log(`HTTP listening on :${port}`);
}
