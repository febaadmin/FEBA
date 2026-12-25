#!/bin/sh
# Correctif officiel de Pillow pour GHSA-rr9w-vmjp-9cg9 / CVE-2026-137940,
# appliqué à Pillow 13.0.0 en attendant une version officielle qui le contienne.
#
# Provenance exacte (voir PROVENANCE.md) :
#   - source : sdist officiel pillow-13.0.0.tar.gz publié sur PyPI (SHA-256 vérifié) ;
#   - correctif : commit upstream f1d7ae17507a9131ee5f7599dd045a6ef4d40e08
#     (PR python-pillow/Pillow#10641), partie src/_imagingmath.c, inchangée ;
#   - seule l'extension PIL._imagingmath est recompilée ; tous les autres fichiers
#     de la roue officielle 13.0.0 restent ceux publiés par Pillow.
# Le script s'arrête dès qu'une empreinte ou une vérification ne correspond pas.
set -eu

ICI="$(cd "$(dirname "$0")" && pwd)"
SDIST_URL="https://files.pythonhosted.org/packages/ce/a4/9cc30690a394a8305e8be4c9036aa16d0dfddadd09079860b582f562496d/pillow-13.0.0.tar.gz"
SDIST_SHA256="cdcd1ba258178f7356d74170c9a81ba4eab6a5d55748bc402a5a2a6fe6be3510"
SOURCE_SHA256="ec159e5f604c49120db05879aecb50bf18e69a9ec71e1d765fb2315cfe5712a9"
CORRIGE_SHA256="d697d3af7939a965bd9d1d8778b4e5a65d9393cbaa9b74f8146e1f6a3de7d1dc"
PY="${PYTHON:-python}"

version="$("$PY" -c 'import PIL; print(PIL.__version__)')"
if [ "$version" != "13.0.0" ]; then
    echo "ERREUR : Pillow $version installé ; ce correctif ne vaut que pour 13.0.0." >&2
    echo "Une nouvelle version de Pillow : retirer ce correctif et l'exception pip-audit." >&2
    exit 1
fi

travail="$(mktemp -d)"
trap 'rm -rf "$travail"' EXIT
cd "$travail"

"$PY" - "$SDIST_URL" <<'PYEOF'
import sys, urllib.request
with urllib.request.urlopen(sys.argv[1], timeout=120) as r, open("pillow.tar.gz", "wb") as f:
    f.write(r.read())
PYEOF
echo "$SDIST_SHA256  pillow.tar.gz" | sha256sum -c -

tar xzf pillow.tar.gz pillow-13.0.0/src/_imagingmath.c pillow-13.0.0/src/libImaging
cd pillow-13.0.0
echo "$SOURCE_SHA256  src/_imagingmath.c" | sha256sum -c -
patch -p1 --forward --no-backup-if-mismatch < "$ICI/f1d7ae17_imagingmath.patch"
echo "$CORRIGE_SHA256  src/_imagingmath.c" | sha256sum -c -

cible="$("$PY" -c 'import PIL._imagingmath as m; print(m.__file__)')"
inc="$("$PY" -c 'import sysconfig; print(sysconfig.get_paths()["include"])')"
cflags="$("$PY" -c 'import sysconfig; print(sysconfig.get_config_var("CFLAGS") or "")')"
# Mêmes options que la construction setuptools de Pillow (Extension ... libraries=["m"]).
# shellcheck disable=SC2086
${CC:-cc} $cflags -fPIC -shared -I"$inc" -Isrc/libImaging src/_imagingmath.c -lm -o _imagingmath.so

cp _imagingmath.so "$cible"
"$PY" "$ICI/verifier.py"

marque="$(dirname "$cible")/FEBA_GHSA-rr9w-vmjp-9cg9.txt"
{
    echo "Correctif f1d7ae17507a9131ee5f7599dd045a6ef4d40e08 appliqué à Pillow 13.0.0"
    echo "sdist sha256 $SDIST_SHA256"
    echo "_imagingmath.c corrigé sha256 $CORRIGE_SHA256"
    echo "$(sha256sum "$cible" | cut -d' ' -f1)  $(basename "$cible")"
} > "$marque"
echo "Correctif Pillow GHSA-rr9w-vmjp-9cg9 appliqué : $cible"
