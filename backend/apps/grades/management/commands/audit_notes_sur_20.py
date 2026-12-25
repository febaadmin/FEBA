"""
Audit en LECTURE SEULE de l'échelle des notes (déc. 2026) : toutes les notes de FEBA
doivent être sur 20.

    python manage.py audit_notes_sur_20 [--school ID] [--json]

Rapporte, par académie et par cycle :
- le nombre de notes (actives / supprimées), minimum, maximum, moyenne brute ;
- les notes HORS de [0, 20] (anomalie : écriture directe en base) ;
- les épreuves en ligne dont la note maximale n'est pas 20, et leurs tentatives ;
- les classes « à vérifier » : au moins 10 notes, toutes ≤ 10. Ce n'est PAS une
  conversion : un enseignant a pu saisir des notes sur 10 dans un champ sur 20. Une
  personne doit le confirmer (avec l'enseignant, les copies) avant toute correction,
  faite note par note dans l'interface, avec justification et historique.

Rien n'est modifié. Code de sortie 1 s'il existe des notes hors de [0, 20] ou des
épreuves qui ne sont pas sur 20.
"""
import json
from collections import defaultdict

from django.core.management.base import BaseCommand
from django.db.models import Avg, Count, Max, Min, Q
from django.db.models.functions import Coalesce

SEUIL_CLASSE_A_VERIFIER = 10


def rapport_echelle(school_id=None):
    from apps.evaluations.models import Epreuve, Tentative
    from apps.grades.models import Grade, GradeHistory

    notes = Grade.objects.all()
    if school_id:
        notes = notes.filter(student__school_id=school_id)
    notes = notes.annotate(
        cycle=Coalesce("enrollment__class_obj__level__cycle", "student__current_class__level__cycle"),
        classe=Coalesce("enrollment__class_obj_id", "student__current_class_id"),
    )
    hors = notes.filter(Q(value__lt=0) | Q(value__gt=20))
    par_cycle = {}
    for r in notes.values("cycle").annotate(n=Count("id"), actives=Count("id", filter=Q(is_deleted=False)),
                                            mini=Min("value"), maxi=Max("value"), moy=Avg("value"),
                                            au_plus_10=Count("id", filter=Q(value__lte=10))).order_by("cycle"):
        par_cycle[r["cycle"] or "non renseigné"] = {
            "notes": r["n"], "actives": r["actives"], "minimum": _f(r["mini"]), "maximum": _f(r["maxi"]),
            "moyenne_brute": _f(r["moy"], 2), "notes_au_plus_10": r["au_plus_10"]}

    a_verifier = []
    from apps.classes.models import Class
    stats = (notes.filter(is_deleted=False).values("classe").annotate(n=Count("id"), maxi=Max("value"))
             .filter(n__gte=SEUIL_CLASSE_A_VERIFIER, maxi__lte=10))
    noms = {c.pk: c.name for c in Class.objects.filter(pk__in=[s["classe"] for s in stats])}
    for s in stats:
        a_verifier.append({"classe_id": s["classe"], "classe": noms.get(s["classe"], "?"), "notes": s["n"],
                           "maximum": _f(s["maxi"])})

    epreuves = Epreuve.objects.exclude(note_max=20)
    if school_id:
        epreuves = epreuves.filter(school_id=school_id)
    historique_hors = GradeHistory.objects.filter(Q(new_value__lt=0) | Q(new_value__gt=20) | Q(old_value__lt=0) | Q(old_value__gt=20))
    if school_id:
        historique_hors = historique_hors.filter(grade__student__school_id=school_id)

    return {
        "echelle": 20,
        "notes": notes.count(),
        "notes_actives": notes.filter(is_deleted=False).count(),
        "hors_0_20": list(hors.values_list("pk", flat=True)[:200]),
        "nombre_hors_0_20": hors.count(),
        "par_cycle": par_cycle,
        "classes_a_verifier": a_verifier,
        "epreuves_pas_sur_20": [{"id": e.pk, "titre": e.titre, "note_max": _f(e.note_max),
                                 "tentatives": Tentative.objects.filter(epreuve=e).count()} for e in epreuves],
        "historique_hors_0_20": historique_hors.count(),
        "conversion_necessaire": 0,
        "explication": ("Les notes ont toujours été enregistrées sur 20 (validateurs 0-20 depuis la "
                        "migration 0001, saisie simple, groupée, import et API sur 20) ; l'affichage sur 10 "
                        "des niveaux 1 à 11 n'était qu'une conversion d'affichage. Aucune note n'est "
                        "convertie automatiquement."),
    }


def _f(v, n=None):
    if v is None:
        return None
    return round(float(v), n) if n is not None else float(v)


class Command(BaseCommand):
    help = "Audit en lecture seule : toutes les notes sont-elles sur 20 ? (aucune modification)"

    def add_arguments(self, parser):
        parser.add_argument("--school", type=int, help="Limiter à une académie (identifiant).")
        parser.add_argument("--json", action="store_true", help="Sortie JSON.")

    def handle(self, *args, **opts):
        r = rapport_echelle(opts.get("school"))
        if opts.get("json"):
            self.stdout.write(json.dumps(r, ensure_ascii=False, indent=2))
        else:
            w = self.stdout.write
            w(f"Échelle de référence : sur {r['echelle']}")
            w(f"Notes : {r['notes']} (actives : {r['notes_actives']})")
            for cycle, c in r["par_cycle"].items():
                w(f"  {cycle:15} {c['notes']:6} notes  min {c['minimum']}  max {c['maximum']}  "
                  f"moyenne brute {c['moyenne_brute']}  ≤ 10 : {c['notes_au_plus_10']}")
            w(f"Notes hors de [0, 20] : {r['nombre_hors_0_20']} {r['hors_0_20'][:20] if r['hors_0_20'] else ''}")
            w(f"Historique hors de [0, 20] : {r['historique_hors_0_20']}")
            w(f"Épreuves en ligne pas sur 20 : {len(r['epreuves_pas_sur_20'])}")
            for e in r["epreuves_pas_sur_20"]:
                w(f"  épreuve {e['id']} « {e['titre']} » sur {e['note_max']} ({e['tentatives']} tentative(s))")
            w(f"Classes à vérifier (≥ {SEUIL_CLASSE_A_VERIFIER} notes, toutes ≤ 10) : {len(r['classes_a_verifier'])}")
            for c in r["classes_a_verifier"]:
                w(f"  {c['classe']} (id {c['classe_id']}) : {c['notes']} notes, maximum {c['maximum']}")
            w(f"Notes à convertir automatiquement : {r['conversion_necessaire']}")
            w(r["explication"])
        if r["nombre_hors_0_20"] or r["epreuves_pas_sur_20"]:
            raise SystemExit(1)
