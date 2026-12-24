/**
 * Configuration des bulletins d'une année scolaire : 1 ou 2 bulletins par trimestre.
 *
 * - Lecture : tout compte de l'académie (le serveur renvoie la configuration).
 * - Modification : administration de l'académie et super administrateur
 *   (académie sélectionnée). Le serveur refuse (409) de repasser un trimestre à
 *   1 bulletin quand le bulletin 2 contient déjà des notes ou des documents :
 *   rien ne devient inaccessible. Ce verrou est affiché ici à l'avance.
 * - Aucune note ni aucun bulletin déjà produit n'est modifié par un changement.
 *
 * Barème des notes (déc. 2026) : 20 par défaut pour tous les niveaux. La maternelle et
 * le primaire peuvent être passés sur 10 (choix volontaire) ; collège et lycée restent
 * sur 20 (le serveur refuse le contraire). Les notes restent enregistrées sur 20 : le
 * changement ne modifie aucune valeur, seulement la saisie et l'affichage. Les PDF
 * déjà produits ne sont pas remplacés : ils sont signalés « à régénérer ».
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Lock, Save } from "lucide-react";
import { bulletinsAPI, schoolsAPI } from "../../api";
import Modal from "../ui/Modal";
import { useAcademy } from "../../context/AcademyContext";
import { useAcademyKey } from "../../hooks/useEntityContext";
import { useSchoolYearScope } from "../../hooks/useSchoolYearScope";
import { extractApiError } from "../../utils/errors";
import { t } from "../../i18n";

const CYCLES_BAREME = [
  { code: "maternelle", label: "Maternelle" },
  { code: "primaire", label: "Primaire" },
  { code: "college", label: "Collège" },
  { code: "lycee", label: "Lycée" },
];

const TRIMESTRES = [
  { code: "T1", label: "Trimestre 1" },
  { code: "T2", label: "Trimestre 2" },
  { code: "T3", label: "Trimestre 3" },
];

export default function ConfigurationBulletinsDialog({ open, onClose, initialYearId = "" }) {
  const qc = useQueryClient();
  const academyKey = useAcademyKey();
  const { isAllAcademies, activeAcademy } = useAcademy();
  const [yearId, setYearId] = useState(initialYearId ? String(initialYearId) : "");
  const [brouillon, setBrouillon] = useState({ cle: null, valeurs: null });
  const [brouillonBaremes, setBrouillonBaremes] = useState({ cle: null, valeurs: null });
  const [message, setMessage] = useState({ type: "", texte: "" });

  const { data: yearsData } = useQuery({ queryKey: ["years"], queryFn: schoolsAPI.years, enabled: open });
  const years = yearsData?.data?.results || yearsData?.data || [];
  const { currentYear } = useSchoolYearScope(years);
  const annee = yearId || (currentYear?.id ? String(currentYear.id) : "");

  const configQuery = useQuery({
    queryKey: ["bulletins-configuration", academyKey, annee],
    queryFn: () => bulletinsAPI.configuration(annee).then((r) => r.data),
    enabled: Boolean(open && annee && !isAllAcademies),
    retry: false,
  });
  const config = configQuery.data;
  const valeurs = (brouillon.cle === annee && brouillon.valeurs) || config?.trimestres || null;
  const baremesServeur = config?.baremes || null;
  const baremes = (brouillonBaremes.cle === annee && brouillonBaremes.valeurs)
    || (baremesServeur && Object.fromEntries(Object.entries(baremesServeur).map(([c, v]) => [c, v.bareme]))) || null;
  const baremeModifie = Boolean(baremesServeur && baremes
    && ["maternelle", "primaire"].some((c) => baremes[c] !== baremesServeur[c]?.bareme));
  const modifie = baremeModifie
    || Boolean(config && valeurs && TRIMESTRES.some(({ code }) => valeurs[code] !== config.trimestres[code]));

  const enregistrer = useMutation({
    mutationFn: () => bulletinsAPI.setConfiguration({
      school_year: annee, ...valeurs,
      ...(baremes ? { baremes: { maternelle: baremes.maternelle, primaire: baremes.primaire } } : {}),
    }),
    onSuccess: (res) => {
      qc.setQueryData(["bulletins-configuration", academyKey, annee], (p) => ({ ...(p || {}), ...res.data }));
      qc.invalidateQueries({ queryKey: ["bulletins-configuration"] });
      // Barème modifié : toutes les notes et moyennes affichées sont relues au serveur.
      if (baremeModifie) qc.invalidateQueries();
      setBrouillon({ cle: null, valeurs: null });
      setBrouillonBaremes({ cle: null, valeurs: null });
      setMessage({ type: "ok", texte: t("Configuration enregistrée par le serveur.") });
    },
    onError: (e) => {
      const d = e.response?.data;
      const texte = e.response?.status === 409 && d
        ? Object.values(d).join(" ")
        : extractApiError(e);
      setMessage({ type: "erreur", texte });
    },
  });

  const choisirBareme = (cycle, b) => {
    setMessage({ type: "", texte: "" });
    setBrouillonBaremes({ cle: annee, valeurs: { ...(baremes || {}), [cycle]: b } });
  };

  const choisir = (code, n) => {
    setMessage({ type: "", texte: "" });
    setBrouillon({ cle: annee, valeurs: { ...(valeurs || {}), [code]: n } });
  };

  return (
    <Modal open={open} onClose={onClose} title={t("Configuration des bulletins")} size="md">
      <div className="space-y-4" data-testid="configuration-bulletins">
        {isAllAcademies ? (
          <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-sm text-amber-800">
            {t("Sélectionnez d'abord une académie : la configuration des bulletins est propre à chaque académie et à chaque année.")}
          </div>
        ) : (
          <>
            {activeAcademy?.name && (
              <p className="text-xs text-slate-500">{t("Académie")} : <strong>{activeAcademy.name}</strong></p>
            )}
            <div>
              <label className="label" htmlFor="cfg-annee">{t("Année scolaire")}</label>
              <select id="cfg-annee" className="input" value={annee}
                onChange={(e) => { setYearId(e.target.value); setMessage({ type: "", texte: "" }); }}>
                {years.map((y) => <option key={y.id} value={y.id}>{y.name}{y.is_current ? " ✓" : ""}</option>)}
              </select>
            </div>
            <p className="text-sm text-slate-600">
              {t("Nombre de bulletins de chaque trimestre. La moyenne du trimestre est la moyenne des bulletins qui ont des notes ; la moyenne annuelle est la moyenne des trimestres.")}
            </p>
            {configQuery.isError && (
              <div className="bg-danger-50 border border-danger-200 rounded-xl p-3 text-sm text-danger" role="alert">
                {extractApiError(configQuery.error)}
              </div>
            )}
            {valeurs && (
              <div className="divide-y border rounded-xl">
                {TRIMESTRES.map(({ code, label }) => {
                  const verrou = config?.verrous?.[code];
                  return (
                    <fieldset key={code} className="p-3 flex flex-wrap items-center gap-x-4 gap-y-2 min-w-0">
                      <legend className="sr-only">{t(label)}</legend>
                      <span className="font-medium text-slate-800 w-28 shrink-0">{t(label)}</span>
                      {[1, 2].map((n) => {
                        const bloque = n === 1 && config?.trimestres?.[code] === 2 && Boolean(verrou);
                        return (
                          <label key={n} className={`flex items-center gap-2 text-sm ${bloque ? "text-slate-400" : "text-slate-700"}`}>
                            <input type="radio" name={`cfg-${code}`} value={n} checked={valeurs[code] === n}
                              disabled={bloque || enregistrer.isPending} onChange={() => choisir(code, n)}
                              data-testid={`cfg-${code}-${n}`} />
                            {n === 1 ? t("1 bulletin") : t("2 bulletins")}
                          </label>
                        );
                      })}
                      {verrou && config?.trimestres?.[code] === 2 && (
                        <p className="basis-full text-xs text-slate-500 flex items-start gap-1 break-words">
                          <Lock className="w-3 h-3 mt-0.5 shrink-0" aria-hidden="true" />
                          <span>{t("Retour à 1 bulletin impossible : {raison}.", { raison: verrou })}</span>
                        </p>
                      )}
                    </fieldset>
                  );
                })}
              </div>
            )}
            {baremes && baremesServeur && (
              <section className="space-y-2" data-testid="cfg-bareme" aria-labelledby="cfg-bareme-titre">
                <h3 id="cfg-bareme-titre" className="font-semibold text-slate-800 text-sm">{t("Barème des notes")}</h3>
                <p className="text-sm text-slate-600">
                  {t("Sur 20 par défaut pour tous les niveaux. La maternelle et le primaire peuvent être notés sur 10 : la saisie, les moyennes, les bulletins et les tableaux de bord de ces classes passent alors sur 10. Les notes restent enregistrées sur 20 : aucune valeur n'est modifiée, et revenir sur 20 rétablit l'affichage sur 20.")}
                </p>
                <div className="divide-y border rounded-xl">
                  {CYCLES_BAREME.map(({ code, label }) => {
                    const info = baremesServeur[code] || {};
                    const modifiable = Boolean(info.modifiable);
                    return (
                      <fieldset key={code} className="p-3 flex flex-wrap items-center gap-x-4 gap-y-2 min-w-0">
                        <legend className="sr-only">{t(label)}</legend>
                        <span className="font-medium text-slate-800 w-28 shrink-0">{t(label)}</span>
                        {(modifiable ? [20, 10] : [20]).map((b) => (
                          <label key={b} className="flex items-center gap-2 text-sm text-slate-700">
                            <input type="radio" name={`cfg-bareme-${code}`} value={b} checked={(baremes[code] ?? 20) === b}
                              disabled={!modifiable || enregistrer.isPending} onChange={() => choisirBareme(code, b)}
                              data-testid={`cfg-bareme-${code}-${b}`} />
                            {t("Sur {b}", { b })}
                          </label>
                        ))}
                        {!modifiable && <span className="text-xs text-slate-500">{t("Obligatoirement sur 20")}</span>}
                        <p className="basis-full text-xs text-slate-500 break-words" data-testid={`cfg-bareme-classes-${code}`}>
                          {info.classes?.length
                            ? t("Classes concernées : {liste}", { liste: info.classes.join(", ") })
                            : t("Aucune classe de ce cycle cette année.")}
                        </p>
                      </fieldset>
                    );
                  })}
                </div>
                {baremeModifie && (
                  <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-2" data-testid="cfg-bareme-consequence">
                    {t("Après enregistrement, les bulletins PDF déjà produits pour ces classes seront signalés « PDF à régénérer ». Ils ne sont jamais remplacés automatiquement, et chaque régénération conserve l'ancienne version.")}
                  </p>
                )}
                {config?.bulletins_a_regenerer > 0 && (
                  <p className="text-xs text-amber-800" data-testid="cfg-bulletins-a-regenerer">
                    {t("{n} bulletin(s) PDF de cette année ne sont pas dans le barème actif : à régénérer.", { n: config.bulletins_a_regenerer })}
                  </p>
                )}
              </section>
            )}
            {config && !config.enregistree && (
              <p className="text-xs text-slate-500">{t("Configuration par défaut de l'académie (pas encore enregistrée pour cette année).")}</p>
            )}
            {message.texte && (
              <div role={message.type === "erreur" ? "alert" : "status"} data-testid="cfg-message"
                className={`rounded-xl p-3 text-sm border ${message.type === "erreur"
                  ? "bg-danger-50 border-danger-200 text-danger" : "bg-success-50 border-success-200 text-success-800"}`}>
                {message.texte}
              </div>
            )}
          </>
        )}
        <div className="flex flex-wrap gap-2 justify-end pt-2 border-t">
          <button type="button" className="btn-secondary" onClick={onClose}>{t("Fermer")}</button>
          {!isAllAcademies && (
            <button type="button" className="btn-primary flex items-center gap-2" data-testid="cfg-enregistrer"
              disabled={!modifie || enregistrer.isPending} onClick={() => enregistrer.mutate()}>
              <Save className="w-4 h-4" />{enregistrer.isPending ? t("Enregistrement…") : t("Enregistrer")}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
