import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { ENV } from "../config/env";
import * as schema from "./schema";

export const pool = new pg.Pool({
  connectionString: ENV.DATABASE_URL,
  max: ENV.DATABASE_POOL_MAX,
  connectionTimeoutMillis: 5000,
  idleTimeoutMillis: ENV.DATABASE_POOL_IDLE_TIMEOUT_MS,
  statement_timeout: 10000,
});
export const db = drizzle(pool, { schema });
