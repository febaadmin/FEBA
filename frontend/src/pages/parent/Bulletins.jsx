import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { bulletinsAPI, schoolsAPI } from "../../api";
import PageHeader from "../../components/ui/PageHeader";
import DataTable from "../../components/ui/DataTable";
import { Download, FileText } from "lucide-react";
import { libellePeriodeBulletin } from "../../utils/bulletins";
import { t } from "../../i18n";
import { formatNote } from "../../utils/bareme";

import { ageColumn } from "../../utils/age";
export default function ParentBulletins() {
  const [selectedYear, setSelectedYear] = useState("");

  // Active year for default filtering
  const { data: yearsData } = useQuery({ queryKey: ["years"], queryFn: schoolsAPI.years });
  const years = yearsData?.data?.results || yearsData?.data || [];
  const activeYear = years.find(y => y.is_current);

  const yearId = selectedYear || activeYear?.id;

  const { data, isLoading } = useQuery({
    queryKey: ["parent-bulletins", yearId],
    queryFn: () => bulletinsAPI.list(yearId ? { school_year: yearId } : {}),
  });
  const bulletins = data?.data?.results || data?.data || [];

  const cols = [
    { key: "student", label: t("Élève"), accessor: "student_name" },
    ageColumn("student_age"),
    { key: "class",   label: t("Classe"), accessor: "student_class" },
    { key: "period",  label: t("Période"), render: r => <span className="whitespace-nowrap">{libellePeriodeBulletin(r, bulletins)}</span> },
    { key: "year",    label: t("Année"), accessor: "school_year_name" },
    { key: "avg",     label: t("Moyenne"), render: r => r.average
        ? <span className="font-bold text-primary">{formatNote(r.average, r.bareme)}</span>
        : "-" },
    { key: "appreciation", label: t("Appréciation"), accessor: "appreciation", render: r => r.appreciation ? t(r.appreciation) : "-" },
    { key: "pdf", label: t("PDF"), accessor: "pdf_url", sortable: false,
      render: r => (r.pdf_url || r.pdf_file)
        ? <a href={r.pdf_url || r.pdf_file} target="_blank" rel="noreferrer"
             className="flex items-center gap-1 text-xs text-primary hover:underline font-medium">
            <Download className="w-3 h-3" />{t("Télécharger")}</a>
        : <span className="text-xs text-slate-400">{t("En cours")}</span>
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader title={t("Bulletins scolaires")} subtitle={t("Bulletins de mes enfants")} />

      {/* Year filter */}
      <div className="card flex gap-3 items-center flex-wrap">
        <span className="text-sm font-medium text-slate-600">{t("Année :")}</span>
        <button onClick={() => setSelectedYear("")}
          className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-all ${!selectedYear ? "bg-primary text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"}`}>
          {activeYear ? activeYear.name : "Active"}
        </button>
        {years.filter(y => !y.is_current).map(y => (
          <button key={y.id} onClick={() => setSelectedYear(String(y.id))}
            className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-all ${selectedYear === String(y.id) ? "bg-primary text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"}`}>
            {y.name}
          </button>
        ))}
      </div>

      {bulletins.length === 0 && !isLoading ? (
        <div className="card text-center py-12 text-slate-400">
          <FileText className="w-12 h-12 mx-auto mb-3 opacity-30" />
          <p>{t("Aucun bulletin disponible pour cette période")}</p>
        </div>
      ) : (
        <div className="card"><DataTable columns={cols} data={bulletins} loading={isLoading} /></div>
      )}
    </div>
  );
}
