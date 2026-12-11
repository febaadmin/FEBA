"""Historique des notes : rattachement (trimestre, bulletin) avant et après chaque opération.

Ajout de colonnes facultatives uniquement : aucune donnée existante n'est modifiée. Les
entrées antérieures restent sans rattachement (affichées « - »), on ne reconstitue pas
un passé que la base n'a pas enregistré.
"""
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("grades", "0015_note_bulletin"),
    ]

    operations = [
        migrations.AddField(model_name="gradehistory", name="old_period",
                            field=models.CharField(blank=True, default="", max_length=10)),
        migrations.AddField(model_name="gradehistory", name="old_bulletin",
                            field=models.PositiveSmallIntegerField(blank=True, null=True)),
        migrations.AddField(model_name="gradehistory", name="new_period",
                            field=models.CharField(blank=True, default="", max_length=10)),
        migrations.AddField(model_name="gradehistory", name="new_bulletin",
                            field=models.PositiveSmallIntegerField(blank=True, null=True)),
    ]
