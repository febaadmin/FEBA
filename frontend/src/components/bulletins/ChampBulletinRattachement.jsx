/**
 * « Bulletin de rattachement » d'une note EXISTANTE (déc. 2026).
 *
 * Distinct du type d'évaluation. Les choix viennent de la configuration de l'année DE
 * LA NOTE (pas de l'année affichée dans les filtres) ; le bulletin enregistré est
 * toujours présélectionné et toujours proposé, même avant le chargement de la
 * configuration : ouvrir puis enregistrer le formulaire ne déplace jamais une note par
 * défaut. Le serveur reste juge (bulletin activé pour ce trimestre de cette année).
 */
import { t } from "../../i18n";
import { useConfigurationBulletins } from "../../hooks/useConfigurationBulletins";

const TRIMESTRES = ["T1", "T2", "T3"];

export default function ChampBulletinRattachement({ note, value, onChange, id = "edition-bulletin", className = "" }) {
  const config = useConfigurationBulletins(note?.school_year_id || note?.school_year);
  if (!note || !TRIMESTRES.includes(note.period)) {
    return (
      <div>
        <span className="block text-sm font-medium text-gray-700 mb-1">{t("Bulletin de rattachement")}</span>
        <p className="text-sm text-gray-500">{t("Note d'examen : bulletin d'examen (unique).")}</p>
      </div>
    );
  }
  const actuel = Number(note.bulletin) || 1;
  const options = [...new Set([...config.numeros(note.period), actuel])].sort();
  const choisi = options.includes(Number(value)) ? Number(value) : actuel;
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium text-gray-700 mb-1">{t("Bulletin de rattachement")}</label>
      <select id={id} data-testid="edition-bulletin" className={className} value={choisi}
        disabled={!config.charge || options.length < 2}
        onChange={(e) => onChange(Number(e.target.value))}>
        {options.map((n) => <option key={n} value={n}>{t("Bulletin {n}", { n })}</option>)}
      </select>
      {config.charge && options.length < 2 && (
        <p className="mt-1 text-xs text-gray-500">{t("Le {periode} n'a qu'un bulletin cette année.", { periode: note.period })}</p>
      )}
      {choisi !== actuel && (
        <p className="mt-1 text-xs text-amber-700" data-testid="edition-bulletin-deplacement">
          {t("La note sera déplacée du bulletin {a} au bulletin {b} du {periode}.", { a: actuel, b: choisi, periode: note.period })}
        </p>
      )}
    </div>
  );
}
