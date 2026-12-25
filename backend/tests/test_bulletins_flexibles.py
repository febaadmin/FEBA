"""
Bulletins par trimestre (1 ou 2), notes rattachées à un bulletin, moyennes par bulletin,
par trimestre et annuelles (décembre 2026).

Règles vérifiées :
- chaque bulletin est calculé sur SES notes seulement (jamais celles de l'autre) ;
- moyenne du trimestre = moyenne des moyennes des bulletins QUI ONT des résultats
  (un bulletin configuré mais vide n'est jamais compté comme 0) ;
- moyenne annuelle = moyenne des moyennes trimestrielles (chaque trimestre pèse pareil) ;
- coefficients, matières non notées, bilingue (FR × 60 % + EN × 40 %, règle du code),
  barèmes /10 et /20 inchangés ;
- configuration par académie et par année, permissions, isolation entre académies.
"""
from decimal import Decimal

from django.core.exceptions import ValidationError
from rest_framework.test import APIClient

from apps.bulletins.models import Bulletin, ConfigurationBulletins, nombre_bulletins
from apps.grades.grading import convert_average_for_scale
from apps.grades.models import Grade
from apps.schools.models import Level, School, SchoolYear
from tests.test_bulk_grades import BulkGradeFixture

D = Decimal


class Base(BulkGradeFixture):
    def note(self, valeur, periode="T1", bulletin=1, matiere=None, eleve=None):
        return Grade.objects.create(student=eleve or self.student, subject=matiere or self.math, school_year=self.year,
                                    period=periode, bulletin=bulletin, value=D(str(valeur)))

    def cli(self, user):
        c = APIClient()
        c.force_authenticate(user)
        return c

    def moy(self, periode, bulletin=None, eleve=None):
        return Grade.calculate_average(eleve or self.student, self.year, periode, bulletin=bulletin)


class ConfigurationTests(Base):
    def test_configuration_creee_avec_l_annee_et_independante(self):
        config = ConfigurationBulletins.objects.get(school_year=self.year)
        self.assertEqual(config.comme_dict(), {"T1": 2, "T2": 2, "T3": 1})       # organisation FEBA
        autre = ConfigurationBulletins.objects.get(school_year=self.other_year)
        autre.t3 = 2
        autre.save()
        self.assertEqual(nombre_bulletins(self.year, "T3"), 1)                     # l'autre académie n'influe pas
        self.assertEqual(nombre_bulletins(self.other_year, "T3"), 2)
        nouvelle = SchoolYear.objects.create(school=self.other, name="2026-2027", start_date="2026-09-01", end_date="2027-07-31")
        self.assertEqual(ConfigurationBulletins.objects.get(school_year=nouvelle).t3, 2)  # reprise de la précédente

    def test_academie_en_ligne_un_bulletin(self):
        en_ligne = School.objects.create(name="FHA", address="En ligne", code="FHA-T", entity_type="online")
        annee = SchoolYear.objects.create(school=en_ligne, name="2026-2027", start_date="2026-09-01", end_date="2027-06-30")
        self.assertEqual(ConfigurationBulletins.objects.get(school_year=annee).comme_dict(), {"T1": 1, "T2": 1, "T3": 1})

    def test_api_lecture_modification_et_verrou(self):
        url = "/api/bulletins/configuration/"
        r = self.cli(self.teacher.user).get(url, {"school_year": self.year.pk})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.data["trimestres"], {"T1": 2, "T2": 2, "T3": 1})
        self.assertEqual(self.cli(self.teacher.user).put(url, {"school_year": self.year.pk, "T1": 2, "T2": 2, "T3": 2},
                                                         format="json").status_code, 403)
        r = self.cli(self.admin).put(url, {"school_year": self.year.pk, "T1": 2, "T2": 2, "T3": 2}, format="json")
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(nombre_bulletins(self.year, "T3"), 2)
        self.assertEqual(len(ConfigurationBulletins.objects.get(school_year=self.year).historique), 2)
        self.note(14, "T3", 2)
        r = self.cli(self.admin).put(url, {"school_year": self.year.pk, "T1": 2, "T2": 2, "T3": 1}, format="json")
        self.assertEqual(r.status_code, 409)                                        # bulletin 2 du T3 a des notes
        self.assertEqual(nombre_bulletins(self.year, "T3"), 2)
        self.assertEqual(self.cli(self.admin).put(url, {"school_year": self.other_year.pk, "T1": 1, "T2": 1, "T3": 1},
                                                  format="json").status_code, 404)  # année d'une autre académie
        self.assertEqual(self.cli(self.admin).put(url, {"school_year": self.year.pk, "T1": 3, "T2": 2, "T3": 1},
                                                  format="json").status_code, 400)


class NoteRattacheeTests(Base):
    def test_bulletin_non_active_refuse(self):
        with self.assertRaises(ValidationError):
            self.note(15, "T3", 2)                                                  # T3 : un seul bulletin
        with self.assertRaises(ValidationError):
            Grade.objects.create(student=self.student, subject=self.math, school_year=self.year, period="exam",
                                 bulletin=2, value=D("12"))
        self.note(15, "T1", 2)                                                      # T1 : deux bulletins

    def test_api_saisie_par_role_avec_bulletin(self):
        url = "/api/grades/bulk-create/"
        corps = lambda b, periode="T1": {"student": self.student.pk, "school_year": self.year.pk,  # noqa: E731
                                         "grades": [{"subject": self.math.pk, "period": periode, "bulletin": b, "value": "15"}]}
        for user in (self.teacher.user, self.admin, self.superadmin):
            # Super administrateur : académie sélectionnée (?school_id=, même règle que l'application).
            cible = f"{url}?school_id={self.school.pk}" if user == self.superadmin else url
            r = self.cli(user).post(cible, corps(2), format="json")
            self.assertEqual(r.status_code, 201, (user.role, r.data))
        self.assertEqual(Grade.objects.filter(student=self.student, period="T1", bulletin=2).count(), 3)
        r = self.cli(self.admin).post(url, corps(2, "T3"), format="json")
        self.assertEqual(r.status_code, 400)
        self.assertIn("bulletin", r.data["grades"][0])
        r = self.cli(self.admin).post("/api/grades/", {"student": self.student.pk, "subject": self.math.pk, "school_year": self.year.pk,
                                                         "period": "T3", "bulletin": 2, "value": "12"}, format="json")
        self.assertEqual(r.status_code, 400)
        self.assertIn("bulletin", r.data)

    def test_enseignant_limite_a_ses_classes_et_matieres(self):
        r = self.cli(self.teacher.user).post("/api/grades/bulk-create/", {
            "student": self.student.pk, "school_year": self.year.pk,
            "grades": [{"subject": self.hist.pk, "period": "T1", "bulletin": 2, "value": "15"}]}, format="json")
        self.assertEqual(r.status_code, 400)                                        # matière non attribuée
        r = self.cli(self.teacher.user).post("/api/grades/bulk-create/", {
            "student": self.student_b.pk, "school_year": self.year.pk,
            "grades": [{"subject": self.math.pk, "period": "T1", "bulletin": 2, "value": "15"}]}, format="json")
        self.assertEqual(r.status_code, 400)                                        # classe non attribuée
        self.assertFalse(Grade.objects.filter(bulletin=2).exists())

    def test_filtre_par_bulletin(self):
        self.note(14, "T1", 1)
        self.note(17, "T1", 2)
        r = self.cli(self.admin).get("/api/grades/", {"student": self.student.pk, "period": "T1", "bulletin": 2})
        valeurs = [g["value"] for g in (r.data["results"] if isinstance(r.data, dict) else r.data)]
        self.assertEqual(valeurs, ["17.00"])


class CalculsTests(Base):
    def test_cas1_deux_bulletins(self):
        self.note(14, "T1", 1)
        self.note(16, "T1", 2)
        self.assertEqual((self.moy("T1", 1), self.moy("T1", 2), self.moy("T1")), (D("14.00"), D("16.00"), D("15.00")))

    def test_cas2_et_3_un_seul_bulletin_renseigne(self):
        self.note(14, "T1", 1)
        self.assertEqual((self.moy("T1", 2), self.moy("T1")), (None, D("14.00")))
        Grade.objects.all().delete()
        self.note(16, "T1", 2)
        self.assertEqual((self.moy("T1", 1), self.moy("T1")), (None, D("16.00")))

    def test_cas4_aucun_bulletin(self):
        self.assertIsNone(self.moy("T1"))
        self.assertIsNone(Grade.calculate_annual_average(self.student, self.year))

    def test_cas5_annee_complete_2_2_1(self):
        for periode, b, v in (("T1", 1, 14), ("T1", 2, 16), ("T2", 1, 12), ("T2", 2, 14), ("T3", 1, 18)):
            self.note(v, periode, b)
        self.assertEqual((self.moy("T1"), self.moy("T2"), self.moy("T3")), (D("15.00"), D("13.00"), D("18.00")))
        self.assertEqual(Grade.calculate_annual_average(self.student, self.year), D("15.33"))
        # Jamais la moyenne directe des 5 bulletins (14,8) : chaque trimestre pèse pareil.
        self.assertNotEqual(Grade.calculate_annual_average(self.student, self.year), D("14.80"))

    def test_cas6_et_7_deux_bulletins_au_t3(self):
        config = ConfigurationBulletins.objects.get(school_year=self.year)
        config.t3 = 2
        config.save()
        self.note(14, "T3", 1)
        self.assertEqual(self.moy("T3"), D("14.00"))                                # cas 7 : B2 activé mais vide ≠ 0
        self.note(18, "T3", 2)
        self.assertEqual(self.moy("T3"), D("16.00"))                                # cas 6
        self.note(14, "T1", 1)
        self.note(16, "T1", 2)
        self.assertEqual(Grade.calculate_annual_average(self.student, self.year), D("15.50"))  # (15 + 16) / 2

    def test_cas8_matieres_coefficients_et_matieres_non_notees(self):
        # B1 : maths 10 (coef 4), français 16 (coef 3) → (40 + 48) / 7 = 12,57 ; histoire non notée.
        self.note(10, "T1", 1, self.math)
        self.note(16, "T1", 1, self.fr)
        # B2 : maths seulement 18.
        self.note(18, "T1", 2, self.math)
        self.assertEqual(self.moy("T1", 1), D("12.57"))
        self.assertEqual(self.moy("T1", 2), D("18.00"))
        # B1 exact = 88 / 7 = 12,5714… ; (12,5714… + 18) / 2 = 15,2857… → 15,29.
        # Moteur de déc. 2026 : aucun arrondi intermédiaire (avant : 12,57 puis 15,285
        # arrondi « au pair » → 15,28, un centième trop bas).
        self.assertEqual(self.moy("T1"), D("15.29"))
        par_matiere = Grade.get_subject_averages(self.student, self.year, "T1")
        self.assertEqual(par_matiere[self.math.pk]["average"], D("14.00"))         # (10 + 18) / 2
        self.assertEqual(par_matiere[self.fr.pk]["average"], D("16.00"))           # présent dans un seul bulletin
        self.assertIsNone(par_matiere[self.hist.pk]["average"])                    # jamais 0
        b1 = Grade.get_subject_averages(self.student, self.year, "T1", bulletin=1)
        self.assertEqual(b1[self.math.pk]["average"], D("10.00"))                  # aucune note du bulletin 2
        annuel = Grade.get_annual_subject_averages(self.student, self.year)
        self.assertEqual(annuel[self.math.pk]["average"], D("14.00"))

    def test_cas11_bilingue_inchange_par_bulletin(self):
        self.note(10, "T1", 1, self.math)
        self.note(20, "T1", 1, self.eng)
        self.note(14, "T1", 2, self.math)
        self.note(10, "T1", 2, self.eng)
        b1 = Grade.calculate_bilingual_averages(self.student, self.year, "T1", bulletin=1)
        self.assertEqual(b1["bilingual_average"], D("14.00"))                      # 10 × 0,6 + 20 × 0,4
        b2 = Grade.calculate_bilingual_averages(self.student, self.year, "T1", bulletin=2)
        self.assertEqual(b2["bilingual_average"], D("12.40"))                      # 14 × 0,6 + 10 × 0,4
        t1 = Grade.calculate_bilingual_averages(self.student, self.year, "T1")
        self.assertEqual((t1["fr_average"], t1["en_average"], t1["bilingual_average"]), (D("12.00"), D("15.00"), D("13.20")))
        self.assertEqual(Grade.BILINGUAL_FR_WEIGHT, D("0.6"))

    def test_cas12_baremes_10_et_20(self):
        self.note(14, "T1", 1)
        self.note(16, "T1", 2)
        self.note(12, "T2", 1)
        annuel = Grade.calculate_annual_average(self.student, self.year)            # (15 + 12) / 2 = 13,5 sur 20
        self.assertEqual(annuel, D("13.50"))
        self.assertEqual(convert_average_for_scale(annuel, 10), D("6.75"))          # primaire : /10
        self.assertEqual(convert_average_for_scale(annuel, 20), D("13.50"))         # collège : /20

    def test_historique_un_bulletin_inchange(self):
        # Notes d'avant la migration (bulletin 1) : moyennes identiques à l'ancien calcul.
        self.note(12, "T1", 1)
        self.note(16, "T1", 1)
        self.assertEqual(self.moy("T1"), D("14.00"))
        self.assertEqual(self.moy("T1", 1), D("14.00"))


class IsolationEtApiTests(Base):
    def test_cas10_plusieurs_academies(self):
        autre_matiere = self.math.__class__.objects.create(school=self.other, name="Maths", code="M2", coefficient=1, language="fr")
        r = self.cli(self.admin).post("/api/grades/bulk-create/", {
            "student": self.student_other.pk, "school_year": self.other_year.pk,
            "grades": [{"subject": autre_matiere.pk, "period": "T1", "bulletin": 2, "value": "15"}]}, format="json")
        self.assertEqual(r.status_code, 400)
        self.assertFalse(Grade.objects.filter(student=self.student_other).exists())

    def test_api_moyennes_par_bulletin(self):
        self.note(14, "T1", 1)
        self.note(16, "T1", 2)
        c = self.cli(self.admin)
        r = c.get("/api/grades/averages/", {"student": self.student.pk, "school_year": self.year.pk, "period": "T1", "bulletin": 2})
        self.assertEqual((r.data["average"], r.data["bulletins"]), (16.0, {"1": 14.0, "2": 16.0}))
        r = c.get("/api/grades/averages/", {"student": self.student.pk, "school_year": self.year.pk, "period": "T1"})
        self.assertEqual(r.data["average"], 15.0)


class ListeBulletinsTests(Base):
    """La liste reste triée du plus récent au plus ancien et compte les versions sans GROUP BY."""

    def test_ordre_et_nombre_de_versions(self):
        from apps.bulletins.models import Bulletin, BulletinVersion
        from django.utils import timezone
        import datetime
        b_ancien = Bulletin.objects.create(student=self.student, school_year=self.year, period="T1", numero=1,
                                           generated_at=timezone.now() - datetime.timedelta(days=2))
        b_recent = Bulletin.objects.create(student=self.student, school_year=self.year, period="T2", numero=1,
                                           generated_at=timezone.now())
        BulletinVersion.objects.create(bulletin=b_ancien, pdf_name="bulletins/v1.pdf", generated_at=timezone.now())
        BulletinVersion.objects.create(bulletin=b_ancien, pdf_name="bulletins/v2.pdf", generated_at=timezone.now())
        r = self.cli(self.admin).get(f"/api/bulletins/?school_year={self.year.pk}")
        self.assertEqual(r.status_code, 200)
        lignes = r.data.get("results", r.data)
        ids = [x["id"] for x in lignes]
        self.assertLess(ids.index(b_recent.pk), ids.index(b_ancien.pk))
        par_id = {x["id"]: x for x in lignes}
        self.assertEqual(par_id[b_ancien.pk]["nb_versions"], 2)
        self.assertEqual(par_id[b_recent.pk]["nb_versions"], 0)


class DocumentsParBulletinTests(Base):
    """PDF : un document par bulletin, avec SES seules notes, numéro dans l'en-tête, et historique."""

    def setUp(self):
        import shutil
        import tempfile
        from django.test import override_settings
        self.media = tempfile.mkdtemp()
        self._ov = override_settings(MEDIA_ROOT=self.media)
        self._ov.enable()
        self.addCleanup(self._ov.disable)
        self.addCleanup(shutil.rmtree, self.media, True)

    @staticmethod
    def texte(b):
        import fitz
        b.refresh_from_db()
        with b.pdf_file.open("rb") as fh:
            doc = fitz.open(stream=fh.read(), filetype="pdf")
        return " ".join("".join(p.get_text() for p in doc).split())

    def test_pdf_b1_et_b2_separes(self):
        from apps.bulletins.pdf_generator import generate_bulletin
        self.note(11.25, "T1", 1)
        self.note(17.75, "T1", 2)
        b1 = generate_bulletin(self.student, "T1", self.year, numero=1)
        b2 = generate_bulletin(self.student, "T1", self.year, numero=2)
        self.assertNotEqual(b1.pk, b2.pk)
        self.assertEqual((b1.numero, b2.numero), (1, 2))
        t1, t2 = self.texte(b1), self.texte(b2)
        self.assertIn("BULLETIN 1", t1)
        self.assertIn("BULLETIN 2", t2)
        # Tout est sur 20, notes détaillées telles que saisies (11,25 et 17,75, pas 11,3 / 17,8).
        self.assertIn("D:11.25", t1)
        self.assertNotIn("D:17.75", t1)                # la note du B2 n'est pas dans le tableau du B1
        self.assertIn("D:17.75", t2)
        self.assertNotIn("D:11.25", t2)                # ni celle du B1 dans le tableau du B2
        for t in (t1, t2):                             # récapitulatif identique sur les deux documents
            self.assertIn("Bulletin 1 : 11.25/20 · Bulletin 2 : 17.75/20 · Moyenne du trimestre / Term average : 14.50/20", t)
            self.assertNotIn("/10", t)
        self.assertEqual(b1.average, D("11.25"))
        self.assertEqual(b2.average, D("17.75"))

    def test_t3_un_bulletin_en_tete_historique_et_b2_refuse(self):
        from apps.bulletins.operations import ScopeError, verifier_numero
        from apps.bulletins.pdf_generator import generate_bulletin
        self.note(13, "T3", 1)
        b = generate_bulletin(self.student, "T3", self.year, numero=1)
        self.assertNotIn("BULLETIN 1", self.texte(b))
        with self.assertRaises(ScopeError):
            verifier_numero(self.year, "T3", 2)
        r = self.cli(self.admin).post("/api/bulletins/generate/", {"student_id": self.student.pk, "period": "T3",
                                                                 "school_year_id": self.year.pk, "numero": 2}, format="json")
        self.assertEqual(r.status_code, 400)

    def test_regeneration_archive_la_version_officielle(self):
        from apps.bulletins.pdf_generator import generate_bulletin
        self.note(12, "T1", 1)
        premier = generate_bulletin(self.student, "T1", self.year, numero=1)
        ancien = premier.pdf_file.name
        self.note(16, "T1", 1)
        second = generate_bulletin(self.student, "T1", self.year, numero=1)
        self.assertEqual(premier.pk, second.pk)
        self.assertNotEqual(second.pdf_file.name, ancien)
        self.assertTrue(second.pdf_file.storage.exists(ancien))
        v = second.versions.get()
        self.assertEqual((v.pdf_name, v.average), (ancien, D("12.00")))
        r = self.cli(self.admin).get(f"/api/bulletins/{second.pk}/versions/")
        self.assertEqual((r.status_code, len(r.data)), (200, 1))
        # Historique réservé à l'administration : l'enseignant est refusé.
        self.assertIn(self.cli(self.teacher.user).get(f"/api/bulletins/{second.pk}/versions/").status_code, (403, 404))
