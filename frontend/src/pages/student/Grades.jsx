/**
 * StudentGrades — v20 CORRIGÉ
 *
 * Corrections :
 *  - CRITIQUE: useQuery ne peut pas être appelé dans .map() (violation Rules of Hooks)
 *    → remplacé par une seule requête "averages" qui récupère les 3 périodes
 *  - currentYear est maintenant défini AVANT d'être utilisé dans les autres queries
 *  - Affiche note_type par note
 *  - Affiche la moyenne par matière (via endpoint averages with by_subject)
 */
import { useState } from "react";
import { rattachementCourt } from "../../utils/bulletins";
import { useQuery } from "@tanstack/react-query";
import { gradesAPI, schoolsAPI } from "../../api";
import PageHeader from "../../components/ui/PageHeader";
import DataTable from "../../components/ui/DataTable";
import { RadarChart, PolarGrid, PolarAngleAxis, Radar, ResponsiveContainer, Tooltip } from "recharts";
import { BLEU, useAnimation } from "../../theme/graphiques";
import DetailBulletins from "../../components/grades/DetailBulletins";
import { t } from "../../i18n";
import MentionProvisoire from "../../components/ui/MentionProvisoire";
import { formatNote, lireBareme, niveauNote } from "../../utils/bareme";

const NOTE_TYPE_BADGE = {
  devoir:        "bg-primary-50 text-primary",
  interrogation: "bg-purple-50 text-secondary-600",
  controle:      "bg-primary-50 text-primary",
  examen:        "bg-orange-50 text-orange-600",
  tp:            "bg-teal-50 text-teal-600",
  autre:         "bg-slate-50 text-slate-500",
};

export default function StudentGrades() {
  const [period, setPeriod] = useState("");
  const anim = useAnimation();

  // 1. Récupérer l'année courante EN PREMIER
  const { data: yearsData } = useQuery({ queryKey: ["years"], queryFn: schoolsAPI.years });
  const years       = yearsData?.data?.results || yearsData?.data || [];
  const currentYear = years.find(y => y.is_current);

  // 2. Notes de l'élève (filtrées par période et année courante si disponible)
  const { data, isLoading } = useQuery({
    queryKey: ["student-grades", period, currentYear?.id],
    queryFn: () => gradesAPI.list({
      ...(period ? { period } : {}),
      ...(currentYear ? { school_year: currentYear.id } : {}),
    }),
    enabled: !!currentYear,
  });
  const grades = data?.data?.results || data?.data || [];

  // 3. Moyennes trimestrielles — UNE requête par période (pas dans .map() !)
  const { data: avgT1 } = useQuery({
    queryKey: ["student-avg", "T1", currentYear?.id],
    queryFn:  () => gradesAPI.averages({ period: "T1", school_year: currentYear?.id }),
    enabled:  !!currentYear?.id,
  });
  const { data: avgT2 } = useQuery({
    queryKey: ["student-avg", "T2", currentYear?.id],
    queryFn:  () => gradesAPI.averages({ period: "T2", school_year: currentYear?.id }),
    enabled:  !!currentYear?.id,
  });
  const { data: avgT3 } = useQuery({
    queryKey: ["student-avg", "T3", currentYear?.id],
    queryFn:  () => gradesAPI.averages({ period: "T3", school_year: currentYear?.id }),
    enabled:  !!currentYear?.id,
  });

  // Moyenne annuelle (BUG N°3) — calculée côté serveur (moyenne des
  // trimestres effectivement notés)
  const { data: avgAnnual } = useQuery({
    queryKey: ["student-avg", "annual", currentYear?.id],
    queryFn:  () => gradesAPI.averages({ period: "annual", school_year: currentYear?.id }),
    enabled:  !!currentYear?.id,
  });

  const avgByPeriod = [
    { period: "T1", avg: avgT1?.data?.average ?? null, bulletins: avgT1?.data?.bulletins, etat: avgT1?.data },
    { period: "T2", avg: avgT2?.data?.average ?? null, bulletins: avgT2?.data?.bulletins, etat: avgT2?.data },
    { period: "T3", avg: avgT3?.data?.average ?? null, bulletins: avgT3?.data?.bulletins, etat: avgT3?.data },
    { period: "Année", avg: avgAnnual?.data?.average ?? null, etat: avgAnnual?.data },
  ];

  // 4. Radar — moyennes par matière sur la période sélectionnée
  const { data: radarData_ } = useQuery({
    queryKey: ["student-radar", period, currentYear?.id],
    queryFn:  () => gradesAPI.averages({ period: period || "T1", school_year: currentYear?.id }),
    enabled:  !!currentYear?.id,
  });
  const bySubject = radarData_?.data?.by_subject || {};
  // Libellé d'axe court (le nom complet reste dans l'infobulle) : un nom long sortait
  // du graphique sur téléphone (« athematics », « Social Studi »).
  const radarData = Object.values(bySubject).map(s => ({
    subject: s.name.length > 9 ? `${s.name.slice(0, 8)}…` : s.name,
    nom:     s.name,
    note:    parseFloat(s.average) || 0,
  }));

  // Barème renvoyé par le serveur (20 par défaut) : valeurs déjà restituées dedans.
  const bareme = lireBareme(avgAnnual?.data, avgT1?.data);
  const nc = (v, b = bareme) => ({ bon: "text-success font-bold", moyen: "text-amber-600 font-medium" })[niveauNote(v, b)] || "text-danger font-medium";

  // Le numéro du bulletin n'est affiché que pour un trimestre qui en a deux.

  const cols = [
    { key: "subject", label: t("Matière"),      accessor: "subject_name" },
    { key: "coeff",   label: t("Coeff"),         accessor: "subject_coefficient" },
    { key: "period",  label: t("Période"),       render: r => <span className="whitespace-nowrap">{rattachementCourt(r.period, r.bulletin)}</span> },
    {
      key: "note_type", label: t("Type"),
      render: r => (
        <span className={`px-2 py-0.5 rounded-lg text-xs font-medium ${NOTE_TYPE_BADGE[r.note_type] || ""}`}>
          {r.note_type_label || r.note_type || "-"}
        </span>
      ),
    },
    { key: "value",   label: t("Note"),         render: r => <span className={nc(r.value, r.bareme)}>{formatNote(r.value, r.bareme)}</span> },
    { key: "appr",    label: t("Appréciation"), accessor: "appreciation", render: r => r.appreciation ? t(r.appreciation) : "-" },
  ];

  return (
    <div className="space-y-6">
      <PageHeader title={t("Mes Notes")} subtitle={t("Résultats par matière et période")} />

      {/* Moyennes trimestrielles + annuelle (calculées côté serveur) */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        {avgByPeriod.map(({ period: p, avg, bulletins: parBulletin, etat }) => (
          <div key={p} className="card text-center">
            <p className="text-xs font-medium text-slate-500 mb-1">{p}</p>
            <p className={`text-2xl font-bold ${avg !== null ? (niveauNote(avg, bareme) !== "faible" ? "text-success" : "text-danger") : "text-slate-300"}`}>
              {formatNote(avg, bareme)}
            </p>
            <DetailBulletins bulletins={parBulletin} className="mt-1" />
            <MentionProvisoire statut={etat?.statut} manquants={etat?.manquants} className="mt-1" />
          </div>
        ))}
      </div>

      {/* Filtre période */}
      <div className="card flex gap-2 items-center">
        <span className="text-sm font-medium text-slate-600">{t("Filtrer :")}</span>
        {["","T1","T2","T3","exam"].map(p => (
          <button key={p} onClick={() => setPeriod(p)}
            className={`px-3 py-1.5 rounded-xl text-xs font-medium transition-all ${period === p ? "bg-primary text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"}`}>
            {p || "Toutes"}
          </button>
        ))}
      </div>

      {/* Radar */}
      {radarData.length > 2 && (
        <div className="card">
          <h3 className="font-semibold text-slate-800 mb-4">{t("Profil de performance")}</h3>
          <ResponsiveContainer width="100%" height={260}>
            <RadarChart data={radarData} outerRadius="52%">
              <PolarGrid stroke="#e2e8f0" />
              <PolarAngleAxis dataKey="subject" tick={{ fontSize: 10 }} />
              <Radar name="Moy. Matière" dataKey="note" stroke={BLEU} fill={BLEU} fillOpacity={0.2} strokeWidth={2} {...anim} />
              <Tooltip formatter={v => [formatNote(v, bareme), "Moy. Matière"]}
                labelFormatter={(l, items) => items?.[0]?.payload?.nom || l} />
            </RadarChart>
          </ResponsiveContainer>
        </div>
      )}

      <div className="card">
        <DataTable columns={cols} data={grades} loading={isLoading} />
      </div>
    </div>
  );
}
