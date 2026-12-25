"""Vérifie que PIL._imagingmath contient le correctif de GHSA-rr9w-vmjp-9cg9.

Chaque calcul s'exécute dans un sous-processus : sans le correctif, INT32_MIN / -1
tue le processus (SIGFPE) au lieu de lever une exception ; ce script le signale
alors comme un échec au lieu de mourir lui-même. Code de sortie 0 si et seulement si
tous les cas donnent le résultat attendu (valeurs des tests upstream de la PR #10641).

N'importe pas Django : FEBA neutralise ImageMath au démarrage de Django, ce script
vérifie le module compilé lui-même.
"""
import subprocess
import sys

INT32_MIN = -(2**31)

CAS = [
    # (mode, M, N, opération, attendu) ; les deux premiers : tests upstream f1d7ae17.
    ("I", INT32_MIN, -1, "/", INT32_MIN),
    ("I", INT32_MIN, -1, "%", 0),
    ("I", 7, 2, "/", 3),
    ("I", -7, 2, "/", -3),
    ("I", 7, 3, "%", 1),
    ("I", 5, 0, "/", 0),
    ("I", 5, 0, "%", 0),
    ("I", 12345, -1, "/", -12345),
    ("I", 12345, -1, "%", 0),
    ("I", INT32_MIN, 1, "/", INT32_MIN),
    ("I", INT32_MIN, 2, "%", 0),
    ("F", 7.0, 2.0, "/", 3.5),
    ("F", 7.0, 0.0, "/", 0.0),
    ("F", 7.5, 2.0, "%", 1.5),
]

PROGRAMME = """
import sys
from PIL import Image, ImageMath
mode, m, n, op = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
conv = int if mode == "I" else float
M = Image.new(mode, (1, 1), conv(m))
N = Image.new(mode, (1, 1), conv(n))
f = (lambda a: a["M"] / a["N"]) if op == "/" else (lambda a: a["M"] % a["N"])
print(ImageMath.lambda_eval(f, M=M, N=N).getpixel((0, 0)))
"""


def main() -> int:
    echecs = 0
    for mode, m, n, op, attendu in CAS:
        r = subprocess.run(
            [sys.executable, "-I", "-c", PROGRAMME, mode, str(m), str(n), op],
            capture_output=True, text=True, timeout=60,
        )
        libelle = f"{mode} {m} {op} {n}"
        if r.returncode != 0:
            print(f"ÉCHEC {libelle} : processus terminé (code {r.returncode}) {r.stderr.strip()[-200:]}")
            echecs += 1
            continue
        obtenu = float(r.stdout.strip()) if mode == "F" else int(r.stdout.strip())
        if obtenu != attendu:
            print(f"ÉCHEC {libelle} : {obtenu} au lieu de {attendu}")
            echecs += 1
        else:
            print(f"ok    {libelle} = {obtenu}")
    if echecs:
        print(f"{echecs} cas en échec : correctif GHSA-rr9w-vmjp-9cg9 ABSENT ou incorrect.")
        return 1
    print("Correctif GHSA-rr9w-vmjp-9cg9 présent : tous les cas sont conformes.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
