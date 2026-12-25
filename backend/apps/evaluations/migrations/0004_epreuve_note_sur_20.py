"""
Échelle unique sur 20 (déc. 2026) : une épreuve en ligne pouvait être notée sur une
autre échelle (10, 50, 100…). Son résultat `note_echelle` était alors enregistré sur
cette échelle ; la note officielle transférée, elle, a toujours été calculée sur 20.

Conversion EXACTE, sans deviner : pour chaque tentative d'une épreuve dont la note
maximale n'est pas 20, `note_echelle` est recalculée à partir du score corrigé et du
total des points (score / total × 20), exactement comme le fait le service. Une
tentative sans score corrigé n'a pas de note et reste vide. Les pourcentages, les
scores et les notes transférées ne changent pas.

Idempotente : une deuxième exécution ne trouve plus aucune épreuve à convertir.
Réversible pour le schéma ; les valeurs converties restent sur 20 (aucune perte : la
note d'origine se retrouve à partir du score et du total des points).
"""
from decimal import ROUND_HALF_UP, Decimal

from django.db import migrations, models
import django.core.validators


def convertir_sur_20(apps, schema_editor):
    Epreuve = apps.get_model("evaluations", "Epreuve")
    Tentative = apps.get_model("evaluations", "Tentative")
    epreuves = list(Epreuve.objects.exclude(note_max=20).values_list("pk", "note_max"))
    tentatives = 0
    for t in Tentative.objects.filter(epreuve_id__in=[pk for pk, _ in epreuves]):
        if t.score_corrige is not None and t.total_points:
            t.note_echelle = (Decimal(t.score_corrige) / Decimal(t.total_points) * 20).quantize(
                Decimal("0.01"), rounding=ROUND_HALF_UP)
        else:
            t.note_echelle = None
        t.save(update_fields=["note_echelle"])
        tentatives += 1
    Epreuve.objects.filter(pk__in=[pk for pk, _ in epreuves]).update(note_max=20)
    if epreuves:
        print(f"\n  Épreuves ramenées sur 20 : {len(epreuves)} "
              f"(échelles d'origine : {sorted({str(m) for _, m in epreuves})}) ; tentatives recalculées : {tentatives}")


class Migration(migrations.Migration):

    dependencies = [
        ("evaluations", "0003_epreuve_bulletin"),
    ]

    operations = [
        migrations.RunPython(convertir_sur_20, migrations.RunPython.noop),
        migrations.AlterField(
            model_name="epreuve",
            name="note_max",
            field=models.DecimalField(decimal_places=2, default=20, max_digits=6, validators=[
                django.core.validators.MinValueValidator(20), django.core.validators.MaxValueValidator(20)]),
        ),
        migrations.AddConstraint(
            model_name="epreuve",
            constraint=models.CheckConstraint(condition=models.Q(note_max=20), name="epreuve_note_sur_20"),
        ),
    ]
