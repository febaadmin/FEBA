/**
 * Détail des bulletins d'un trimestre sous sa moyenne : « B1 14,00 · B2 16,00 ».
 * Source : `bulletins` renvoyé par /grades/averages/ ({"1": 14.0, "2": null}).
 * Rien n'est affiché pour un trimestre à un seul bulletin. Un bulletin sans note
 * est indiqué « non calculable », jamais 0.
 */
import { t } from "../../i18n";

export default function DetailBulletins({ bulletins, className = "" }) {
  const entrees = Object.entries(bulletins || {}).sort(([a], [b]) => Number(a) - Number(b));
  if (entrees.length < 2) return null;
  return (
    <p className={`text-[11px] text-slate-500 break-words ${className}`} data-testid="detail-bulletins">
      {entrees.map(([n, v], i) => (
        <span key={n}>
          {i > 0 && " · "}
          {t("B{n}", { n })} {v === null || v === undefined ? t("non calculable") : Number(v).toFixed(2)}
        </span>
      ))}
    </p>
  );
}
