import { customType } from "drizzle-orm/pg-core";

/** Colonne `bytea` lue et écrite comme `Buffer` (empreintes de codes et de jetons). */
export const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea",
});
