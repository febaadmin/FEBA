"""
Moyennes trimestrielles, annuelles et échelle unique sur 20 (déc. 2026).

1. Moteur pur (`apps.grades.moteur`) : tableaux de la mission, statuts, arrondi.
2. Modèle `Grade` (source des pages, PDF, tableaux de bord) : mêmes résultats.
3. API : statut « provisoire », rangs ex æquo, élèves sans moyenne non classés.
4. Validation 0-20 partout (modèle, base, saisie simple, groupée, ancienne route).
5. Échelle : plus aucun affichage sur 10 ; épreuves en ligne sur 20 ; migrations.
"""
from decimal import Decimal
from importlib import import_module

from django.apps import apps as django_apps
from django.core.exceptions import ValidationError
from django.db import IntegrityError, transaction
from django.test import SimpleTestCase, TransactionTestCase
from rest_framework.test import APIClient

from apps.bulletins.models import ConfigurationBulletins
from apps.grades import moteur
from apps.grades.models import Grade
from apps.students.models import Student
from tests.test_bulk_grades import BulkGradeFixture

D = Decimal


# ── 1. Moteur pur ──────────────────────────────────────────────────────────

class MoteurTrimestreTests(SimpleTestCase):
    """Tableau de la mission : moyenne du trimestre à partir de B1 et B2."""

    CAS = [  # (B1, B2, moyenne attendue, statut)
        (D(12), D(16), D("14.00"), moteur.COMPLET),
        (D(10), D(14), D("12.00"), moteur.COMPLET),
        (D(18), D(20), D("19.00"), moteur.COMPLET),
        (D(17), None, D("17.00"), moteur.PROVISOIRE),     # B2 activé mais sans note
        (None, D(15), D("15.00"), moteur.PROVISOIRE),     # B1 activé mais sans note
        (None, None, None, moteur.INDISPONIBLE),
    ]

    def test_tableau(self):
        for b1, b2, attendu, statut in self.CAS:
            with self.subTest(b1=b1, b2=b2):
                r = moteur.resultat_trimestre({1: b1, 2: b2}, attendus=2)
                self.assertEqual(r.arrondie, attendu)
                self.assertEqual(r.statut, statut)

    def test_bulletin_absent_jamais_compte_zero(self):
        r = moteur.resultat_trimestre({1: D(17)}, attendus=2)
        self.assertEqual(r.arrondie, D("17.00"))                   # pas (17 + 0) / 2 = 8,5
        self.assertEqual((r.disponibles, r.manquants), ((1,), (2,)))
        self.assertTrue(r.pour_api()["provisoire"])

    def test_un_seul_bulletin_prevu_est_complet(self):
        r = moteur.resultat_trimestre({1: D(13)}, attendus=1)
        self.assertEqual((r.arrondie, r.statut), (D("13.00"), moteur.COMPLET))

    def test_t3_a_deux_bulletins_si_configure(self):
        # Aucune règle « T3 = un bulletin » dans le moteur : c'est la configuration qui décide.
        r = moteur.resultat_trimestre({1: D(10), 2: D(16)}, attendus=2)
        self.assertEqual((r.arrondie, r.statut), (D("13.00"), moteur.COMPLET))

    def test_note_d_un_bulletin_au_dela_de_la_configuration_n_est_pas_perdue(self):
        r = moteur.resultat_trimestre({1: D(10), 2: D(14)}, attendus=1)
        self.assertEqual(r.arrondie, D("12.00"))


class MoteurAnnuelTests(SimpleTestCase):
    """Tableau de la mission : (T1 + T2 + T3) / 3."""

    def test_tableau(self):
        for t, attendu in [((14, 14, 17), D("15.00")), ((10, 12, 14), D("12.00")), ((15, 15, 15), D("15.00"))]:
            with self.subTest(t=t):
                r = moteur.resultat_annuel(dict(zip(moteur.TRIMESTRES, map(D, t))))
                self.assertEqual((r.arrondie, r.statut), (attendu, moteur.COMPLET))
                self.assertTrue(r.officielle)

    def test_trimestre_manquant_pas_de_moyenne_definitive(self):
        r = moteur.resultat_annuel({"T1": D(12), "T2": D(16), "T3": None})
        self.assertFalse(r.officielle)
        self.assertEqual(r.statut, moteur.PROVISOIRE)
        self.assertEqual(r.arrondie, D("14.00"))                   # provisoire, signalée
        self.assertEqual(r.manquants, ("T3",))
        self.assertIn("trimestre 3", moteur.libelle_statut(r, "annee"))

    def test_aucun_trimestre(self):
        r = moteur.resultat_annuel({})
        self.assertEqual((r.valeur, r.statut), (None, moteur.INDISPONIBLE))

    def test_chaque_trimestre_pese_pareil(self):
        # T1 : 1 note de 10 ; T2 : 9 notes de 20 → (10 + 20) / 2 = 15, jamais 19 (toutes les notes).
        t1, t2 = moteur.moyenne([D(10)]), moteur.moyenne([D(20)] * 9)
        self.assertEqual(moteur.resultat_annuel({"T1": t1, "T2": t2}).arrondie, D("15.00"))


class MoteurPrecisionTests(SimpleTestCase):
    def test_pas_d_arrondi_intermediaire_et_demi_vers_le_haut(self):
        b1 = moteur.moyenne([D(12), D(13), D(13)])                  # 12,666…
        b2 = moteur.moyenne([D(15), D(16), D(16)])                  # 15,666…
        self.assertEqual(moteur.resultat_trimestre({1: b1, 2: b2}, 2).arrondie, D("14.17"))
        self.assertEqual(moteur.arrondi(D("12.125")), D("12.13"))   # pas 12,12 (arrondi bancaire)
        self.assertEqual(moteur.arrondi(D("12.135")), D("12.14"))

    def test_moyenne_ponderee_ignore_les_matieres_non_notees(self):
        self.assertEqual(moteur.moyenne_ponderee([(D(16), 4), (None, 3), (D(10), 2)]), D(14))
        self.assertIsNone(moteur.moyenne_ponderee([(None, 3)]))

    def test_validite(self):
        for v, ok in [("0", True), ("20", True), ("17.5", True), ("20.01", False), ("-2", False), ("-0.01", False)]:
            with self.subTest(v=v):
                self.assertEqual(moteur.note_valide(D(v)), ok)


# ── 2. Modèle Grade (source de toutes les pages) ───────────────────────────

class Base(BulkGradeFixture):
    def note(self, valeur, periode="T1", bulletin=1, matiere=None, eleve=None):
        return Grade.objects.create(student=eleve or self.student, subject=matiere or self.math,
                                    school_year=self.year, period=periode, bulletin=bulletin, value=D(str(valeur)))

    def cli(self, user):
        c = APIClient()
        c.force_authenticate(user)
        return c


class ModeleTrimestreTests(Base):
    """Année FEBA : T1 et T2 à deux bulletins, T3 à un bulletin."""

    def test_b1_b2(self):
        self.note(12, "T1", 1)
        self.note(16, "T1", 2)
        r = Grade.resultat_trimestre(self.student, self.year, "T1")
        self.assertEqual((r.arrondie, r.statut), (D("14.00"), "complet"))
        self.assertEqual(Grade.calculate_average(self.student, self.year, "T1"), D("14.00"))

    def test_bulletin_active_sans_note_provisoire(self):
        self.note(17, "T1", 1)
        r = Grade.resultat_trimestre(self.student, self.year, "T1")
        self.assertEqual((r.arrondie, r.statut, r.manquants), (D("17.00"), "provisoire", (2,)))
        self.assertEqual(Grade.calculate_average(self.student, self.year, "T1"), D("17.00"))

    def test_seul_b2(self):
        self.note(15, "T2", 2)
        r = Grade.resultat_trimestre(self.student, self.year, "T2")
        self.assertEqual((r.arrondie, r.statut), (D("15.00"), "provisoire"))

    def test_aucun_bulletin(self):
        r = Grade.resultat_trimestre(self.student, self.year, "T1")
        self.assertEqual((r.valeur, r.statut), (None, "indisponible"))
        self.assertIsNone(Grade.calculate_average(self.student, self.year, "T1"))

    def test_t3_a_deux_bulletins_si_l_academie_le_configure(self):
        ConfigurationBulletins.objects.filter(school_year=self.year).update(t3=2)
        self.note(10, "T3", 1)
        self.note(16, "T3", 2)
        self.assertEqual(Grade.calculate_average(self.student, self.year, "T3"), D("13.00"))

    def test_t3_un_bulletin_complet(self):
        self.note(13, "T3", 1)
        self.assertEqual(Grade.resultat_trimestre(self.student, self.year, "T3").statut, "complet")

    def test_coefficients_dans_chaque_bulletin(self):
        # B1 : maths (coef 4) 16, français (coef 3) 9 → (64 + 27) / 7 = 13 ; B2 : maths 15 → 15.
        self.note(16, "T1", 1)
        self.note(9, "T1", 1, matiere=self.fr)
        self.note(15, "T1", 2)
        self.assertEqual(Grade.calculate_average(self.student, self.year, "T1", bulletin=1), D("13.00"))
        self.assertEqual(Grade.calculate_average(self.student, self.year, "T1"), D("14.00"))


class ModeleAnnuelTests(Base):
    def remplir(self, t1, t2, t3):
        for periode, valeur in (("T1", t1), ("T2", t2), ("T3", t3)):
            if valeur is not None:
                self.note(valeur, periode, 1)
                if periode != "T3":
                    self.note(valeur, periode, 2)

    def test_14_14_17(self):
        self.remplir(14, 14, 17)
        r = Grade.resultat_annuel(self.student, self.year)
        self.assertEqual((r.arrondie, r.statut), (D("15.00"), "complet"))
        self.assertEqual(Grade.calculate_annual_average(self.student, self.year), D("15.00"))

    def test_10_12_14(self):
        self.remplir(10, 12, 14)
        self.assertEqual(Grade.calculate_annual_average(self.student, self.year), D("12.00"))

    def test_15_15_15(self):
        self.remplir(15, 15, 15)
        self.assertEqual(Grade.calculate_annual_average(self.student, self.year), D("15.00"))

    def test_trimestre_indisponible_pas_de_moyenne_officielle(self):
        self.remplir(12, 16, None)
        r = Grade.resultat_annuel(self.student, self.year)
        self.assertEqual((r.arrondie, r.statut, r.manquants), (D("14.00"), "provisoire", ("T3",)))
        self.assertFalse(r.officielle)

    def test_l_examen_n_entre_pas_dans_l_annee(self):
        self.remplir(14, 14, 17)
        Grade.objects.create(student=self.student, subject=self.math, school_year=self.year, period="exam", value=D(2))
        self.assertEqual(Grade.calculate_annual_average(self.student, self.year), D("15.00"))

    def test_annee_ne_vient_pas_de_toutes_les_notes(self):
        # T1 : B1 = 10, B2 = 10 ; T2 : B1 = 20 (une note), B2 = 20 ; T3 : 20 et cinq autres 20.
        self.remplir(10, 20, 20)
        for _ in range(5):
            self.note(20, "T3", 1)
        # (10 + 20 + 20) / 3 = 16,67 ; la moyenne brute des notes donnerait 17,5.
        self.assertEqual(Grade.calculate_annual_average(self.student, self.year), D("16.67"))

    def test_bilingue_60_40_conserve(self):
        # Français (FR) 15 ; English (EN) 10 → 15 × 0,6 + 10 × 0,4 = 13 (pondération du projet conservée).
        self.note(15, "T3", 1, matiere=self.fr)
        self.note(10, "T3", 1, matiere=self.eng)
        bi = Grade.calculate_bilingual_averages(self.student, self.year, "T3")
        self.assertEqual(bi["bilingual_average"], D("13.00"))


# ── 3. API ─────────────────────────────────────────────────────────────────

class ApiStatutEtRangTests(Base):
    def test_statut_provisoire_trimestre_et_annee(self):
        self.note(17, "T1", 1)
        c = self.cli(self.admin)
        r = c.get("/api/grades/averages/", {"student": self.student.pk, "school_year": self.year.pk, "period": "T1"})
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual((r.data["average"], r.data["statut"], r.data["manquants"]), (17.0, "provisoire", [2]))
        r = c.get("/api/grades/averages/", {"student": self.student.pk, "school_year": self.year.pk, "period": "annual"})
        self.assertEqual((r.data["average"], r.data["statut"]), (17.0, "provisoire"))
        self.assertEqual(r.data["manquants"], ["T2", "T3"])
        self.assertEqual(r.data["trimestres"], {"T1": 17.0, "T2": None, "T3": None})

    def test_rangs_ex_aequo_et_sans_moyenne(self):
        a = self.student
        b = Student.objects.create(school=self.school, first_name="B", last_name="B", current_class=self.cls1, school_year=self.year)
        c = Student.objects.create(school=self.school, first_name="C", last_name="C", current_class=self.cls1, school_year=self.year)
        d = Student.objects.create(school=self.school, first_name="D", last_name="D", current_class=self.cls1, school_year=self.year)
        self.note(14, "T3", eleve=a)
        self.note(14, "T3", eleve=b)
        self.note(11, "T3", eleve=c)                                 # d : aucune note
        r = self.cli(self.admin).get("/api/grades/class-averages/",
                                     {"class": self.cls1.pk, "period": "T3", "school_year": self.year.pk})
        self.assertEqual(r.status_code, 200, r.data)
        rangs = {l["student_id"] if "student_id" in l else l["student"]: l["rank"] for l in r.data}
        self.assertEqual(rangs[a.pk], 1)
        self.assertEqual(rangs[b.pk], 1)                             # ex æquo
        self.assertEqual(rangs[c.pk], 3)                             # pas 2
        self.assertIsNone(rangs[d.pk])                               # jamais classé comme un 0
        self.assertEqual(r.data[-1]["average"], None)


# ── 4. Validation 0-20 ─────────────────────────────────────────────────────

class ValidationTests(Base):
    def test_modele(self):
        for v in ("20.01", "-2", "21"):
            with self.subTest(v=v), self.assertRaises(ValidationError):
                self.note(v)
        for v in ("0", "20", "17.5"):
            self.note(v)

    def test_contrainte_en_base(self):
        g = self.note(12)
        with self.assertRaises(IntegrityError), transaction.atomic():
            Grade.objects.filter(pk=g.pk).update(value=D("20.01"))
        with self.assertRaises(IntegrityError), transaction.atomic():
            Grade.objects.filter(pk=g.pk).update(value=D("-1"))

    def test_saisie_groupee(self):
        c = self.cli(self.admin)
        for v, attendu in (("20.01", 400), ("-2", 400), ("20", 201), ("0", 201), ("17.5", 201)):
            with self.subTest(v=v):
                r = c.post("/api/grades/bulk-create/", {"student": self.student.pk, "school_year": self.year.pk,
                                                         "grades": [self.line(self.math, v)]}, format="json")
                self.assertEqual(r.status_code, attendu, r.data)

    def test_ancienne_route_bulk_save(self):
        c = self.cli(self.admin)
        lignes = [{"student": self.student.pk, "subject": self.math.pk, "school_year": self.year.pk,
                   "period": "T1", "value": v} for v in ("20.01", "-2", "abc", "17.5", "20", "0")]
        r = c.post("/api/grades/bulk_save/", {"grades": lignes}, format="json")
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(r.data["saved"], 3)
        self.assertEqual(len(r.data["errors"]), 3)
        self.assertEqual(sorted(Grade.objects.values_list("value", flat=True)), [D("0"), D("17.5"), D("20")])

    def test_coefficient_n_est_pas_un_maximum(self):
        # Maths a le coefficient 4 : une note de 18 reste 18/20 (le coefficient pondère, ne borne pas).
        self.note(18, "T3")
        self.assertEqual(Grade.calculate_average(self.student, self.year, "T3"), D("18.00"))


# ── 5. Échelle unique, épreuves, migrations ────────────────────────────────

class EchelleTests(SimpleTestCase):
    def test_plus_aucun_bareme_sur_10(self):
        from apps.grades.grading import convert_average_for_scale, get_grading_scale
        self.assertEqual(get_grading_scale(None), 20)
        self.assertEqual(convert_average_for_scale(D("14.50"), get_grading_scale(None)), D("14.50"))


class MigrationEpreuvesTests(TransactionTestCase):
    """Migration evaluations 0004 jouée pour de vrai : exacte, idempotente, sans double conversion."""

    def test_conversion_exacte_et_idempotente(self):
        from datetime import timedelta

        from django.db import connection
        from django.db.migrations.executor import MigrationExecutor
        from django.utils import timezone

        from apps.classes.models import Class
        from apps.evaluations.models import Epreuve, Tentative
        from apps.schools.models import Level, School, SchoolYear
        from apps.subjects.models import Subject

        avant, apres = ("evaluations", "0003_epreuve_bulletin"), ("evaluations", "0004_epreuve_note_sur_20")
        MigrationExecutor(connection).migrate([avant])                  # schéma d'avant : pas de contrainte « sur 20 »
        try:
            ecole = School.objects.create(name="M", address="X")
            annee = SchoolYear.objects.create(school=ecole, name="2025-2026", start_date="2025-09-01", end_date="2026-07-31")
            classe = Class.objects.create(name="C", level=Level.objects.create(school=ecole, name="CM1", order=4),
                                          school_year=annee)
            matiere = Subject.objects.create(school=ecole, name="Maths", code="M", coefficient=2)
            eleve = Student.objects.create(school=ecole, first_name="A", last_name="B", current_class=classe, school_year=annee)
            m = timezone.now()
            ep = Epreuve.objects.create(school=ecole, titre="E", type="examen", subject=matiere, class_obj=classe,
                                        school_year=annee, ouverture=m, fermeture=m + timedelta(hours=1), duree_minutes=10)
            commun = dict(epreuve=ep, student=eleve, seed=1, debut=m, echeance=m + timedelta(minutes=10), total_points=D("8"))
            t1 = Tentative.objects.create(numero=1, score_corrige=D("7"), note_echelle=D("87.50"), **commun)   # 7/8 sur 100
            autre = Student.objects.create(school=ecole, first_name="C", last_name="D", current_class=classe, school_year=annee)
            t2 = Tentative.objects.create(numero=1, score_corrige=None, note_echelle=None,
                                          **{**commun, "student": autre})                                       # non corrigée
            ok = Epreuve.objects.create(school=ecole, titre="Déjà sur 20", type="examen", subject=matiere, class_obj=classe,
                                        school_year=annee, ouverture=m, fermeture=m + timedelta(hours=1), duree_minutes=10)
            t3 = Tentative.objects.create(numero=1, score_corrige=D("4"), note_echelle=D("10.00"),
                                          **{**commun, "epreuve": ok})
            Epreuve.objects.filter(pk=ep.pk).update(note_max=100)       # ancienne épreuve sur 100
        finally:
            MigrationExecutor(connection).migrate([apres])
        for o in (ep, t1, t2, t3):
            o.refresh_from_db()
        self.assertEqual(ep.note_max, D("20"))
        self.assertEqual(t1.note_echelle, D("17.50"))                   # 7 / 8 × 20, exact
        self.assertIsNone(t2.note_echelle)                              # rien d'inventé
        self.assertEqual(t3.note_echelle, D("10.00"))                   # déjà sur 20 : intact
        # Idempotence : la fonction rejouée ne trouve plus rien (pas de 3,50 ni de 70).
        from django.apps import apps as registre
        import_module("apps.evaluations.migrations.0004_epreuve_note_sur_20").convertir_sur_20(registre, None)
        t1.refresh_from_db()
        self.assertEqual(t1.note_echelle, D("17.50"))


class MigrationNotesTests(Base):
    """Migration grades 0017 : aucune conversion ; arrêt net si une note est hors échelle."""

    def test_aucune_note_modifiee(self):
        for v in ("8", "10", "15.5", "0"):
            self.note(v)
        avant = list(Grade.objects.order_by("pk").values_list("value", flat=True))
        import_module("apps.grades.migrations.0017_note_sur_20").verifier_valeurs(django_apps, None)
        self.assertEqual(list(Grade.objects.order_by("pk").values_list("value", flat=True)), avant)
        self.assertEqual(avant, [D("8"), D("10"), D("15.5"), D("0")])                 # 8 n'est pas devenu 16

    def test_audit_lecture_seule(self):
        from io import StringIO

        from django.core.management import call_command
        self.note("8")
        self.note("16")
        sortie = StringIO()
        call_command("audit_notes_sur_20", "--json", stdout=sortie)
        import json
        r = json.loads(sortie.getvalue())
        self.assertEqual((r["nombre_hors_0_20"], r["conversion_necessaire"], r["epreuves_pas_sur_20"]), (0, 0, []))
        self.assertEqual(sorted(Grade.objects.values_list("value", flat=True)), [D("8"), D("16")])
