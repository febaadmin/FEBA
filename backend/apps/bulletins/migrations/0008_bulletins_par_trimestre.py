"""
Bulletins par trimestre (décembre 2026).

- ConfigurationBulletins : nombre de bulletins (1 ou 2) de chaque trimestre, par année
  scolaire (donc par académie).
- Bulletin.numero et BulletinOperation.numero : bulletin 1 ou 2 du trimestre.
- Unicité : (élève, année, période, numéro) au lieu de (élève, année, période).

Données existantes :
- chaque bulletin existant devient le bulletin 1 (il contenait toutes les notes du
  trimestre, qui sont elles aussi rattachées au bulletin 1) : contenu, PDF et moyennes
  inchangés ;
- chaque année scolaire existante reçoit sa configuration de départ (présentiel : 2 / 2 / 1,
  en ligne : 1 / 1 / 1), modifiable ensuite par l'administration.
"""
import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models


def configurations_initiales(apps, schema_editor):
    SchoolYear = apps.get_model('schools', 'SchoolYear')
    Config = apps.get_model('bulletins', 'ConfigurationBulletins')
    for annee in SchoolYear.objects.select_related('school').all():
        en_ligne = getattr(annee.school, 'entity_type', '') == 'online'
        Config.objects.get_or_create(school_year=annee, defaults={
            't1': 1 if en_ligne else 2, 't2': 1 if en_ligne else 2, 't3': 1,
            'historique': [{'action': 'configuration initiale (migration 0008)'}],
        })


class Migration(migrations.Migration):

    dependencies = [
        ('bulletins', '0007_auteur_generation'),
        ('schools', '0022_alter_school_academy_type_alter_school_code_and_more'),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.CreateModel(
            name='ConfigurationBulletins',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('t1', models.PositiveSmallIntegerField(choices=[(1, 'Bulletin 1'), (2, 'Bulletin 2')], default=2)),
                ('t2', models.PositiveSmallIntegerField(choices=[(1, 'Bulletin 1'), (2, 'Bulletin 2')], default=2)),
                ('t3', models.PositiveSmallIntegerField(choices=[(1, 'Bulletin 1'), (2, 'Bulletin 2')], default=1)),
                ('historique', models.JSONField(blank=True, default=list, help_text='Changements successifs : date, auteur, avant, après.')),
                ('modifie_le', models.DateTimeField(auto_now=True)),
                ('modifie_par', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='+', to=settings.AUTH_USER_MODEL)),
                ('school_year', models.OneToOneField(on_delete=django.db.models.deletion.CASCADE, related_name='configuration_bulletins', to='schools.schoolyear')),
            ],
            options={
                'verbose_name': 'Configuration des bulletins',
                'verbose_name_plural': 'Configurations des bulletins',
                'constraints': [models.CheckConstraint(condition=models.Q(('t1__in', (1, 2)), ('t2__in', (1, 2)), ('t3__in', (1, 2))), name='config_bulletins_1_ou_2')],
            },
        ),
        migrations.AddField(
            model_name='bulletin',
            name='numero',
            field=models.PositiveSmallIntegerField(choices=[(1, 'Bulletin 1'), (2, 'Bulletin 2')], default=1),
        ),
        migrations.AddField(
            model_name='bulletinoperation',
            name='numero',
            field=models.PositiveSmallIntegerField(choices=[(1, 'Bulletin 1'), (2, 'Bulletin 2')], default=1),
        ),
        migrations.AlterUniqueTogether(name='bulletin', unique_together=set()),
        migrations.AddConstraint(
            model_name='bulletin',
            constraint=models.UniqueConstraint(fields=('student', 'school_year', 'period', 'numero'), name='uniq_bulletin_eleve_periode_numero'),
        ),
        migrations.AddConstraint(
            model_name='bulletin',
            constraint=models.CheckConstraint(condition=models.Q(('numero__in', (1, 2))), name='bulletin_numero_1_ou_2'),
        ),
        migrations.AddConstraint(
            model_name='bulletin',
            constraint=models.CheckConstraint(condition=models.Q(models.Q(('period__in', ('annual',)), _negated=True), ('numero', 1), _connector='OR'), name='bulletin_annuel_numero_1'),
        ),
        migrations.CreateModel(
            name='BulletinVersion',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('pdf_name', models.CharField(max_length=255)),
                ('generated_at', models.DateTimeField()),
                ('average', models.DecimalField(blank=True, decimal_places=2, max_digits=4, null=True)),
                ('general_comment', models.TextField(blank=True)),
                ('replaced_at', models.DateTimeField(auto_now_add=True)),
                ('bulletin', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='versions', to='bulletins.bulletin')),
                ('generated_by', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='+', to=settings.AUTH_USER_MODEL)),
                ('replaced_by', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='+', to=settings.AUTH_USER_MODEL)),
            ],
            options={
                'verbose_name': "Version précédente d'un bulletin",
                'verbose_name_plural': 'Versions précédentes des bulletins',
                'ordering': ['-generated_at', '-pk'],
            },
        ),
        migrations.RunPython(configurations_initiales, migrations.RunPython.noop),
    ]
