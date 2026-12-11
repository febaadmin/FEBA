#!/usr/bin/env bash
# Vérifie, sans se connecter et sans rien modifier, si le site servi contient la
# réaffectation des notes à un bulletin (PR #112) : écran « Notes » de l'administration
# (fenêtres « Détail de la note » et « Modifier la note »).
#
#   scripts/verifier_bulletin_production.sh [https://globalfeba.com]
#
# Lit uniquement les fichiers JavaScript publics. Code de sortie 0 si la version servie
# contient la correction, 1 sinon (ancienne version encore en ligne, ou cache).
set -euo pipefail
SITE="${1:-https://globalfeba.com}"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
curl -fsS "$SITE/" -o "$TMP/index.html"
PRINCIPAL="$(grep -oE '/assets/index-[A-Za-z0-9_-]+\.js' "$TMP/index.html" | head -1)"
[ -n "$PRINCIPAL" ] || { echo "Bundle principal introuvable sur $SITE"; exit 1; }
curl -fsS "$SITE$PRINCIPAL" -o "$TMP/principal.js"
ECRAN=""
for f in $(grep -oE 'Grades-[A-Za-z0-9_-]+\.js' "$TMP/principal.js" | sort -u); do
  curl -fsS "$SITE/assets/$f" -o "$TMP/$f"
  if grep -q "Note sélectionnée" "$TMP/$f"; then ECRAN="$f"; break; fi
done
[ -n "$ECRAN" ] || { echo "Écran « Notes » de l'administration introuvable"; exit 1; }
echo "Site : $SITE — bundle $PRINCIPAL — écran Notes : $ECRAN"
manque=0
for repere in "Bulletin de rattachement" "Bulletin actuel :" "detail-bulletin" "edition-bulletin"; do
  if grep -rq "$repere" "$TMP"/*.js; then echo "  OK      « $repere »"; else echo "  ABSENT  « $repere »"; manque=1; fi
done
if [ "$manque" = 0 ]; then echo "Version servie : réaffectation des bulletins PRÉSENTE."; else
  echo "Version servie : ANCIENNE (réaffectation des bulletins absente) — PR #112 non déployée ou cache."; fi
exit "$manque"
