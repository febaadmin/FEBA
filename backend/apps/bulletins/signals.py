"""Une nouvelle année scolaire reçoit sa configuration de bulletins en base dès sa création."""
from django.db.models.signals import post_save
from django.dispatch import receiver

from apps.schools.models import SchoolYear


@receiver(post_save, sender=SchoolYear)
def configuration_nouvelle_annee(sender, instance, created, raw=False, **kwargs):
    if not created or raw:
        return
    from .models import ConfigurationBulletins, configuration_par_defaut
    # Reprise de la dernière configuration de l'académie, sinon valeur de départ.
    precedente = (ConfigurationBulletins.objects.filter(school_year__school_id=instance.school_id)
                  .exclude(school_year=instance).order_by("-school_year__start_date", "-pk").first())
    valeurs = precedente.comme_dict() if precedente else configuration_par_defaut(instance.school)
    ConfigurationBulletins.objects.get_or_create(school_year=instance, defaults={
        "t1": valeurs["T1"], "t2": valeurs["T2"], "t3": valeurs["T3"],
        "historique": [{"action": "création de l'année", "depuis": str(precedente.school_year) if precedente else "valeur de départ"}],
    })
