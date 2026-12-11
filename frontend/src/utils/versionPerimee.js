/**
 * Onglet resté ouvert pendant un déploiement : les modules JavaScript de l'ancienne
 * version n'existent plus sur le serveur (404) et l'ouverture d'une page affichait
 * l'écran « Une erreur est survenue » — « Réessayer » ne pouvait rien y faire.
 *
 * Remède : recharger UNE fois la page (la nouvelle version est alors chargée).
 * Le garde en sessionStorage empêche toute boucle si le module manque vraiment.
 */
const CLE = "feba-rechargement-version";
const MOTIFS = /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS|ChunkLoadError|Loading chunk [\w-]+ failed/i;

export function estErreurChargementModule(erreur) {
  const texte = typeof erreur === "string" ? erreur : `${erreur?.name || ""} ${erreur?.message || ""}`;
  return MOTIFS.test(texte);
}

function lire() {
  try { return Number(sessionStorage.getItem(CLE) || 0); } catch { return 0; }
}

/** Recharge si ce n'a pas déjà été tenté dans les 30 dernières secondes. Renvoie true si rechargé. */
export function rechargerUneFois(maintenant = Date.now(), recharger = () => window.location.reload()) {
  if (maintenant - lire() < 30000) return false;
  try { sessionStorage.setItem(CLE, String(maintenant)); } catch { return false; }
  recharger();
  return true;
}

/**
 * Signalement côté serveur (best effort, sans donnée personnelle). Renvoie une promesse
 * toujours résolue (jamais d'erreur), pour pouvoir attendre l'envoi avant un rechargement.
 */
export function signalerErreurInterface(type, erreur, envoyer = (d) => import("../api").then(({ incidentsAPI }) => incidentsAPI.signalerInterface(d))) {
  return Promise.resolve()
    .then(() => envoyer({ type, message: String(erreur?.message || erreur || "").slice(0, 500), route: window.location.pathname }))
    .then(() => undefined, () => undefined);
}

/**
 * Module introuvable : signaler PUIS recharger. Avant, le rechargement partait aussitôt et
 * interrompait souvent l'envoi (import du module d'API puis requête) : l'incident était
 * perdu selon la vitesse de la machine. On attend l'envoi, au plus `delaiMax` ms, pour ne
 * jamais bloquer le rechargement si le serveur ne répond pas.
 */
export function signalerPuisRecharger(erreur, { delaiMax = 2000, envoyer, recharger } = {}) {
  const envoi = envoyer ? signalerErreurInterface("chunk", erreur, envoyer) : signalerErreurInterface("chunk", erreur);
  const plafond = new Promise((r) => setTimeout(r, delaiMax));
  return Promise.race([envoi, plafond]).then(() => (recharger ? rechargerUneFois(Date.now(), recharger) : rechargerUneFois()));
}
