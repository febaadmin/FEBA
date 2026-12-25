"""
Règles de notation FEBA — SOURCE UNIQUE DE VÉRITÉ.

Deux notions distinctes, longtemps confondues :

A. POIDS D'UNE ÉVALUATION (`assessment weight`)
   Depuis la V8, **toutes** les évaluations d'une matière pèsent pareil : 1,
   quel que soit leur type (devoir, interrogation, contrôle, examen, TP…).
   Exemple imposé : interrogation 12 et examen 5 → (12 + 5) / 2 = 8,5.

B. COEFFICIENT D'UNE MATIÈRE (`Subject.coefficient`)
   Inchangé : il pondère les MATIÈRES entre elles dans la moyenne générale
   (Mathématiques coeff 4 vs Arts coeff 1). Il n'a rien à voir avec (A).

BARÈME (déc. 2026) : 20 par défaut pour tous les niveaux ; 10 seulement sur choix
volontaire de l'administration, pour la maternelle et le primaire (voir
apps.grades.bareme). Les valeurs sont toujours enregistrées et calculées sur 20 ;
le barème ne change que la restitution. L'ancienne règle automatique « primaire sur
10 » (V8) est supprimée. Les formules de moyenne sont dans apps.grades.moteur.
"""
from decimal import Decimal, ROUND_HALF_UP

# (A) Poids unique de toute évaluation.
ASSESSMENT_WEIGHT = 1

# Barème de référence des calculs internes.
REFERENCE_SCALE = Decimal("20")


def normalize_to_reference(value, max_value=REFERENCE_SCALE):
    """Ramène une note à l'échelle interne /20 (ex. 45/50 → 18)."""
    if value is None:
        return None
    note = Decimal(str(value))
    maximum = Decimal(str(max_value or REFERENCE_SCALE))
    if maximum <= 0:
        raise ValueError(f"Barème invalide : {max_value!r}")
    if maximum == REFERENCE_SCALE:
        return note
    return note / maximum * REFERENCE_SCALE


def subject_average(values, max_values=None):
    """Moyenne d'une matière : moyenne ARITHMÉTIQUE des notes valides.

    Toutes les évaluations pèsent 1 (règle V8) : aucun type n'est privilégié.
    `values` ne doit contenir que des notes RÉELLES — une matière « non notée »
    n'envoie rien (elle ne vaut pas 0), tandis qu'un 0 réel compte bien.
    """
    notes = [v for v in (values or []) if v is not None]
    if not notes:
        return None
    if max_values:
        notes = [normalize_to_reference(v, m)
                 for v, m in zip(notes, max_values)]
    else:
        notes = [Decimal(str(v)) for v in notes]
    return sum(notes) / Decimal(len(notes))


def get_grading_scale(level=None, school_year=None):
    """
    Barème d'affichage d'un niveau pour une année : celui configuré par l'académie
    (apps.grades.bareme), 20 par défaut. Sans année, 20 : aucun niveau n'est sur 10
    automatiquement.
    """
    from .bareme import bareme_cycle
    return Decimal(bareme_cycle(school_year, getattr(level, "cycle", None)))


def convert_average_for_scale(value, scale=REFERENCE_SCALE):
    """Valeur sur 20 → barème d'affichage, au centième (délègue à apps.grades.bareme)."""
    from .bareme import vers_affichage
    return vers_affichage(value, int(Decimal(str(scale or REFERENCE_SCALE))))


def format_average(value, scale=REFERENCE_SCALE):
    """Rendu « 12.00/20 » (dénominateur explicite)."""
    converted = convert_average_for_scale(value, scale)
    if converted is None:
        return "-"
    return f"{converted:.2f}/{int(Decimal(str(scale)))}"


def scale_label(scale=REFERENCE_SCALE):
    """Libellé d'en-tête : « Moy. /20 »."""
    return f"Moy. /{int(Decimal(str(scale)))}"
