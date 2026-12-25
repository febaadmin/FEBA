# Correctif Pillow GHSA-rr9w-vmjp-9cg9 / CVE-2026-137940

**Faille.** `PIL.ImageMath`, mode `I` : `INT32_MIN / -1` et `INT32_MIN % -1` provoquent un
dépassement entier, donc un SIGFPE qui tue le processus (déni de service). Pillow `<= 13.0.0`.

**Correctif officiel.** Commit `f1d7ae17507a9131ee5f7599dd045a6ef4d40e08` de python-pillow/Pillow,
PR #10641 « Avoid overflow in ImageMath I mode division and modulo by -1 », fusionnée le
27/11/2026 dans `main`. Au 25/12/2026, aucune version publiée sur PyPI ne le contient
(dernière version : 13.0.0 ; avis GitHub : `first_patched_version: null`).

**Ce que FEBA applique** (`appliquer.sh`, exécuté dans `backend/Dockerfile.prod` et dans la CI) :

| Élément | Valeur vérifiée |
|---|---|
| Roue installée | `Pillow==13.0.0` officielle (PyPI), inchangée sauf une extension |
| Source | sdist officiel `pillow-13.0.0.tar.gz`, SHA-256 `cdcd1ba258178f7356d74170c9a81ba4eab6a5d55748bc402a5a2a6fe6be3510` |
| `src/_imagingmath.c` d'origine | SHA-256 `ec159e5f…5712a9` (blob git `3181bca2` = tag `13.0.0`) |
| Correctif | `f1d7ae17_imagingmath.patch` = partie `src/_imagingmath.c` du commit upstream, sans modification |
| `src/_imagingmath.c` corrigé | SHA-256 `d697d3af…e7d1dc` |
| Fichier remplacé | `PIL/_imagingmath.cpython-312-*.so` uniquement ; trace dans `PIL/FEBA_GHSA-rr9w-vmjp-9cg9.txt` |

Toute empreinte différente, une version de Pillow autre que 13.0.0 ou un résultat incorrect
de `verifier.py` fait échouer la construction de l'image.

**Vérification** (`verifier.py`, sous-processus par cas) : avant correctif, `I -2147483648 / -1`
et `% -1` terminent le processus (code -8, SIGFPE) ; après, ils donnent `-2147483648` et `0`
(valeurs des tests upstream), et les 12 autres cas (division, modulo, zéro, flottants) sont inchangés.
Exécuté : à la construction de l'image, dans le job « Images Docker » de la CI, par
`tests/test_pillow_int32_min.py` (suite backend) et par le déploiement avant toute bascule.

**Défense en profondeur conservée.** `ImageMath` reste neutralisé au démarrage de Django,
WSGI et Celery (`apps/core/apps.py`, `tests/test_pillow_imagemath.py`).

**Exception pip-audit.** pip-audit lit `Pillow==13.0.0` dans les requirements et ne peut pas savoir
que l'extension est corrigée : l'avis est ignoré (et lui seul) dans `.github/workflows/ci.yml`,
avec l'accord du responsable du projet du 25/12/2026.

**Retrait.** `scripts/controle_exception_pillow.py` fait échouer la CI (donc le déploiement) dès
qu'une version de Pillow > 13.0.0 est publiée sur PyPI, et après le 31/01/2027. Retirer alors :
ce dossier, les lignes `appliquer.sh` (Dockerfile.prod, ci.yml), l'étape de vérification du
déploiement, `--ignore-vuln GHSA-rr9w-vmjp-9cg9` et le script de contrôle ; passer Pillow à la
version officielle.
