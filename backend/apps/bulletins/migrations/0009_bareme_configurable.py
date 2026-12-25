"""Barème configurable (déc. 2026) : 20 par défaut pour toutes les années existantes et
futures ; 10 seulement sur choix volontaire (maternelle, primaire). Ajout de champs avec
valeur par défaut 20 : aucune donnée existante n'est modifiée."""

from django.conf import settings
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('bulletins', '0008_bulletins_par_trimestre'),
        ('schools', '0022_alter_school_academy_type_alter_school_code_and_more'),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.AddField(
            model_name='configurationbulletins',
            name='bareme_maternelle',
            field=models.PositiveSmallIntegerField(choices=[(20, 'Sur 20'), (10, 'Sur 10')], default=20),
        ),
        migrations.AddField(
            model_name='configurationbulletins',
            name='bareme_primaire',
            field=models.PositiveSmallIntegerField(choices=[(20, 'Sur 20'), (10, 'Sur 10')], default=20),
        ),
        migrations.AddConstraint(
            model_name='configurationbulletins',
            constraint=models.CheckConstraint(condition=models.Q(('bareme_maternelle__in', (10, 20)), ('bareme_primaire__in', (10, 20))), name='config_bareme_10_ou_20'),
        ),
    ]
