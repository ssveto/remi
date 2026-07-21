import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { ENV } from "../config/env";
import * as schema from "./schema";

export const pool = new pg.Pool({ connectionString: ENV.DATABASE_URL, max: 25 });
export const db = drizzle(pool, { schema });
