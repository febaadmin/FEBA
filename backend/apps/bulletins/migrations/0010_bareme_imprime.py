"""Barème et moyenne générale d’impression des bulletins (déc. 2026) : vides pour les PDF
antérieurs. Aucun PDF existant n’est modifié ni régénéré par cette migration."""

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('bulletins', '0009_bareme_configurable'),
    ]

    operations = [
        migrations.AddField(
            model_name='bulletin',
            name='bareme',
            field=models.PositiveSmallIntegerField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name='bulletin',
            name='moyenne_imprimee',
            field=models.DecimalField(blank=True, decimal_places=2, max_digits=5, null=True),
        ),
        migrations.AddField(
            model_name='bulletinversion',
            name='bareme',
            field=models.PositiveSmallIntegerField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name='bulletinversion',
            name='moyenne_imprimee',
            field=models.DecimalField(blank=True, decimal_places=2, max_digits=5, null=True),
        ),
    ]
