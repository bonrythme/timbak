import { TRADE_PACK_LABELS, type TradePack } from "../onboarding/trade-pack.js";

/** Libellé de l'objet Mission selon le métier choisi (T1.1) ; « Mission » si le métier n'est pas encore choisi. */
export function missionLabel(pack: TradePack | null): { singular: string; plural: string } {
  return pack ? TRADE_PACK_LABELS[pack] : { singular: "Mission", plural: "Missions" };
}
