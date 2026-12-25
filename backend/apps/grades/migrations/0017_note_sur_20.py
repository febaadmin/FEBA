"""
Échelle unique sur 20 (déc. 2026) : contrainte en base 0 ≤ note ≤ 20.

Aucune note n'est convertie. Les notes de FEBA ont TOUJOURS été saisies et
enregistrées sur 20 :
- le champ `value` porte les validateurs 0 et 20 depuis la migration 0001 ;
- tous les formulaires de saisie (simple, groupée, import) et l'API valident 0-20 ;
- le transfert des épreuves en ligne convertit sur 20 (score / total × 20) ;
- l'affichage sur 10 de la Garderie au CM2 (V8) n'était qu'une conversion à
  l'affichage (moyenne / 2), jamais une valeur enregistrée.
Multiplier par deux les notes ≤ 10 serait donc FAUX (8/20 deviendrait 16/20).

Contrôle préalable : si une note hors de [0, 20] existait (écriture directe en base),
la migration s'arrête avec le détail, sans rien modifier — à examiner avec la
commande `audit_notes_sur_20`. Aucune valeur n'est jamais devinée.
"""
from django.db import migrations, models


def verifier_valeurs(apps, schema_editor):
    Grade = apps.get_model("grades", "Grade")
    hors = Grade.objects.filter(models.Q(value__lt=0) | models.Q(value__gt=20))
    n = hors.count()
    if n:
        ids = list(hors.values_list("pk", flat=True)[:20])
        raise RuntimeError(
            f"{n} note(s) hors de l'échelle 0-20 (identifiants : {ids}…). Migration arrêtée sans "
            "modification : lancer `python manage.py audit_notes_sur_20` et corriger ces notes "
            "par l'interface (avec justification) avant de relancer.")


class Migration(migrations.Migration):

    dependencies = [
        ("grades", "0016_historique_bulletin"),
    ]

    operations = [
        migrations.RunPython(verifier_valeurs, migrations.RunPython.noop),
        migrations.AddConstraint(
            model_name="grade",
            constraint=models.CheckConstraint(condition=models.Q(value__gte=0, value__lte=20), name="grade_valeur_0_a_20"),
        ),
    ]
