/**
 * Barème des notes — formatage UNIQUE côté interface (déc. 2026).
 *
 * Le serveur envoie les notes et moyennes DÉJÀ restituées dans le barème actif de
 * l'élève (20 par défaut ; 10 si l'académie l'a choisi pour sa maternelle ou son
 * primaire) et le barème lui-même dans le champ `bareme`. L'interface n'effectue
 * AUCUNE conversion : elle n'ajoute que le dénominateur.
 */
export const BAREME_DEFAUT = 20;

/** Barème lu dans une réponse du serveur, 20 à défaut. */
export function lireBareme(...sources) {
  for (const s of sources) {
    const b = Number(typeof s === "object" && s !== null ? s.bareme : s);
    if (b === 10 || b === 20) return b;
  }
  return BAREME_DEFAUT;
}

/** « 14.50/20 » ou « 7.25/10 » ; `vide` si aucune valeur. */
export function formatNote(valeur, bareme = BAREME_DEFAUT, { vide = "-", decimales = 2 } = {}) {
  if (valeur === null || valeur === undefined || valeur === "") return vide;
  const n = Number(valeur);
  if (!Number.isFinite(n)) return vide;
  return `${n.toFixed(decimales)}/${lireBareme(bareme)}`;
}

/** Valeur seule, sans dénominateur. */
export function formatValeur(valeur, { vide = "-", decimales = 2 } = {}) {
  if (valeur === null || valeur === undefined || valeur === "") return vide;
  const n = Number(valeur);
  return Number.isFinite(n) ? n.toFixed(decimales) : vide;
}

/**
 * Seuils de COULEUR (aucune valeur affichée n'en dépend) exprimés en proportion du
 * barème : 70 % (14/20, 7/10) et 50 % (10/20, 5/10).
 */
export function atteint(valeur, bareme, proportion) {
  if (valeur === null || valeur === undefined || valeur === "") return false;
  const n = Number(valeur);
  return Number.isFinite(n) && n >= proportion * lireBareme(bareme);
}

/** « bon » (≥ 70 %), « moyen » (≥ 50 %), « faible », ou null sans valeur. */
export function niveauNote(valeur, bareme) {
  if (valeur === null || valeur === undefined || valeur === "" || !Number.isFinite(Number(valeur))) return null;
  if (atteint(valeur, bareme, 0.7)) return "bon";
  if (atteint(valeur, bareme, 0.5)) return "moyen";
  return "faible";
}
