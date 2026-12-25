#!/usr/bin/env bash
# FEBA — Sauvegarde complète PUIS restauration réelle dans des conteneurs jetables isolés.
#
# Exécuté par le workflow « Deploy FEBA Production » AVANT tout remplacement (le compte de
# déploiement suffit : accès Docker, pas root). Un échec arrête le déploiement.
#
# Sauvegarde (lecture seule sur la production) :
#   - PostgreSQL : pg_dump -Fc (instantané cohérent) depuis le conteneur de production ;
#   - fichiers : les volumes montés sur /app/media et /app/private_media (photos, bulletins PDF,
#     reçus, diplômes, gabarits, documents), lus par un conteneur sans réseau, montage :ro.
# Restauration et vérification (jamais dans la production) :
#   - le dump est rechargé dans un PostgreSQL jetable, sans réseau, même image que la production ;
#     pour chaque table, le nombre de lignes restaurées doit être celui de la production juste
#     avant ou juste après le dump ; empreinte du contenu de 5 tables essentielles ;
#   - chaque archive est extraite dans un volume Docker jetable ; l'empreinte SHA-256 de CHAQUE
#     fichier restauré est comparée à celle du fichier en production. Seuls les fichiers créés ou
#     modifiés après le début de la sauvegarde peuvent différer.
# Tout ce qui est jetable porte le nom feba-verif-<horodatage>-* et est supprimé à la fin.
# La sauvegarde (dump, archives, empreintes, rapport) est conservée dans $DEST, en mode 700.
# N'affiche aucun secret ni aucune donnée personnelle : seulement des noms de tables et des comptes.
set -Eeuo pipefail
umask 077

DEST="${DEST:?DEST : dossier de destination de la sauvegarde}"
PROD_PG="${PROD_PG:-feba_postgres_prod}"
PROD_BACKEND="${PROD_BACKEND:-feba_backend_prod}"
DB_USER="${DB_USER:-feba_user}"
DB_NAME="${DB_NAME:-feba_prod}"
JETON="$(date -u +%Y%m%dT%H%M%SZ)-$$"
PG_JETABLE="feba-verif-$JETON-pg"
VOLUMES_JETABLES=()

nettoyer() {
  docker rm -f "$PG_JETABLE" >/dev/null 2>&1 || true
  for v in ${VOLUMES_JETABLES[@]+"${VOLUMES_JETABLES[@]}"}; do docker volume rm -f "$v" >/dev/null 2>&1 || true; done
}
trap nettoyer EXIT
echec() { echo "ÉCHEC : $*"; exit 1; }

mkdir -p "$DEST"; chmod 700 "$DEST"
exec > >(tee "$DEST/RAPPORT.txt") 2>&1
echo "== Sauvegarde vérifiée FEBA — $JETON"

OUTILS="$(docker inspect --format '{{.Config.Image}}' "$PROD_BACKEND")"
IMAGE_PG="$(docker inspect --format '{{.Config.Image}}' "$PROD_PG")"
volume_de() { docker inspect --format "{{range .Mounts}}{{if eq .Destination \"$1\"}}{{.Name}}{{end}}{{end}}" "$PROD_BACKEND"; }
VOL_MEDIA="$(volume_de /app/media)"
VOL_PRIVE="$(volume_de /app/private_media)"
[ -n "$VOL_MEDIA" ] && [ -n "$VOL_PRIVE" ] || echec "volumes /app/media ou /app/private_media introuvables sur $PROD_BACKEND"
echo "Volumes : media=$VOL_MEDIA private_media=$VOL_PRIVE ; outils : $OUTILS ; PostgreSQL : $IMAGE_PG"

psql_prod() { docker exec "$PROD_PG" psql -X -At -v ON_ERROR_STOP=1 -U "$DB_USER" -d "$DB_NAME" -c "$1" </dev/null; }
psql_jet() { docker exec "$PG_JETABLE" psql -X -At -v ON_ERROR_STOP=1 -U "$DB_USER" -d "$DB_NAME" -c "$1" </dev/null; }
# Conteneur d'outils sans réseau, volume en lecture seule.
outils_ro() { local vol="$1"; shift; docker run --rm --network none --user 0 -v "$vol:/src:ro" --entrypoint "$1" "$OUTILS" "${@:2}" </dev/null; }

# Empreintes : « chemin<TAB>taille<TAB>mtime<TAB>sha256 », triées.
MANIFESTE='import hashlib,os,sys
r=sys.argv[1]; out=[]
for d,_,fs in os.walk(r):
    for f in fs:
        p=os.path.join(d,f)
        if not os.path.isfile(p) or os.path.islink(p): continue
        h=hashlib.sha256()
        with open(p,"rb") as fh:
            for b in iter(lambda: fh.read(1<<20), b""): h.update(b)
        st=os.stat(p); out.append("%s\t%d\t%d\t%s"%(os.path.relpath(p,r),st.st_size,int(st.st_mtime),h.hexdigest()))
print("\n".join(sorted(out)))'

echo "== Espace disque"
taille_db=$(psql_prod "SELECT pg_database_size(current_database())")
taille_fichiers=0
for v in "$VOL_MEDIA" "$VOL_PRIVE"; do
  t=$(outils_ro "$v" sh -c 'du -sk /src | cut -f1'); taille_fichiers=$((taille_fichiers + t * 1024))
done
libre=$(( $(df -Pk "$DEST" | awk 'NR==2{print $4}') * 1024 ))
besoin=$(( 2 * (taille_db + taille_fichiers) + 1073741824 ))
echo "Base : $((taille_db/1048576)) Mo ; fichiers : $((taille_fichiers/1048576)) Mo ; libre : $((libre/1048576)) Mo ; requis : $((besoin/1048576)) Mo"
[ "$libre" -ge "$besoin" ] || echec "espace disque insuffisant dans $DEST (rien n'a été remplacé)"

T0=$(date -u +%s)
REQ_COMPTES="SELECT 'SELECT '''||tablename||''', count(*) FROM public.\"'||tablename||'\";' FROM pg_tables WHERE schemaname='public' ORDER BY 1"
compter() { # $1 = prod|jet → « table|nombre » triés
  local q; q=$("psql_$1" "$REQ_COMPTES")
  docker exec -i "$([ "$1" = prod ] && echo "$PROD_PG" || echo "$PG_JETABLE")" \
    psql -X -At -F '|' -v ON_ERROR_STOP=1 -U "$DB_USER" -d "$DB_NAME" <<<"$q" | sort
}
ESSENTIELLES="accounts_customuser students_student grades_grade bulletins_bulletin payments_payment"
empreinte() { # $1 = prod|jet, $2 = table → md5 du contenu complet, ordonné
  "psql_$1" "SET TimeZone='UTC'; SELECT count(*)||':'||coalesce(md5(string_agg(t::text, E'\\n' ORDER BY t::text)),'vide') FROM public.\"$2\" t" | tail -1
}
existe() { [ "$(psql_prod "SELECT to_regclass('public.$1') IS NOT NULL")" = t ]; }

echo "== 1. PostgreSQL : sauvegarde"
compter prod >"$DEST/comptes_avant.txt"
for t in $ESSENTIELLES; do if existe "$t"; then empreinte prod "$t" >"$DEST/empreinte_avant_$t"; fi; done
docker exec "$PROD_PG" pg_dump -Fc -U "$DB_USER" -d "$DB_NAME" </dev/null >"$DEST/base.dump"
compter prod >"$DEST/comptes_apres.txt"
for t in $ESSENTIELLES; do if existe "$t"; then empreinte prod "$t" >"$DEST/empreinte_apres_$t"; fi; done
[ -s "$DEST/base.dump" ] || echec "dump vide"
echo "Dump : $(du -h "$DEST/base.dump" | cut -f1), $(wc -l <"$DEST/comptes_avant.txt") tables"

echo "== 2. Fichiers : sauvegarde"
for nom in media private_media; do
  vol=$([ "$nom" = media ] && echo "$VOL_MEDIA" || echo "$VOL_PRIVE")
  outils_ro "$vol" tar -C /src -cf - . >"$DEST/$nom.tar"
  tar -tf "$DEST/$nom.tar" >/dev/null || echec "archive $nom illisible"
  echo "$nom.tar : $(du -h "$DEST/$nom.tar" | cut -f1)"
done
( cd "$DEST" && sha256sum base.dump media.tar private_media.tar >SHA256SUMS )

echo "== 3. PostgreSQL : restauration dans un conteneur jetable sans réseau"
docker run -d --name "$PG_JETABLE" --network none -e POSTGRES_USER="$DB_USER" -e POSTGRES_DB="$DB_NAME" \
  -e POSTGRES_PASSWORD="$(od -An -tx1 -N16 /dev/urandom | tr -d ' \n')" "$IMAGE_PG" >/dev/null
pret=0
for _ in $(seq 1 90); do
  # TCP local : le serveur temporaire de l'initialisation n'écoute que sur le socket.
  if docker exec "$PG_JETABLE" pg_isready -h 127.0.0.1 -U "$DB_USER" -d "$DB_NAME" >/dev/null 2>&1; then pret=1; break; fi
  sleep 2
done
[ "$pret" = 1 ] || echec "PostgreSQL jetable non démarré"
docker exec -i "$PG_JETABLE" pg_restore --exit-on-error --no-owner --no-privileges -U "$DB_USER" -d "$DB_NAME" \
  <"$DEST/base.dump" || echec "pg_restore en erreur"
compter jet >"$DEST/comptes_restaures.txt"

python3 - "$DEST" <<'PY' || echec "base restaurée différente de la production"
import sys
d = sys.argv[1]
lire = lambda n: dict(l.rsplit("|", 1) for l in open(f"{d}/{n}").read().split("\n") if l)
av, ap, re = lire("comptes_avant.txt"), lire("comptes_apres.txt"), lire("comptes_restaures.txt")
erreurs = []
if set(re) != set(av):
    erreurs.append(f"tables différentes : manquantes={sorted(set(av)-set(re))} en trop={sorted(set(re)-set(av))}")
ecarts = 0
for t in sorted(set(av) & set(re)):
    a, b, r = int(av[t]), int(ap.get(t, av[t])), int(re[t])
    if not min(a, b) <= r <= max(a, b):
        erreurs.append(f"{t} : restaurée={r}, production avant={a} après={b}")
    ecarts += a != b
total = sum(int(v) for v in re.values())
print(f"Tables : {len(re)} restaurées / {len(av)} en production ; lignes restaurées : {total} ;"
      f" tables écrites pendant le dump : {ecarts}")
for e in erreurs: print("  ERREUR", e)
sys.exit(1 if erreurs else 0)
PY
# Intégrité des relations : mêmes contraintes (clés primaires, étrangères, unicité, CHECK) que la
# production, toutes validées. pg_restore recrée chaque clé étrangère en VÉRIFIANT les lignes :
# une relation orpheline fait échouer la restauration.
REQ_CONTRAINTES="SELECT conrelid::regclass::text||'|'||contype::text||'|'||conname::text||'|'||convalidated::text FROM pg_constraint WHERE connamespace='public'::regnamespace ORDER BY 1"
psql_prod "$REQ_CONTRAINTES" >"$DEST/contraintes_production.txt"
psql_jet "$REQ_CONTRAINTES" >"$DEST/contraintes_restaurees.txt"
if ! diff -q "$DEST/contraintes_production.txt" "$DEST/contraintes_restaurees.txt" >/dev/null; then
  diff "$DEST/contraintes_production.txt" "$DEST/contraintes_restaurees.txt" | head -20 || true
  echec "contraintes restaurées différentes de la production"
fi
nonvalidees=$(grep -c '|false$' "$DEST/contraintes_restaurees.txt" || true)
[ "$nonvalidees" = 0 ] || echec "$nonvalidees contraintes non validées dans la base restaurée"
echo "   Contraintes : $(wc -l <"$DEST/contraintes_restaurees.txt" | tr -d ' ') identiques à la production, dont $(grep -c '|f|' "$DEST/contraintes_restaurees.txt" || true) clés étrangères, toutes validées"
for t in $ESSENTIELLES; do
  [ -s "$DEST/empreinte_avant_$t" ] || { echo "   $t : absente de ce schéma"; continue; }
  r="$(empreinte jet "$t")"
  if [ "$r" = "$(cat "$DEST/empreinte_avant_$t")" ] || [ "$r" = "$(cat "$DEST/empreinte_apres_$t")" ]; then
    echo "   $t : contenu identique (${r%%:*} lignes, empreinte ${r#*:})"
  else
    echec "$t : contenu restauré différent de la production"
  fi
done

echo "== 4. Fichiers : restauration dans des volumes jetables, comparaison fichier par fichier"
for nom in media private_media; do
  vol=$([ "$nom" = media ] && echo "$VOL_MEDIA" || echo "$VOL_PRIVE")
  jet="feba-verif-$JETON-$nom"; VOLUMES_JETABLES+=("$jet")
  docker volume create "$jet" >/dev/null
  docker run --rm -i --network none --user 0 -v "$jet:/dst" --entrypoint tar "$OUTILS" -C /dst -xpf - <"$DEST/$nom.tar"
  docker run --rm --network none --user 0 -v "$jet:/src:ro" --entrypoint python3 "$OUTILS" -c "$MANIFESTE" /src \
    </dev/null >"$DEST/empreintes_${nom}_restaure.tsv"
  outils_ro "$vol" python3 -c "$MANIFESTE" /src >"$DEST/empreintes_${nom}_production.tsv"
  python3 - "$DEST" "$nom" "$T0" <<'PY' || echec "fichiers $nom restaurés différents de la production"
import sys
d, nom, t0 = sys.argv[1], sys.argv[2], int(sys.argv[3])
def lire(f):
    r = {}
    for l in open(f).read().split("\n"):
        if l:
            p, taille, mtime, h = l.rsplit("\t", 3)
            r[p] = (int(taille), int(mtime), h)
    return r
re, pr = lire(f"{d}/empreintes_{nom}_restaure.tsv"), lire(f"{d}/empreintes_{nom}_production.tsv")
recents = lambda p: pr[p][1] >= t0 - 1
manquants = [p for p in pr if p not in re and not recents(p)]
differents = [p for p in pr if p in re and re[p][2] != pr[p][2] and not recents(p)]
identiques = sum(1 for p in pr if p in re and re[p][2] == pr[p][2])
octets = sum(v[0] for v in re.values())
print(f"   {nom} : {len(re)} fichiers restaurés ({octets // 1048576} Mo), {len(pr)} en production,"
      f" {identiques} identiques (SHA-256), manquants={len(manquants)}, différents={len(differents)},"
      f" créés/modifiés depuis le début de la sauvegarde={sum(1 for p in pr if recents(p))}")
pdfs = [p for p in re if p.lower().endswith(".pdf")]
if pdfs:

    print(f"     PDF restaurés : {len(pdfs)} (contenu identique à la production au SHA-256 près)")
for p in (manquants + differents)[:20]: print("     ERREUR", p)
sys.exit(1 if manquants or differents else 0)
PY
  dossiers=$(cut -f1 "$DEST/empreintes_${nom}_restaure.tsv" | awk -F/ 'NF>1{print $1}' | sort | uniq -c | awk '{printf "%s=%s ", $2, $1}')
  echo "     par dossier : ${dossiers:-aucun}"
done

echo "== RÉSULTAT : sauvegarde complète ET restauration vérifiées (PostgreSQL, media, private_media)"
echo "Conservée dans : $DEST"
sed 's/^/   /' "$DEST/SHA256SUMS"
