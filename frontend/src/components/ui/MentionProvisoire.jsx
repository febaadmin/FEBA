import { t } from "../../i18n";

/**
 * Signale une moyenne PROVISOIRE (déc. 2026) : un trimestre dont un bulletin prévu n'a
 * pas encore de note, ou une année dont un trimestre n'a pas de moyenne. Une moyenne
 * provisoire n'est jamais présentée comme officielle. Rien n'est affiché sinon.
 *
 * `manquants` : ["T3"] (année) ou [2] (bulletins du trimestre).
 */
export default function MentionProvisoire({ statut, manquants = [], className = "", couleur = "text-amber-700", testid = "moyenne-provisoire" }) {
  if (statut !== "provisoire") return null;
  const liste = (manquants || []).map((m) => (typeof m === "number" ? t("bulletin {n}", { n: m }) : m)).join(", ");
  return (
    <p className={`text-[11px] font-medium ${couleur} ${className}`} data-testid={testid}
       title={t("La moyenne officielle sera calculée quand toutes les périodes auront des notes.")}>
      {liste ? t("Provisoire : {m} sans note", { m: liste }) : t("Provisoire")}
    </p>
  );
}
