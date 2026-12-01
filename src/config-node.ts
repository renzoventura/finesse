import { config as loadEnv } from "dotenv";
import { type Config, configFromEnv } from "./config.js";

export function loadConfig(): Config {
  loadEnv();
  return configFromEnv(process.env);
}
