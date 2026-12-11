"""
Bulletins par trimestre (décembre 2026) : chaque note porte le numéro de son bulletin.

Règle de compatibilité : avant cette migration, un trimestre n'avait qu'UN bulletin et
toutes ses notes y entraient. Les notes existantes sont donc rattachées au bulletin 1
(valeur par défaut du nouveau champ) : aucune note n'est dupliquée, déplacée ni
recalculée, et les moyennes historiques restent identiques.
"""
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('grades', '0014_alter_grade_note_coefficient'),
    ]

    operations = [
        migrations.AddField(
            model_name='grade',
            name='bulletin',
            field=models.PositiveSmallIntegerField(choices=[(1, 'Bulletin 1'), (2, 'Bulletin 2')], default=1,
                                                   help_text='Bulletin du trimestre (1 ou 2).'),
        ),
        migrations.AddConstraint(
            model_name='grade',
            constraint=models.CheckConstraint(condition=models.Q(bulletin__in=(1, 2)), name='grade_bulletin_1_ou_2'),
        ),
        migrations.AddConstraint(
            model_name='grade',
            constraint=models.CheckConstraint(condition=~models.Q(period='exam') | models.Q(bulletin=1), name='grade_examen_bulletin_1'),
        ),
        migrations.AddIndex(
            model_name='grade',
            index=models.Index(fields=['student', 'school_year', 'period', 'bulletin'], name='grade_eleve_periode_bulletin'),
        ),
    ]
