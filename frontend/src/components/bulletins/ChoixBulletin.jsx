/**
 * Choix du bulletin d'un trimestre (1 ou 2), selon la configuration de l'année.
 * Une seule option (trimestre à un bulletin) : affichée, non modifiable — l'utilisateur
 * voit toujours à quel bulletin la note est rattachée.
 */
import { t } from "../../i18n";

export default function ChoixBulletin({ periode, numeros, value, onChange, className = "", id, testid, toutes = false, libelleTous = "Tous les bulletins" }) {
  if (!["T1", "T2", "T3"].includes(periode)) return null;
  const options = numeros(periode);
  const valeur = toutes ? value : (options.includes(Number(value)) ? Number(value) : options[0]);
  return (
    <select id={id} className={className} value={valeur ?? ""} data-testid={testid}
      aria-label={t("Bulletin")} disabled={!toutes && options.length === 1}
      onChange={(e) => onChange(e.target.value === "" ? "" : Number(e.target.value))}>
      {toutes && <option value="">{t(libelleTous)}</option>}
      {options.map((n) => <option key={n} value={n}>{t("Bulletin {n}", { n })}</option>)}
    </select>
  );
}
