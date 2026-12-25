"""Non-régression GHSA-rr9w-vmjp-9cg9 : INT32_MIN / -1 et INT32_MIN % -1 dans ImageMath.

Le Pillow installé (image de production, CI) doit contenir le correctif officiel
f1d7ae17 (securite/pillow_ghsa_rr9w/appliquer.sh). Sans lui, le calcul tue le
processus (SIGFPE) : verifier.py l'exécute en sous-processus et échoue.
Aucun saut de test : un Pillow non corrigé fait échouer ce test.
"""
import subprocess
import sys
from pathlib import Path

from django.test import SimpleTestCase

VERIFIER = Path(__file__).resolve().parent.parent / "securite" / "pillow_ghsa_rr9w" / "verifier.py"


class PillowInt32MinTests(SimpleTestCase):
    def test_correctif_present_division_et_modulo(self):
        r = subprocess.run([sys.executable, str(VERIFIER)], capture_output=True, text=True, timeout=600)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("ok    I -2147483648 / -1 = -2147483648", r.stdout)
        self.assertIn("ok    I -2147483648 % -1 = 0", r.stdout)
