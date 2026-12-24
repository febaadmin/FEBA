from feba_project.bulk_delete import BulkDeleteMixin
"""
Grades views — v10 CORRIGÉ

Corrections :
  - Suppression de la logique d'upsert par unique_together (contrainte supprimée)
  - perform_create : crée toujours une NOUVELLE note (multi-notes autorisées)
  - bulk_save : idem, crée de nouvelles notes (pas de remplacement)
  - averages : utilise calculate_average() corrigé
  - (v32) ensure_zeros supprimé : les matières sans note sont exclues des moyennes
  - class_averages : utilise la formule corrigée
  - Filtre note_type dans get_queryset si fourni en query param
"""
import logging
from decimal import Decimal

from apps.teachers.affectations import peut_noter
from apps.core.request_text import identifiant, text_field
from rest_framework import viewsets, status
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.permissions import IsAuthenticated
from django.utils import timezone

from .models import Grade, GradeHistory
from .serializers import GradeSerializer, GradeHistorySerializer
from apps.core.tenancy import get_request_school, IsSameTenant

logger = logging.getLogger("apps")


def _lire_bulletin(request, period):
    """Paramètre `bulletin` (1 ou 2) : seulement pour un trimestre ; sinon None (trimestre entier)."""
    brut = request.query_params.get("bulletin")
    if period not in ("T1", "T2", "T3") or brut in (None, ""):
        return None
    return int(brut) if brut in ("1", "2") else None


def _log_grade(grade, old_value, old_comment, action, request_user, justification="", ancien_rattachement=None):
    """
    Trace une opération sur une note. `ancien_rattachement` = (période, bulletin) avant
    l'opération ; par défaut : aucun pour une création, l'actuel sinon (suppression,
    restauration). Un changement de bulletin est donc toujours lisible dans l'historique.
    """
    if ancien_rattachement is None:
        ancien_rattachement = ("", None) if action == "create" else (grade.period, grade.bulletin)
    GradeHistory.objects.create(
        grade=grade,
        changed_by=request_user,
        old_value=old_value,
        new_value=grade.value,
        old_comment=old_comment or "",
        new_comment=grade.comment or "",
        justification=justification,
        action=action,
        old_period=ancien_rattachement[0] or "",
        old_bulletin=ancien_rattachement[1],
        new_period=grade.period,
        new_bulletin=grade.bulletin,
    )


def _etat_moyenne(student, school_year, period, bulletin=None):
    """
    Statut d'une moyenne générale, pour l'interface : un trimestre ou une année
    « provisoire » ne doit jamais être présenté comme officiel.
    """
    if bulletin is not None or (period and period not in ("T1", "T2", "T3", "annual")):
        valeur = Grade.calculate_average(student, school_year, period, bulletin=bulletin)
        return {"statut": "complet" if valeur is not None else "indisponible", "provisoire": False, "manquants": []}
    if period in ("T1", "T2", "T3"):
        return Grade.resultat_trimestre(student, school_year, period).pour_api()
    return Grade.resultat_annuel(student, school_year).pour_api()


def classer(lignes, cle="average"):
    """
    Rang dans la classe : seuls les élèves qui ont une moyenne sont classés ; deux
    moyennes égales (au centième affiché) ont le même rang (1, 2, 2, 4). Sans moyenne :
    rang None, en fin de liste — jamais classé comme un 0.
    """
    notes = sorted((l for l in lignes if l[cle] is not None), key=lambda l: -l[cle])
    rang, precedent = 0, None
    for i, l in enumerate(notes, 1):
        if l[cle] != precedent:
            rang, precedent = i, l[cle]
        l["rank"] = rang
    sans = [l for l in lignes if l[cle] is None]
    for l in sans:
        l["rank"] = None
    return notes + sans


def _enseignant_voit_eleve(user, student):
    """Un enseignant ne consulte que les élèves de ses classes."""
    teacher = getattr(user, "teacher_profile", None)
    return teacher is not None and teacher.classes.filter(pk=student.current_class_id).exists()


def _peut_voir_notes(user, student):
    """Moyennes d'un élève : administration, enseignant de sa classe, ses parents, lui-même."""
    if user.role_level >= 80:
        return True
    if user.is_teacher():
        return _enseignant_voit_eleve(user, student)
    if user.is_student():
        return student.user_id == user.pk
    if user.is_parent():
        return student.parents.filter(parent__user=user).exists()
    return False


class GradeViewSet(BulkDeleteMixin, viewsets.ModelViewSet):
    serializer_class   = GradeSerializer
    permission_classes = [IsAuthenticated, IsSameTenant]
    filterset_fields   = ["student", "subject", "school_year", "period", "bulletin", "teacher", "note_type", "student__current_class"]
    tenant_lookup = "student__school"

    # ──────────────────────────────────────────────────────────────────────────
    # Queryset
    # ──────────────────────────────────────────────────────────────────────────

    def get_queryset(self):
        user        = self.request.user
        school      = get_request_school(self.request)
        # FIX v20: show_deleted réservé aux admins et au-dessus
        show_deleted = (
            self.request.query_params.get("show_deleted", "0") == "1"
            and user.role_level >= 80
        )

        qs = Grade.objects.select_related(
            "student__school", "student__current_class__level", "subject", "teacher__user",
            "school_year", "enrollment__class_obj__level", "deleted_by",
        ).prefetch_related("history__changed_by")

        # --- Isolation multi-tenant (FIX v29) -------------------------------
        if school is not None:
            qs = qs.filter(student__school=school)
        elif not user.is_superadmin():
            return qs.none()

        if not show_deleted:
            qs = qs.filter(is_deleted=False)

        # Filtre année courante par défaut
        if (
            not self.request.query_params.get("school_year")
            and self.request.query_params.get("all_years") != "1"
        ):
            from apps.schools.models import SchoolYear
            # FIX v29 : "année courante" doit être celle du TENANT courant,
            # pas un enregistrement is_current=True arbitraire d'un autre
            # établissement (bug latent depuis l'introduction du multi-tenant).
            # P2 : en mode consolidé, l'année courante de CHAQUE académie —
            # sinon le filtre disparaissait et l'historique remontait.
            from apps.core.tenancy import current_school_years
            current_years = current_school_years(school)
            if current_years.exists():
                qs = qs.filter(school_year__in=current_years)

        # Filtre note_type optionnel
        note_type = self.request.query_params.get("note_type")
        if note_type:
            qs = qs.filter(note_type=note_type)

        # FIX v26: filtre langue de matière (FR/EN) — filtres combinés admin
        lang = self.request.query_params.get("language")
        if lang:
            qs = qs.filter(subject__language=lang)

        # RBAC
        if user.role_level >= 80:
            return qs

        qs = qs.filter(student__is_active=True, student__user__is_active=True)

        if user.is_teacher():
            try:
                teacher = user.teacher_profile
                return (
                    qs.filter(teacher=teacher)
                    | qs.filter(student__current_class__in=teacher.classes.all())
                )
            except Exception:
                return qs.none()

        elif user.is_parent():
            return qs.filter(student__parents__parent__user=user)

        elif user.is_student():
            try:
                return qs.filter(student__user=user)
            except Exception:
                return qs.none()

        return qs.none()

    # ──────────────────────────────────────────────────────────────────────────
    # Permissions
    # ──────────────────────────────────────────────────────────────────────────

    def get_permissions(self):
        if self.action in [
            "create", "update", "partial_update", "destroy",
            "restore", "bulk_save", "bulk_create",
        ]:
            from apps.accounts.permissions import IsAdminOrTeacher
            return [IsAuthenticated(), IsAdminOrTeacher()]
        return super().get_permissions()

    # ──────────────────────────────────────────────────────────────────────────
    # Helpers
    # ──────────────────────────────────────────────────────────────────────────

    def _resolve_teacher(self):
        if self.request.user.is_teacher():
            try:
                return self.request.user.teacher_profile
            except Exception as exc:
                logger.warning("Erreur non bloquante ignorée : %s", exc, exc_info=True)
        return None

    def _validate_teacher_permission(self, teacher, subject, student):
        if not teacher:
            return True, ""
        if not teacher.classes.filter(id=student.current_class_id).exists():
            return False, (
                f"L'élève {student.get_full_name()} n'est pas dans vos classes."
            )
        if not peut_noter(teacher, subject.id, student.current_class_id):
            return False, (
                f"Vous n'êtes pas affecté à {subject.name} dans la classe de cet élève. "
                "Demandez à l'administration de vérifier vos affectations."
            )
        return True, ""

    # ──────────────────────────────────────────────────────────────────────────
    # CRUD
    # ──────────────────────────────────────────────────────────────────────────

    def perform_create(self, serializer):
        teacher = self._resolve_teacher()
        data    = serializer.validated_data
        subject = data.get("subject")
        student = data.get("student")

        # Élève inactif
        if student and (not student.is_active or (student.user and not student.user.is_active)):
            from rest_framework.exceptions import ValidationError
            raise ValidationError("Impossible d'ajouter une note : cet élève est désactivé.")

        # Permission enseignant
        if teacher and subject and student:
            ok, err = self._validate_teacher_permission(teacher, subject, student)
            if not ok:
                from rest_framework.exceptions import PermissionDenied
                raise PermissionDenied(err)

        # Auto-assign active school year if missing
        save_kwargs = {"teacher": teacher} if teacher else {}
        if not data.get("school_year"):
            from apps.schools.models import SchoolYear
            school = get_request_school(self.request) or (student.school if student else None)
            active = SchoolYear.objects.filter(school=school, is_current=True).first()
            if active:
                save_kwargs["school_year"] = active

        # Lien vers l'inscription annuelle (StudentEnrollment) — socle de la
        # refonte "années scolaires" : la note est rattachée à l'ANNÉE
        # D'INSCRIPTION de l'élève, pas seulement à un couple (élève, année)
        # libre qui pourrait diverger de sa classe réelle cette année-là.
        school_year_for_enrollment = save_kwargs.get("school_year") or data.get("school_year")
        if student and school_year_for_enrollment:
            from apps.students.services import _get_or_create_enrollment
            enrollment, _ = _get_or_create_enrollment(student, school_year_for_enrollment.id)
            save_kwargs["enrollment"] = enrollment

        grade = serializer.save(**save_kwargs)
        _log_grade(grade, None, "", "create", self.request.user)
        logger.info(f"Grade created: {grade} by {self.request.user.email}")

        # Notification (note restituée dans le barème actif de l'élève)
        try:
            from .bareme import bareme_eleve, vers_affichage
            _b = bareme_eleve(grade.student, grade.school_year)
            note_txt = f"{vers_affichage(grade.value, _b)}/{_b}"
            from apps.notifications.utils import create_notification, notification_path
            if grade.student.user:
                create_notification(
                    grade.student.user, "grade",
                    f"Nouvelle note en {grade.subject.name}: {note_txt}",
                    f"Période {grade.period} - {grade.subject.name}: {note_txt}",
                    related_url=notification_path(grade.student.user, "grades"),
                )
            # FIX (notifications) : les parents ne recevaient jamais de
            # notification de note — seul l'élève était notifié.
            for ps in grade.student.parents.select_related("parent__user").all():
                create_notification(
                    ps.parent.user, "grade",
                    f"Nouvelle note pour {grade.student.get_full_name()} en {grade.subject.name}: {note_txt}",
                    f"Période {grade.period} - {grade.subject.name}: {note_txt}",
                    related_url=notification_path(ps.parent.user, "grades"),
                )
        except Exception as exc:
            logger.warning("Erreur non bloquante ignorée : %s", exc, exc_info=True)
    def perform_update(self, serializer):
        instance   = self.get_object()
        teacher    = self._resolve_teacher()
        new_subject = serializer.validated_data.get("subject", instance.subject)
        new_student = serializer.validated_data.get("student", instance.student)

        if teacher:
            ok, err = self._validate_teacher_permission(teacher, new_subject, new_student)
            if not ok:
                from rest_framework.exceptions import PermissionDenied
                raise PermissionDenied(err)

        from django.db import transaction

        # Note et historique ensemble : si l'un échoue, la note garde sa valeur ET son
        # bulletin d'origine. Le verrou fige l'état « avant » lu pour l'historique.
        with transaction.atomic():
            instance = Grade.objects.select_for_update().get(pk=instance.pk)
            serializer.instance = instance
            old_value   = instance.value
            old_comment = instance.comment
            ancien      = (instance.period, instance.bulletin)
            new_value   = serializer.validated_data.get("value", old_value)

            if abs(float(new_value) - float(old_value)) > 5:
                logger.warning(f"Large grade modification: {instance} by {self.request.user.email}")

            grade = serializer.save()
            _log_grade(grade, old_value, old_comment, "update", self.request.user,
                       justification=text_field(self.request.data, "justification") or "",
                       ancien_rattachement=ancien)

    def perform_bulk_soft_delete(self, queryset, request):
        """Suppression groupée tracée comme la suppression unitaire."""
        justification = (text_field(request.data, "justification")
                         or "Suppression groupée (sans justification saisie)")
        now = timezone.now()
        for grade in queryset.filter(is_deleted=False):
            grade.is_deleted = True
            grade.deleted_at = now
            grade.deleted_by = request.user
            grade.save(update_fields=["is_deleted", "deleted_at", "deleted_by"])
            _log_grade(grade, grade.value, grade.comment, "delete", request.user, justification=justification)

    def destroy(self, request, *args, **kwargs):
        """Soft delete avec justification obligatoire."""
        from django.db import transaction
        from rest_framework.exceptions import PermissionDenied

        instance = self.get_object()
        # Même règle que update et restore : la portée de lecture d'un enseignant
        # (ses classes) est plus large que son droit d'écriture (ses matières).
        if request.user.is_teacher():
            teacher = self._resolve_teacher()
            ok, err = (self._validate_teacher_permission(teacher, instance.subject, instance.student)
                       if teacher else (False, "Profil enseignant introuvable."))
            if not ok:
                raise PermissionDenied(err)
        justification = text_field(request.data, "justification")
        if not justification:
            return Response({"error": "La justification est obligatoire pour supprimer une note."}, status=status.HTTP_400_BAD_REQUEST)
        # Note et historique ensemble ; le verrou départage deux suppressions simultanées.
        with transaction.atomic():
            instance = Grade.objects.select_for_update().get(pk=instance.pk)
            if instance.is_deleted:
                return Response({"detail": "Déjà supprimé."}, status=status.HTTP_400_BAD_REQUEST)
            old_value = instance.value
            instance.is_deleted = True
            instance.deleted_at = timezone.now()
            instance.deleted_by = request.user
            instance.save(update_fields=["is_deleted", "deleted_at", "deleted_by"])
            _log_grade(instance, old_value, instance.comment, "delete", request.user, justification=justification)
        logger.info(f"Grade soft-deleted: {instance} by {request.user.email} - {justification}")
        return Response(status=status.HTTP_204_NO_CONTENT)

    # ──────────────────────────────────────────────────────────────────────────
    # Actions
    # ──────────────────────────────────────────────────────────────────────────

    @action(detail=True, methods=["post"])
    def restore(self, request, pk=None):
        """
        POST /api/grades/{id}/restore/

        FAILLE CORRIGÉE : `Grade.objects.get(pk=pk)` ne filtrait par AUCUNE
        académie — tout administrateur ou enseignant pouvait restaurer une
        note d'une autre académie en devinant son identifiant (et un
        identifiant inexistant levait une erreur 500). La note est désormais
        cherchée dans la portée de l'académie, et un enseignant doit avoir
        le droit de noter cet élève dans cette matière.
        """
        from django.db import transaction
        from django.shortcuts import get_object_or_404
        from rest_framework.exceptions import PermissionDenied

        school = get_request_school(request)
        qs = Grade.objects.select_related("student", "subject")
        if school is not None:
            qs = qs.filter(student__school=school)
        elif not request.user.is_superadmin():
            qs = qs.none()
        grade = get_object_or_404(qs, pk=pk)
        if request.user.is_teacher():
            teacher = self._resolve_teacher()
            ok, err = (self._validate_teacher_permission(teacher, grade.subject, grade.student)
                       if teacher else (False, "Profil enseignant introuvable."))
            if not ok:
                raise PermissionDenied(err)
        # Note et historique ensemble ; le verrou départage deux restaurations simultanées.
        with transaction.atomic():
            grade = Grade.objects.select_for_update().get(pk=grade.pk)
            if not grade.is_deleted:
                return Response({"detail": "Cette note n'est pas supprimée."}, status=400)
            # Le bulletin de la note a pu être désactivé pendant sa suppression (la
            # configuration ignore les notes supprimées) : on ne la remet jamais dans un
            # bulletin inexistant, et on ne la déplace pas non plus sans le dire.
            from django.core.exceptions import ValidationError as DjangoValidationError
            from .models import verifier_bulletin
            try:
                verifier_bulletin(grade.school_year, grade.period, grade.bulletin)
            except DjangoValidationError:
                return Response({"bulletin": [
                    f"Restauration impossible : la note appartient au bulletin {grade.bulletin} du {grade.period}, "
                    f"qui n'est plus activé pour cette année. Réactivez ce bulletin dans la configuration des bulletins, "
                    f"puis restaurez la note."]}, status=400)
            grade.is_deleted = False
            grade.deleted_at = None
            grade.deleted_by = None
            grade.save(update_fields=["is_deleted", "deleted_at", "deleted_by"])
            _log_grade(grade, grade.value, grade.comment, "update", request.user,
                       justification="Restauration de note supprimée")
        return Response(GradeSerializer(grade).data)

    @action(detail=True, methods=["get"])
    def grade_history(self, request, pk=None):
        grade = self.get_object()
        return Response(GradeHistorySerializer(grade.history.all(), many=True).data)

    @action(detail=False, methods=["post"])
    def bulk_save(self, request):
        """
        POST /api/grades/bulk_save/
        Crée de nouvelles notes en masse (multi-notes autorisées).
        """
        grades_data = request.data.get("grades", [])
        if not isinstance(grades_data, list) or not all(isinstance(g, dict) for g in grades_data):
            return Response({"error": "grades doit être une liste d'objets."}, status=status.HTTP_400_BAD_REQUEST)
        teacher     = self._resolve_teacher()
        school      = get_request_school(request)
        saved, errors = 0, []

        for item in grades_data:
            try:
                from apps.students.models import Student
                from apps.subjects.models import Subject
                from apps.schools.models import SchoolYear
                from apps.students.services import get_or_create_enrollment

                # FIX SÉCURITÉ (v29) : sans ce filtrage par tenant, un
                # enseignant pouvait soumettre l'ID d'un élève/matière/année
                # appartenant à un AUTRE établissement et créer une note
                # dessus (IDOR cross-tenant).
                student_qs = Student.objects.all()
                subject_qs = Subject.objects.all()
                year_qs = SchoolYear.objects.all()
                if school is not None:
                    student_qs = student_qs.filter(school=school)
                    subject_qs = subject_qs.filter(school=school)
                    year_qs = year_qs.filter(school=school)

                student     = student_qs.get(pk=item["student"])
                subject     = subject_qs.get(pk=item["subject"])
                school_year = year_qs.get(pk=item["school_year"])

                if teacher:
                    ok, err = self._validate_teacher_permission(teacher, subject, student)
                    if not ok:
                        errors.append({"item": item, "error": err})
                        continue
                from apps.classes.subject_rules import grade_subject_error
                refus = grade_subject_error(student, subject, school_year)
                if refus:
                    errors.append({"item": item, "error": refus})
                    continue

                # Note saisie dans le barème actif de l'élève (20 par défaut), refusée hors
                # de [0, barème], puis ramenée une seule fois sur 20.
                from .bareme import SaisieInvalide, bareme_eleve, normaliser_saisie
                bareme = bareme_eleve(student, school_year)
                try:
                    valeur = normaliser_saisie(item.get("value"), bareme)
                except SaisieInvalide as exc:
                    errors.append({"item": item, "error": str(exc)})
                    continue

                enrollment, _ = get_or_create_enrollment(student, school_year.id)

                # CORRECTION : crée toujours une nouvelle note
                grade = Grade.objects.create(
                    student=student,
                    subject=subject,
                    school_year=school_year,
                    enrollment=enrollment,
                    period=item["period"],
                    bulletin=int(item.get("bulletin") or 1),
                    value=valeur,
                    bareme_saisie=bareme,
                    note_type=item.get("note_type", "devoir"),
                    note_coefficient=item.get("note_coefficient", 1),
                    comment=item.get("comment", ""),
                    teacher=teacher,
                )
                _log_grade(grade, None, "", "create", request.user)
                saved += 1

            except Exception as e:
                errors.append({"item": item, "error": str(e)})

        return Response({"saved": saved, "errors": errors})

    # ──────────────────────────────────────────────────────────────────────────
    # Saisie GROUPÉE atomique (V6)
    # ──────────────────────────────────────────────────────────────────────────

    def _notify_bulk(self, created, student):
        """Notification récapitulative unique (élève + parents) après un lot."""
        if not created:
            return
        try:
            from apps.notifications.utils import create_notification, notification_path
            n = len(created)
            subjects = ", ".join(sorted({g.subject.name for g in created}))
            if student.user:
                create_notification(
                    student.user, "grade",
                    f"{n} nouvelle(s) note(s)",
                    f"Notes ajoutées en : {subjects}.",
                    related_url=notification_path(student.user, "grades"),
                )
            for ps in student.parents.select_related("parent__user").all():
                create_notification(
                    ps.parent.user, "grade",
                    f"{n} nouvelle(s) note(s) pour {student.get_full_name()}",
                    f"Notes ajoutées en : {subjects}.",
                    related_url=notification_path(ps.parent.user, "grades"),
                )
        except Exception as exc:
            logger.warning("Notification groupée ignorée : %s", exc, exc_info=True)

    @action(detail=False, methods=["post"], url_path="bulk-create")
    def bulk_create(self, request):
        """
        POST /api/grades/bulk-create/ — saisie GROUPÉE ATOMIQUE (V6).

        Payload :
          {"student": <id>, "school_year": <id?>,
           "grades": [{"subject": <id>, "period": "T1", "value": 15,
                       "note_type": "controle", "note_coefficient": 2,
                       "comment": "", "justification": ""}, ...]}

        Tout ou rien : si UNE seule ligne est invalide (permission, matière
        hors périmètre, note > barème, doublon…), AUCUNE note n'est créée.
        Les erreurs sont indexées par ligne :
          {"grades": [{}, {"value": ["..."]}, {"subject": ["..."]}]}
        que le frontend mappe en « grades.i.champ ».

        Permissions vérifiées CÔTÉ BACKEND :
          - enseignant → uniquement ses matières, ses classes, ses élèves ;
          - admin → son établissement ; superadmin → établissement courant.
        Modifier un ID dans la requête ne contourne rien (filtrage tenant +
        permission enseignant réappliqués à chaque ligne).
        """
        from django.db import transaction
        from apps.students.models import Student
        from apps.subjects.models import Subject
        from apps.schools.models import SchoolYear
        from apps.students.services import get_or_create_enrollment
        from .serializers import BulkGradeLineSerializer

        teacher = self._resolve_teacher()
        school = get_request_school(request)

        # --- Structure de haut niveau ---
        raw_lines = request.data.get("grades")
        if not isinstance(raw_lines, list) or not raw_lines:
            return Response({"grades": ["Ajoutez au moins une note."]},
                            status=status.HTTP_400_BAD_REQUEST)
        if not request.data.get("student"):
            return Response({"student": ["L'élève est obligatoire."]},
                            status=status.HTTP_400_BAD_REQUEST)

        # --- Résolution élève + année, filtrées par établissement (anti-IDOR) ---
        student_qs = Student.objects.all()
        year_qs = SchoolYear.objects.all()
        if school is not None:
            student_qs = student_qs.filter(school=school)
            year_qs = year_qs.filter(school=school)

        try:
            student = student_qs.get(pk=request.data["student"])
        except (Student.DoesNotExist, ValueError, TypeError):
            return Response({"student": ["Élève introuvable ou hors de votre établissement."]},
                            status=status.HTTP_400_BAD_REQUEST)
        if not student.is_active or (student.user and not student.user.is_active):
            return Response({"student": ["Cet élève est désactivé."]},
                            status=status.HTTP_400_BAD_REQUEST)

        if request.data.get("school_year"):
            try:
                school_year = year_qs.get(pk=request.data["school_year"])
            except (SchoolYear.DoesNotExist, ValueError, TypeError):
                return Response({"school_year": ["Année scolaire introuvable ou hors de votre établissement."]},
                                status=status.HTTP_400_BAD_REQUEST)
        else:
            school_year = SchoolYear.objects.filter(
                school=(school or student.school), is_current=True,
            ).first()
            if not school_year:
                return Response({"school_year": ["Aucune année scolaire active."]},
                                status=status.HTTP_400_BAD_REQUEST)

        # Enseignant : l'élève doit appartenir à l'une de ses classes.
        if teacher and not teacher.classes.filter(id=student.current_class_id).exists():
            return Response(
                {"student": [f"{student.get_full_name()} n'est pas dans vos classes."]},
                status=status.HTTP_400_BAD_REQUEST,
            )

        subject_qs = Subject.objects.all()
        if school is not None:
            subject_qs = subject_qs.filter(school=school)

        # --- Validation ligne par ligne (champ + métier fusionnés) AVANT
        #     toute écriture. Toutes les erreurs sont collectées d'un coup et
        #     indexées par ligne (grades.i.champ) — tout ou rien. ---
        line_errors = [dict() for _ in raw_lines]
        resolved = [None] * len(raw_lines)
        seen = set()
        from .bareme import SaisieInvalide, bareme_eleve, normaliser_saisie
        bareme = bareme_eleve(student, school_year)
        for i, raw in enumerate(raw_lines):
            ls = BulkGradeLineSerializer(data=raw if isinstance(raw, dict) else {})
            if not ls.is_valid():
                line_errors[i] = ls.errors
                continue
            line = dict(ls.validated_data)
            try:
                line["value"] = normaliser_saisie(line["value"], bareme)
            except SaisieInvalide as exc:
                line_errors[i]["value"] = [str(exc)]
                continue
            try:
                subject = subject_qs.get(pk=line["subject"])
            except Subject.DoesNotExist:
                line_errors[i]["subject"] = ["Matière introuvable ou hors de votre établissement."]
                continue
            if teacher:
                ok, msg = self._validate_teacher_permission(teacher, subject, student)
                if not ok:
                    line_errors[i]["subject"] = [msg]
                    continue
            from apps.classes.subject_rules import grade_subject_error
            refus = grade_subject_error(student, subject, school_year)
            if refus:
                line_errors[i]["subject"] = [refus]
                continue
            # Doublon strict DANS la requête (accidentel) — plusieurs
            # évaluations d'une même matière restent permises si elles
            # diffèrent (note, type, période ou coefficient).
            from django.core.exceptions import ValidationError as DjangoValidationError
            from .models import verifier_bulletin
            try:
                verifier_bulletin(school_year, line["period"], line.get("bulletin", 1))
            except DjangoValidationError as exc:
                line_errors[i]["bulletin"] = exc.message_dict.get("bulletin", exc.messages)
                continue
            signature = (line["subject"], line["period"], line.get("bulletin", 1), str(line["value"]),
                         line["note_type"], line["note_coefficient"])
            if signature in seen:
                line_errors[i]["subject"] = ["Ligne en double : cette note identique est déjà saisie."]
                continue
            seen.add(signature)
            resolved[i] = (subject, line)

        if any(line_errors):
            return Response({"grades": line_errors}, status=status.HTTP_400_BAD_REQUEST)

        # --- Création ATOMIQUE : tout réussit, ou rien n'est écrit ---
        created = []
        with transaction.atomic():
            enrollment, _ = get_or_create_enrollment(student, school_year.id)
            for subject, line in resolved:
                grade = Grade.objects.create(
                    student=student, subject=subject, school_year=school_year,
                    enrollment=enrollment, period=line["period"], bulletin=line.get("bulletin", 1), value=line["value"],
                    bareme_saisie=bareme, note_type=line["note_type"], note_coefficient=line["note_coefficient"],
                    comment=line.get("comment", ""), teacher=teacher,
                )
                _log_grade(grade, None, "", "create", request.user, line.get("justification", ""))
                created.append(grade)

        self._notify_bulk(created, student)
        logger.info("Bulk grades: %d notes pour %s par %s",
                    len(created), student.get_full_name(), request.user.email)
        return Response({
            "created": len(created),
            "student_name": student.get_full_name(),
            "subjects": [g.subject.name for g in created],
            "detail": f"{len(created)} note(s) ajoutée(s) avec succès pour {student.get_full_name()}.",
            "grades": GradeSerializer(created, many=True).data,
        }, status=status.HTTP_201_CREATED)

    @action(detail=False, methods=["get"])
    def averages(self, request):
        """GET /api/grades/averages/?student=&period=&school_year=
        FIX v26: auto-détecte l'élève quand l'utilisateur connecté est un élève.
        """
        user           = request.user
        student_id     = request.query_params.get("student")
        period         = request.query_params.get("period")
        school_year_id = request.query_params.get("school_year")

        # Auto-detect student for authenticated student users
        if not student_id:
            if user.is_student():
                try:
                    student_id = str(user.student_profile.id)
                except Exception:
                    return Response({"error": "Profil élève introuvable."}, status=404)
            elif user.is_parent():
                # Parent without explicit student → error (need to specify child)
                return Response({"error": "Paramètre student requis pour les parents."}, status=400)
            else:
                return Response({"error": "student requis"}, status=400)

        from apps.students.models import Student
        from apps.schools.models import SchoolYear
        school = get_request_school(request)
        try:
            student_qs = Student.objects.all()
            if school is not None:
                student_qs = student_qs.filter(school=school)
            student = student_qs.get(pk=identifiant(student_id))
            if not _peut_voir_notes(user, student):
                return Response({"error": "Accès refusé."}, status=403)

            # FIX v41 (500 console) : résolution robuste de l'année.
            # - superadmin/élève sans tenant : on résout sur l'établissement
            #   DE L'ÉLÈVE (school peut être None) ;
            # - année inexistante : repli sur l'année active plutôt qu'une
            #   exception non gérée (SchoolYear.DoesNotExist → 500).
            year_school = school or student.school
            year_qs = SchoolYear.objects.filter(school=year_school)
            school_year = None
            if school_year_id:
                school_year = year_qs.filter(pk=school_year_id).first()
            if school_year is None:
                school_year = year_qs.filter(is_current=True).first()
            if school_year is None:
                return Response({
                    "average": None, "student": student_id,
                    "period": period, "by_subject": {},
                })

            bulletin = _lire_bulletin(request, period)
            # Valeur EXACTE : arrondie une seule fois, dans le barème restitué.
            avg = Grade.moyenne_exacte(student, school_year, period, bulletin=bulletin)
            # Restitution dans le barème actif de l'élève (calculs faits sur 20).
            from .bareme import affichage_float as af, bareme_eleve
            bareme = bareme_eleve(student, school_year)

            # Détail par matière si période spécifiée
            subject_avgs = {}
            if period and period != "annual":
                for sid, info in Grade.get_subject_averages(student, school_year, period, bulletin=bulletin).items():
                    # FIX v41 : average peut être None (matière non notée, v32)
                    # → float(None) plantait en 500. On garde None tel quel.
                    subject_avgs[sid] = {
                        "name":        info["subject_name"],
                        "coefficient": info["coefficient"],
                        "average":     af(info.get("moyenne_exacte", info["average"]), bareme),
                        "has_notes":   info["has_notes"],
                        "notes_count": len(info["notes"]),
                    }

            # Trimestre : moyenne de chaque bulletin (None = pas encore de note, jamais 0).
            par_bulletin = ({str(b): af(m, bareme)
                             for b, m in Grade.moyennes_bulletins_exactes(student, school_year, period).items()}
                            if period in ("T1", "T2", "T3") else {})
            etat = _etat_moyenne(student, school_year, period, bulletin)
            reponse = {
                "average":     af(avg, bareme),
                "bareme":      bareme,
                "student":     student_id,
                "period":      period,
                "bulletin":    bulletin,
                "bulletins":   par_bulletin,
                "by_subject":  subject_avgs,
                # complet | provisoire | indisponible — et ce qui manque (bulletins ou trimestres).
                "statut":      etat["statut"],
                "provisoire":  etat["provisoire"],
                "manquants":   etat["manquants"],
            }
            if not period or period == "annual":
                reponse["trimestres"] = {t: af(m, bareme) for t, m in
                                         ((t, Grade.moyenne_exacte(student, school_year, t)) for t in ("T1", "T2", "T3"))}
            return Response(reponse)
        except Student.DoesNotExist:
            return Response({"error": "Élève introuvable"}, status=404)
        except Exception as exc:  # pragma: no cover — filet de sécurité
            # FIX v41 : un tableau de bord élève ne doit jamais casser sur le
            # calcul de moyenne. On journalise et on renvoie une valeur nulle.
            import logging
            logging.getLogger(__name__).exception("averages failed: %s", exc)
            return Response({
                "average": None, "student": student_id,
                "period": period, "by_subject": {},
            })

    @action(detail=False, methods=["get"], url_path="bareme")
    def bareme(self, request):
        """GET /api/grades/bareme/?student=&school_year= → {"bareme": 10|20}

        Barème de saisie et d'affichage des notes de l'élève pour l'année (20 par défaut).
        Les formulaires valident la saisie avec ; le serveur refait le contrôle.
        """
        from apps.schools.models import SchoolYear
        from apps.students.models import Student
        from .bareme import bareme_eleve
        school = get_request_school(request)
        qs = Student.objects.all()
        if school is not None:
            qs = qs.filter(school=school)
        elif not request.user.is_superadmin():
            qs = qs.none()
        student = qs.filter(pk=identifiant(request.query_params.get("student")) or 0).first()
        if student is None or not _peut_voir_notes(request.user, student):
            return Response({"error": "Élève introuvable."}, status=404)
        years = SchoolYear.objects.filter(school=student.school)
        year_id = identifiant(request.query_params.get("school_year"))
        year = (years.filter(pk=year_id).first() if year_id else None) or years.filter(is_current=True).first()
        return Response({"bareme": bareme_eleve(student, year), "student": student.pk,
                         "school_year": getattr(year, "pk", None)})

    @action(detail=False, methods=["get"], url_path="student-summary")
    def student_summary(self, request):
        """
        GET /api/grades/student-summary/?student=&period=&school_year=
        Full summary per student: all subjects with averages, letters, notes detail.
        FIX v26: auto-détecte l'élève quand l'utilisateur connecté est un élève.
        """
        user           = request.user
        student_id     = request.query_params.get("student")
        period         = request.query_params.get("period")
        school_year_id = request.query_params.get("school_year")

        if not student_id:
            if user.is_student():
                try:
                    student_id = str(user.student_profile.id)
                except Exception:
                    return Response({"error": "Profil élève introuvable."}, status=404)
            else:
                return Response({"error": "student requis"}, status=400)

        from apps.students.models import Student
        from apps.schools.models import SchoolYear
        from .appreciations import cycle_of_class
        from .models import get_letter_grade, get_appreciation

        school = get_request_school(request)
        try:
            student_qs = Student.objects.all()
            if school is not None:
                student_qs = student_qs.filter(school=school)
            student = student_qs.get(pk=identifiant(student_id))
        except Student.DoesNotExist:
            return Response({"error": "Élève introuvable"}, status=404)

        # RBAC: vérifier que le demandeur a le droit de voir cet élève
        user = request.user
        if user.is_teacher() and not _enseignant_voit_eleve(user, student):
            return Response({"error": "Accès refusé."}, status=403)
        if user.role_level < 50:  # Moins que teacher
            if user.is_parent():
                has_access = student.parents.filter(parent__user=user).exists()
                if not has_access:
                    return Response({"error": "Accès refusé."}, status=403)
            elif user.is_student():
                if not hasattr(student, 'user') or student.user != user:
                    return Response({"error": "Accès refusé."}, status=403)

        # FIX v33 : un superadmin n'a pas d'établissement (school=None) —
        # l'ancien filtre school=None rendait l'année introuvable (404) et
        # cassait tout le Résumé par élève. On résout l'année sur le tenant
        # si présent, sinon sur l'établissement de l'élève.
        year_qs = SchoolYear.objects.all()
        year_qs = year_qs.filter(school=school) if school is not None else year_qs.filter(school=student.school)
        school_year = (
            year_qs.filter(pk=school_year_id).first()
            if school_year_id
            else year_qs.filter(is_current=True).first()
        )
        if not school_year:
            return Response({"error": "Année scolaire introuvable"}, status=404)

        # Si aucune période fournie, défaut = T1
        if not period:
            period = "T1"

        bulletin = _lire_bulletin(request, period)
        avg = Grade.calculate_average(student, school_year, period, bulletin=bulletin)
        avg_exacte = Grade.moyenne_exacte(student, school_year, period, bulletin=bulletin)
        letter, meaning, stars = get_letter_grade(avg)
        from .bareme import affichage_float as af, bareme_eleve
        bareme = bareme_eleve(student, school_year)

        # Subject averages with full detail
        if period and period != "annual":
            subject_avgs = Grade.get_subject_averages(student, school_year, period, bulletin=bulletin)
        else:
            from apps.bulletins.pdf_generator import _build_annual_subject_data
            subject_avgs = _build_annual_subject_data(student, school_year)

        subjects_list = []
        for sid, info in subject_avgs.items():
            # FIX v33 : average peut être None (matière non notée, exclue des moyennes)
            subj_letter, subj_meaning, subj_stars = get_letter_grade(info["average"])
            if subj_letter is None:
                subj_letter, subj_meaning, subj_stars = "-", "Non noté", 0
            notes_serialized = [
                {
                    "id": n.id,
                    "value": af(n.value, bareme),
                    "note_type": n.note_type,
                    "note_coefficient": n.note_coefficient,
                    "comment": n.comment,
                }
                for n in info.get("notes", [])
            ]
            subjects_list.append({
                "subject_id":   sid,
                "subject_name": info["subject_name"],
                "coefficient":  info["coefficient"],
                "language":     info.get("language", "fr"),
                "average":      af(info.get("moyenne_exacte", info["average"]), bareme),
                "letter":       subj_letter,
                "meaning":      subj_meaning,
                "stars":        subj_stars,
                "has_notes":    info["has_notes"],
                "notes":        notes_serialized,
            })

        # Rank in class — classe résolue pour l'ANNÉE demandée (FIX v33)
        student_class = Grade._class_for_year(student, school_year)
        rank = None
        total_in_class = 0
        if student_class:
            from apps.students.models import StudentEnrollment
            from apps.students.services import eleves_de_la_classe
            class_students = list(eleves_de_la_classe(student_class, school_year))
            total_in_class = len(class_students)
            lignes = classer([{"id": s.id, "average": Grade.calculate_average(s, school_year, period, bulletin=bulletin)}
                              for s in class_students])
            rank = next((l["rank"] for l in lignes if l["id"] == student.id), None)

        return Response({
            "student_id":   student.id,
            "student_name": student.get_full_name(),
            "class_name":   student_class.name if student_class else None,
            "school_year":  school_year.name,
            "period":       period,
            "average":      af(avg_exacte, bareme),
            "bareme":       bareme,
            **{k: v for k, v in _etat_moyenne(student, school_year, period, bulletin).items()
               if k in ("statut", "provisoire", "manquants")},
            "letter":       letter,
            "meaning":      meaning,
            "stars":        stars,
            "appreciation": get_appreciation(avg, academy=student.school,
                                             cycle=cycle_of_class(student_class)),
            "rank":         rank,
            "total_in_class": total_in_class,
            "subjects":     subjects_list,
        })

    @action(detail=False, methods=["get"], url_path="class-averages")

    def class_averages(self, request):
        """GET /api/grades/class-averages/?class=&period=&school_year="""
        class_id       = request.query_params.get("class")
        period         = request.query_params.get("period")
        school_year_id = request.query_params.get("school_year")

        if not class_id:
            return Response({"error": "class requis"}, status=400)
        class_id = identifiant(class_id)

        # Moyennes et rangs nominatifs : ni les familles ni un enseignant d'une autre classe.
        if request.user.role_level < 80:
            enseignant = getattr(request.user, "teacher_profile", None) if request.user.is_teacher() else None
            if enseignant is None or not enseignant.classes.filter(pk=class_id).exists():
                return Response({"detail": "Accès refusé."}, status=403)

        from apps.students.models import Student
        from apps.schools.models import SchoolYear

        school = get_request_school(request)
        school_year = (
            SchoolYear.objects.filter(school=school, pk=school_year_id).first()
            if school_year_id
            else SchoolYear.objects.filter(school=school, is_current=True).first()
        )

        from apps.core.age import age_info

        # Élèves de la classe POUR L'ANNÉE demandée (inscriptions), pas le pointeur
        # current_class : une année passée listait sinon les élèves d'aujourd'hui.
        from apps.classes.models import Class
        from apps.students.services import eleves_de_la_classe
        classe = Class.objects.filter(pk=class_id).first()
        if classe is None or school_year is None:
            students = Student.objects.none()
        else:
            students = Student.objects.filter(
                pk__in=[e.pk for e in eleves_de_la_classe(classe, school_year)], is_active=True,
            ).select_related("school")
        if school is not None:
            students = students.filter(school=school)
        elif not request.user.is_superadmin():
            students = students.none()
        data = []
        bulletin = _lire_bulletin(request, period)
        from .bareme import affichage_float, bareme_classe
        bareme = bareme_classe(classe, school_year) if classe is not None else 20
        for s in students:
            # Valeur exacte convertie une seule fois ; le rang compare les valeurs AFFICHÉES.
            avg = affichage_float(Grade.moyenne_exacte(s, school_year, period, bulletin=bulletin), bareme)
            age = age_info(s.date_of_birth, s.school)
            data.append({
                "student_id":   s.id,
                "student_name": s.get_full_name(),
                "student_age":  age["age"],
                "student_age_status": age["age_status"],
                "average":      avg,
                "bareme":       bareme,
            })

        # Ex æquo au même rang ; sans moyenne : pas de rang (jamais classé comme un 0).
        return Response(classer(data))


# (FIX v32) _ensure_zeros_for_period supprimé : les matières non notées
# ne génèrent plus de notes à 0 — elles sont exclues des moyennes.

# ──────────────────────────────────────────────────────────────────────────────
# Bilingual grades endpoint (appended to GradeViewSet via monkey-patch workaround)
# ──────────────────────────────────────────────────────────────────────────────

from rest_framework.decorators import api_view, permission_classes as pc
from rest_framework.permissions import IsAuthenticated as IA


@api_view(['GET'])
@pc([IA])
def bilingual_averages_view(request):
    """
    GET /api/grades/bilingual/?student=&period=&school_year=
    Returns full bilingual breakdown: FR avg, EN avg, bilingual avg (FR×60%+EN×40%)
    FIX v26: auto-détecte l'élève si user est student, rend period optionnel.
    """
    user           = request.user
    student_id     = request.query_params.get('student')
    period         = request.query_params.get('period')
    school_year_id = request.query_params.get('school_year')

    # Auto-detect student for authenticated student users
    if not student_id:
        if user.is_student():
            try:
                student_id = str(user.student_profile.id)
            except Exception:
                return Response({'error': 'Profil élève introuvable.'}, status=404)
        elif not student_id:
            return Response({'error': 'student requis.'}, status=400)

    from apps.students.models import Student
    from apps.schools.models import SchoolYear

    school = get_request_school(request)
    try:
        student_qs = Student.objects.all()
        if school is not None:
            student_qs = student_qs.filter(school=school)
        student = student_qs.get(pk=identifiant(student_id))
    except Student.DoesNotExist:
        return Response({'error': 'Élève introuvable.'}, status=404)
    if not _peut_voir_notes(user, student):
        return Response({'error': 'Accès refusé.'}, status=403)

    # FIX v33 : superadmin (school=None) — résoudre l'année sur l'établissement
    # de l'élève, sinon le calcul bilingue était toujours "indisponible".
    year_qs = SchoolYear.objects.filter(school=school) if school is not None \
        else SchoolYear.objects.filter(school=student.school)
    if school_year_id:
        school_year = year_qs.filter(pk=school_year_id).first()
    else:
        school_year = year_qs.filter(is_current=True).first()

    if not school_year:
        return Response({'error': 'Année scolaire introuvable.'}, status=404)

    # FIX v42 : filet de sécurité — le calcul bilingue ne doit jamais renvoyer
    # 500 (message trompeur « Calcul indisponible » côté UI). Toute erreur
    # imprévue est journalisée et renvoie une charge utile neutre (« pas de
    # matières ») que l'interface sait afficher proprement.
    try:
        if not period or period == 'annual':
            data = Grade.get_annual_bilingual(student, school_year)
        else:
            data = Grade.calculate_bilingual_averages(student, school_year, period,
                                                      bulletin=_lire_bulletin(request, period))
    except Exception as exc:  # pragma: no cover
        import logging
        logging.getLogger(__name__).exception("bilingual failed: %s", exc)
        data = {
            'fr_average': None, 'en_average': None, 'bilingual_average': None,
            'fr_subjects': [], 'en_subjects': [],
            'has_fr_subjects': False, 'has_en_subjects': False,
            'formula': Grade.BILINGUAL_FORMULA,
        }

    # FIX v33 : les entrées matières embarquent des instances Grade (clé
    # 'notes') non sérialisables en JSON → on les retire de la réponse.
    def _strip_notes(obj):
        if isinstance(obj, dict):
            return {k: _strip_notes(v) for k, v in obj.items() if k not in ('notes', 'par_bulletin')}
        if isinstance(obj, list):
            return [_strip_notes(i) for i in obj]
        return obj
    data = _strip_notes(data)

    # Convert Decimals to float for JSON
    def _convert(obj):
        if isinstance(obj, dict):
            return {k: _convert(v) for k, v in obj.items()}
        if isinstance(obj, list):
            return [_convert(i) for i in obj]
        from decimal import Decimal
        if isinstance(obj, Decimal):
            return float(obj)
        return obj

    # Restitution dans le barème actif de l'élève (moyennes calculées sur 20).
    from .bareme import bareme_eleve, convertir_reponse
    bareme = bareme_eleve(student, school_year)
    data = convertir_reponse(_convert(data), bareme)
    data["bareme"] = bareme
    return Response(data)


from rest_framework.decorators import api_view
from rest_framework.decorators import permission_classes as drf_permission_classes

@api_view(["GET"])
@drf_permission_classes([IsAuthenticated])
def all_history_view(request):
    """
    GET /api/grades/all-history/?student=&school_year=&limit=200
    Historique global de toutes les modifications de notes (admin only).
    FIX v28 — endpoint dédié, unique, sans doublon.
    """
    user = request.user
    if user.role_level < 80:
        return Response({"error": "Accès refusé."}, status=403)

    qs = GradeHistory.objects.select_related(
        "grade__student", "grade__subject", "grade__school_year", "changed_by"
    ).order_by("-changed_at")

    school = get_request_school(request)
    if school is not None:
        qs = qs.filter(grade__student__school=school)
    elif not user.is_superadmin():
        qs = qs.none()

    student_id = request.query_params.get("student")
    if student_id:
        qs = qs.filter(grade__student_id=student_id)

    school_year_id = request.query_params.get("school_year")
    if school_year_id:
        qs = qs.filter(grade__school_year_id=school_year_id)

    limit = min(int(request.query_params.get("limit", 200)), 500)
    qs = list(qs[:limit])

    from .bareme import MemoBareme, affichage_float
    memo = MemoBareme()
    data = []
    for h in qs:
        bareme = memo.eleve(h.grade.student, h.grade.school_year)
        data.append({
            "id":             h.id,
            "bareme":         bareme,
            "grade_id":       h.grade_id,
            "student_name":   h.grade.student.get_full_name() if h.grade.student else "-",
            "student_id":     h.grade.student_id,
            "subject_name":   h.grade.subject.name if h.grade.subject else "-",
            "school_year":    h.grade.school_year.name if h.grade.school_year else "-",
            "period":         h.grade.period,
            "bulletin":       h.grade.bulletin,
            "old_period":     h.old_period or None,
            "old_bulletin":   h.old_bulletin,
            "new_period":     h.new_period or None,
            "new_bulletin":   h.new_bulletin,
            "old_value":      affichage_float(h.old_value, bareme),
            "new_value":      affichage_float(h.new_value, bareme),
            "old_comment":    h.old_comment,
            "new_comment":    h.new_comment,
            "justification":  h.justification,
            "action":         h.action,
            "action_display": {"create": "Création", "delete": "Suppression"}.get(h.action, "Modification"),
            "changed_by":     h.changed_by.get_full_name() if h.changed_by else "-",
            "changed_at":     h.changed_at.isoformat(),
        })
    return Response({"results": data, "count": len(data)})
