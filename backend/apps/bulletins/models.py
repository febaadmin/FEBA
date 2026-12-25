from django.conf import settings
from django.db import models
from django.utils import timezone

from apps.students.models import Student
from apps.schools.models import School, SchoolYear

#: Longueur maximale du commentaire du directeur. Au-delà, le bloc de
#: signatures ne tient plus avec le cachet sur le bulletin : le serveur
#: refuse plutôt que de tronquer en silence.
GENERAL_COMMENT_MAX_LENGTH = 1200


TRIMESTRES = ("T1", "T2", "T3")
NUMEROS_BULLETIN = [(1, "Bulletin 1"), (2, "Bulletin 2")]


def configuration_par_defaut(school):
    """Nombre de bulletins par trimestre quand l'année n'a pas encore de configuration.

    Académie présentielle : 2 / 2 / 1 (organisation FEBA). Académie en ligne : 1 / 1 / 1
    (comportement antérieur). Valeur de DÉPART seulement : la configuration enregistrée
    en base fait foi, et se modifie par académie et par année.
    """
    if school is not None and getattr(school, "entity_type", "") == "online":
        return {"T1": 1, "T2": 1, "T3": 1}
    return {"T1": 2, "T2": 2, "T3": 1}


class ConfigurationBulletins(models.Model):
    """
    Nombre de bulletins (1 ou 2) de chaque trimestre, pour UNE année scolaire d'UNE
    académie (l'année appartient à l'académie : SchoolYear.school).

    Règles :
    - les notes portent un numéro de bulletin (Grade.bulletin), validé contre cette
      configuration ;
    - passer un trimestre de 2 à 1 bulletin est refusé dès que le bulletin 2 contient
      des notes ou a été généré (rien n'est rendu inaccessible) ;
    - modifier la configuration ne touche ni aux notes ni aux bulletins déjà générés.
    """
    school_year = models.OneToOneField(SchoolYear, on_delete=models.CASCADE, related_name="configuration_bulletins")
    t1 = models.PositiveSmallIntegerField(default=2, choices=NUMEROS_BULLETIN)
    t2 = models.PositiveSmallIntegerField(default=2, choices=NUMEROS_BULLETIN)
    t3 = models.PositiveSmallIntegerField(default=1, choices=NUMEROS_BULLETIN)
    # Barème des notes (déc. 2026) : 20 par défaut ; 10 seulement par choix volontaire,
    # et seulement pour la maternelle et le primaire (voir apps.grades.bareme).
    bareme_maternelle = models.PositiveSmallIntegerField(default=20, choices=[(20, "Sur 20"), (10, "Sur 10")])
    bareme_primaire = models.PositiveSmallIntegerField(default=20, choices=[(20, "Sur 20"), (10, "Sur 10")])
    historique = models.JSONField(default=list, blank=True,
                                  help_text="Changements successifs : date, auteur, avant, après.")
    modifie_par = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
                                    related_name="+")
    modifie_le = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = "Configuration des bulletins"
        verbose_name_plural = "Configurations des bulletins"
        constraints = [
            models.CheckConstraint(condition=models.Q(t1__in=(1, 2)) & models.Q(t2__in=(1, 2)) & models.Q(t3__in=(1, 2)),
                                   name="config_bulletins_1_ou_2"),
            models.CheckConstraint(condition=models.Q(bareme_maternelle__in=(10, 20)) & models.Q(bareme_primaire__in=(10, 20)),
                                   name="config_bareme_10_ou_20"),
        ]

    def __str__(self):
        return f"{self.school_year} : T1={self.t1}, T2={self.t2}, T3={self.t3}"

    def nombre(self, periode):
        return {"T1": self.t1, "T2": self.t2, "T3": self.t3}.get(periode, 1)

    def comme_dict(self):
        return {"T1": self.t1, "T2": self.t2, "T3": self.t3}

    def baremes(self):
        return {"maternelle": self.bareme_maternelle, "primaire": self.bareme_primaire}


def nombre_bulletins(school_year, periode):
    """Bulletins configurés pour ce trimestre (1 ou 2) ; examen et annuel : 1."""
    if periode not in TRIMESTRES or school_year is None:
        return 1
    config = ConfigurationBulletins.objects.filter(school_year=school_year).first()
    if config is not None:
        return config.nombre(periode)
    return configuration_par_defaut(getattr(school_year, "school", None))[periode]


def configuration_de(school_year):
    """{"T1": n, "T2": n, "T3": n} enregistrée, ou valeur de départ (non enregistrée)."""
    config = ConfigurationBulletins.objects.filter(school_year=school_year).first()
    if config is not None:
        return config.comme_dict(), True
    return configuration_par_defaut(getattr(school_year, "school", None)), False


class Bulletin(models.Model):
    PERIOD_CHOICES = [("T1","Trimestre 1"),("T2","Trimestre 2"),("T3","Trimestre 3"),("annual","Annuel")]
    student = models.ForeignKey(Student, on_delete=models.CASCADE, related_name="bulletins")
    school_year = models.ForeignKey(SchoolYear, on_delete=models.CASCADE)
    enrollment = models.ForeignKey(
        "students.StudentEnrollment", on_delete=models.SET_NULL, null=True, blank=True,
        related_name="bulletins",
        help_text="Inscription annuelle de l'élève correspondant à ce bulletin.",
    )
    period = models.CharField(max_length=7, choices=PERIOD_CHOICES)
    # Numéro du bulletin dans le trimestre (1 ou 2, selon ConfigurationBulletins) ;
    # 1 pour le bulletin annuel. Les bulletins antérieurs à décembre 2026 sont le n° 1.
    numero = models.PositiveSmallIntegerField(default=1, choices=NUMEROS_BULLETIN)
    pdf_file = models.FileField(upload_to="bulletins/", null=True, blank=True)
    # Date de la DERNIÈRE génération réussie du PDF. C'était `auto_now_add` :
    # une régénération gardait la date de la toute première génération.
    generated_at = models.DateTimeField(default=timezone.now)
    #: Commentaire du Directeur / Principal's Comment, imprimé sur le PDF.
    #: Distinct du commentaire d'une note (Grade.comment).
    general_comment = models.TextField(blank=True)
    comment_updated_at = models.DateTimeField(null=True, blank=True)
    comment_updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="+",
    )
    #: Compte qui a lancé la DERNIÈRE génération du PDF. Vide pour les bulletins antérieurs à ce champ
    #: et pour les régénérations automatiques. Les journaux Docker disparaissent à chaque déploiement.
    generated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="+",
    )
    average = models.DecimalField(max_digits=4, decimal_places=2, null=True, blank=True)
    #: Barème dans lequel le PDF a été IMPRIMÉ (10 ou 20). Vide : PDF antérieur au barème
    #: configurable (déc. 2026) — la maternelle et le primaire y étaient imprimés sur 10.
    bareme = models.PositiveSmallIntegerField(null=True, blank=True)
    #: Moyenne générale telle qu'IMPRIMÉE dans ce barème (valeur exacte convertie une fois).
    moyenne_imprimee = models.DecimalField(max_digits=5, decimal_places=2, null=True, blank=True)
    rank_in_class = models.PositiveIntegerField(null=True, blank=True)
    appreciation = models.CharField(max_length=100, blank=True)

    class Meta:
        verbose_name = "Bulletin"
        constraints = [
            models.UniqueConstraint(fields=["student", "school_year", "period", "numero"], name="uniq_bulletin_eleve_periode_numero"),
            models.CheckConstraint(condition=models.Q(numero__in=(1, 2)), name="bulletin_numero_1_ou_2"),
            models.CheckConstraint(condition=~models.Q(period__in=("annual",)) | models.Q(numero=1), name="bulletin_annuel_numero_1"),
        ]
        ordering = ["-generated_at"]

    def __str__(self):
        return f"{self.student} - {self.period} - B{self.numero} - {self.school_year}"

    @property
    def libelle(self):
        if self.period == "annual":
            return "Bulletin annuel"
        return f"Bulletin {self.numero} - {self.get_period_display()}"

    @property
    def bareme_actuel(self):
        from apps.grades.bareme import bareme_eleve
        return bareme_eleve(self.student, self.school_year)

    @property
    def bareme_perime(self):
        """Vrai si le PDF n'a pas été imprimé dans le barème configuré aujourd'hui.

        PDF antérieur au barème configurable (bareme vide) : périmé pour la maternelle et
        le primaire (imprimés sur 10 par l'ancienne règle) si le barème actif est 20.
        Le PDF n'est jamais remplacé automatiquement : il est signalé « à régénérer »,
        et sa régénération conserve l'ancienne version (BulletinVersion).
        """
        if not self.pdf_file:
            return False
        actuel = self.bareme_actuel
        if self.bareme is None:
            from apps.grades.bareme import CYCLES_BAREME_10, classe_de_l_annee, cycle_de_la_classe
            cycle = cycle_de_la_classe(classe_de_l_annee(self.student, self.school_year))
            return cycle in CYCLES_BAREME_10 and actuel != 10
        return self.bareme != actuel

    @property
    def pdf_outdated(self):
        """Vrai si le PDF manque ou précède le dernier changement du commentaire ou d'une note."""
        if not self.pdf_file:
            return True
        if self.comment_updated_at and self.comment_updated_at > self.generated_at:
            return True
        if self.bareme_perime:
            return True
        from apps.grades.models import GradeHistory
        qs = GradeHistory.objects.filter(grade__student_id=self.student_id, grade__school_year_id=self.school_year_id,
                                         changed_at__gt=self.generated_at)
        if self.period == "annual":
            return qs.filter(grade__period__in=TRIMESTRES).exists()   # l'annuel dépend de tous les trimestres
        # Une note déplacée vers l'autre bulletin périme aussi le bulletin QU'ELLE A QUITTÉ.
        return qs.filter(models.Q(grade__period=self.period, grade__bulletin=self.numero)
                         | models.Q(old_period=self.period, old_bulletin=self.numero)).exists()


class BulletinVersion(models.Model):
    """
    Version précédente d'un bulletin, conservée à chaque régénération (décembre 2026).

    Avant, l'ancien PDF était supprimé : un document déjà remis aux familles pouvait être
    remplacé sans trace. Le fichier est désormais gardé, avec la date de génération,
    l'auteur, la moyenne et le commentaire imprimés, et qui l'a remplacé.
    """
    bulletin = models.ForeignKey(Bulletin, on_delete=models.CASCADE, related_name="versions")
    pdf_name = models.CharField(max_length=255)
    generated_at = models.DateTimeField()
    generated_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
                                     related_name="+")
    average = models.DecimalField(max_digits=4, decimal_places=2, null=True, blank=True)
    bareme = models.PositiveSmallIntegerField(null=True, blank=True)
    moyenne_imprimee = models.DecimalField(max_digits=5, decimal_places=2, null=True, blank=True)
    general_comment = models.TextField(blank=True)
    replaced_at = models.DateTimeField(auto_now_add=True)
    replaced_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
                                    related_name="+")

    class Meta:
        verbose_name = "Version précédente d'un bulletin"
        verbose_name_plural = "Versions précédentes des bulletins"
        ordering = ["-generated_at", "-pk"]

    def __str__(self):
        return f"{self.bulletin} - version du {self.generated_at:%Y-%m-%d %H:%M}"


class BulletinOperation(models.Model):
    """
    Opération sur un ensemble de bulletins (commentaire du directeur ou
    génération), exécutée par le worker Celery.

    Sert à la fois de suivi (le frontend interroge son statut) et de
    journal d'audit : qui, quelle académie, quelle portée, quelle période,
    combien de bulletins, quel résultat. Le projet n'a pas de journal
    d'audit générique ; une opération de masse doit pourtant rester
    traçable.
    """
    SCOPE_STUDENT, SCOPE_CLASS, SCOPE_ACADEMY = "student", "class", "academy"
    SCOPES = [(SCOPE_STUDENT, "Un élève"), (SCOPE_CLASS, "Une classe"),
              (SCOPE_ACADEMY, "Tous les élèves de l'académie")]
    ACTION_SET, ACTION_CLEAR, ACTION_GENERATE = "set_comment", "clear_comment", "generate"
    ACTIONS = [(ACTION_SET, "Ajouter / remplacer le commentaire"),
               (ACTION_CLEAR, "Supprimer le commentaire"),
               (ACTION_GENERATE, "Générer / régénérer les bulletins")]
    STATUSES = [("queued", "En file d'attente"), ("running", "En cours"),
                ("done", "Terminée"), ("partial", "Terminée avec des échecs"),
                ("failed", "Échouée")]
    ACTIVE_STATUSES = ("queued", "running")

    school = models.ForeignKey(School, on_delete=models.CASCADE, related_name="bulletin_operations")
    school_year = models.ForeignKey(SchoolYear, on_delete=models.CASCADE, related_name="+")
    period = models.CharField(max_length=7, choices=Bulletin.PERIOD_CHOICES)
    numero = models.PositiveSmallIntegerField(default=1, choices=NUMEROS_BULLETIN)
    scope = models.CharField(max_length=10, choices=SCOPES)
    student = models.ForeignKey(Student, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    class_obj = models.ForeignKey("classes.Class", on_delete=models.SET_NULL, null=True, blank=True,
                                  related_name="+")
    action = models.CharField(max_length=15, choices=ACTIONS)
    comment = models.TextField(blank=True)
    regenerate = models.BooleanField(default=True)
    create_missing = models.BooleanField(default=False)
    status = models.CharField(max_length=10, choices=STATUSES, default="queued")
    #: Bilan détaillé (compteurs, échecs, élèves ignorés) — voir operations.py.
    result = models.JSONField(default=dict, blank=True)
    error = models.TextField(blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL,
                                   null=True, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)
    started_at = models.DateTimeField(null=True, blank=True)
    finished_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["-created_at"]

    def __str__(self):
        return f"{self.get_action_display()} - {self.get_scope_display()} ({self.status})"
