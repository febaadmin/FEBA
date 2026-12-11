from django.apps import AppConfig


class BulletinsConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "apps.bulletins"
    verbose_name = "Bulletins"

    def ready(self):
        from . import signals  # noqa: F401  (configuration des bulletins à la création d'une année)
