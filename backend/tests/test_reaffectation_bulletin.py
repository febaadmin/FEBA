"""
Réaffectation d'une note existante à l'autre bulletin de son trimestre (décembre 2026).

Une note déjà enregistrée peut passer du bulletin 1 au bulletin 2 (et inversement) par
une modification : même note (même id), même valeur, même type, même commentaire, même
trimestre ; seul le rattachement change. Le serveur refuse un bulletin non activé pour
l'année de la note, un bulletin d'examen autre que 1, et toute note d'une autre académie.
Les calculs (bulletin, trimestre, année) suivent immédiatement, l'historique garde
l'ancien et le nouveau rattachement, et le PDF du bulletin quitté est signalé périmé.

Numéros des cas : ceux de la demande du 11/12/2026 (tests 1 à 14).
"""
from datetime import timedelta
from decimal import Decimal
from unittest import mock

from django.core.management import call_command
from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.test import TransactionTestCase
from django.utils import timezone

from apps.accounts.models import CustomUser
from apps.bulletins.models import Bulletin, ConfigurationBulletins
from apps.grades.management.commands.verifier_bulletins_notes import rapport_rattachement
from apps.grades.models import Grade, GradeHistory
from apps.schools.models import School, SchoolYear
from apps.students.models import Student
from apps.subjects.models import Subject
from tests.test_bulletins_flexibles import Base

D = Decimal
URL = "/api/grades/{}/"


class ReaffectationBase(Base):
    def setUp(self):
        # L'autre académie fonctionne avec un seul bulletin au T1 (configurations différentes).
        ConfigurationBulletins.objects.filter(school_year=self.other_year).update(t1=1, t2=1, t3=1)
        self.n18 = Grade.objects.create(student=self.student, subject=self.math, school_year=self.year, period="T1",
                                        bulletin=1, value=D("18"), note_type="examen", comment="Très bon travail")

    def patch(self, user, grade, corps, school_id=None):
        url = URL.format(grade.pk) + (f"?school_id={school_id}" if school_id else "")
        return self.cli(user).patch(url, corps, format="json")


class ModificationDuBulletinTests(ReaffectationBase):
    def test4_b1_vers_b2_et_6_mise_a_jour_partielle(self):
        r = self.patch(self.admin, self.n18, {"bulletin": 2})
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual((r.data["bulletin"], r.data["bulletin_libelle"], r.data["period_display"]),
                         (2, "Bulletin 2", "Trimestre 1"))
        g = Grade.objects.get(pk=self.n18.pk)
        self.assertEqual((g.value, g.period, g.bulletin, g.note_type, g.comment),
                         (D("18.00"), "T1", 2, "examen", "Très bon travail"))
        self.assertEqual(Grade.objects.filter(student=self.student).count(), 1)     # jamais dupliquée

    def test5_b2_vers_b1(self):
        self.patch(self.admin, self.n18, {"bulletin": 2})
        r = self.patch(self.admin, self.n18, {"bulletin": 1})
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(Grade.objects.get(pk=self.n18.pk).bulletin, 1)

    def test_valeur_et_bulletin_ensemble(self):
        r = self.patch(self.admin, self.n18, {"bulletin": 2, "value": "15.5", "justification": "Correction"})
        self.assertEqual(r.status_code, 200, r.data)
        g = Grade.objects.get(pk=self.n18.pk)
        self.assertEqual((g.value, g.bulletin), (D("15.50"), 2))

    def test7_bulletin_non_active_refuse(self):
        t3 = self.note(12, "T3", 1)
        r = self.patch(self.admin, t3, {"bulletin": 2})                        # T3 : un seul bulletin
        self.assertEqual(r.status_code, 400)
        self.assertIn("bulletin", r.data)
        self.assertEqual(Grade.objects.get(pk=t3.pk).bulletin, 1)
        # Activé ensuite par la configuration : le même déplacement est accepté.
        ConfigurationBulletins.objects.filter(school_year=self.year).update(t3=2)
        self.assertEqual(self.patch(self.admin, t3, {"bulletin": 2}).status_code, 200)

    def test8_bulletin_hors_du_trimestre_de_la_note(self):
        # Le numéro est toujours lu dans le trimestre de la note : un bulletin 2 qui
        # n'existe que pour un autre trimestre, un bulletin d'examen ≠ 1 ou un numéro
        # inconnu sont refusés et la note reste où elle était.
        t3 = self.note(12, "T3", 1)
        examen = Grade.objects.create(student=self.student, subject=self.math, school_year=self.year,
                                      period="exam", value=D("11"))
        for note, corps in ((t3, {"bulletin": 2}), (examen, {"bulletin": 2}), (self.n18, {"bulletin": 3}),
                            (self.n18, {"period": "T3", "bulletin": 2})):
            r = self.patch(self.admin, note, corps)
            self.assertEqual(r.status_code, 400, (corps, r.data))
        self.assertEqual(Grade.objects.get(pk=self.n18.pk).period, "T1")
        self.assertEqual(Grade.objects.get(pk=examen.pk).bulletin, 1)

    def test_operation_atomique(self):
        # L'historique échoue : la note garde son ancien bulletin (rien d'enregistré à moitié).
        with mock.patch("apps.grades.views._log_grade", side_effect=RuntimeError("panne")):
            self.assertEqual(self.patch(self.admin, self.n18, {"bulletin": 2}).status_code, 500)
        self.assertEqual(Grade.objects.get(pk=self.n18.pk).bulletin, 1)
        self.assertFalse(GradeHistory.objects.filter(grade=self.n18).exists())


class CalculsApresDeplacementTests(ReaffectationBase):
    def test10_moyennes_bulletins_trimestre_annee(self):
        self.note(12, "T1", 1)
        self.note(10, "T1", 2)
        self.note(16, "T2", 1)
        y = self.year
        avant = (self.moy("T1", 1), self.moy("T1", 2), self.moy("T1"), Grade.calculate_annual_average(self.student, y))
        self.assertEqual(avant, (D("15.00"), D("10.00"), D("12.50"), D("14.25")))
        self.assertEqual(self.patch(self.admin, self.n18, {"bulletin": 2}).status_code, 200)
        apres = (self.moy("T1", 1), self.moy("T1", 2), self.moy("T1"), Grade.calculate_annual_average(self.student, y))
        self.assertEqual(apres, (D("12.00"), D("14.00"), D("13.00"), D("14.50")))
        # Même résultat par l'API (aucun cache) :
        r = self.cli(self.admin).get("/api/grades/averages/", {"student": self.student.pk, "school_year": y.pk, "period": "T1"})
        self.assertEqual((r.data["average"], r.data["bulletins"]), (13.0, {"1": 12.0, "2": 14.0}))

    def test_pdf_du_bulletin_quitte_et_du_bulletin_rejoint_perimes(self):
        passe = timezone.now() - timedelta(days=1)
        b1 = Bulletin.objects.create(student=self.student, school_year=self.year, period="T1", numero=1,
                                     pdf_file="bulletins/b1.pdf", generated_at=passe, bareme=20)
        b2 = Bulletin.objects.create(student=self.student, school_year=self.year, period="T1", numero=2,
                                     pdf_file="bulletins/b2.pdf", generated_at=passe, bareme=20)
        t2 = Bulletin.objects.create(student=self.student, school_year=self.year, period="T2", numero=1,
                                     pdf_file="bulletins/t2.pdf", generated_at=passe, bareme=20)
        self.assertEqual((b1.pdf_outdated, b2.pdf_outdated), (False, False))
        self.patch(self.admin, self.n18, {"bulletin": 2})
        self.assertEqual((b1.pdf_outdated, b2.pdf_outdated, t2.pdf_outdated), (True, True, False))


class HistoriqueTests(ReaffectationBase):
    def test11_ancien_et_nouveau_bulletin_traces(self):
        self.patch(self.admin, self.n18, {"bulletin": 2, "justification": "Note du 2e bulletin"})
        h = GradeHistory.objects.filter(grade=self.n18).latest("changed_at")
        self.assertEqual((h.action, h.old_period, h.old_bulletin, h.new_period, h.new_bulletin, h.changed_by_id),
                         ("update", "T1", 1, "T1", 2, self.admin.pk))
        self.assertEqual((h.old_value, h.new_value, h.justification), (D("18.00"), D("18.00"), "Note du 2e bulletin"))
        r = self.cli(self.admin).get(URL.format(self.n18.pk) + "grade_history/")
        self.assertEqual((r.data[0]["old_bulletin"], r.data[0]["new_bulletin"]), (1, 2))
        r = self.cli(self.admin).get("/api/grades/all-history/")
        ligne = next(x for x in r.data["results"] if x["grade_id"] == self.n18.pk)
        self.assertEqual((ligne["old_bulletin"], ligne["new_bulletin"], ligne["bulletin"]), (1, 2, 2))

    def test_creation_et_suppression_tracees(self):
        r = self.cli(self.admin).post("/api/grades/", {"student": self.student.pk, "subject": self.math.pk,
                                                         "school_year": self.year.pk, "period": "T1", "bulletin": 2,
                                                         "value": "14"}, format="json")
        h = GradeHistory.objects.get(grade_id=r.data["id"])
        self.assertEqual((h.old_bulletin, h.new_period, h.new_bulletin), (None, "T1", 2))
        gid = r.data["id"]
        self.cli(self.admin).delete(URL.format(gid), {"justification": "Erreur"}, format="json")
        supprimees = self.cli(self.admin).get("/api/grades/", {"show_deleted": 1}).data
        supprimees = supprimees["results"] if isinstance(supprimees, dict) else supprimees
        ligne = next(x for x in supprimees if x["id"] == gid)
        self.assertEqual((ligne["is_deleted"], ligne["deleted_justification"], ligne["bulletin"]), (True, "Erreur", 2))
        r = self.cli(self.admin).get("/api/grades/all-history/")
        self.assertIn("Suppression", [x["action_display"] for x in r.data["results"]])


class RestaurationTests(ReaffectationBase):
    def test_restauration_refusee_si_le_bulletin_n_est_plus_active(self):
        ConfigurationBulletins.objects.filter(school_year=self.year).update(t3=2)
        note = self.note(15, "T3", 2)
        self.cli(self.admin).delete(URL.format(note.pk), {"justification": "Erreur"}, format="json")
        # Le bulletin 2 du T3 est vide (note supprimée) : la configuration peut revenir à 1.
        r = self.cli(self.admin).put("/api/bulletins/configuration/", {"school_year": self.year.pk, "T1": 2, "T2": 2, "T3": 1},
                                     format="json")
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(rapport_rattachement(self.school.pk)["supprimees_bulletin_2_hors_configuration"],
                         [{"school_year": self.year.pk, "period": "T3", "notes": 1}])
        self.assertEqual(rapport_rattachement(self.school.pk)["bulletin_2_hors_configuration"], [])
        r = self.cli(self.admin).post(URL.format(note.pk) + "restore/")
        self.assertEqual(r.status_code, 400)
        self.assertIn("n'est plus activé", str(r.data))
        note.refresh_from_db()
        self.assertEqual((note.is_deleted, note.bulletin), (True, 2))                     # ni restaurée ni déplacée
        ConfigurationBulletins.objects.filter(school_year=self.year).update(t3=2)
        self.assertEqual(self.cli(self.admin).post(URL.format(note.pk) + "restore/").status_code, 200)


class PermissionsEtIsolationTests(ReaffectationBase):
    def test12_roles(self):
        # Un enseignant ne voit que les élèves actifs disposant d'un compte actif.
        for i, eleve in enumerate((self.student, self.student_b)):
            eleve.user = CustomUser.objects.create_user(username=f"el{i}", email=f"el{i}@test.bj", password="Pass1234!",
                                                        role="student", school=self.school)
            eleve.save(update_fields=["user"])
        self.assertEqual(self.patch(self.teacher.user, self.n18, {"bulletin": 2}).status_code, 200)   # sa classe, sa matière
        self.assertEqual(self.patch(self.superadmin, self.n18, {"bulletin": 1}, school_id=self.school.pk).status_code, 200)
        self.assertEqual(self.patch(self.admin, self.n18, {"bulletin": 2}).status_code, 200)
        hist = self.note(13, "T1", 1, matiere=self.hist)
        r = self.patch(self.teacher.user, hist, {"bulletin": 2})                                 # matière non attribuée
        self.assertEqual(r.status_code, 403)
        autre_classe = self.note(13, "T1", 1, eleve=self.student_b)
        self.assertIn(self.patch(self.teacher.user, autre_classe, {"bulletin": 2}).status_code, (403, 404))
        parent = CustomUser.objects.create_user(username="par", email="par@test.bj", password="Pass1234!",
                                                role="parent", school=self.school)
        self.assertIn(self.patch(parent, self.n18, {"bulletin": 1}).status_code, (403, 404))
        self.assertEqual(Grade.objects.get(pk=hist.pk).bulletin, 1)
        self.assertEqual(Grade.objects.get(pk=autre_classe.pk).bulletin, 1)
        self.assertEqual(Grade.objects.get(pk=self.n18.pk).bulletin, 2)

    def test9_et_14_isolation_entre_academies(self):
        maths_autre = Subject.objects.create(school=self.other, name="Maths", code="M2", coefficient=1, language="fr")
        note_autre = Grade.objects.create(student=self.student_other, subject=maths_autre, school_year=self.other_year,
                                          period="T1", bulletin=1, value=D("12"))
        # Admin FEBA sur une note de l'autre académie : introuvable.
        self.assertEqual(self.patch(self.admin, note_autre, {"bulletin": 2}).status_code, 404)
        # Super admin dans le contexte FEBA : introuvable aussi.
        self.assertEqual(self.patch(self.superadmin, note_autre, {"bulletin": 2}, school_id=self.school.pk).status_code, 404)
        # Emprunter l'année (et donc la configuration) de l'autre académie : refusé.
        r = self.patch(self.admin, self.n18, {"school_year": self.other_year.pk, "bulletin": 1})
        self.assertEqual(r.status_code, 400)
        # Admin de l'autre académie : son T1 n'a qu'un bulletin, FEBA en a deux.
        admin_autre = CustomUser.objects.create_user(username="adm2", email="adm2@test.bj", password="Pass1234!",
                                                     role="admin", school=self.other)
        r = self.patch(admin_autre, note_autre, {"bulletin": 2})
        self.assertEqual(r.status_code, 400)
        self.assertEqual(self.patch(admin_autre, self.n18, {"bulletin": 2}).status_code, 404)
        self.assertEqual((Grade.objects.get(pk=note_autre.pk).bulletin, Grade.objects.get(pk=self.n18.pk).bulletin,
                          Grade.objects.get(pk=self.n18.pk).school_year_id), (1, 1, self.year.pk))


class MigrationDesAnciennesNotesTests(TransactionTestCase):
    """Tests 1, 2, 3 et 13 : notes créées AVANT la colonne `bulletin` (état grades/0014)."""

    avant = [("grades", "0014_alter_grade_note_coefficient")]
    # Jusqu'à la DERNIÈRE migration des notes : la lecture qui suit passe par le modèle
    # actuel (0017 et 0018 ne modifient aucune valeur : contrainte 0-20, barème d'origine 20).
    apres = [("grades", "0018_bareme_saisie")]

    def tearDown(self):
        executor = MigrationExecutor(connection)
        executor.loader.build_graph()
        executor.migrate(executor.loader.graph.leaf_nodes())

    def test1_2_3_et_13_anciennes_notes_au_bulletin_1_de_leur_trimestre(self):
        ecole = School.objects.create(name="Ancienne", address="Cotonou")
        annee = SchoolYear.objects.create(school=ecole, name="2025-2026", start_date="2025-09-01", end_date="2026-07-31")
        eleve = Student.objects.create(school=ecole, first_name="A", last_name="B", school_year=annee)
        matiere = Subject.objects.create(school=ecole, name="Sport", code="SP", coefficient=1, language="fr")

        executor = MigrationExecutor(connection)
        executor.migrate(self.avant)
        anciennes = executor.loader.project_state(self.avant).apps.get_model("grades", "Grade")
        ids = {}
        for periode, valeur in (("T1", "18"), ("T2", "14"), ("T3", "9.5"), ("exam", "12"), ("", "10")):
            ids[periode] = anciennes.objects.create(student_id=eleve.pk, subject_id=matiere.pk, school_year_id=annee.pk,
                                                    period=periode, value=D(valeur), note_type="examen").pk

        executor = MigrationExecutor(connection)
        executor.loader.build_graph()
        executor.migrate(self.apres)

        notes = {g.pk: g for g in Grade.objects.all()}
        self.assertEqual(len(notes), 5)                                                          # rien d'ajouté ni perdu
        for periode, valeur in (("T1", "18"), ("T2", "14"), ("T3", "9.5"), ("exam", "12")):
            g = notes[ids[periode]]
            self.assertEqual((g.period, g.bulletin, g.value), (periode, 1, D(valeur)))           # trimestre conservé
        self.assertEqual(notes[ids[""]].period, "")                                             # aucun trimestre inventé

        # Test 13 : migration rejouée et contrôle lancé deux fois → aucun changement.
        call_command("migrate", "grades", verbosity=0)
        premier = rapport_rattachement(ecole.pk)
        with self.assertRaises(SystemExit):                                                     # anomalie signalée
            call_command("verifier_bulletins_notes", school=ecole.pk, stdout=open("/dev/null", "w"))
        second = rapport_rattachement(ecole.pk)
        self.assertEqual(premier, second)
        self.assertEqual(premier["sans_trimestre"], [ids[""]])
        self.assertEqual(premier["repartition"], {"(vide) · B1": 1, "T1 · B1": 1, "T2 · B1": 1, "T3 · B1": 1, "exam · B1": 1})
        self.assertEqual([(g.pk, g.period, g.bulletin, g.value) for g in Grade.objects.order_by("pk")],
                         [(g.pk, g.period, g.bulletin, g.value) for g in sorted(notes.values(), key=lambda x: x.pk)])
