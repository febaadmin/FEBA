"""Version déployée exposée par /api/health/ : seulement une empreinte de commit."""
import os
from unittest import mock

from django.test import SimpleTestCase
from rest_framework.test import APIClient


class VersionDeployeeTests(SimpleTestCase):
    def lire(self, valeur):
        env = {k: v for k, v in os.environ.items() if k != "FEBA_VERSION"}
        if valeur is not None:
            env["FEBA_VERSION"] = valeur
        with mock.patch.dict(os.environ, env, clear=True):
            return APIClient().get("/api/health/").json()

    def test_commit_expose(self):
        sha = "04913d5" + "0" * 33
        self.assertEqual(self.lire(sha), {"status": "ok", "service": "FEBA School Management", "version": sha})

    def test_valeur_non_hexadecimale_jamais_exposee(self):
        for valeur in (None, "", "secret=abc", "<script>", "04913D5"):
            with self.subTest(valeur=valeur):
                self.assertEqual(self.lire(valeur)["version"], "inconnue")
