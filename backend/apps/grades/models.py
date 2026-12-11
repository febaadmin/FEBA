"""
Grade model — v18 FEBA Bilingual
Corrections critiques :
  1. Système bilingue : Moy FR × 60% + Moy EN × 40% = Moy Bilingue
  2. Système de lettres : A+/A/A-/B+/B/B-/C+/C/C-/D+/D/D-/F
  3. Calcul annuel correct : (T1+T2+T3) / nb_trimestres
  4. Matières maternelle : notation en lettres uniquement
  5. Zéro régression sur logique existante
"""
from decimal import Decimal
from django.db import models
from django.core.validators import MinValueValidator, MaxValueValidator

# V8 — règles de notation centralisées (poids d'évaluation, barèmes /10 ou /20)
from .grading import ASSESSMENT_WEIGHT, subject_average
from apps.students.models import Student
from apps.subjects.models import Subject
from apps.schools.models import SchoolYear


# ─── Letter Grade System ──────────────────────────────────────────────────────

LETTER_GRADES = [
    (Decimal('19.5'), 'A+', 'Exceptionnel',  '⭐⭐⭐⭐⭐'),
    (Decimal('18.0'), 'A',  'Excellent',      '⭐⭐⭐⭐⭐'),
    (Decimal('16.0'), 'A-', 'Très bon',       '⭐⭐⭐⭐'),
    (Decimal('15.0'), 'B+', 'Bon',            '⭐⭐⭐⭐'),
    (Decimal('13.0'), 'B',  'Bon',            '⭐⭐⭐'),
    (Decimal('12.0'), 'B-', 'Assez bon',      '⭐⭐⭐'),
    (Decimal('11.0'), 'C+', 'Correct',        '⭐⭐'),
    (Decimal('10.0'), 'C',  'Moyen',          '⭐⭐'),
    (Decimal('9.0'),  'C-', 'Suffisant',      '⭐'),
    (Decimal('8.0'),  'D+', 'Faible',         '⭐'),
    (Decimal('6.0'),  'D',  'Faible',         '⚠️'),
    (Decimal('4.0'),  'D-', 'Très faible',    '⚠️'),
    (Decimal('0'),    'F',  'Échec',          '❌'),
]


def get_letter_grade(value):
    """Return (letter, meaning, stars) for a numeric grade /20."""
    if value is None:
        return None, None, None
    v = Decimal(str(value))
    for threshold, letter, meaning, stars in LETTER_GRADES:
        if v >= threshold:
            return letter, meaning, stars
    return 'F', 'Échec', '❌'


# ─── Barème officiel des appréciations (source unique de vérité) ─────────────
# Seuils inclusifs bas : une note n de [seuil, seuil_supérieur[ reçoit le
# libellé du seuil. 19 → EXCELLENT, 18,99 → TRÈS SATISFAISANT, etc.
# Toute autre logique (bulletins, exports, dashboards, API) DOIT passer par
# get_appreciation() — ne pas dupliquer ces seuils ailleurs.
APPRECIATION_SCALE = [
    (Decimal('19'), 'EXCELLENT'),
    (Decimal('17'), 'TRÈS SATISFAISANT'),
    (Decimal('15'), 'SATISFAISANT'),
    (Decimal('13'), 'ACCEPTABLE'),
    (Decimal('11'), 'PEUT MIEUX FAIRE'),
    (Decimal('9'),  'INSUFFISANT'),
    (Decimal('7'),  'TRÈS INSUFFISANT'),
    (Decimal('4'),  'FAIBLE'),
    (Decimal('0'),  'TRÈS FAIBLE'),
]


def get_appreciation(value, max_value=20, *, academy=None, cycle=None,
                     language='fr', cache=None):
    """
    Appréciation officielle d'une note.

    value      : note obtenue (None → '—', l'absence de note n'est pas une erreur)
    max_value  : barème de la note (20 par défaut). Les seuils étant des
                 POURCENTAGES de la note maximale, 45/50, 18/20 et 9/10
                 reçoivent la même appréciation.
    academy    : académie dont le barème s'applique (AppreciationRule).
                 Sans académie : barème historique ci-dessus.
    cycle      : cycle du niveau (« college »…) si l'académie a un barème
                 propre à ce cycle.

    Une valeur non numérique, un barème nul/négatif ou une note hors
    [0, barème] lèvent ValueError : les données invalides doivent être
    rejetées par la validation, jamais converties en appréciation trompeuse.

    Calcul délégué à apps.grades.appreciations (source unique).
    """
    from .appreciations import appreciation_for

    return appreciation_for(value, max_value, academy=academy, cycle=cycle,
                            language=language, cache=cache)


# ─── Grade Model ─────────────────────────────────────────────────────────────

def verifier_bulletin(school_year, period, bulletin):
    """Refuse une note rattachée à un bulletin inexistant pour ce trimestre de cette année."""
    from django.core.exceptions import ValidationError
    from apps.bulletins.models import nombre_bulletins
    if bulletin not in (1, 2):
        raise ValidationError({'bulletin': 'Le bulletin doit être 1 ou 2.'})
    if period not in ('T1', 'T2', 'T3'):
        if bulletin != 1:
            raise ValidationError({'bulletin': "Une note d'examen appartient au bulletin 1."})
        return
    n = nombre_bulletins(school_year, period)
    if bulletin > n:
        raise ValidationError({'bulletin': f"Le {period} n'a que {n} bulletin pour cette année : le bulletin {bulletin} n'est pas activé."})


class Grade(models.Model):
    PERIOD_CHOICES = [
        ('T1',   'Trimestre 1'),
        ('T2',   'Trimestre 2'),
        ('T3',   'Trimestre 3'),
        ('exam', 'Examen'),
    ]
    # Les valeurs internes ('interrogation', 'examen', …) sont des identifiants
    # métier STABLES stockés en base — ne jamais les renommer, seuls les
    # libellés affichés changent (compatibilité des données existantes).
    NOTE_TYPE_CHOICES = [
        ('devoir',        'Devoir'),
        ('interrogation', 'Interrogation / Devoir de classe'),
        ('controle',      'Contrôle'),
        ('examen',        'Examen / Évaluation'),
        ('tp',            'Travaux Pratiques'),
        ('autre',         'Autre'),
    ]

    student     = models.ForeignKey(Student,    on_delete=models.CASCADE, related_name='grades')
    subject     = models.ForeignKey(Subject,    on_delete=models.CASCADE, related_name='grades')
    teacher     = models.ForeignKey(
        'teachers.Teacher', on_delete=models.SET_NULL, null=True, blank=True,
        related_name='grades_given',
    )
    school_year = models.ForeignKey(SchoolYear, on_delete=models.CASCADE, related_name='grades')
    # Rattachement à l'inscription annuelle de l'élève (StudentEnrollment).
    # Nullable pour compatibilité avec les notes déjà existantes avant la
    # migration de backfill ; toute nouvelle note créée via l'API passe
    # désormais systématiquement par get_or_create_enrollment().
    enrollment = models.ForeignKey(
        'students.StudentEnrollment', on_delete=models.SET_NULL, null=True, blank=True,
        related_name='grades',
        help_text="Inscription annuelle de l'élève correspondant à cette note (cohérence élève ↔ classe ↔ année).",
    )
    period      = models.CharField(max_length=5, choices=PERIOD_CHOICES)
    # Bulletin du trimestre auquel la note appartient (1 ou 2, selon la configuration
    # de l'année : apps.bulletins.models.ConfigurationBulletins). Les notes antérieures à
    # décembre 2026 sont rattachées au bulletin 1 (seul bulletin qui existait alors).
    # Examen : toujours 1.
    bulletin    = models.PositiveSmallIntegerField(
        default=1, choices=[(1, 'Bulletin 1'), (2, 'Bulletin 2')],
        help_text="Bulletin du trimestre (1 ou 2).",
    )
    value       = models.DecimalField(
        max_digits=4, decimal_places=2,
        validators=[MinValueValidator(0), MaxValueValidator(20)],
    )
    note_type = models.CharField(max_length=20, choices=NOTE_TYPE_CHOICES, default='devoir')
    # V8 — POIDS DE L'ÉVALUATION : toujours 1. Toutes les évaluations d'une
    # matière pèsent pareil (un examen ne compte pas plus qu'une
    # interrogation). Le champ est conservé pour l'historique et la
    # compatibilité, mais il est normalisé à 1 à chaque enregistrement.
    # Ne pas confondre avec Subject.coefficient (pondération des MATIÈRES).
    note_coefficient = models.PositiveSmallIntegerField(
        default=ASSESSMENT_WEIGHT,
        validators=[MinValueValidator(1)],
        help_text="Poids de l'évaluation - toujours 1 (règle FEBA V8).",
    )
    comment    = models.TextField(blank=True)
    graded_at  = models.DateField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    is_deleted = models.BooleanField(default=False)
    deleted_at = models.DateTimeField(null=True, blank=True)
    deleted_by = models.ForeignKey(
        'accounts.CustomUser', null=True, blank=True,
        on_delete=models.SET_NULL, related_name='deleted_grades',
    )

    class Meta:
        verbose_name = 'Note'
        ordering = ['-created_at']
        constraints = [
            models.CheckConstraint(condition=models.Q(bulletin__in=(1, 2)), name='grade_bulletin_1_ou_2'),
            models.CheckConstraint(condition=~models.Q(period='exam') | models.Q(bulletin=1), name='grade_examen_bulletin_1'),
        ]
        indexes = [models.Index(fields=['student', 'school_year', 'period', 'bulletin'], name='grade_eleve_periode_bulletin')]

    def __str__(self):
        return (
            f'{self.student} - {self.subject} - {self.period} '
            f'[{self.get_note_type_display()}] : {self.value}/20'
        )

    def clean(self):
        super().clean()
        verifier_bulletin(self.school_year, self.period, self.bulletin)

    def save(self, *args, **kwargs):
        # Bulletin : jamais un numéro inexistant pour ce trimestre (contrôle serveur,
        # quel que soit le point d'entrée : API, saisie groupée, import, commande).
        if self._state.adding or self._bulletin_modifie():
            verifier_bulletin(self.school_year, self.period, self.bulletin)
        # V8 — le poids d'une évaluation est TOUJOURS 1, quel que soit son
        # type. Normalisation côté backend (source de vérité) : même une
        # requête API envoyant un autre coefficient est ramenée à 1.
        if self.note_coefficient != ASSESSMENT_WEIGHT:
            self.note_coefficient = ASSESSMENT_WEIGHT
            if "update_fields" in kwargs and kwargs["update_fields"] is not None:
                kwargs["update_fields"] = set(kwargs["update_fields"]) | {"note_coefficient"}
        return super().save(*args, **kwargs)

    def _bulletin_modifie(self):
        if not self.pk:
            return True
        ancien = type(self).objects.filter(pk=self.pk).values_list('period', 'bulletin').first()
        return ancien != (self.period, self.bulletin)

    @property
    def letter(self):
        letter, _, _ = get_letter_grade(self.value)
        return letter

    # ──────────────────────────────────────────────────────────────────────────
    # Core Calculation Methods
    # ──────────────────────────────────────────────────────────────────────────

    @classmethod
    def _class_for_year(cls, student, school_year):
        """
        FIX v33 : classe de l'élève POUR L'ANNÉE DEMANDÉE.
        Priorité : classe de l'inscription de cette année → repli sur
        current_class. Avant, tout reposait sur current_class : consulter
        une année passée, ou un élève promu « sans classe », cassait le
        Résumé par élève et le calcul Bilingue (« Vérifiez que cet élève
        a une classe... »).
        """
        if school_year is not None and getattr(student, 'pk', None):
            enrollment = student.get_enrollment_for_year(school_year)
            if enrollment and enrollment.class_obj_id:
                return enrollment.class_obj
        return student.current_class

    @classmethod
    def numeros_bulletins(cls, student, school_year, period):
        """
        Bulletins à considérer pour ce trimestre : ceux de la configuration, plus tout
        numéro qui contiendrait déjà des notes (aucune note n'est jamais ignorée).
        """
        if period not in ('T1', 'T2', 'T3'):
            return [1]
        from apps.bulletins.models import nombre_bulletins
        n = nombre_bulletins(school_year, period)
        utilises = set(cls.objects.filter(student=student, school_year=school_year, period=period, is_deleted=False)
                       .values_list('bulletin', flat=True))
        return sorted(set(range(1, n + 1)) | utilises)

    @classmethod
    def get_subject_averages(cls, student, school_year, period, bulletin=None):
        """
        Moyennes par matière.

        - `bulletin` précisé : notes de CE bulletin uniquement (jamais celles de l'autre).
        - trimestre sans `bulletin` : moyenne de la matière sur les bulletins qui ont des
          notes pour elle (un bulletin sans note n'est jamais compté comme 0) ; avec un seul
          bulletin, c'est le calcul antérieur, inchangé.
        """
        if bulletin is None and period in ('T1', 'T2', 'T3'):
            numeros = cls.numeros_bulletins(student, school_year, period)
            if len(numeros) > 1:
                return cls._fusion_bulletins(
                    [cls._subject_averages(student, school_year, period, b) for b in numeros])
            bulletin = numeros[0]
        return cls._subject_averages(student, school_year, period, bulletin)

    @classmethod
    def _fusion_bulletins(cls, cartes):
        """Moyenne trimestrielle d'une matière = moyenne des moyennes des bulletins disponibles."""
        result = {}
        for carte in cartes:
            for sid, info in carte.items():
                courant = result.setdefault(sid, {**info, 'notes': [], 'par_bulletin': []})
                courant['notes'] = courant['notes'] + list(info['notes'])
                courant['par_bulletin'].append(info['average'])
        for sid, info in result.items():
            dispo = [a for a in info['par_bulletin'] if a is not None]
            avg = round(sum(dispo) / Decimal(len(dispo)), 2) if dispo else None
            if avg is not None:
                letter, meaning, stars = get_letter_grade(avg)
            else:
                letter, meaning, stars = '-', 'Non noté', 0
            info.update({'average': avg, 'letter': letter, 'meaning': meaning, 'stars': stars,
                         'has_notes': bool(info['notes'])})
        return result

    @classmethod
    def _subject_averages(cls, student, school_year, period, bulletin):
        """
        Returns {subject_id: {...}} for all subjects of the student's class.
        Priority: class.subjects (M2M) > level subjects > school subjects > grades fallback.
        FIX v28: uses Class.subjects M2M for bilingual correctness.
        FIX v33: the class is resolved for the REQUESTED year (enrollment).
        """
        subjects = []
        student_class = cls._class_for_year(student, school_year)

        # 1. BEST: matières directement assignées à la classe (M2M)
        if student_class:
            class_subjects = student_class.subjects.all()
            if class_subjects.exists():
                subjects = list(class_subjects)

        # 2. Fallback: subjects for the student's class level
        if not subjects and student_class and student_class.level_id:
            subjects = list(Subject.objects.filter(level_id=student_class.level_id))

        # 3. Fallback: subjects for the school
        if not subjects:
            school_id = None
            if school_year and hasattr(school_year, 'school_id') and school_year.school_id:
                school_id = school_year.school_id
            elif student.school_year and hasattr(student.school_year, 'school_id'):
                school_id = student.school_year.school_id
            if school_id:
                subjects = list(Subject.objects.filter(school_id=school_id))

        # 4. Last resort: any subject that actually has a grade for this student/year/period
        if not subjects:
            subject_ids = cls.objects.filter(
                student=student, school_year=school_year,
                period=period, is_deleted=False
            ).values_list('subject_id', flat=True).distinct()
            subjects = list(Subject.objects.filter(id__in=subject_ids))

        if not subjects:
            return {}

        notes_qs = cls.objects.filter(
            student=student, school_year=school_year,
            period=period, is_deleted=False,
        ).select_related('subject')
        if bulletin is not None:
            notes_qs = notes_qs.filter(bulletin=bulletin)

        notes_by_subject = {}
        for note in notes_qs:
            notes_by_subject.setdefault(note.subject_id, []).append(note)

        result = {}
        for subj in subjects:
            sid   = subj.id
            notes = notes_by_subject.get(sid, [])

            # FIX v32 (règle métier) : une matière SANS note n'a pas de
            # moyenne — elle vaut None et est EXCLUE de la moyenne générale.
            # L'ancien comportement (0 d'office) écrasait injustement la
            # moyenne des élèves dès qu'une matière n'était pas encore notée.
            if notes:
                # V8 : toutes les évaluations pèsent 1 — la moyenne d'une
                # matière est la moyenne ARITHMÉTIQUE de ses notes (un examen
                # ne pèse pas plus qu'une interrogation). Calcul centralisé
                # dans apps.grades.grading (source unique de vérité).
                avg = subject_average([note.value for note in notes])
            else:
                avg = None

            if avg is not None:
                letter, meaning, stars = get_letter_grade(avg)
            else:
                letter, meaning, stars = '-', 'Non noté', 0
            result[sid] = {
                'subject_id':   sid,
                'subject_name': subj.name,
                'coefficient':  subj.coefficient,
                'language':     subj.language,
                'average':      round(avg, 2) if avg is not None else None,
                'letter':       letter,
                'meaning':      meaning,
                'stars':        stars,
                'notes':        notes,
                'has_notes':    bool(notes),
            }
        return result

    @classmethod
    def get_annual_subject_averages(cls, student, school_year):
        """
        Moyenne annuelle PAR MATIÈRE = moyenne des moyennes trimestrielles de
        cette matière (même convention que calculate_annual_average() et
        get_annual_bilingual() : moyenne des trimestres effectivement notés,
        pas un recalcul pondéré sur l'ensemble des notes brutes).

        NE PAS appeler get_subject_averages(student, school_year, period=None) :
        les notes ont toujours un period='T1'/'T2'/'T3' réel, jamais None —
        period=None ne retourne donc jamais aucune note.
        """
        per_period = {t: cls.get_subject_averages(student, school_year, t) for t in ('T1', 'T2', 'T3')}

        # Union des matières apparues dans au moins un trimestre.
        all_subjects = {}
        for t, subj_map in per_period.items():
            for sid, info in subj_map.items():
                all_subjects.setdefault(sid, info)

        result = {}
        for sid, base_info in all_subjects.items():
            period_avgs = [
                per_period[t][sid]['average']
                for t in ('T1', 'T2', 'T3')
                if sid in per_period[t] and per_period[t][sid]['average'] is not None
            ]
            avg = round(sum(period_avgs) / len(period_avgs), 2) if period_avgs else None
            result[sid] = {
                'subject_id':   base_info['subject_id'],
                'subject_name': base_info['subject_name'],
                'coefficient':  base_info['coefficient'],
                'language':     base_info['language'],
                'average':      avg,
                'has_notes':    bool(period_avgs),
            }
        return result

    @classmethod
    def _moyenne_ponderee(cls, subject_avgs):
        graded = [info for info in subject_avgs.values() if info['average'] is not None]
        if not graded:
            return None
        total_w = sum(info['average'] * Decimal(info['coefficient']) for info in graded)
        total_c = sum(Decimal(info['coefficient']) for info in graded)
        return round(total_w / total_c, 2) if total_c else None

    @classmethod
    def moyennes_bulletins(cls, student, school_year, period):
        """{numéro: moyenne générale du bulletin, ou None s'il n'a aucune note}."""
        return {b: cls._moyenne_ponderee(cls._subject_averages(student, school_year, period, b))
                for b in cls.numeros_bulletins(student, school_year, period)}

    @classmethod
    def calculate_average(cls, student, school_year, period=None, bulletin=None):
        """
        Moyenne générale pondérée par coefficient matière.
        period='annual' → délégué à calculate_annual_average().

        FIX (moyennes Parent absentes) : le champ Grade.period n'est JAMAIS
        NULL en base (CharField à choix obligatoire : 'T1'/'T2'/'T3'). Un
        appel avec period=None ou period='' déléguait donc à
        get_subject_averages(..., period=None), qui filtrait sur
        period=None et ne correspondait à AUCUNE note réelle → la moyenne
        renvoyée était toujours None. C'est exactement le cas de la page
        Parent (filtre par défaut « Toutes périodes » → period='' côté
        frontend → aucun paramètre `period` envoyé à l'API).
        « Aucune période précisée » doit avoir le même sens que « Annuel »
        (déjà le comportement de get_annual_bilingual/bilingual_averages_view
        pour la moyenne bilingue) : on délègue donc aussi à
        calculate_annual_average() dans ce cas, pour que les 4 cartes
        (générale, française, anglaise, bilingue) restent cohérentes entre
        elles quelle que soit la période sélectionnée.
        """
        if not period or period == 'annual':
            return cls.calculate_annual_average(student, school_year)

        if bulletin is not None or period not in ('T1', 'T2', 'T3'):
            # Un bulletin précis (ou l'examen) : ses seules notes.
            return cls._moyenne_ponderee(cls._subject_averages(student, school_year, period, bulletin))
        # Trimestre : moyenne des moyennes des bulletins QUI ONT des résultats
        # (un bulletin configuré mais sans note n'est jamais compté comme 0).
        # Un seul bulletin : identique au calcul antérieur.
        # FIX v32 : seules les matières effectivement notées entrent dans chaque moyenne.
        dispo = [m for m in cls.moyennes_bulletins(student, school_year, period).values() if m is not None]
        if not dispo:
            return None
        return round(sum(dispo) / Decimal(len(dispo)), 2)

    @classmethod
    def calculate_annual_average(cls, student, school_year):
        """Moyenne annuelle = (moy_T1 + moy_T2 + moy_T3) / nb_trimestres_avec_données."""
        trimesters = ['T1', 'T2', 'T3']
        avgs = []
        for t in trimesters:
            avg = cls.calculate_average(student, school_year, t)
            if avg is not None:
                avgs.append(avg)
        if not avgs:
            return None
        return round(sum(avgs) / Decimal(len(avgs)), 2)

    # ──────────────────────────────────────────────────────────────────────────
    # Bilingual Calculation — FR × 60% + EN × 40%
    # ──────────────────────────────────────────────────────────────────────────

    # Pondérations OFFICIELLES de la moyenne bilingue (BUG N°6) :
    # Moyenne Bilingue = (Moyenne Française × 60%) + (Moyenne Anglaise × 40%)
    BILINGUAL_FR_WEIGHT = Decimal('0.6')
    BILINGUAL_EN_WEIGHT = Decimal('0.4')
    BILINGUAL_FORMULA = 'Bilingue = (Moyenne FR × 60%) + (Moyenne EN × 40%)'

    @classmethod
    def calculate_bilingual_averages(cls, student, school_year, period, bulletin=None):
        """
        Retourne {
            'fr_average': ...,
            'en_average': ...,
            'bilingual_average': fr*0.6 + en*0.4,
            'fr_subjects': [...],
            'en_subjects': [...],
            'has_fr_subjects': bool,
            'has_en_subjects': bool,
        }
        FIX v28: filtre strictement sur les matières de la classe.
        Ne génère plus de faux message d'erreur quand une catégorie est absente.
        """
        if bulletin is None and period in ('T1', 'T2', 'T3'):
            numeros = cls.numeros_bulletins(student, school_year, period)
            if len(numeros) > 1:
                return cls._bilingue_trimestre(student, school_year, period, numeros)
        subject_avgs = cls.get_subject_averages(student, school_year, period, bulletin=bulletin)

        # Filtre strict: uniquement les matières de la classe, par langue
        fr_subjects = {sid: info for sid, info in subject_avgs.items() if info['language'] == 'fr'}
        en_subjects = {sid: info for sid, info in subject_avgs.items() if info['language'] == 'en'}

        def weighted_avg(subjects_dict):
            # FIX v32 : ignore les matières sans note (average=None)
            graded = [info for info in subjects_dict.values() if info['average'] is not None]
            if not graded:
                return None
            total_w = sum(info['average'] * Decimal(info['coefficient']) for info in graded)
            total_c = sum(Decimal(info['coefficient']) for info in graded)
            return round(total_w / total_c, 2) if total_c else None

        fr_avg = weighted_avg(fr_subjects)
        en_avg = weighted_avg(en_subjects)

        if fr_avg is not None and en_avg is not None:
            bilingual = round(
                fr_avg * cls.BILINGUAL_FR_WEIGHT + en_avg * cls.BILINGUAL_EN_WEIGHT, 2
            )
        elif fr_avg is not None:
            bilingual = fr_avg
        elif en_avg is not None:
            bilingual = en_avg
        else:
            bilingual = None

        return {
            'fr_average': fr_avg,
            'en_average': en_avg,
            'bilingual_average': bilingual,
            'fr_subjects': list(fr_subjects.values()),
            'en_subjects': list(en_subjects.values()),
            'has_fr_subjects': bool(fr_subjects),
            'has_en_subjects': bool(en_subjects),
            'formula': cls.BILINGUAL_FORMULA,
        }

    @classmethod
    def _bilingue_trimestre(cls, student, school_year, period, numeros):
        """
        Trimestre à plusieurs bulletins : moyennes FR, EN et bilingue = moyenne des
        moyennes des bulletins disponibles (même règle que la moyenne générale) ; la
        pondération FR / EN est celle de chaque bulletin, inchangée.
        """
        par_bulletin = [cls.calculate_bilingual_averages(student, school_year, period, bulletin=b) for b in numeros]

        def moyenne(cle):
            dispo = [d[cle] for d in par_bulletin if d[cle] is not None]
            return round(sum(dispo) / Decimal(len(dispo)), 2) if dispo else None

        matieres = cls.get_subject_averages(student, school_year, period)
        fr = {sid: info for sid, info in matieres.items() if info['language'] == 'fr'}
        en = {sid: info for sid, info in matieres.items() if info['language'] == 'en'}
        return {
            'fr_average': moyenne('fr_average'),
            'en_average': moyenne('en_average'),
            'bilingual_average': moyenne('bilingual_average'),
            'fr_subjects': list(fr.values()),
            'en_subjects': list(en.values()),
            'has_fr_subjects': bool(fr),
            'has_en_subjects': bool(en),
            'formula': cls.BILINGUAL_FORMULA,
        }

    @classmethod
    def get_annual_bilingual(cls, student, school_year):
        """Calcul bilingue annuel : moyenne des trimestres par groupe de langue."""
        result = {'T1': {}, 'T2': {}, 'T3': {}, 'annual': {}}
        for t in ['T1', 'T2', 'T3']:
            result[t] = cls.calculate_bilingual_averages(student, school_year, t)

        # Annual bilingual
        fr_avgs = [result[t]['fr_average'] for t in ['T1','T2','T3'] if result[t]['fr_average'] is not None]
        en_avgs = [result[t]['en_average'] for t in ['T1','T2','T3'] if result[t]['en_average'] is not None]
        bi_avgs = [result[t]['bilingual_average'] for t in ['T1','T2','T3'] if result[t]['bilingual_average'] is not None]

        fr_annual = round(sum(fr_avgs) / len(fr_avgs), 2) if fr_avgs else None
        en_annual = round(sum(en_avgs) / len(en_avgs), 2) if en_avgs else None
        bi_annual = round(sum(bi_avgs) / len(bi_avgs), 2) if bi_avgs else None

        result['annual'] = {
            'fr_average': fr_annual,
            'en_average': en_annual,
            'bilingual_average': bi_annual,
            'formula': 'Bilingue Annuelle = Moyenne des moyennes bilingues trimestrielles',
        }
        return result

    @classmethod
    def get_class_bilingual_stats(cls, student_class, school_year, period, bulletin=None):
        """
        Statistiques de classe pour le bulletin (BUG N°2) : moyennes
        minimales et maximales de la classe — FR, EN, bilingue et générale.
        Calculées dynamiquement à partir des résultats réels de TOUS les
        élèves actifs de la classe (aucune valeur codée en dur).
        period='annual' agrège les trimestres comme get_annual_bilingual().
        """
        from apps.students.models import Student

        if student_class is None or school_year is None:
            return {
                'students_count': 0, 'graded_count': 0,
                'fr_min': None, 'fr_max': None,
                'en_min': None, 'en_max': None,
                'bi_min': None, 'bi_max': None,
                'general_min': None, 'general_max': None,
            }

        # Élèves de la classe POUR CETTE ANNÉE (inscriptions annuelles),
        # avec repli sur le pointeur current_class.
        from apps.students.services import eleves_de_la_classe
        students = list(eleves_de_la_classe(student_class, school_year))

        fr_list, en_list, bi_list, gen_list = [], [], [], []
        for s in students:
            if period == 'annual':
                data = cls.get_annual_bilingual(s, school_year)['annual']
                gen = cls.calculate_annual_average(s, school_year)
            else:
                data = cls.calculate_bilingual_averages(s, school_year, period, bulletin=bulletin)
                gen = cls.calculate_average(s, school_year, period, bulletin=bulletin)
            if data['fr_average'] is not None:
                fr_list.append(data['fr_average'])
            if data['en_average'] is not None:
                en_list.append(data['en_average'])
            if data['bilingual_average'] is not None:
                bi_list.append(data['bilingual_average'])
            if gen is not None:
                gen_list.append(gen)

        def _min_max(values):
            return (min(values), max(values)) if values else (None, None)

        fr_min, fr_max = _min_max(fr_list)
        en_min, en_max = _min_max(en_list)
        bi_min, bi_max = _min_max(bi_list)
        gen_min, gen_max = _min_max(gen_list)

        return {
            'students_count': len(students),
            'graded_count': len(gen_list),
            'fr_min': fr_min, 'fr_max': fr_max,
            'en_min': en_min, 'en_max': en_max,
            'bi_min': bi_min, 'bi_max': bi_max,
            'general_min': gen_min, 'general_max': gen_max,
        }


class GradeHistory(models.Model):
    grade         = models.ForeignKey(Grade, on_delete=models.CASCADE, related_name='history')
    changed_by    = models.ForeignKey('accounts.CustomUser', on_delete=models.SET_NULL, null=True)
    old_value     = models.DecimalField(max_digits=4, decimal_places=2, null=True, blank=True)
    new_value     = models.DecimalField(max_digits=4, decimal_places=2)
    old_comment   = models.TextField(blank=True)
    new_comment   = models.TextField(blank=True)
    justification = models.TextField(blank=True)
    # Rattachement de la note avant / après l'opération (déc. 2026) : un déplacement
    # « T1 · bulletin 1 → T1 · bulletin 2 » reste traçable, et le PDF du bulletin quitté
    # est signalé périmé. Vides pour les entrées antérieures à ce suivi.
    old_period    = models.CharField(max_length=10, blank=True, default='')
    old_bulletin  = models.PositiveSmallIntegerField(null=True, blank=True)
    new_period    = models.CharField(max_length=10, blank=True, default='')
    new_bulletin  = models.PositiveSmallIntegerField(null=True, blank=True)
    action        = models.CharField(
        max_length=10,
        choices=[('create', 'Création'), ('update', 'Modification')],
        default='create',
    )
    changed_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        verbose_name = 'Historique note'
        ordering = ['-changed_at']

    def __str__(self):
        return f'{self.grade} - {self.action} par {self.changed_by} le {self.changed_at}'


# ─── Appréciations administrables (P0 du 26/10/2026) ─────────────────────────

class AppreciationRule(models.Model):
    """
    Un palier du barème d'appréciations d'UNE académie.

    REPRÉSENTATION RETENUE : seuil BAS INCLUSIF en POURCENTAGE de la note
    maximale. Une note n sur un barème m reçoit le libellé du palier actif le
    plus élevé tel que n / m × 100 ≥ seuil. Le pourcentage ne dépend pas du
    barème d'affichage : 9,5/10, 19/20 et 47,5/50 reçoivent la même
    appréciation, sans multiplier ni diviser arbitrairement une note. C'est
    exactement le barème historique (seuils sur 20 : 19 ↔ 95 %, 17 ↔ 85 %…).

    Déterminisme : les paliers actifs ont des seuils DISTINCTS et le plus bas
    vaut 0 ; chaque note tombe donc dans un et un seul intervalle
    [seuil, seuil suivant[ — une note exactement sur une borne prend le
    palier dont c'est le seuil.

    Portée : `cycle` vide = toute l'académie ; un cycle (« college »,
    « lycee »…) = barème propre à ce cycle, prioritaire s'il est défini. Les
    paliers appartiennent à UNE académie : modifier ceux de l'une ne touche
    jamais les autres (copie à la création, jamais de référence partagée).

    Les bulletins déjà produits gardent le libellé qu'ils portaient
    (`Bulletin.appreciation` et le PDF sont figés à la génération).
    """
    CYCLE_SCOPE_CHOICES = [
        ('', 'Tous les cycles'),
        ('maternelle', 'Maternelle'),
        ('primaire', 'Primaire'),
        ('college', 'Collège'),
        ('lycee', 'Lycée'),
    ]

    school = models.ForeignKey(
        'schools.School', on_delete=models.CASCADE, related_name='appreciation_rules',
    )
    cycle = models.CharField(max_length=20, choices=CYCLE_SCOPE_CHOICES, blank=True, default='')
    min_percent = models.DecimalField(
        max_digits=5, decimal_places=2,
        validators=[MinValueValidator(0), MaxValueValidator(100)],
        help_text="Seuil bas inclusif, en % de la note maximale (95 = 19/20 = 9,5/10).",
    )
    label_fr = models.CharField(max_length=80)
    label_en = models.CharField(max_length=80, blank=True)
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    updated_by = models.ForeignKey(
        'accounts.CustomUser', null=True, blank=True, on_delete=models.SET_NULL,
        related_name='+',
    )

    class Meta:
        verbose_name = "Palier d'appréciation"
        verbose_name_plural = "Paliers d'appréciation"
        ordering = ['school_id', 'cycle', '-min_percent']
        constraints = [
            # Garde ultime du déterminisme : deux paliers actifs d'un même
            # barème ne peuvent pas partager un seuil.
            models.UniqueConstraint(
                fields=['school', 'cycle', 'min_percent'],
                condition=models.Q(is_active=True),
                name='uniq_active_appreciation_threshold',
            ),
        ]

    def __str__(self):
        return f"{self.label_fr} (≥ {self.min_percent} %)"
