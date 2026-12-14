import type { LineNature, OperationNature } from "./constants.js";

/** Nature de l'opération d'après les lignes : fournitures seulement, services seulement, ou les deux. */
export function operationNature(natures: readonly LineNature[]): OperationNature {
  if (natures.length === 0) throw new RangeError("aucune ligne");
  const goods = natures.includes("BIEN");
  const services = natures.includes("SERVICE");
  return goods && services ? "BIENS_ET_SERVICES" : goods ? "BIENS" : "SERVICES";
}
