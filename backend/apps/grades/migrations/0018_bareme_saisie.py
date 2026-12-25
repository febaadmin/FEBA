"""Barème de saisie des notes (déc. 2026). Toutes les notes existantes ont été saisies
et enregistrées sur 20 (voir grades/0017) : bareme_saisie = 20 par défaut, aucune
valeur n'est convertie. Idempotent, réversible (suppression du champ)."""

from django.conf import settings
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('grades', '0017_note_sur_20'),
        ('schools', '0022_alter_school_academy_type_alter_school_code_and_more'),
        ('students', '0007_alter_student_exit_reason'),
        ('subjects', '0006_alter_subject_language'),
        ('teachers', '0002_teacherassignment'),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.AddField(
            model_name='grade',
            name='bareme_saisie',
            field=models.PositiveSmallIntegerField(choices=[(20, 'Sur 20'), (10, 'Sur 10')], default=20),
        ),
        migrations.AddConstraint(
            model_name='grade',
            constraint=models.CheckConstraint(condition=models.Q(('bareme_saisie__in', (10, 20))), name='grade_bareme_saisie_10_ou_20'),
        ),
    ]
