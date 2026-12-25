#!/usr/bin/env bash
# Test de restauration FEBA dans un PostgreSQL jetable, sans réseau.
# À lancer une fois, en root, sur le serveur FEBA. Procédure : docs/RESTAURATION_ISOLEE.md
#
# Ne touche jamais à la production : la base de production n'est lue que par
# des SELECT count(*). Tout ce qui est créé (dossier, conteneur) porte le nom
# feba-restauration-* et est supprimé à la fin. N'affiche aucun secret.
set -euo pipefail

SOURCE_ENV="${SOURCE_ENV:-/opt/feba/scripts/backup-local-restic.sh}"
PROD_PG="${PROD_PG:-feba_postgres_prod}"
PROD_BACKEND="${PROD_BACKEND:-feba_backend_prod}"
JETON="$(date -u +%Y%m%dT%H%M%SZ)"
DOSSIER="${RACINE_TMP:-/var/tmp}/feba-restauration-$JETON"
CONTENEUR="feba-restauration-$JETON"
RAPPORT="/root/feba-restauration-$JETON.txt"

nettoyer() {
  docker rm -f "$CONTENEUR" >/dev/null 2>&1 || true
  rm -rf "$DOSSIER"
}
trap nettoyer EXIT
[ "$(id -u)" = 0 ] || { echo "À lancer en root."; exit 2; }

# Le dépôt et le mot de passe sont ceux du script de sauvegarde, sans être affichés.
eval "$(grep -E '^(export +)?RESTIC_(REPOSITORY|PASSWORD_FILE|REPOSITORY_FILE|PASSWORD_COMMAND)=' "$SOURCE_ENV" || true)"
export RESTIC_REPOSITORY RESTIC_PASSWORD_FILE RESTIC_REPOSITORY_FILE RESTIC_PASSWORD_COMMAND 2>/dev/null || true
[ -n "${RESTIC_REPOSITORY:-}${RESTIC_REPOSITORY_FILE:-}" ] || {
  echo "Dépôt Restic introuvable dans $SOURCE_ENV : indiquez RESTIC_REPOSITORY et RESTIC_PASSWORD_FILE."; exit 3; }

exec > >(tee "$RAPPORT") 2>&1
LIBRE=$(df --output=avail -BG "${RACINE_TMP:-/var/tmp}" | tail -1 | tr -dc 0-9)
echo "== Espace libre ${RACINE_TMP:-/var/tmp} : ${LIBRE} Go"
[ "$LIBRE" -ge 10 ] || { echo "Moins de 10 Go libres : arrêt."; exit 4; }

echo "== Contrôle du dépôt (5 % des données)"
restic check --read-data-subset=5%

echo "== Dernier instantané"
restic snapshots --latest 1 --compact
mkdir -p "$DOSSIER"
chmod 700 "$DOSSIER"
restic restore latest --target "$DOSSIER" >/dev/null

DUMP=$(find "$DOSSIER" -type f \( -name '*.sql' -o -name '*.sql.gz' -o -name '*.dump' \) -printf '%T@ %p\n' | sort -n | tail -1 | cut -d' ' -f2-)
[ -n "$DUMP" ] || { echo "Aucun dump dans l'instantané. Fichiers :"; find "$DOSSIER" -maxdepth 4 | head -40; exit 5; }
echo "== Dump : $(basename "$DUMP") ($(du -h "$DUMP" | cut -f1))"

IMAGE=$(docker inspect --format '{{.Config.Image}}' "$PROD_PG")
docker run -d --name "$CONTENEUR" --network none -e POSTGRES_PASSWORD=jetable -e POSTGRES_DB=feba_prod \
  -e POSTGRES_USER=feba_user "$IMAGE" >/dev/null
# Attente sur TCP local : pendant l'initialisation, l'image lance un serveur temporaire joignable
# seulement par le socket ; pg_isready sur le socket répondait donc « prêt » trop tôt.
PRET=0
for _ in $(seq 1 90); do docker exec "$CONTENEUR" pg_isready -h 127.0.0.1 -U feba_user -d feba_prod >/dev/null 2>&1 && { PRET=1; break; }; sleep 2; done
[ "$PRET" = 1 ] || { echo "PostgreSQL jetable non démarré"; exit 8; }

echo "== Chargement dans le conteneur jetable"
case "$DUMP" in
  *.gz)   gunzip -c "$DUMP" | docker exec -i "$CONTENEUR" psql -q -v ON_ERROR_STOP=1 -U feba_user -d feba_prod >/dev/null ;;
  *.dump) docker exec -i "$CONTENEUR" pg_restore -U feba_user -d feba_prod --no-owner <"$DUMP" ;;
  *)      docker exec -i "$CONTENEUR" psql -q -v ON_ERROR_STOP=1 -U feba_user -d feba_prod <"$DUMP" >/dev/null ;;
esac

# Requête envoyée sur l'entrée standard : aucun guillemet ne transite par « sh -c ».
REQUETE="SELECT 'SELECT '''||tablename||''', count(*) FROM public.\"'||tablename||'\";' FROM pg_tables WHERE schemaname='public' ORDER BY 1"
compter() { # conteneur → « table nombre » triés
  local q
  q=$(docker exec -i "$1" psql -X -At -v ON_ERROR_STOP=1 -U feba_user -d feba_prod <<<"$REQUETE")
  docker exec -i "$1" psql -X -At -F ' ' -v ON_ERROR_STOP=1 -U feba_user -d feba_prod <<<"$q" | sort
}
compter "$CONTENEUR" >"$DOSSIER/restauree.txt"
compter "$PROD_PG" >"$DOSSIER/production.txt"

NR=$(wc -l <"$DOSSIER/restauree.txt" | tr -d ' '); NP=$(wc -l <"$DOSSIER/production.txt" | tr -d ' ')
echo "== Tables restaurées : $NR ; en production : $NP"
for t in accounts_customuser students_student grades_grade payments_payment bulletins_bulletin; do
  echo "   $t restaurée=$(grep "^$t " "$DOSSIER/restauree.txt" | cut -d' ' -f2) production=$(grep "^$t " "$DOSSIER/production.txt" | cut -d' ' -f2)"
done
echo "== Tables dont le nombre de lignes diffère (écarts normaux : écritures depuis la sauvegarde)"
diff "$DOSSIER/restauree.txt" "$DOSSIER/production.txt" | grep '^[<>]' | head -40 || true
BASE_KO=0
[ "$NR" -gt 0 ] || { echo "ERREUR : aucune table restaurée"; BASE_KO=1; }
manque=$(comm -13 <(cut -d' ' -f1 "$DOSSIER/restauree.txt") <(cut -d' ' -f1 "$DOSSIER/production.txt"))
[ -z "$manque" ] || { echo "ERREUR : tables absentes de la sauvegarde : $manque"; BASE_KO=1; }
vides=$(join "$DOSSIER/restauree.txt" "$DOSSIER/production.txt" | awk '$2==0 && $3>0 {print $1}')
[ -z "$vides" ] || { echo "ERREUR : tables vides dans la sauvegarde mais pas en production : $vides"; BASE_KO=1; }

echo "== Fichiers restaurés (media ET private_media), comparés par SHA-256 à la production"
# Les bulletins, reçus, dossiers élèves, diplômes et gabarits sont dans /app/private_media.
OUTILS=$(docker inspect --format '{{.Config.Image}}' "$PROD_BACKEND")
MANIFESTE='import hashlib,os,sys
r=sys.argv[1]
for d,_,fs in os.walk(r):
    for f in fs:
        p=os.path.join(d,f)
        if os.path.isfile(p) and not os.path.islink(p):
            h=hashlib.sha256(open(p,"rb").read()).hexdigest(); print("%s\t%d\t%s"%(os.path.relpath(p,r),int(os.stat(p).st_mtime),h))'
DATE_INSTANTANE=$(restic snapshots --latest 1 --json | python3 -c 'import json,sys,datetime; print(int(datetime.datetime.fromisoformat(json.load(sys.stdin)[-1]["time"][:19]).replace(tzinfo=datetime.timezone.utc).timestamp()))')
NON_COUVERT=0
for nom in media private_media; do
  vol=$(docker inspect --format "{{range .Mounts}}{{if eq .Destination \"/app/$nom\"}}{{.Name}}{{end}}{{end}}" "$PROD_BACKEND")
  # Le plus grand dossier « $nom » de l'instantané (structure du dépôt non supposée).
  src=$(find "$DOSSIER" -type d -name "$nom" -prune 2>/dev/null | while read -r d; do echo "$(find "$d" -type f | wc -l) $d"; done | sort -n | tail -1 | cut -d' ' -f2-)
  if [ -z "$src" ] || [ -z "$vol" ]; then
    echo "   $nom : NON COUVERT par l'instantané Restic"; NON_COUVERT=1; continue
  fi
  docker run --rm --network none --user 0 -v "$src:/src:ro" --entrypoint python3 "$OUTILS" -c "$MANIFESTE" /src </dev/null | sort >"$DOSSIER/$nom.restaure"
  docker run --rm --network none --user 0 -v "$vol:/src:ro" --entrypoint python3 "$OUTILS" -c "$MANIFESTE" /src </dev/null | sort >"$DOSSIER/$nom.production"
  python3 - "$DOSSIER/$nom.restaure" "$DOSSIER/$nom.production" "$DATE_INSTANTANE" "$nom" <<'PY' || NON_COUVERT=1
import sys
lire = lambda f: {l.split("\t")[0]: l.split("\t")[1:] for l in open(f).read().split("\n") if l}
re, pr, t0, nom = lire(sys.argv[1]), lire(sys.argv[2]), int(sys.argv[3]), sys.argv[4]
anciens = [p for p in pr if int(pr[p][0]) < t0]
manquants = [p for p in anciens if p not in re]
differents = [p for p in anciens if p in re and re[p][1] != pr[p][1]]
print(f"   {nom} : instantané={len(re)} production={len(pr)} (dont {len(anciens)} antérieurs à l'instantané) ;"
      f" identiques={sum(1 for p in anciens if p in re and re[p][1] == pr[p][1])} manquants={len(manquants)} différents={len(differents)}")
for p in (manquants + differents)[:20]: print("     ERREUR", p)
sys.exit(1 if manquants or differents else 0)
PY
done
if [ "$BASE_KO" = 1 ]; then
  echo "== RÉSULTAT : base restaurée NON conforme (voir ci-dessus). Rapport : $RAPPORT"
  exit 7
fi
if [ "$NON_COUVERT" = 1 ]; then
  echo "== RÉSULTAT : fichiers NON couverts ou NON conformes par Restic (voir ci-dessus). Rapport : $RAPPORT"
  exit 6
fi
echo "== RÉSULTAT : base ET fichiers restaurés depuis Restic et conformes. Rapport : $RAPPORT. Nettoyage des éléments jetables."
