"""GHSA-rr9w-vmjp-9cg9 : ImageMath neutralisé au démarrage de Django (défense en profondeur)."""
from django.test import SimpleTestCase


class ImageMathNeutraliseTests(SimpleTestCase):
    def test_expression_refusee_sans_arret_du_processus(self):
        from PIL import Image, ImageMath
        img = Image.new("I", (1, 1), -2147483648)
        for fonction in (ImageMath.lambda_eval, ImageMath.unsafe_eval):
            with self.subTest(fonction=getattr(fonction, "__name__", fonction)):
                with self.assertRaisesMessage(ValueError, "GHSA-rr9w-vmjp-9cg9"):
                    if fonction is ImageMath.unsafe_eval:
                        fonction("a // -1", a=img)
                    else:
                        fonction(lambda a: a["a"] // -1, a=img)

    def test_le_reste_de_pillow_fonctionne(self):
        import io
        from PIL import Image
        buf = io.BytesIO()
        Image.new("RGB", (4, 4), "white").save(buf, "PNG")
        self.assertEqual(Image.open(io.BytesIO(buf.getvalue())).size, (4, 4))
