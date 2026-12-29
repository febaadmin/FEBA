"""
Retrait des marqueurs d'un PDF dont une même police est découpée en plusieurs
sous-ensembles : le texte voisin doit rester intact.

Le PDF est une vraie sortie de LibreOffice 26.8 (version de l'image de
production) pour `diplome_diapo_marqueurs.pptx`, marqueurs isolés. Le test ne
dépend donc pas de la version de LibreOffice installée.
"""
import io
from pathlib import Path

from django.test import SimpleTestCase
from pypdf import PdfReader

from apps.documents import conversion

SOURCE = Path(__file__).parent / "fixtures" / "office_templates" / "polices_decoupees_lo268.pdf"


def family_names(pdf_bytes):
    """Noms des polices incorporées, sans le préfixe de sous-ensemble."""
    fonts = PdfReader(io.BytesIO(pdf_bytes)).pages[0]["/Resources"]["/Font"]
    return [str(f.get_object()["/BaseFont"]).split("+")[-1] for f in fonts.values()]


class PoliceDecoupeeTests(SimpleTestCase):
    def test_le_texte_voisin_reste_lisible(self):
        source = SOURCE.read_bytes()
        self.assertIn("Délivré le", conversion.pdf_text(source))
        clean, removed = conversion.remove_marker_objects(source)
        self.assertEqual(removed, 4)
        text = conversion.pdf_text(clean)
        self.assertIn("DIPLÔME D'HONNEUR", text)
        self.assertIn("Délivré le", text)
        self.assertNotIn("{", text)

    def test_les_sous_ensembles_ne_portent_plus_le_meme_nom(self):
        source = SOURCE.read_bytes()
        before = family_names(source)
        self.assertLess(len(set(before)), len(before), "le PDF d'essai ne contient plus le cas")
        after = family_names(conversion._distinct_font_names(source))
        self.assertEqual(len(set(after)), len(before))
