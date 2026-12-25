from django.apps import AppConfig


def neutraliser_imagemath():
    """Atténuation de GHSA-rr9w-vmjp-9cg9 (Pillow ≤ 13.0.0, aucune version corrigée au
    24/12/2026) : une division ou un modulo entier INT32_MIN / -1 dans une expression
    `ImageMath` provoque une exception matérielle qui arrête le processus.

    FEBA et ses dépendances n'utilisent pas `ImageMath` : la faille n'est pas atteignable.
    Par défense en profondeur, les deux points d'entrée qui évaluent une expression sont
    remplacés au démarrage par un refus explicite (ValueError, jamais d'arrêt du processus).
    Ce n'est PAS une exception pip-audit : l'avis reste signalé jusqu'au correctif amont.
    """
    try:
        from PIL import ImageMath
    except ImportError:  # pragma: no cover
        return

    def refus(*args, **kwargs):
        raise ValueError("PIL.ImageMath est désactivé dans FEBA (avis GHSA-rr9w-vmjp-9cg9).")

    for nom in ("lambda_eval", "unsafe_eval", "eval"):
        if hasattr(ImageMath, nom):
            setattr(ImageMath, nom, refus)


class CoreConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "apps.core"
    verbose_name = "Plateforme (multi-tenant)"

    def ready(self):
        neutraliser_imagemath()
