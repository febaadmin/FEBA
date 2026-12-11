"""
Contrôle du rattachement des notes aux bulletins (décembre 2026).

    python manage.py verifier_bulletins_notes [--school ID] [--json]

Le rattachement des notes historiques est fait par la migration grades/0015 : la
colonne `bulletin` est créée avec la valeur 1, donc toute note d'avant cette
migration se retrouve dans le bulletin 1 de SON trimestre (trimestre inchangé, aucune
note créée, supprimée ni dupliquée). Les contraintes de la base empêchent ensuite tout
bulletin vide, différent de 1/2, ou un bulletin 2 sur un examen.

Cette commande ne modifie RIEN : elle compte les notes par trimestre et par bulletin et
signale ce qui demande un examen humain, sans jamais déplacer une note :
- note sans trimestre reconnu (période vide ou inconnue) : aucun trimestre n'est
  attribué arbitrairement ;
- note active au bulletin 2 d'un trimestre configuré avec un seul bulletin (configuration
  modifiée hors de l'application) : l'affectation choisie par l'utilisateur est gardée ;
- pour information, les notes SUPPRIMÉES dans ce cas (leur restauration est refusée tant
  que le bulletin n'est pas réactivé).
Elle peut être relancée autant de fois que voulu (code de sortie 1 s'il y a des anomalies).
"""
import json

from django.core.management.base import BaseCommand
from django.db.models import Count

from apps.bulletins.models import nombre_bulletins
from apps.grades.models import Grade

PERIODES_CONNUES = {"T1", "T2", "T3", "exam"}


def rapport_rattachement(school_id=None):
    qs = Grade.objects.all()
    if school_id:
        qs = qs.filter(student__school_id=school_id)
    repartition = {}
    for ligne in qs.values("period", "bulletin").annotate(n=Count("id")).order_by("period", "bulletin"):
        repartition[f"{ligne['period'] or '(vide)'} · B{ligne['bulletin']}"] = ligne["n"]

    sans_trimestre = list(qs.exclude(period__in=PERIODES_CONNUES).values_list("id", flat=True))
    from apps.schools.models import SchoolYear
    hors_configuration, supprimees_hors_configuration = [], []
    for ligne in (qs.filter(period__in=("T1", "T2", "T3"), bulletin=2)
                  .values("school_year", "period", "is_deleted").annotate(n=Count("id"))):
        annee = SchoolYear.objects.filter(pk=ligne["school_year"]).first()
        if nombre_bulletins(annee, ligne["period"]) < 2:
            entree = {"school_year": ligne["school_year"], "period": ligne["period"], "notes": ligne["n"]}
            # Une note supprimée ne compte dans aucun calcul ; sa restauration est refusée
            # tant que son bulletin n'est pas réactivé. Information, pas anomalie.
            (supprimees_hors_configuration if ligne["is_deleted"] else hors_configuration).append(entree)
    return {
        "total": qs.count(),
        "repartition": repartition,
        "sans_trimestre": sans_trimestre,
        "bulletin_2_hors_configuration": hors_configuration,
        "supprimees_bulletin_2_hors_configuration": supprimees_hors_configuration,
    }


class Command(BaseCommand):
    help = "Vérifie (sans rien modifier) le rattachement des notes à un trimestre et un bulletin."

    def add_arguments(self, parser):
        parser.add_argument("--school", type=int, help="Limiter à une académie (id).")
        parser.add_argument("--json", action="store_true", help="Sortie JSON.")

    def handle(self, *args, **opts):
        r = rapport_rattachement(opts.get("school"))
        if opts["json"]:
            self.stdout.write(json.dumps(r, ensure_ascii=False, indent=2))
        else:
            self.stdout.write(f"Notes : {r['total']}")
            for cle, n in r["repartition"].items():
                self.stdout.write(f"  {cle} : {n}")
            self.stdout.write(f"Sans trimestre reconnu : {len(r['sans_trimestre'])} {r['sans_trimestre'][:50]}")
            self.stdout.write(f"Bulletin 2 hors configuration : {r['bulletin_2_hors_configuration']}")
            self.stdout.write(f"Notes supprimées sur un bulletin 2 désactivé (information) : "
                              f"{r['supprimees_bulletin_2_hors_configuration']}")
        if r["sans_trimestre"] or r["bulletin_2_hors_configuration"]:
            raise SystemExit(1)
