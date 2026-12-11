/**
 * Libellés des bulletins par trimestre (déc. 2026).
 *
 * Un trimestre peut avoir deux bulletins (configuration de l'année). Le numéro est
 * affiché dès qu'il est utile : bulletin 2, ou bulletin 1 d'un trimestre dont la
 * liste contient aussi un bulletin 2. Un trimestre à un seul bulletin garde son
 * libellé historique (« Trimestre 1 »).
 */
import { t } from "../i18n";

export function numeroUtile(b, liste = []) {
  if (!b || b.period === "annual") return false;
  if ((b.numero || 1) > 1) return true;
  return liste.some((x) => x.period === b.period && x.school_year === b.school_year && (x.numero || 1) > 1);
}

export function libellePeriodeBulletin(b, liste = [], libellePeriode) {
  const base = libellePeriode || b.period_label || b.period;
  return numeroUtile(b, liste) ? `${base} · ${t("Bulletin {n}", { n: b.numero || 1 })}` : base;
}

/** Tri : année, puis trimestre, puis numéro de bulletin, puis annuel. */
const ORDRE = { T1: 1, T2: 2, T3: 3, annual: 9 };
export function trierBulletins(liste) {
  return [...liste].sort((a, b) =>
    String(b.school_year_name || "").localeCompare(String(a.school_year_name || ""))
    || (ORDRE[a.period] || 5) - (ORDRE[b.period] || 5)
    || (a.numero || 1) - (b.numero || 1));
}

/**
 * Rattachement d'une NOTE, tel que renvoyé par le serveur (`period`, `bulletin`) :
 * « T1 · B2 » pour un trimestre — toujours avec le bulletin, même si le trimestre n'en
 * a qu'un —, « Examen » sinon. Aucune valeur supposée : sans bulletin reçu, « T1 · B? ».
 */
const TRIMESTRES = ["T1", "T2", "T3"];
export function rattachementCourt(periode, bulletin) {
  if (!periode) return "-";
  if (!TRIMESTRES.includes(periode)) return periode === "exam" ? t("Examen") : periode;
  return `${periode} · B${bulletin ?? "?"}`;
}

/** Entrée d'historique : « T1 · B1 → T1 · B2 » si la note a changé de bulletin, sinon null. */
export function deplacementBulletin(h) {
  if (!h?.old_period || !h?.new_period || h.old_bulletin == null || h.new_bulletin == null) return null;
  if (h.old_period === h.new_period && h.old_bulletin === h.new_bulletin) return null;
  return `${rattachementCourt(h.old_period, h.old_bulletin)} → ${rattachementCourt(h.new_period, h.new_bulletin)}`;
}
