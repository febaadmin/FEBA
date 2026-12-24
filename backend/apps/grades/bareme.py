"""
Barème des notes — SOURCE UNIQUE du barème actif et des conversions (déc. 2026).

Règles :
- Barème par défaut : 20, pour TOUS les niveaux et toutes les nouvelles académies,
  années et classes.
- Le barème sur 10 est un CHOIX VOLONTAIRE d'un administrateur, par académie et par
  année scolaire, pour la maternelle et/ou le primaire seulement
  (`ConfigurationBulletins.bareme_maternelle` / `bareme_primaire`). Collège, lycée et
  tout autre cycle : 20, toujours.
- Valeur de référence : la note est ENREGISTRÉE et CALCULÉE sur 20 (`Grade.value`).
  Une note saisie sur 10 est normalisée une seule fois à la saisie (8/10 → 16/20) ;
  `Grade.bareme_saisie` garde le barème d'origine. Aucune conversion n'est déduite de
  la valeur (8/20 reste 8/20).
- Affichage : la valeur sur 20 est convertie dans le barème actif au moment de la
  restitution (API, PDF, documents), ici et nulle part ailleurs. Un même résultat est
  donc identique pour l'élève, son parent, son enseignant et l'administration.
- Un calcul ne mélange jamais deux barèmes : il se fait sur 20, la conversion
  n'intervient qu'à la fin, sur le résultat.
"""
from decimal import ROUND_HALF_UP, Decimal

REFERENCE = 20
BAREMES = (10, 20)
CYCLES_BAREME_10 = ("maternelle", "primaire")
CENTIEME = Decimal("0.01")


def bareme_autorise(cycle, bareme):
    """True si `bareme` est permis pour ce cycle (10 : maternelle et primaire seulement)."""
    return int(bareme) == REFERENCE or (int(bareme) == 10 and cycle in CYCLES_BAREME_10)


def _annee_enregistree(school_year):
    """L'année si c'est une année scolaire enregistrée ; sinon None (objet de rendu
    factice, aperçu sans base) — le barème retombe alors sur la référence 20."""
    from apps.schools.models import SchoolYear
    return school_year if isinstance(school_year, SchoolYear) and school_year.pk else None


def bareme_cycle(school_year, cycle):
    """Barème actif d'un cycle pour une année scolaire (20 par défaut)."""
    school_year = _annee_enregistree(school_year)
    if school_year is None or cycle not in CYCLES_BAREME_10:
        return REFERENCE
    from apps.bulletins.models import ConfigurationBulletins
    config = getattr(school_year, "_config_bareme_cache", None)
    if config is None:
        config = ConfigurationBulletins.objects.filter(school_year=school_year).first() or False
        try:
            school_year._config_bareme_cache = config
        except AttributeError:
            pass
    if not config:
        return REFERENCE
    return int(getattr(config, f"bareme_{cycle}", REFERENCE) or REFERENCE)


def classe_de_l_annee(student, school_year):
    """Classe de l'élève POUR l'année (inscription de l'année, sinon classe actuelle)."""
    if student is None:
        return None
    school_year = _annee_enregistree(school_year)
    if school_year is not None and getattr(student, "pk", None):
        from apps.students.models import StudentEnrollment
        insc = (StudentEnrollment.objects.filter(student=student, school_year=school_year, class_obj__isnull=False)
                .select_related("class_obj__level").first())
        if insc is not None:
            return insc.class_obj
    return getattr(student, "current_class", None)


def cycle_de_la_classe(klass):
    level = getattr(klass, "level", None) if klass is not None else None
    return getattr(level, "cycle", None)


def bareme_classe(klass, school_year=None):
    year = school_year or getattr(klass, "school_year", None)
    return bareme_cycle(year, cycle_de_la_classe(klass))


def bareme_eleve(student, school_year):
    """Barème actif des notes d'un élève pour une année."""
    return bareme_cycle(school_year, cycle_de_la_classe(classe_de_l_annee(student, school_year)))


def depuis_saisie(valeur, bareme):
    """Note saisie dans `bareme` → valeur de référence sur 20 (exacte)."""
    if valeur is None:
        return None
    v = Decimal(str(valeur))
    return v if int(bareme) == REFERENCE else v * REFERENCE / Decimal(int(bareme))


def vers_affichage(valeur20, bareme):
    """Valeur sur 20 → valeur dans le barème actif, arrondie au centième (demi vers le haut)."""
    if valeur20 is None:
        return None
    v = Decimal(str(valeur20))
    if int(bareme) != REFERENCE:
        v = v * Decimal(int(bareme)) / REFERENCE
    return v.quantize(CENTIEME, rounding=ROUND_HALF_UP)


def affichage_float(valeur20, bareme):
    v = vers_affichage(valeur20, bareme)
    return float(v) if v is not None else None


def saisie_valide(valeur, bareme):
    """0 ≤ valeur ≤ barème, deux décimales au plus."""
    try:
        v = Decimal(str(valeur).replace(",", "."))
    except Exception:
        return False
    return v.is_finite() and Decimal(0) <= v <= Decimal(int(bareme)) and v == v.quantize(CENTIEME)


def libelle(bareme):
    return f"/{int(bareme)}"


class SaisieInvalide(ValueError):
    pass


def message_hors_bareme(bareme):
    return f"La note doit être un nombre entre 0 et {int(bareme)} (barème sur {int(bareme)}, deux décimales au plus)."


def normaliser_saisie(valeur, bareme):
    """Note SAISIE dans le barème actif → valeur de référence sur 20.

    Seul point de conversion à l'entrée : appelé une fois par saisie (API unitaire,
    groupée, grille). Lève SaisieInvalide hors de [0, barème] ou au-delà du centième.
    """
    if valeur is None or str(valeur).strip() == "":
        raise SaisieInvalide(message_hors_bareme(bareme))
    if not saisie_valide(valeur, bareme):
        raise SaisieInvalide(message_hors_bareme(bareme))
    return depuis_saisie(Decimal(str(valeur).replace(",", ".")), bareme)


class MemoBareme:
    """Barèmes résolus pendant une requête (une liste de notes ne relit pas la base à chaque ligne)."""

    def __init__(self):
        self._eleves = {}

    def eleve(self, student, school_year):
        cle = (getattr(student, "pk", None), getattr(school_year, "pk", None))
        if cle not in self._eleves:
            self._eleves[cle] = bareme_eleve(student, school_year)
        return self._eleves[cle]

    def precharger(self, notes):
        """Résout en DEUX requêtes (inscriptions, configurations) le barème de toutes les
        notes d'une liste — même règle que `bareme_eleve`, sans requête par élève."""
        from apps.bulletins.models import ConfigurationBulletins
        from apps.students.models import StudentEnrollment
        paires = {(n.student_id, n.school_year_id): n for n in notes
                  if n is not None and (n.student_id, n.school_year_id) not in self._eleves}
        if not paires:
            return
        eleves = {sid for sid, _ in paires}
        annees = {yid for _, yid in paires if yid}
        classes = {}
        ordre = StudentEnrollment._meta.ordering or ["pk"]
        for insc in (StudentEnrollment.objects.filter(student_id__in=eleves, school_year_id__in=annees,
                                                      class_obj__isnull=False)
                     .select_related("class_obj__level").order_by(*ordre)):
            classes.setdefault((insc.student_id, insc.school_year_id), insc.class_obj)
        configs = {c.school_year_id: c for c in ConfigurationBulletins.objects.filter(school_year_id__in=annees)}
        for (sid, yid), note in paires.items():
            klass = classes.get((sid, yid)) or getattr(note.student, "current_class", None)
            cycle = cycle_de_la_classe(klass)
            config = configs.get(yid) if yid else None
            self._eleves[(sid, yid)] = (int(getattr(config, f"bareme_{cycle}", REFERENCE) or REFERENCE)
                                        if config is not None and cycle in CYCLES_BAREME_10 else REFERENCE)


#: Clés qui portent une NOTE ou une MOYENNE (sur 20 en interne) dans les réponses de
#: l'API. Les coefficients, effectifs, pourcentages et poids ne sont jamais convertis.
CLES_NOTES = frozenset({
    "value", "average", "moyenne", "fr_average", "en_average", "bilingual_average",
    "general_average", "annual_average", "trimester_average", "class_average",
    "fr_min", "fr_max", "en_min", "en_max", "bi_min", "bi_max", "general_min", "general_max",
    "min_average", "max_average", "highest", "lowest",
})


def convertir_reponse(obj, bareme, cles=CLES_NOTES):
    """Copie de `obj` (dict / liste imbriqués) dont les notes et moyennes sont restituées
    dans `bareme`, arrondies une seule fois au centième.

    Quand la valeur exacte est fournie à côté de la valeur arrondie (`moyenne_exacte`
    pour `average`, dictionnaire `_exactes`), c'est elle qui est convertie : jamais de
    double arrondi (14,2857 → 7,14 sur 10, pas 14,29 → 7,15). Les clés techniques
    `_exactes` ne sont pas renvoyées."""
    if isinstance(obj, dict):
        exactes = dict(obj.get("_exactes") or {})
        if "moyenne_exacte" in obj:
            exactes.setdefault("average", obj["moyenne_exacte"])
        sortie = {}
        for k, v in obj.items():
            if k == "_exactes":
                continue
            if k in cles and (isinstance(v, (int, float, Decimal)) or v is None) and not isinstance(v, bool):
                source = exactes.get(k, v)
                sortie[k] = affichage_float(source, bareme) if source is not None else None
            else:
                sortie[k] = convertir_reponse(v, bareme, cles)
        return sortie
    if isinstance(obj, list):
        return [convertir_reponse(i, bareme, cles) for i in obj]
    if isinstance(obj, Decimal):
        return float(obj)
    return obj
