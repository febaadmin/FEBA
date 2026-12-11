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
