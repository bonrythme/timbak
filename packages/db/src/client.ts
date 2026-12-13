import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";

export interface DbHandle {
  db: PostgresJsDatabase;
  close: () => Promise<void>;
}

/** Ouvre une connexion PostgreSQL. L'isolation par organisation (`withOrgContext`) arrive en T0.2. */
export function createDb(url: string): DbHandle {
  const client = postgres(url, { max: 10 });
  return {
    db: drizzle(client),
    close: () => client.end(),
  };
}
