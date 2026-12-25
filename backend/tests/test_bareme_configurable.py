"""
Barème configurable (déc. 2026) — 20 par défaut, 10 sur choix volontaire pour la
maternelle et le primaire seulement.

Reproduit l'anomalie constatée sur le bulletin de production (« Moy./10 », moyennes
française, anglaise, bilingue et générale sur 10 alors que tout devait être sur 20)
et vérifie toute la chaîne : configuration, saisie (unitaire, groupée, ancienne route),
conversion unique, API, tableaux de bord, centre d'analyse, PDF, cinq profils.
"""
import re
from decimal import Decimal

from django.test import SimpleTestCase
from rest_framework.test import APIClient

from apps.bulletins.models import Bulletin, ConfigurationBulletins
from apps.classes.models import Class
from apps.grades import bareme as B
from apps.grades.models import Grade
from apps.parents.models import Parent, ParentStudent
from apps.schools.models import Level, SchoolYear
from apps.students.models import Student
from apps.accounts.models import CustomUser
from tests.test_bulk_grades import BulkGradeFixture

D = Decimal
NOTE_SUR_10 = re.compile(r"\d+\.\d\d/10(?!\d)")
NOTE_SUR_20 = re.compile(r"\d+\.\d\d/20(?!\d)")


def texte_pdf(bulletin):
    import fitz
    bulletin.refresh_from_db()
    with bulletin.pdf_file.open("rb") as fh:
        doc = fitz.open(stream=fh.read(), filetype="pdf")
    return " ".join("".join(p.get_text() for p in doc).split())


# ── Conversion pure ──────────────────────────────────────────────────────────

class ConversionTests(SimpleTestCase):
    def test_tableau_de_normalisation(self):
        for saisie, bareme, attendu in [("8", 10, "16"), ("7.5", 10, "15"), ("10", 10, "20"),
                                        ("16", 20, "16"), ("12.5", 20, "12.5"), ("20", 20, "20"),
                                        ("7,5", 10, "15")]:
            with self.subTest(saisie=saisie, bareme=bareme):
                self.assertEqual(B.normaliser_saisie(saisie, bareme), D(attendu))

    def test_valeurs_invalides(self):
        for saisie, bareme in [("20.01", 20), ("-1", 20), ("10.01", 10), ("16", 10), ("", 20),
                               ("abc", 20), ("12.555", 20), (None, 10)]:
            with self.subTest(saisie=saisie, bareme=bareme):
                with self.assertRaises(B.SaisieInvalide):
                    B.normaliser_saisie(saisie, bareme)

    def test_une_note_sur_20_n_est_jamais_devinee_sur_10(self):
        # 8/20 reste 8 : la conversion dépend du barème déclaré, jamais de la valeur.
        self.assertEqual(B.normaliser_saisie("8", 20), D("8"))

    def test_affichage_aller_retour_sans_double_conversion(self):
        for v20 in (D("16"), D("15"), D("13.37"), D("0"), D("20")):
            affiche = B.vers_affichage(v20, 10)
            self.assertEqual(B.vers_affichage(v20, 20), v20.quantize(D("0.01")))
            # Ressaisir la valeur affichée redonne la même valeur (au centième près), jamais le double.
            self.assertLessEqual(abs(B.normaliser_saisie(str(affiche), 10) - v20), D("0.02"))

    def test_bareme_autorise(self):
        self.assertTrue(B.bareme_autorise("maternelle", 10))
        self.assertTrue(B.bareme_autorise("primaire", 10))
        for cycle in ("college", "lycee", None, "autre"):
            self.assertFalse(B.bareme_autorise(cycle, 10))
            self.assertTrue(B.bareme_autorise(cycle, 20))

    def test_reponse_convertie_sans_toucher_coefficients_ni_effectifs(self):
        r = B.convertir_reponse({"average": D("15"), "coefficient": 4, "fr_average": 12.0,
                                 "students_count": 30, "fr_subjects": [{"average": D("8"), "coefficient": 2}]}, 10)
        self.assertEqual(r, {"average": 7.5, "coefficient": 4, "fr_average": 6.0, "students_count": 30,
                             "fr_subjects": [{"average": 4.0, "coefficient": 2}]})


# ── Configuration ────────────────────────────────────────────────────────────

class Base(BulkGradeFixture):
    """Fixture : CM2 (cycle primaire) ; un collège et une maternelle ajoutés."""

    @classmethod
    def setUpTestData(cls):
        super().setUpTestData()
        cls.niveau_college = Level.objects.create(school=cls.school, name="6ème", order=8, cycle="college")
        cls.niveau_mat = Level.objects.create(school=cls.school, name="Maternelle 2", order=1, cycle="maternelle")
        cls.c6 = Class.objects.create(name="6ème A", level=cls.niveau_college, school_year=cls.year)
        cls.cm = Class.objects.create(name="Mat 2", level=cls.niveau_mat, school_year=cls.year)
        cls.c6.subjects.set([cls.math, cls.fr, cls.eng])
        cls.cm.subjects.set([cls.math, cls.fr, cls.eng])
        cls.collegien = Student.objects.create(school=cls.school, first_name="Kofi", last_name="Zinsou",
                                               current_class=cls.c6, school_year=cls.year)
        cls.petit = Student.objects.create(school=cls.school, first_name="Lola", last_name="Ahou",
                                           current_class=cls.cm, school_year=cls.year)
        cls.eleve_user = CustomUser.objects.create_user(username="el", email="el@test.bj", password="Pass1234!",
                                                        role="student", first_name="Ayo", last_name="Codjo",
                                                        school=cls.school)
        Student.objects.filter(pk=cls.student.pk).update(user=cls.eleve_user)
        cls.parent_user = CustomUser.objects.create_user(username="pa", email="pa@test.bj", password="Pass1234!",
                                                         role="parent", first_name="P", last_name="C",
                                                         school=cls.school)
        ParentStudent.objects.create(parent=Parent.objects.create(user=cls.parent_user), student=cls.student,
                                     relationship="mother")

    def cli(self, user):
        c = APIClient()
        c.force_authenticate(CustomUser.objects.get(pk=user.pk))   # état à jour (profil élève relié)
        return c

    def primaire_sur_10(self):
        ConfigurationBulletins.objects.filter(school_year=self.year).update(bareme_primaire=10)

    def note(self, valeur20, periode="T1", bulletin=1, matiere=None, eleve=None):
        return Grade.objects.create(student=eleve or self.student, subject=matiere or self.math,
                                    school_year=self.year, period=periode, bulletin=bulletin, value=D(str(valeur20)))


class DefautsTests(Base):
    def test_vingt_par_defaut_pour_tous_les_niveaux(self):
        config = ConfigurationBulletins.objects.get(school_year=self.year)
        self.assertEqual((config.bareme_maternelle, config.bareme_primaire), (20, 20))
        for eleve in (self.student, self.collegien, self.petit):
            self.assertEqual(B.bareme_eleve(eleve, self.year), 20)

    def test_nouvelle_annee_sur_20_meme_si_l_annee_precedente_etait_sur_10(self):
        ConfigurationBulletins.objects.filter(school_year=self.year).update(bareme_primaire=10, bareme_maternelle=10)
        suivante = SchoolYear.objects.create(school=self.school, name="2026-2027",
                                             start_date="2026-09-01", end_date="2027-07-31")
        config = ConfigurationBulletins.objects.get(school_year=suivante)
        self.assertEqual((config.bareme_maternelle, config.bareme_primaire), (20, 20))

    def test_prechargement_en_liste_identique_a_la_regle_unitaire(self):
        """La liste des notes résout les barèmes en deux requêtes : même résultat que
        `bareme_eleve`, y compris quand l'inscription de l'année diffère de la classe actuelle."""
        from apps.students.models import StudentEnrollment
        ConfigurationBulletins.objects.filter(school_year=self.year).update(bareme_primaire=10)
        StudentEnrollment.objects.create(student=self.collegien, school_year=self.year, class_obj=self.cls1)
        notes = [self.note(12, eleve=e) for e in (self.student, self.collegien, self.petit)]
        annee = SchoolYear.objects.get(pk=self.year.pk)
        attendu = [B.bareme_eleve(e, annee) for e in (self.student, self.collegien, self.petit)]
        self.assertEqual(attendu, [10, 10, 20])                 # collégien inscrit en CM2 cette année
        memo = B.MemoBareme()
        liste = list(Grade.objects.filter(pk__in=[n.pk for n in notes]).select_related("student__current_class__level"))
        with self.assertNumQueries(2):                          # inscriptions + configurations
            memo.precharger(liste)
        with self.assertNumQueries(0):
            self.assertEqual([memo.eleve(n.student, annee) for n in notes], attendu)

    def test_aucun_niveau_sur_10_sans_configuration(self):
        from apps.grades.grading import get_grading_scale
        for niveau in (self.niveau_mat, self.cls1.level, self.niveau_college):
            self.assertEqual(get_grading_scale(niveau), 20)
            self.assertEqual(get_grading_scale(niveau, self.year), 20)


class ConfigurationApiTests(Base):
    URL = "/api/bulletins/configuration/"

    def test_lecture_par_cycle(self):
        r = self.cli(self.admin).get(self.URL, {"school_year": self.year.pk})
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(r.data["baremes"]["primaire"]["bareme"], 20)
        self.assertTrue(r.data["baremes"]["primaire"]["modifiable"])
        self.assertFalse(r.data["baremes"]["college"]["modifiable"])
        self.assertIn("CM2-A", r.data["baremes"]["primaire"]["classes"])
        self.assertIn("6ème A", r.data["baremes"]["college"]["classes"])

    def test_admin_passe_le_primaire_sur_10_puis_revient_sur_20(self):
        c = self.cli(self.admin)
        r = c.put(self.URL, {"school_year": self.year.pk, "baremes": {"primaire": 10}}, format="json")
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(B.bareme_eleve(Student.objects.get(pk=self.student.pk), SchoolYear.objects.get(pk=self.year.pk)), 10)
        self.assertEqual(B.bareme_eleve(self.petit, SchoolYear.objects.get(pk=self.year.pk)), 20)   # maternelle inchangée
        config = ConfigurationBulletins.objects.get(school_year=self.year)
        self.assertEqual((config.t1, config.t2, config.t3), (2, 2, 1))   # trimestres inchangés
        self.assertEqual(config.historique[-1]["bareme_apres"], {"maternelle": 20, "primaire": 10})
        r = c.put(self.URL, {"school_year": self.year.pk, "baremes": {"primaire": 20}}, format="json")
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(B.bareme_eleve(self.student, SchoolYear.objects.get(pk=self.year.pk)), 20)

    def test_college_et_lycee_jamais_sur_10(self):
        for cycle in ("college", "lycee"):
            r = self.cli(self.admin).put(self.URL, {"school_year": self.year.pk, "baremes": {cycle: 10}}, format="json")
            self.assertEqual(r.status_code, 400, r.data)
        self.assertEqual(B.bareme_eleve(self.collegien, self.year), 20)

    def test_valeur_autre_que_10_ou_20_refusee(self):
        r = self.cli(self.admin).put(self.URL, {"school_year": self.year.pk, "baremes": {"primaire": 15}}, format="json")
        self.assertEqual(r.status_code, 400)

    def test_enseignant_ne_peut_pas_modifier(self):
        r = self.cli(self.teacher.user).put(self.URL, {"school_year": self.year.pk, "baremes": {"primaire": 10}},
                                            format="json")
        self.assertEqual(r.status_code, 403)
        self.assertEqual(ConfigurationBulletins.objects.get(school_year=self.year).bareme_primaire, 20)

    def test_autre_academie_non_affectee(self):
        self.cli(self.admin).put(self.URL, {"school_year": self.year.pk, "baremes": {"primaire": 10}}, format="json")
        self.assertEqual(ConfigurationBulletins.objects.get(school_year=self.other_year).bareme_primaire, 20)
        # L'administrateur de FEBA ne peut pas viser l'année d'une autre académie.
        r = self.cli(self.admin).put(self.URL, {"school_year": self.other_year.pk, "baremes": {"primaire": 10}},
                                     format="json")
        self.assertEqual(r.status_code, 404)


# ── Saisie ───────────────────────────────────────────────────────────────────

class SaisieTests(Base):
    def test_sur_20_par_defaut(self):
        c = self.cli(self.admin)
        r = c.post("/api/grades/", {"student": self.student.pk, "subject": self.math.pk, "school_year": self.year.pk,
                                    "period": "T1", "value": "16"}, format="json")
        self.assertEqual(r.status_code, 201, r.data)
        g = Grade.objects.get(pk=r.data["id"])
        self.assertEqual((g.value, g.bareme_saisie), (D("16"), 20))
        self.assertEqual((r.data["value"], r.data["bareme"]), ("16.00", 20))
        r = c.post("/api/grades/", {"student": self.student.pk, "subject": self.math.pk, "school_year": self.year.pk,
                                    "period": "T1", "value": "20.01"}, format="json")
        self.assertEqual(r.status_code, 400)
        self.assertIn("entre 0 et 20", str(r.data))

    def test_sur_10_saisie_normalisee_une_seule_fois(self):
        self.primaire_sur_10()
        c = self.cli(self.admin)
        r = c.post("/api/grades/", {"student": self.student.pk, "subject": self.math.pk, "school_year": self.year.pk,
                                    "period": "T1", "value": "8"}, format="json")
        self.assertEqual(r.status_code, 201, r.data)
        g = Grade.objects.get(pk=r.data["id"])
        self.assertEqual((g.value, g.bareme_saisie), (D("16"), 10))          # 8/10 → 16/20 en base
        self.assertEqual((r.data["value"], r.data["valeur_sur_20"], r.data["bareme"]), ("8.00", "16.00", 10))
        # Modifier seulement le commentaire ne reconvertit pas la note.
        r = c.patch(f"/api/grades/{g.pk}/", {"comment": "ok", "justification": "test"}, format="json")
        self.assertEqual(r.status_code, 200, r.data)
        g.refresh_from_db()
        self.assertEqual(g.value, D("16"))
        # Renvoyer la valeur affichée telle quelle : toujours 16/20, jamais 32.
        r = c.patch(f"/api/grades/{g.pk}/", {"value": r.data["value"], "justification": "test"}, format="json")
        self.assertEqual(r.status_code, 200, r.data)
        g.refresh_from_db()
        self.assertEqual(g.value, D("16"))
        self.assertEqual(r.data["value"], "8.00")
        # Historique restitué sur 10 aussi.
        h = c.get(f"/api/grades/{g.pk}/grade_history/").data
        self.assertTrue(all(e["bareme"] == 10 for e in h))

    def test_sur_10_bornes(self):
        self.primaire_sur_10()
        c = self.cli(self.admin)
        for valeur in ("10.01", "16", "-1", "12.555"):
            r = c.post("/api/grades/", {"student": self.student.pk, "subject": self.math.pk,
                                        "school_year": self.year.pk, "period": "T1", "value": valeur}, format="json")
            self.assertEqual(r.status_code, 400, (valeur, r.data))
        r = c.post("/api/grades/", {"student": self.student.pk, "subject": self.math.pk,
                                    "school_year": self.year.pk, "period": "T1", "value": "10"}, format="json")
        self.assertEqual(r.status_code, 201, r.data)
        self.assertEqual(Grade.objects.get(pk=r.data["id"]).value, D("20"))

    def test_collegien_reste_sur_20_quand_le_primaire_est_sur_10(self):
        self.primaire_sur_10()
        r = self.cli(self.admin).post("/api/grades/", {"student": self.collegien.pk, "subject": self.math.pk,
                                                       "school_year": self.year.pk, "period": "T1", "value": "16"},
                                      format="json")
        self.assertEqual(r.status_code, 201, r.data)
        self.assertEqual(Grade.objects.get(pk=r.data["id"]).value, D("16"))

    def test_saisie_groupee_sur_10(self):
        self.primaire_sur_10()
        r = self.cli(self.teacher.user).post("/api/grades/bulk-create/", {
            "student": self.student.pk, "school_year": self.year.pk,
            "grades": [{"subject": self.math.pk, "period": "T1", "value": "7.5", "note_type": "devoir"},
                       {"subject": self.fr.pk, "period": "T1", "value": "10", "note_type": "devoir"}]}, format="json")
        self.assertEqual(r.status_code, 201, r.data)
        valeurs = sorted(Grade.objects.filter(student=self.student).values_list("value", "bareme_saisie"))
        self.assertEqual(valeurs, [(D("15"), 10), (D("20"), 10)])
        r = self.cli(self.teacher.user).post("/api/grades/bulk-create/", {
            "student": self.student.pk, "school_year": self.year.pk,
            "grades": [{"subject": self.math.pk, "period": "T1", "value": "11", "note_type": "devoir"}]}, format="json")
        self.assertEqual(r.status_code, 400)
        self.assertIn("entre 0 et 10", str(r.data))

    def test_ancienne_route_bulk_save_sur_10(self):
        self.primaire_sur_10()
        r = self.cli(self.admin).post("/api/grades/bulk_save/", {"grades": [
            {"student": self.student.pk, "subject": self.math.pk, "school_year": self.year.pk, "period": "T1", "value": "8"},
            {"student": self.student.pk, "subject": self.math.pk, "school_year": self.year.pk, "period": "T1", "value": "12"},
        ]}, format="json")
        self.assertEqual(r.data["saved"], 1, r.data)
        self.assertIn("entre 0 et 10", r.data["errors"][0]["error"])
        self.assertEqual(Grade.objects.get(student=self.student).value, D("16"))

    def test_endpoint_bareme(self):
        self.primaire_sur_10()
        self.assertEqual(self.cli(self.teacher.user).get("/api/grades/bareme/", {"student": self.student.pk}).data["bareme"], 10)
        self.assertEqual(self.cli(self.admin).get("/api/grades/bareme/", {"student": self.collegien.pk}).data["bareme"], 20)
        self.assertEqual(self.cli(self.admin).get("/api/grades/bareme/", {"student": self.student_other.pk}).status_code, 404)


# ── Moyennes restituées dans le barème ───────────────────────────────────────

class MoyennesTests(Base):
    def remplir_annee(self):
        # T1 : B1 12, B2 16 → 14 ; T2 : B1 13, B2 15 → 14 ; T3 : 17 → annuelle 15/20.
        for periode, bulletin, v in (("T1", 1, 12), ("T1", 2, 16), ("T2", 1, 13), ("T2", 2, 15), ("T3", 1, 17)):
            self.note(v, periode, bulletin)

    def test_tableaux_de_la_mission_sur_20_et_sur_10(self):
        self.remplir_annee()
        c = self.cli(self.admin)
        r20 = c.get("/api/grades/averages/", {"student": self.student.pk, "period": "annual"}).data
        self.assertEqual((r20["average"], r20["bareme"], r20["statut"]), (15.0, 20, "complet"))
        self.assertEqual(r20["trimestres"], {"T1": 14.0, "T2": 14.0, "T3": 17.0})
        self.primaire_sur_10()
        r10 = c.get("/api/grades/averages/", {"student": self.student.pk, "period": "annual"}).data
        self.assertEqual((r10["average"], r10["bareme"]), (7.5, 10))
        self.assertEqual(r10["trimestres"], {"T1": 7.0, "T2": 7.0, "T3": 8.5})
        t1 = c.get("/api/grades/averages/", {"student": self.student.pk, "period": "T1"}).data
        self.assertEqual((t1["average"], t1["bulletins"]), (7.0, {"1": 6.0, "2": 8.0}))
        # Valeur ENREGISTRÉE et calcul inchangés : seule la restitution change.
        self.assertEqual(Grade.calculate_average(self.student, self.year, "annual"), D("15.00"))

    def test_trimestre_provisoire_sur_10(self):
        self.primaire_sur_10()
        self.note(17, "T1", 1)
        r = self.cli(self.admin).get("/api/grades/averages/", {"student": self.student.pk, "period": "T1"}).data
        self.assertEqual((r["average"], r["statut"], r["manquants"]), (8.5, "provisoire", [2]))

    def test_cinq_profils_memes_resultats(self):
        self.remplir_annee()
        self.note(9, "T1", 1, matiere=self.eng)
        self.primaire_sur_10()
        reponses = []
        for user in (self.superadmin, self.admin, self.teacher.user, self.eleve_user, self.parent_user):
            c = self.cli(user)
            if user is self.superadmin:
                c.credentials(HTTP_X_ACADEMY_SCOPE=str(self.school.pk))
            r = c.get("/api/grades/averages/", {"student": self.student.pk, "period": "T1"})
            self.assertEqual(r.status_code, 200, (user.role, r.data))
            bi = c.get("/api/grades/bilingual/", {"student": self.student.pk, "period": "T1"}).data
            notes = c.get("/api/grades/", {"student": self.student.pk}).data
            notes = notes.get("results", notes) if isinstance(notes, dict) else notes
            reponses.append((r.data["average"], r.data["bareme"], bi["fr_average"], bi["en_average"],
                             bi["bilingual_average"], bi["bareme"], sorted(n["value"] for n in notes)))
        self.assertTrue(all(x == reponses[0] for x in reponses), reponses)
        self.assertEqual(reponses[0][1], 10)

    def test_resume_eleve_et_classement(self):
        self.remplir_annee()
        self.primaire_sur_10()
        s = self.cli(self.admin).get("/api/grades/student-summary/", {"student": self.student.pk, "period": "T1"}).data
        self.assertEqual((s["average"], s["bareme"]), (7.0, 10))
        self.assertEqual(sorted(n["value"] for sub in s["subjects"] for n in sub["notes"]), [6.0, 8.0])
        ca = self.cli(self.admin).get("/api/grades/class-averages/", {"class": self.cls1.pk, "period": "T1"}).data
        ligne = next(l for l in ca if l["student_id"] == self.student.pk)
        self.assertEqual((ligne["average"], ligne["rank"], ligne["bareme"]), (7.0, 1, 10))

    def test_tableaux_de_bord_eleve_et_parent(self):
        self.remplir_annee()
        self.primaire_sur_10()
        r = self.cli(self.eleve_user).get("/api/dashboard/student/")
        self.assertEqual(r.status_code, 200, r.data)
        k = r.data["kpis"]
        self.assertEqual((k["average"], k["bareme"], k["average_t1"], k["average_t3"]), (7.5, 10, 7.0, 8.5))
        enfants = self.cli(self.parent_user).get("/api/dashboard/parent/").data["children"]
        self.assertEqual((enfants[0]["average"], enfants[0]["bareme"]), (7.5, 10))

    def test_centre_analyse_bareme_mixte_reste_sur_20(self):
        from apps.analytics.calculs import Bareme
        self.primaire_sur_10()
        annee = SchoolYear.objects.get(pk=self.year.pk)
        self.assertEqual(Bareme({self.cls1.level_id}, annee).dict(), {"bareme": 10, "bareme_mixte": False})
        self.assertEqual(Bareme({self.cls1.level_id, self.niveau_college.pk}, annee).dict(),
                         {"bareme": 20, "bareme_mixte": True})
        self.assertEqual(Bareme({self.cls1.level_id}, annee).aff(D("15")), 7.5)


# ── Bulletins PDF ────────────────────────────────────────────────────────────

class BulletinPdfTests(Base):
    def preparer(self, eleve):
        for matiere, v in ((self.math, 16), (self.fr, 12), (self.eng, 14)):
            Grade.objects.create(student=eleve, subject=matiere, school_year=self.year, period="T1", bulletin=1,
                                 value=D(v))

    def test_bulletin_primaire_sur_20_par_defaut_aucun_sur_10(self):
        """Reproduction de la capture : « Moy./10 », moyennes FR / EN / bilingue / générale sur 10."""
        from apps.bulletins.pdf_generator import generate_bulletin
        self.preparer(self.student)
        b = generate_bulletin(self.student, "T1", self.year, numero=1)
        t = texte_pdf(b)
        self.assertEqual(b.bareme, 20)
        self.assertIn("Moy. /20", t)
        self.assertNotIn("Moy. /10", t)
        self.assertEqual(NOTE_SUR_10.findall(t), [], t)
        sur20 = NOTE_SUR_20.findall(t)
        self.assertIn("16.00/20", sur20)                 # moyenne de matière
        # Moyenne FR (maths coef 4 : 16 ; français coef 3 : 12) = 14.29 ; EN = 14 ; bilingue = 14.17
        for attendu in ("14.29/20", "14.00/20", "14.17/20", "Moyenne Générale 14.22/20"):
            self.assertIn(attendu, t)

    def test_bulletin_primaire_sur_10_tout_sur_10(self):
        from apps.bulletins.pdf_generator import generate_bulletin
        self.preparer(self.student)
        self.primaire_sur_10()
        b = generate_bulletin(self.student, "T1", SchoolYear.objects.get(pk=self.year.pk), numero=1)
        t = texte_pdf(b)
        self.assertEqual(b.bareme, 10)
        self.assertIn("Moy. /10", t)
        self.assertNotIn("Moy. /20", t)
        self.assertEqual(NOTE_SUR_20.findall(t), [], t)
        # Matière 8, FR exacte 14,2857 → 7,14 (pas 14,29 → 7,15 : aucun double arrondi), EN 7,
        # bilingue 14,1714 → 7,09, générale 14,2222 → 7,11.
        for attendu in ("8.00/10", "7.14/10", "7.00/10", "7.09/10", "Moyenne Générale 7.11/10"):
            self.assertIn(attendu, t)
        self.assertNotIn("7.15", t)
        self.assertIn(":8", t)                              # note individuelle 16/20 imprimée 8
        self.assertEqual(b.average, D("14.22"))             # moyenne générale enregistrée sur 20
        self.assertEqual(b.moyenne_imprimee, D("7.11"))

    def test_collegien_et_maternelle_sur_20_quand_le_primaire_est_sur_10(self):
        from apps.bulletins.pdf_generator import generate_bulletin
        self.primaire_sur_10()
        for eleve in (self.collegien, self.petit):
            self.preparer(eleve)
            b = generate_bulletin(eleve, "T1", SchoolYear.objects.get(pk=self.year.pk), numero=1)
            t = texte_pdf(b)
            self.assertEqual(b.bareme, 20)
            self.assertEqual(NOTE_SUR_10.findall(t), [], (eleve, t))

    def test_maternelle_sur_10(self):
        from apps.bulletins.pdf_generator import generate_bulletin
        ConfigurationBulletins.objects.filter(school_year=self.year).update(bareme_maternelle=10)
        self.preparer(self.petit)
        b = generate_bulletin(self.petit, "T1", SchoolYear.objects.get(pk=self.year.pk), numero=1)
        self.assertEqual(b.bareme, 10)
        self.assertEqual(NOTE_SUR_20.findall(texte_pdf(b)), [])

    def test_changement_de_bareme_signale_le_pdf_sans_le_remplacer(self):
        from apps.bulletins.pdf_generator import generate_bulletin
        self.preparer(self.student)
        b = generate_bulletin(self.student, "T1", self.year, numero=1)
        fichier = b.pdf_file.name
        b = Bulletin.objects.get(pk=b.pk)
        self.assertFalse(b.bareme_perime)
        self.assertFalse(b.pdf_outdated)
        self.primaire_sur_10()
        b = Bulletin.objects.get(pk=b.pk)
        self.assertTrue(b.bareme_perime)
        self.assertTrue(b.pdf_outdated)
        self.assertEqual(b.pdf_file.name, fichier)          # rien n'est remplacé automatiquement
        r = self.cli(self.admin).get("/api/bulletins/configuration/", {"school_year": self.year.pk})
        self.assertEqual(r.data["bulletins_a_regenerer"], 1)
        # Régénération contrôlée : nouvelle version imprimée sur 10, l'ancienne est conservée.
        b2 = generate_bulletin(self.student, "T1", SchoolYear.objects.get(pk=self.year.pk), numero=1)
        self.assertEqual(b2.bareme, 10)
        self.assertEqual(b2.versions.get().bareme, 20)
        self.assertFalse(Bulletin.objects.get(pk=b.pk).bareme_perime)

    def test_pdf_ancien_du_primaire_sans_bareme_est_a_regenerer(self):
        from apps.bulletins.pdf_generator import generate_bulletin
        self.preparer(self.student)
        self.preparer(self.collegien)
        b = generate_bulletin(self.student, "T1", self.year, numero=1)
        bc = generate_bulletin(self.collegien, "T1", self.year, numero=1)
        Bulletin.objects.filter(pk__in=[b.pk, bc.pk]).update(bareme=None)   # PDF d'avant le barème configurable
        self.assertTrue(Bulletin.objects.get(pk=b.pk).bareme_perime)       # primaire : imprimé sur 10 autrefois
        self.assertFalse(Bulletin.objects.get(pk=bc.pk).bareme_perime)     # collège : déjà sur 20

    def test_api_bulletin_moyenne_dans_le_bareme_imprime(self):
        from apps.bulletins.pdf_generator import generate_bulletin
        self.preparer(self.student)
        self.primaire_sur_10()
        b = generate_bulletin(self.student, "T1", SchoolYear.objects.get(pk=self.year.pk), numero=1)
        r = self.cli(self.parent_user).get(f"/api/bulletins/{b.pk}/")
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual((r.data["average"], r.data["bareme"]), (7.11, 10))   # la valeur imprimée


class SeptCasPdfTests(Base):
    """Les 7 cas exigés, en PDF réels (copiés dans $FEBA_PDF_SORTIE si défini) :
    maternelle 20 et 10, primaire 20 et 10, collège 20, lycée 20, bilingue 20.

    Programme francophone pour les six premiers cas (maths, français, histoire),
    bilingue pour le septième (maths, français, anglais). Deux bulletins au T1 :
    B1 et B2 remplis, la moyenne du trimestre = (B1 + B2) / 2.
    """

    def classe(self, nom, cycle, order, matieres):
        niveau = Level.objects.create(school=self.school, name=nom, order=order, cycle=cycle)
        klass = Class.objects.create(name=f"{nom} A", level=niveau, school_year=self.year)
        klass.subjects.set(matieres)
        eleve = Student.objects.create(school=self.school, first_name="Élève", last_name=nom.upper(),
                                       current_class=klass, school_year=self.year)
        for matiere, b1, b2 in zip(matieres, (16, 12, 14), (14, 13, 15)):
            self.note(b1, matiere=matiere, eleve=eleve, bulletin=1)
            self.note(b2, matiere=matiere, eleve=eleve, bulletin=2)
        return eleve

    def test_sept_cas(self):
        import os
        from apps.bulletins.pdf_generator import generate_bulletin
        ConfigurationBulletins.objects.filter(school_year=self.year).update(t1=2)
        francais = [self.math, self.fr, self.hist]
        cas = [("maternelle", 20, "Petite section", "maternelle", 1, francais),
               ("maternelle", 10, "Moyenne section", "maternelle", 2, francais),
               ("primaire", 20, "CE1", "primaire", 4, francais),
               ("primaire", 10, "CE2", "primaire", 5, francais),
               ("college", 20, "5ème", "college", 9, francais),
               ("lycee", 20, "Seconde", "lycee", 12, francais),
               ("bilingue", 20, "4ème bilingue", "college", 10, [self.math, self.fr, self.eng])]
        sortie = os.environ.get("FEBA_PDF_SORTIE")
        for nom_cas, bareme, niveau, cycle, order, matieres in cas:
            with self.subTest(cas=f"{nom_cas} {bareme}"):
                from apps.schools.models import School
                mode = School.CURRICULUM_BILINGUAL if nom_cas == "bilingue" else School.CURRICULUM_FRENCH
                School.objects.filter(pk=self.school.pk).update(curriculum_language_mode=mode)
                self.school.curriculum_language_mode = mode        # instance partagée par les objets en cache
                eleve = self.classe(niveau, cycle, order, matieres)
                champ = {"maternelle": "bareme_maternelle", "primaire": "bareme_primaire"}.get(cycle)
                if champ:
                    ConfigurationBulletins.objects.filter(school_year=self.year).update(**{champ: bareme})
                annee = SchoolYear.objects.get(pk=self.year.pk)
                b = generate_bulletin(eleve, "T1", annee, numero=2)
                t = texte_pdf(b)
                autre = NOTE_SUR_20 if bareme == 10 else NOTE_SUR_10
                self.assertEqual(b.bareme, bareme)
                self.assertEqual(autre.findall(t), [], t)
                # Moyenne du trimestre (B1 + B2) / 2, exacte, convertie une seule fois.
                tri = Grade.resultat_trimestre(eleve, annee, "T1")
                self.assertEqual(tri.statut, "complet")
                if cycle == "maternelle":
                    # Maternelle : lettres et clé de notation exprimée dans le barème du bulletin.
                    self.assertIn("A+ (≥19.5)" if bareme == 20 else "A+ (≥9.75)", t)
                else:
                    self.assertIn(f"Moyenne du trimestre / Term average : {B.vers_affichage(tri.valeur, bareme)}/{bareme}", t)
                    self.assertIn(f"Moy. /{bareme}", t)
                    # Programme francophone : ni partie anglaise vide, ni moyenne bilingue.
                    self.assertEqual("Bilingual Average" in t, nom_cas == "bilingue")
                if sortie:
                    os.makedirs(sortie, exist_ok=True)
                    b.refresh_from_db()
                    with b.pdf_file.open("rb") as fh, open(os.path.join(sortie, f"bulletin_{nom_cas}_sur_{bareme}.pdf"), "wb") as out:
                        out.write(fh.read())
                    with open(os.path.join(sortie, f"bulletin_{nom_cas}_sur_{bareme}.txt"), "w") as out:
                        out.write(t)
                if champ:
                    ConfigurationBulletins.objects.filter(school_year=self.year).update(**{champ: 20})
