# Bulletins par trimestre (déc. 2026) : une épreuve qui produit une note indique le
# bulletin du trimestre. Champ additif ; toutes les épreuves existantes → bulletin 1.
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("evaluations", "0002_correction_et_types"),
    ]

    operations = [
        migrations.AddField(
            model_name="epreuve",
            name="bulletin",
            field=models.PositiveSmallIntegerField(choices=[(1, "Bulletin 1"), (2, "Bulletin 2")], default=1),
        ),
    ]
