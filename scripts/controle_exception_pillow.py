"""Contrôle BLOQUANT de l'exception pip-audit GHSA-rr9w-vmjp-9cg9 (Pillow).

Échoue (code 1), ce qui fait échouer la CI et donc le déploiement :
  - après le 31/01/2027 (échéance maximale fixée par le responsable du projet) ;
  - dès que PyPI publie une version de Pillow postérieure à 13.0.0 : il faut alors
    passer à la version officielle, retirer securite/pillow_ghsa_rr9w/ et l'exception ;
  - si backend/requirements/base.txt ne fixe plus Pillow==13.0.0 alors que l'exception existe ;
  - si PyPI est injoignable (on ne présume jamais que tout va bien).
"""
import datetime
import json
import re
import sys
import urllib.request
from pathlib import Path

ECHEANCE = datetime.date(2027, 1, 31)
VERSION_CORRIGEE_LOCALEMENT = (13, 0, 0)
RACINE = Path(__file__).resolve().parent.parent


def version(v):
    m = re.match(r"^(\d+)\.(\d+)\.(\d+)$", v)
    return tuple(int(x) for x in m.groups()) if m else None


def main() -> int:
    aujourd_hui = datetime.date.today()
    if aujourd_hui > ECHEANCE:
        print(f"ÉCHEC : exception GHSA-rr9w-vmjp-9cg9 expirée le {ECHEANCE:%d/%m/%Y}. La retirer.")
        return 1
    base = (RACINE / "backend/requirements/base.txt").read_text()
    if "Pillow==13.0.0" not in base:
        print("ÉCHEC : Pillow n'est plus fixé à 13.0.0 ; retirer l'exception et securite/pillow_ghsa_rr9w/.")
        return 1
    try:
        with urllib.request.urlopen("https://pypi.org/pypi/pillow/json", timeout=60) as r:
            versions = json.load(r)["releases"].keys()
    except Exception as exc:  # noqa: BLE001
        print(f"ÉCHEC : PyPI injoignable ({exc}) ; impossible de vérifier l'échéance de l'exception.")
        return 1
    nouvelles = sorted(v for v in versions if (t := version(v)) and t > VERSION_CORRIGEE_LOCALEMENT)
    if nouvelles:
        print(f"ÉCHEC : Pillow {', '.join(nouvelles)} publié. Mettre Pillow à jour, retirer le correctif "
              "local securite/pillow_ghsa_rr9w/ et l'exception pip-audit GHSA-rr9w-vmjp-9cg9.")
        return 1
    print(f"Exception GHSA-rr9w-vmjp-9cg9 encore justifiée : aucune version de Pillow > 13.0.0 sur PyPI ; "
          f"échéance {ECHEANCE:%d/%m/%Y} ({(ECHEANCE - aujourd_hui).days} jours).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
