"""
Moteur de calcul des moyennes FEBA — SOURCE UNIQUE des formules (déc. 2026).

Fonctions pures (aucun accès à la base) : le modèle `Grade`, les bulletins PDF, les
tableaux de bord, les exports et le centre d'analyse leur fournissent des valeurs et
reçoivent le même résultat. Aucune autre formule ne doit exister ailleurs.

Échelle : toutes les notes et toutes les moyennes sont sur 20 (0 ≤ note ≤ 20).

Règles :

1. Moyenne d'une matière (dans un bulletin) = moyenne arithmétique de ses notes
   (toutes les évaluations pèsent 1). Une matière sans note n'a pas de moyenne
   (jamais 0) ; un 0 réel compte.
2. Moyenne d'un bulletin = moyenne des moyennes de matières, pondérée par le
   coefficient de la matière, sur les seules matières notées.
3. Moyenne d'un trimestre = moyenne arithmétique des moyennes des bulletins QUI ONT
   des notes : (B1 + B2) / 2 ; si un seul bulletin a des notes, sa moyenne ; si aucun,
   indisponible. Un bulletin sans note ne vaut jamais 0.
   Statut : « complet » si tous les bulletins prévus ont des notes, « provisoire » si
   certains n'en ont pas encore, « indisponible » si aucun n'en a.
4. Moyenne annuelle = (T1 + T2 + T3) / 3, chaque trimestre pèse pareil quel que soit
   son nombre de notes ou de bulletins. Officielle (« complet ») seulement si les
   trois trimestres ont une moyenne ; sinon la moyenne des trimestres disponibles est
   PROVISOIRE et signalée comme telle ; indisponible si aucun trimestre n'en a.
5. Précision : calculs en décimal exact, sans arrondi intermédiaire ; un seul arrondi
   au centième (demi vers le haut : 12,125 → 12,13) au moment de la restitution.
"""
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal

NOTE_MIN = Decimal("0")
NOTE_MAX = Decimal("20")
ECHELLE = 20
CENTIEME = Decimal("0.01")
TRIMESTRES = ("T1", "T2", "T3")

COMPLET = "complet"
PROVISOIRE = "provisoire"
INDISPONIBLE = "indisponible"


def decimal(valeur):
    """Decimal exact (une chaîne pour les flottants : 0.1 reste 0.1)."""
    if valeur is None:
        return None
    if isinstance(valeur, Decimal):
        return valeur
    return Decimal(str(valeur))


def arrondi(valeur):
    """Arrondi de restitution, unique : au centième, demi vers le haut."""
    v = decimal(valeur)
    return None if v is None else v.quantize(CENTIEME, rounding=ROUND_HALF_UP)


def note_valide(valeur):
    """True si 0 ≤ valeur ≤ 20 (une note hors échelle n'est jamais acceptée)."""
    v = decimal(valeur)
    return v is not None and v.is_finite() and NOTE_MIN <= v <= NOTE_MAX


def moyenne(valeurs):
    """Moyenne arithmétique exacte des valeurs présentes (None ignoré), ou None."""
    v = [decimal(x) for x in (valeurs or []) if x is not None]
    if not v:
        return None
    return sum(v, Decimal(0)) / Decimal(len(v))


def moyenne_ponderee(paires):
    """
    Moyenne pondérée exacte de [(valeur, coefficient)] : les valeurs None (matière non
    notée) sont exclues, pas comptées 0. None si rien n'est noté.
    """
    retenues = [(decimal(v), decimal(c)) for v, c in (paires or []) if v is not None]
    total_c = sum((c for _, c in retenues), Decimal(0))
    if not retenues or total_c <= 0:
        return None
    return sum((v * c for v, c in retenues), Decimal(0)) / total_c


@dataclass(frozen=True)
class Resultat:
    """Moyenne d'un trimestre ou d'une année, avec son état."""

    valeur: Decimal | None          # exacte (non arrondie)
    statut: str                     # complet | provisoire | indisponible
    disponibles: tuple = ()         # bulletins / trimestres qui ont une moyenne
    manquants: tuple = ()           # bulletins / trimestres prévus sans moyenne

    @property
    def arrondie(self):
        return arrondi(self.valeur)

    @property
    def officielle(self):
        return self.statut == COMPLET

    def pour_api(self):
        a = self.arrondie
        return {"valeur": float(a) if a is not None else None, "statut": self.statut,
                "provisoire": self.statut == PROVISOIRE,
                "disponibles": list(self.disponibles), "manquants": list(self.manquants)}


def resultat_trimestre(par_bulletin, attendus=1):
    """
    `par_bulletin` : {numéro: moyenne exacte ou None}. `attendus` : nombre de bulletins
    prévus pour ce trimestre (configuration de l'année). Un numéro présent dans
    `par_bulletin` au-delà de `attendus` est quand même pris en compte (aucune note
    n'est jamais ignorée).
    """
    numeros = sorted(set(range(1, max(int(attendus or 1), 1) + 1)) | set(par_bulletin or {}))
    dispo = tuple(n for n in numeros if (par_bulletin or {}).get(n) is not None)
    manquants = tuple(n for n in numeros if n not in dispo)
    if not dispo:
        return Resultat(None, INDISPONIBLE, (), manquants)
    valeur = moyenne([par_bulletin[n] for n in dispo])
    return Resultat(valeur, COMPLET if not manquants else PROVISOIRE, dispo, manquants)


def resultat_annuel(par_trimestre):
    """`par_trimestre` : {"T1": moyenne exacte ou None, "T2": …, "T3": …}."""
    dispo = tuple(t for t in TRIMESTRES if (par_trimestre or {}).get(t) is not None)
    manquants = tuple(t for t in TRIMESTRES if t not in dispo)
    if not dispo:
        return Resultat(None, INDISPONIBLE, (), manquants)
    valeur = moyenne([par_trimestre[t] for t in dispo])
    return Resultat(valeur, COMPLET if not manquants else PROVISOIRE, dispo, manquants)


def libelle_statut(resultat, quoi="trimestre"):
    """Mention lisible d'un résultat non officiel (vide s'il est complet)."""
    if resultat.statut == COMPLET:
        return ""
    if resultat.statut == INDISPONIBLE:
        return "Moyenne indisponible : aucune note exploitable."
    if quoi == "annee":
        return ("Moyenne annuelle provisoire : "
                + ", ".join(f"trimestre {t[1]}" for t in resultat.manquants) + " sans note.")
    return ("Moyenne provisoire : "
            + ", ".join(f"bulletin {n}" for n in resultat.manquants) + " sans note.")
