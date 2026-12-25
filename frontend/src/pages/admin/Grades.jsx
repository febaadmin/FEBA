import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2, BarChart2, BookOpen, Globe, User, Clock, History, Layers, MessageSquare, Eye } from "lucide-react";
import { Controller } from "react-hook-form";
import { useForm } from "../../utils/useFormulaire";
import toast from "react-hot-toast";
import { gradesAPI, studentsAPI, subjectsAPI, schoolsAPI, classesAPI } from "../../api";
import { celluleCsv } from "../../utils/csv";
// Native CSV export — no external dependency required
function exportCSV(rows, filename) {
  const headers = Object.keys(rows[0] || {});
  const csvLines = [
    headers.join(";"),
    ...rows.map(r => headers.map(h => celluleCsv(r[h])).join(";")),
  ];
  const blob = new Blob(["\uFEFF" + csvLines.join("\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a"); a.href = url; a.download = filename;
  document.body.appendChild(a); a.click();
  document.body.removeChild(a); URL.revokeObjectURL(url);
}
import PageHeader from "../../components/ui/PageHeader";
// DataTable replaced by custom row-click table in list view
import Modal from "../../components/ui/Modal";
import SearchableSelect from "../../components/ui/SearchableSelect";
import BulkGradeModal from "../../components/grades/BulkGradeModal";
import BulletinCommentManager from "../../components/bulletins/BulletinCommentManager";
import BulletinPreviewDialog from "../../components/bulletins/BulletinPreviewDialog";
import { extractApiError } from "../../utils/errors";
import { isValidGrade, gradePayloadValue } from "../../utils/gradeInput";
import { formatNote } from "../../utils/bareme";
import useBaremeEleve from "../../hooks/useBaremeEleve";
import { t, dateLocale } from "../../i18n";
import AcademyBadge from "../../components/AcademyBadge";
import { useAcademy } from "../../context/AcademyContext";
import { useSchoolYearScope } from "../../hooks/useSchoolYearScope";
import { useConfigurationBulletins } from "../../hooks/useConfigurationBulletins";
import ChoixBulletin from "../../components/bulletins/ChoixBulletin";
import ChampBulletinRattachement from "../../components/bulletins/ChampBulletinRattachement";
import { rattachementCourt, deplacementBulletin } from "../../utils/bulletins";

import { ageText, studentOptionLabel } from "../../utils/age";
import MentionProvisoire from "../../components/ui/MentionProvisoire";
const PERIODS = [
  { value: "T1", label: "Trimestre 1" },
  { value: "T2", label: "Trimestre 2" },
  { value: "T3", label: "Trimestre 3" },
  { value: "annual", label: "Annuel" },
];

const NOTE_TYPES = [
  { value: "devoir", label: "Devoir" },
  { value: "interrogation", label: "Interrogation / Devoir de classe" },
  { value: "controle", label: "Contrôle" },
  { value: "examen", label: "Examen / Évaluation" },
  { value: "tp", label: "Travaux Pratiques" },
  { value: "autre", label: "Autre" },
];

const LETTER_COLORS = {
  "A+": "bg-emerald-100 text-emerald-800", A: "bg-emerald-100 text-emerald-700",
  "A-": "bg-green-100 text-green-700", "B+": "bg-primary-100 text-primary-700",
  B: "bg-primary-100 text-primary", "B-": "bg-sky-100 text-sky-700",
  "C+": "bg-yellow-100 text-yellow-700", C: "bg-yellow-100 text-yellow-600",
  "C-": "bg-orange-100 text-orange-600", "D+": "bg-orange-100 text-orange-700",
  D: "bg-red-100 text-red-500", "D-": "bg-red-100 text-red-600",
  F: "bg-red-200 text-red-800",
};

function LetterBadge({ letter }) {
  if (!letter) return <span className="text-gray-400">-</span>;
  const cls = LETTER_COLORS[letter] || "bg-gray-100 text-gray-700";
  return <span className={`inline-block px-2 py-0.5 rounded-full text-xs font-bold ${cls}`}>{letter}</span>;
}

export default function AdminGrades() {
  const { isAllAcademies, activeAcademy } = useAcademy();
  // Programme monolingue (français ou anglais uniquement) : pas de moyenne
  // bilingue 60/40 — l'onglet « Bilingue » n'aurait que des cases vides.
  const monolingualCurriculum = ["french_only", "english_only"].includes(activeAcademy?.curriculum_language_mode);
  const qc = useQueryClient();
  const [view, setView] = useState("list"); // "list" | "summary" | "bilingual" | "deleted" | "allhistory"
  const [addOpen, setAddOpen] = useState(false);
  // Commentaire du directeur imprimé sur le bulletin — distinct du
  // commentaire d'une note (champ « comment » de la note).
  const [bulletinCommentOpen, setBulletinCommentOpen] = useState(false);
  const [bulletinCommentKey, setBulletinCommentKey] = useState(0);
  const [bulletinPreviewOpen, setBulletinPreviewOpen] = useState(false);
  const [bulletinPreviewKey, setBulletinPreviewKey] = useState(0);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [editItem, setEditItem] = useState(null);
  const [histItem, setHistItem] = useState(null);
  const [deleteConfirm, setDeleteConfirm] = useState(null);
  const [selectedRow, setSelectedRow] = useState(null); // Row-click selection
  const [bulkSelected, setBulkSelected] = useState(new Set()); // Bulk checkbox selection
  const [selectedStudent, setSelectedStudent] = useState(null);
  const [selectedPeriod, setSelectedPeriod] = useState("T1");
  // Bulletin du trimestre consulté ("" = trimestre entier) et filtre de la liste.
  const [selectedBulletin, setSelectedBulletin] = useState("");
  const [filterBulletin, setFilterBulletin] = useState("");
  const [filterClass, setFilterClass] = useState("");
  const [filterPeriod, setFilterPeriod] = useState("");
  const [filterYear, setFilterYear] = useState("");
  // Pagination
  const [gradePage, setGradePage] = useState(1);
  const GRADES_PER_PAGE = 20;

  const { register, handleSubmit, reset, control, setValue, watch } = useForm({ defaultValues: { bulletin: 1 } });
  const periodeSaisie = watch("period");
  const bulletinSaisi = Number(watch("bulletin")) || 1;
  // Barème de l'élève choisi (20 par défaut) : la note est saisie dans ce barème, le
  // serveur la ramène sur 20. En modification : le barème renvoyé avec la note.
  const baremeEleve = useBaremeEleve(watch("student"), watch("school_year"));

  // CSV export (native, no dependency)
  const exportDeletedCSV = () => {
    const rows = deletedGrades.map(g => ({
      "Académie":       g.academy_short_name || g.academy_name || "Sans académie",
      "Élève":          g.student_name || "",
      "Matricule":      g.student_matricule || "",
      "Classe":         g.student_class || "",
      "Matière":        g.subject_name || "",
      "Catégorie":      g.note_type_display || g.note_type || "",
      "Note":           parseFloat(g.value || 0).toFixed(2),
      "Lettre":         g.letter || "",
      "Période":        g.period || "",
      "Bulletin":       ["T1", "T2", "T3"].includes(g.period) ? (g.bulletin ?? "") : "",
      "Commentaire":    g.comment || "",
      "Justification":  g.deleted_justification || "",
      "Supprimé par":   g.deleted_by_name || "",
      "Date suppression": g.deleted_at ? new Date(g.deleted_at).toLocaleDateString(dateLocale()) : "",
      "Année":          g.school_year_name || "",
    }));
    exportCSV(rows, `notes_supprimees_${new Date().toISOString().slice(0,10)}.csv`);
  };

  const exportExcel = () => {
    const rows = grades.map(r => ({
      // P2 : une moyenne exportée hors académie n'est pas interprétable.
      "Académie":      r.academy_short_name || r.academy_name || "Sans académie",
      "Élève":         r.student_name || "",
      "Matricule":     r.student_matricule || "",
      "Classe":        r.student_class || "",
      "Matière":       r.subject_name || "",
      "Période":       r.period || "",
      "Bulletin":      ["T1", "T2", "T3"].includes(r.period) ? (r.bulletin ?? "") : "",
      "Type":          r.note_type_display || r.note_type || "",
      "Note":          parseFloat(r.value || 0).toFixed(2),
      "Lettre":        r.letter || "",
      "Commentaire":   r.comment || "",
      "Année":         r.school_year_name || "",
      "Date saisie":   r.created_at ? new Date(r.created_at).toLocaleDateString(dateLocale()) : "",
    }));
    const fileName = `notes_${filterYear || "toutes"}_${filterPeriod || "toutes"}_${new Date().toISOString().slice(0,10)}.csv`;
    exportCSV(rows, fileName);
  };

  const { data: yearsData } = useQuery({ queryKey: ["years"], queryFn: schoolsAPI.years });
  const { data: studData } = useQuery({ queryKey: ["students-all"], queryFn: () => studentsAPI.list() });
  const { data: subData } = useQuery({ queryKey: ["subjects"], queryFn: () => subjectsAPI.list() });
  // FIX v34 : les classes suivent l'année sélectionnée dans les filtres
  // (sans sélection → année active, par défaut backend). Plus de doublons inter-années.
  const { data: classData } = useQuery({
    queryKey: ["classes", filterYear],
    queryFn: () => classesAPI.list(filterYear ? { school_year: filterYear } : {}),
  });

  const years      = yearsData?.data?.results  || yearsData?.data  || [];
  // P2 : en mode « Toutes les Académies », aucune année ne peut
  // représenter les deux académies — voir useSchoolYearScope.
  const { currentYear: currentYear, yearLabel } = useSchoolYearScope(years);
  // Bulletins de chaque trimestre : configuration de l'année consultée (serveur).
  const configBulletins = useConfigurationBulletins(filterYear || currentYear?.id);
  const deuxBulletins = (periode) => configBulletins.numeros(periode).length > 1;
  const students   = studData?.data?.results   || studData?.data   || [];
  const subjects   = subData?.data?.results    || subData?.data    || [];
  const classes    = classData?.data?.results  || classData?.data  || [];

  // NOUVEAUX filtres combinés
  const [filterStudent,  setFilterStudent]  = useState("");
  const [filterSubject,  setFilterSubject]  = useState("");
  const [filterLanguage, setFilterLanguage] = useState(""); // "fr" | "en" | ""

  const gradesParams = {
    ...(filterClass    && { student__current_class: filterClass }),
    ...(filterPeriod   && { period: filterPeriod }),
    ...(filterPeriod && filterBulletin && { bulletin: filterBulletin }),
    ...(filterYear     && { school_year: filterYear }),
    ...(!filterYear && currentYear && { school_year: currentYear.id }),
    // Filtres additionnels
    ...(filterStudent  && { student: filterStudent }),
    ...(filterSubject  && { subject: filterSubject }),
  };

  const { data: gradesData, isLoading, refetch } = useQuery({
    queryKey: ["grades", gradesParams],
    queryFn: () => gradesAPI.list(gradesParams),
  });

  const { data: summaryData, isLoading: summaryLoading, isError: summaryError } = useQuery({
    queryKey: ["grade-summary", selectedStudent, selectedPeriod, selectedBulletin, filterYear],
    queryFn: () => gradesAPI.studentSummary(selectedStudent, {
      period: selectedPeriod,
      ...(selectedBulletin && ["T1", "T2", "T3"].includes(selectedPeriod) && { bulletin: selectedBulletin }),
      school_year: filterYear || currentYear?.id,
    }),
    enabled: !!(view === "summary" && selectedStudent),
    retry: 1,
  });

  const { data: bilingualData, isLoading: bilingualLoading, isError: bilingualError } = useQuery({
    queryKey: ["grade-bilingual", selectedStudent, selectedPeriod, selectedBulletin, filterYear],
    queryFn: () => gradesAPI.bilingual({
      student: selectedStudent,
      period: selectedPeriod,
      ...(selectedBulletin && ["T1", "T2", "T3"].includes(selectedPeriod) && { bulletin: selectedBulletin }),
      school_year: filterYear || currentYear?.id,
    }),
    enabled: !!(view === "bilingual" && selectedStudent),
    retry: 1,
  });

  // FIX v20: Notes supprimées
  const { data: deletedData, isLoading: deletedLoading } = useQuery({
    queryKey: ["grades-deleted"],
    queryFn: () => gradesAPI.listDeleted(),
    enabled: view === "deleted",
  });

  const gradesRaw = gradesData?.data?.results || gradesData?.data || [];
  // Filtre côté client par langue de matière (FR/EN)
  const grades = filterLanguage
    ? gradesRaw.filter(g => (g.subject_language || g.language || "fr") === filterLanguage)
    : gradesRaw;
  const summary = summaryData?.data;
  const bilingual = bilingualData?.data;
  const deletedGrades = deletedData?.data?.results || deletedData?.data || [];

  // Historique global — v28
  const [histFilterStudent, setHistFilterStudent] = useState("");
  const [histFilterYear,    setHistFilterYear]    = useState("");
  const { data: allHistData, isLoading: allHistLoading } = useQuery({
    queryKey: ["grade-all-history", histFilterStudent, histFilterYear],
    queryFn: () => gradesAPI.allHistory({
      ...(histFilterStudent && { student: histFilterStudent }),
      ...(histFilterYear && { school_year: histFilterYear }),
      limit: 200,
    }),
    enabled: view === "allhistory",
  });
  const allHistRows = allHistData?.data?.results || [];

  const studentOpts = students.map(s => ({ value: s.id, label: studentOptionLabel(s) }));
  const subjectOpts = subjects.map(s => ({ value: s.id, label: `${s.name}${s.language ? ` (${s.language.toUpperCase()})` : ""}` }));
  // Saisie groupée : élèves avec identifiant de classe + options de classe.
  const bulkStudentOpts = students.map(s => ({
    value: s.id, label: studentOptionLabel(s),
    classId: s.current_class ?? s.class_id ?? "",
  }));
  const classOpts = classes.map(c => ({ value: c.id, label: c.name }));

  const restoreMut = useMutation({
    mutationFn: (id) => gradesAPI.restore(id),
    onSuccess: () => { toast.success(t("Note restaurée !")); qc.invalidateQueries({ queryKey: ["grades"] }); qc.invalidateQueries({ queryKey: ["grades-deleted"] }); },
    onError: (e) => toast.error(extractApiError(e)),
  });

  const addMut = useMutation({
    mutationFn: (d) => gradesAPI.create(d),
    onSuccess: () => { toast.success(t("Note ajoutée !")); setAddOpen(false); reset(); qc.invalidateQueries({ queryKey: ["grades"] }); qc.invalidateQueries({ queryKey: ["grades-deleted"] }); },
    onError: (e) => toast.error(extractApiError(e)),
  });

  const editMut = useMutation({
    mutationFn: ({ id, data }) => gradesAPI.update(id, data),
    onSuccess: (res) => {
      toast.success(t("Note modifiée !")); setAddOpen(false); setEditItem(null); reset();
      // Le panneau « Détail de la note » affiche la note renvoyée par le serveur (nouveau bulletin).
      const maj = res?.data;
      if (maj?.id) setSelectedRow((prev) => (prev && prev.id === maj.id ? { ...prev, ...maj } : prev));
      // Tout ce qui est calculé à partir des notes : liste, résumé, bilingue, historiques, bulletins.
      for (const cle of ["grades", "grades-deleted", "grade-summary", "grade-bilingual", "grade-history", "grade-all-history", "bulletins"]) {
        qc.invalidateQueries({ queryKey: [cle] });
      }
    },
    onError: (e) => toast.error(extractApiError(e)),
  });

  const delMut = useMutation({
    mutationFn: ({ id, justification }) => gradesAPI.delete(id, justification),
    onSuccess: () => {
      toast.success(t("Note supprimée"));
      // FIX v33 : nettoyage complet de l'état après suppression —
      // le panneau "Détail de la note" et l'historique référencaient
      // encore la note supprimée (erreurs 404 "ressource introuvable").
      setDeleteConfirm(null);
      setSelectedRow(null);
      setHistItem(null);
      qc.invalidateQueries({ queryKey: ["grades"] });
      qc.invalidateQueries({ queryKey: ["grades-deleted"] });
    },
    onError: (e) => toast.error(extractApiError(e)),
  });

  const bulkDelMut = useMutation({
    mutationFn: (ids) => gradesAPI.bulkDelete(ids),
    onSuccess: (data) => { toast.success(t("{n} note(s) supprimée(s) : visibles dans l'onglet Supprimées.", { n: data?.data?.deleted || "" })); setBulkSelected(new Set()); setSelectedRow(null); setHistItem(null); qc.invalidateQueries({ queryKey: ["grades"] }); qc.invalidateQueries({ queryKey: ["grades-deleted"] }); },
    onError: (e) => toast.error(extractApiError(e)),
  });

  const { data: histData } = useQuery({
    queryKey: ["grade-history", histItem?.id],
    queryFn: () => gradesAPI.history(histItem.id),
    enabled: !!histItem?.id,
  });
  const historyEntries = histData?.data || [];

  const baremeSaisie = editItem ? (Number(editItem.bareme) === 10 ? 10 : 20) : baremeEleve;

  const onSubmit = (d) => {
    const payload = {
      ...d,
      school_year: d.school_year || currentYear?.id,
      // V7 : note normalisée sans altération (« 10 » reste « 10 »).
      value: gradePayloadValue(d.value, baremeSaisie),
      // Bulletin du trimestre (1 ou 2) ; examen : 1. Le serveur refuse un bulletin non activé.
      bulletin: configBulletins.numeros(d.period).includes(Number(d.bulletin)) ? Number(d.bulletin) : 1,
      // V8 : poids d'évaluation toujours 1 (imposé aussi côté backend).
      note_coefficient: 1,
    };
    if (editItem) {
      // Modification : seuls les champs modifiables sont envoyés (mise à jour partielle).
      // Élève, matière, trimestre et année ne changent pas ; le bulletin est celui choisi
      // dans « Bulletin de rattachement », sans repli silencieux (le serveur le vérifie).
      const modif = { value: payload.value, note_type: d.note_type, comment: d.comment ?? "", justification: d.justification || "" };
      if (["T1", "T2", "T3"].includes(editItem.period)) modif.bulletin = Number(d.bulletin) || Number(editItem.bulletin) || 1;
      editMut.mutate({ id: editItem.id, data: modif });
    } else {
      addMut.mutate(payload);
    }
  };

  const cols = [
    { key: "student", label: t("Élève"),   render: r => r.student_name || r.student },
    { key: "class",   label: t("Classe"),  render: r => r.student_class || r.class_name || "-" },
    { key: "subject", label: t("Matière"), render: r => r.subject_name || r.subject },
    { key: "period",  label: t("Période"), accessor: "period" },
    { key: "type",    label: t("Type"),    render: r => r.note_type_display || r.note_type },
    { key: "value", label: t("Note"), render: r => (
      <div className="flex items-center gap-2">
        <span className="font-semibold">{formatNote(r.value, r.bareme)}</span>
        <LetterBadge letter={r.letter} />
      </div>
    )},
    { key: "year", label: t("Année"), render: r => r.school_year_name || r.school_year },
    { key: "actions", label: "", render: r => (
      <div className="flex items-center gap-1">
        <button title={t("Modifier")} onClick={() => { setEditItem(r); reset({ student: r.student_id || r.student, subject: r.subject_id || r.subject, period: r.period, bulletin: r.bulletin || 1, value: r.value, note_type: r.note_type, comment: r.comment, school_year: r.school_year_id || r.school_year || currentYear?.id, justification: "" }); setAddOpen(true); }}
          className="p-1.5 rounded-lg hover:bg-blue-50 text-slate-400 hover:text-blue-600">
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.232 5.232l3.536 3.536M9 13l6.768-6.768a2 2 0 012.828 2.828L11.828 15.828a2 2 0 01-.707.414l-3.535.707.707-3.536A2 2 0 019 13z" /></svg>
        </button>
        <button title={t("Historique")} onClick={() => setHistItem(r)}
          className="p-1.5 rounded-lg hover:bg-amber-50 text-slate-400 hover:text-amber-600">
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
        </button>
        <button title={t("Supprimer")} onClick={() => setDeleteConfirm(r)}
          className="p-1.5 rounded-lg hover:bg-red-50 text-slate-400 hover:text-red-600">
          <Trash2 className="w-4 h-4" />
        </button>
      </div>
    )},
  ];

  return (
    <div className="space-y-6">
      <PageHeader title={t("Notes")} subtitle={t("Gestion des notes : {y}", { y: currentYear?.name || "" })}
        action={
          <div className="flex gap-2 flex-wrap">
            {view === "list" && grades.length > 0 && (
              <button onClick={exportExcel}
                className="btn-secondary flex items-center gap-2 text-sm">
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>
                Excel / CSV ({grades.length})
              </button>
            )}
            <button onClick={() => { setBulletinPreviewKey((k) => k + 1); setBulletinPreviewOpen(true); }}
              className="btn-secondary flex items-center gap-2"><Eye className="w-4 h-4" />{t("Aperçu du bulletin")}</button>
            <button onClick={() => { setBulletinCommentKey((k) => k + 1); setBulletinCommentOpen(true); }}
              className="btn-secondary flex items-center gap-2"><MessageSquare className="w-4 h-4" />{t("Commentaires des bulletins")}</button>
            <button onClick={() => setBulkOpen(true)}
              className="btn-secondary flex items-center gap-2"><Layers className="w-4 h-4" />{t("Saisie groupée")}</button>
            <button onClick={() => { reset({ school_year: currentYear?.id || "", period: "T1", bulletin: 1 }); setAddOpen(true); }}
              className="btn-primary flex items-center gap-2"><Plus className="w-4 h-4" />{t("Ajouter une note")}</button>
          </div>
        }
      />

      <BulletinPreviewDialog key={`p${bulletinPreviewKey}`} open={bulletinPreviewOpen}
        onClose={() => setBulletinPreviewOpen(false)} initial={{ yearId: currentYear?.id }} />
      <BulletinCommentManager key={bulletinCommentKey} open={bulletinCommentOpen} onClose={() => setBulletinCommentOpen(false)}
        initial={{ yearId: currentYear?.id }} />

      <BulkGradeModal
        open={bulkOpen}
        onClose={() => setBulkOpen(false)}
        onSaved={() => { qc.invalidateQueries({ queryKey: ["grades"] }); qc.invalidateQueries({ queryKey: ["grades-deleted"] }); }}
        studentOptions={bulkStudentOpts}
        subjectOptions={subjectOpts}
        classOptions={classOpts}
        schoolYearId={filterYear || currentYear?.id}
        periodDefault={filterPeriod && filterPeriod !== "all" ? filterPeriod : "T1"}
        bulletinDefault={Number(filterBulletin) || 1}
      />

      {/* View tabs — FIX BUG N°9 (responsive) : la barre passait sous les
          filtres et se déformait sur petit écran ; les onglets passent
          désormais à la ligne proprement (flex-wrap) et les libellés ne
          se cassent plus (whitespace-nowrap). */}
      <div className="flex flex-wrap gap-1 bg-gray-100 rounded-xl p-1 w-fit max-w-full">
        {[
          { key: "list", label: t("Liste"), icon: BookOpen },
          { key: "summary", label: t("Résumé par élève"), icon: User },
          !monolingualCurriculum && { key: "bilingual", label: t("Bilingue"), icon: Globe },
          { key: "deleted", label: t("Supprimées"), icon: Trash2 },
          { key: "allhistory", label: t("Historique"), icon: History },
        ].filter(Boolean).map(({ key, label, icon: Icon }) => (
          <button key={key} onClick={() => setView(key)}
            className={`flex items-center gap-1.5 px-3 sm:px-4 py-2 rounded-lg text-sm font-medium whitespace-nowrap transition ${view === key ? "bg-white shadow text-primary-700" : "text-gray-600 hover:text-gray-800"}`}>
            <Icon className="w-4 h-4 shrink-0" />{label}
          </button>
        ))}
      </div>

      {/* Filters */}
      <div className="flex flex-wrap gap-3 bg-white rounded-xl border border-gray-200 p-4">
        {view !== "summary" && (
          <select value={filterYear} onChange={e => setFilterYear(e.target.value)}
            className="border border-gray-200 rounded-lg px-3 py-2 text-sm">
            <option value="">{t("Année scolaire")}</option>
            {years.map(y => <option key={y.id} value={y.id}>{yearLabel(y)}{y.is_current ? " ★" : ""}</option>)}
          </select>
        )}
        {view === "list" && (
          <select value={filterPeriod} onChange={e => setFilterPeriod(e.target.value)}
            className="border border-gray-200 rounded-lg px-3 py-2 text-sm">
            <option value="">{t("Toutes périodes")}</option>
            {PERIODS.map(p => <option key={p.value} value={p.value}>{t(p.label)}</option>)}
          </select>
        )}
        {view === "list" && deuxBulletins(filterPeriod) && (
          <ChoixBulletin periode={filterPeriod} numeros={configBulletins.numeros} value={filterBulletin} toutes
            onChange={setFilterBulletin} testid="filtre-bulletin" className="border border-gray-200 rounded-lg px-3 py-2 text-sm" />
        )}
        {view === "list" && (
          <select value={filterClass} onChange={e => setFilterClass(e.target.value)}
            className="border border-gray-200 rounded-lg px-3 py-2 text-sm">
            <option value="">{t("Toutes classes")}</option>
            {classes.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        )}
        {/* NOUVEAU : filtre élève */}
        {view === "list" && (
          <div className="min-w-48">
            <select value={filterStudent} onChange={e => setFilterStudent(e.target.value)} data-testid="filtre-eleve"
              className="border border-gray-200 rounded-lg px-3 py-2 text-sm w-full">
              <option value="">{t("Tous les élèves")}</option>
              {students.map(s => <option key={s.id} value={s.id}>{s.full_name || `${s.first_name} ${s.last_name}`}</option>)}
            </select>
          </div>
        )}
        {/* NOUVEAU : filtre matière */}
        {view === "list" && (
          <div className="min-w-48">
            <select value={filterSubject} onChange={e => setFilterSubject(e.target.value)}
              className="border border-gray-200 rounded-lg px-3 py-2 text-sm w-full">
              <option value="">{t("Toutes matières")}</option>
              {subjects.map(s => <option key={s.id} value={s.id}>{s.name}{s.language ? ` (${s.language?.toUpperCase()})` : ""}</option>)}
            </select>
          </div>
        )}
        {/* NOUVEAU : filtre catégorie FR / EN */}
        {view === "list" && (
          <select value={filterLanguage} onChange={e => setFilterLanguage(e.target.value)}
            className="border border-gray-200 rounded-lg px-3 py-2 text-sm">
            <option value="">{t("FR + EN")}</option>
            <option value="fr">Français</option>
            <option value="en">Anglais</option>
          </select>
        )}
        {(view === "summary" || view === "bilingual") && (
          <>
            <div className="min-w-56">
              <SearchableSelect
                options={studentOpts}
                value={selectedStudent}
                onChange={setSelectedStudent}
                placeholder={t("Choisir un élève...")}
              />
            </div>
            <select value={selectedPeriod} onChange={e => { setSelectedPeriod(e.target.value); setSelectedBulletin(""); }}
              className="border border-gray-200 rounded-lg px-3 py-2 text-sm">
              {PERIODS.map(p => <option key={p.value} value={p.value}>{t(p.label)}</option>)}
            </select>
            {deuxBulletins(selectedPeriod) && (
              <ChoixBulletin periode={selectedPeriod} numeros={configBulletins.numeros} value={selectedBulletin} toutes
                libelleTous="Trimestre entier" onChange={setSelectedBulletin} testid="resume-bulletin"
                className="border border-gray-200 rounded-lg px-3 py-2 text-sm" />
            )}
          </>
        )}
        {/* Bouton reset filtres */}
        {(filterStudent || filterSubject || filterLanguage || filterClass || filterPeriod) && (
          <button onClick={() => { setFilterStudent(""); setFilterSubject(""); setFilterLanguage(""); setFilterClass(""); setFilterPeriod(""); setFilterBulletin(""); }}
            className="px-3 py-2 text-xs text-red-500 hover:text-red-700 hover:bg-red-50 rounded-lg border border-red-100">
            ✕ Reset filtres
          </button>
        )}
      </div>

      {/* LIST VIEW — Row-click selection pattern (like payment module) */}
      {view === "list" && (
        <div className="grid gap-4 grid-cols-1">
          {/* Table */}
          <div>
            {/* Bulk toolbar — FIX BUG N°9 : ce bloc était rendu À L'INTÉRIEUR
                de <table> (DOM invalide → erreur console React
                validateDOMNesting). Déplacé au-dessus du tableau. */}
            {bulkSelected.size > 0 && (
              <div className="flex items-center gap-3 mb-3 px-2 py-2 bg-primary-50 rounded-xl border border-primary-200 flex-wrap">
                <span className="text-sm text-primary-700 font-medium">{bulkSelected.size} {t("note(s) sélectionnée(s)")}</span>
                <button onClick={() => bulkDelMut.mutate([...bulkSelected])} disabled={bulkDelMut.isPending}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-600 text-white text-xs font-medium hover:bg-red-700 disabled:opacity-50">
                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                  {bulkDelMut.isPending ? t("Suppression…") : t("Supprimer la sélection")}
                </button>
                <button onClick={() => setBulkSelected(new Set())} className="text-xs text-blue-500 hover:underline">{t("Désélectionner")}</button>
              </div>
            )}
            <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
              <div className="overflow-x-auto">
              <table className="w-full text-sm min-w-[700px]">
                <thead className="bg-gray-50 border-b border-gray-200">
                  <tr>
                    <th className="px-3 py-3 w-10">
                      <input type="checkbox"
                        className="w-4 h-4 accent-primary cursor-pointer"
                        checked={grades.length > 0 && grades.every(r => bulkSelected.has(r.id))}
                        onChange={e => { const n = new Set(bulkSelected); grades.forEach(r => e.target.checked ? n.add(r.id) : n.delete(r.id)); setBulkSelected(n); }}
                      />
                    </th>
                    {/* P2 : sans cette colonne, une note de FEBA et une note
                        de FEBA FHA se ressemblaient trait pour trait. */}
                    {isAllAcademies && (
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500">{t("Académie")}</th>
                    )}
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500">{t("Élève")}</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500">{t("Âge")}</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500">{t("Matière")}</th>
                    <th className="px-4 py-3 text-center text-xs font-semibold text-gray-500">{t("Période")}</th>
                    <th className="px-4 py-3 text-center text-xs font-semibold text-gray-500">{t("Type")}</th>
                    <th className="px-4 py-3 text-center text-xs font-semibold text-gray-500">{t("Note")}</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500">{t("Année")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {isLoading && (
                    <tr><td colSpan={9} className="px-4 py-8 text-center text-gray-400">{t("Chargement…")}</td></tr>
                  )}
                  {!isLoading && grades.length === 0 && (
                    <tr><td colSpan={9} className="px-4 py-8 text-center text-gray-400">{t("Aucune note pour cette sélection.")}</td></tr>
                  )}
                  {grades.slice((gradePage-1)*GRADES_PER_PAGE, gradePage*GRADES_PER_PAGE).map(r => (
                    <tr
                      key={r.id}
                      data-testid={`note-${r.id}`}
                      onClick={() => setSelectedRow(selectedRow?.id === r.id ? null : r)}
                      className={`cursor-pointer transition-colors ${selectedRow?.id === r.id ? "bg-primary-50 border-l-4 border-l-blue-500" : bulkSelected.has(r.id) ? "bg-primary-50" : "hover:bg-gray-50"}`}
                    >
                      <td className="px-3 py-3 w-10" onClick={e => e.stopPropagation()}>
                        <input type="checkbox" className="w-4 h-4 accent-primary cursor-pointer"
                          checked={bulkSelected.has(r.id)}
                          onChange={() => { const n = new Set(bulkSelected); n.has(r.id) ? n.delete(r.id) : n.add(r.id); setBulkSelected(n); }} />
                      </td>
                      {isAllAcademies && (
                        <td className="px-4 py-3">
                          <AcademyBadge code={r.academy_code} name={r.academy_name} shortName={r.academy_short_name} />
                        </td>
                      )}
                      <td className="px-4 py-3 font-medium text-gray-800">{r.student_name || r.student}</td>
                      <td className="px-4 py-3 text-gray-500 whitespace-nowrap">{ageText(r.student_age, r.student_age_status)}</td>
                      <td className="px-4 py-3 text-gray-600">{r.subject_name || r.subject}</td>
                      <td className="px-4 py-3 text-center">
                        <span className="text-xs font-medium px-2 py-0.5 bg-primary-100 text-primary-700 rounded-full whitespace-nowrap">{rattachementCourt(r.period, r.bulletin)}</span>
                      </td>
                      <td className="px-4 py-3 text-center text-xs text-gray-500">{t(r.note_type_display || r.note_type)}</td>
                      <td className="px-4 py-3 text-center">
                        <div className="flex items-center justify-center gap-1.5">
                          <span className="font-semibold">{formatNote(r.value, r.bareme)}</span>
                          <LetterBadge letter={r.letter} />
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs text-gray-400">{r.school_year_name || r.school_year}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>{/* /overflow-x-auto */}
              {/* Pagination */}
              {grades.length > GRADES_PER_PAGE && (
                <div className="flex items-center justify-between px-4 py-3 border-t border-gray-100 bg-gray-50 text-sm text-gray-500">
                  <span>{grades.length} note(s) · Page {gradePage}/{Math.ceil(grades.length/GRADES_PER_PAGE)}</span>
                  <div className="flex items-center gap-1">
                    <button onClick={() => setGradePage(p => Math.max(1,p-1))} disabled={gradePage===1}
                      className="px-2.5 py-1 rounded-lg border border-gray-200 hover:bg-white disabled:opacity-40 transition">‹</button>
                    {Array.from({length: Math.ceil(grades.length/GRADES_PER_PAGE)}, (_,i) => i+1)
                      .filter(p => p === 1 || p === Math.ceil(grades.length/GRADES_PER_PAGE) || Math.abs(p-gradePage) <= 1)
                      .reduce((acc, p, i, arr) => {
                        if (i > 0 && p - arr[i-1] > 1) acc.push("...");
                        acc.push(p); return acc;
                      }, [])
                      .map((p, i) => p === "..." ? (
                        <span key={`e${i}`} className="px-1">…</span>
                      ) : (
                        <button key={p} onClick={() => setGradePage(p)}
                          className={`px-2.5 py-1 rounded-lg border transition ${p===gradePage ? "bg-primary text-white border-blue-600" : "border-gray-200 hover:bg-white"}`}>{p}</button>
                      ))
                    }
                    <button onClick={() => setGradePage(p => Math.min(Math.ceil(grades.length/GRADES_PER_PAGE),p+1))} disabled={gradePage===Math.ceil(grades.length/GRADES_PER_PAGE)}
                      className="px-2.5 py-1 rounded-lg border border-gray-200 hover:bg-white disabled:opacity-40 transition">›</button>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Detail panel — sidebar on desktop, modal overlay on mobile */}
          {selectedRow && (
            <>
              {/* Mobile overlay backdrop */}
              <div className="fixed inset-0 bg-black/40 z-40" onClick={() => setSelectedRow(null)} />

              {/* Panel — fixed bottom sheet on mobile, sticky sidebar on desktop */}
              {/* FIX v32 : bottom-sheet conservé en mobile ; en desktop le
                  panneau devient une modale CENTRÉE comme les autres formulaires
                  (avant : carte latérale collée à droite du tableau). */}
              <div className={`
                fixed bottom-0 left-0 right-0 z-50
                lg:inset-0 lg:flex lg:items-center lg:justify-center lg:p-6 lg:pointer-events-none
              `}>
                <div data-testid="panneau-detail-note" className="bg-white rounded-t-2xl lg:rounded-2xl border border-primary-200 shadow-2xl overflow-hidden w-full lg:max-w-md lg:pointer-events-auto">
                  <div className="bg-primary px-4 py-3 flex items-center justify-between">
                    <span className="text-white font-semibold text-sm">{t("Détail de la note")}</span>
                    <button onClick={() => setSelectedRow(null)} className="text-blue-200 hover:text-white transition">
                      <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                    </button>
                  </div>
                  {/* Drag handle on mobile */}
                  <div className="flex justify-center pt-2 lg:hidden">
                    <div className="w-10 h-1 bg-gray-300 rounded-full" />
                  </div>
                  <div className="p-4 space-y-3 max-h-[70vh] lg:max-h-[75vh] overflow-y-auto">
                    {[
                      { label: t("Élève"),    value: selectedRow.student_name },
                      { label: t("Matière"),  value: selectedRow.subject_name },
                      { label: t("Trimestre"), value: t(selectedRow.period_display || selectedRow.period), testid: "detail-trimestre" },
                      { label: t("Bulletin"),  value: t(selectedRow.bulletin_libelle || ""), testid: "detail-bulletin" },
                      { label: t("Type d'évaluation"), value: t(selectedRow.note_type_display || selectedRow.note_type) },
                      { label: t("Année scolaire"),    value: selectedRow.school_year_name },
                    ].map(({ label, value, testid }) => (
                      <div key={label} className="flex justify-between gap-3 py-1.5 border-b border-gray-50 text-sm">
                        <span className="text-gray-500 shrink-0">{label}</span>
                        <span className="font-medium text-gray-800 text-right min-w-0 break-words" data-testid={testid}>{value || "-"}</span>
                      </div>
                    ))}
                    <div className="flex justify-between py-1.5 border-b border-gray-50 text-sm">
                      <span className="text-gray-500">{t("Note")}</span>
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-gray-900">{formatNote(selectedRow.value, selectedRow.bareme)}</span>
                        <LetterBadge letter={selectedRow.letter} />
                      </div>
                    </div>
                    {selectedRow.comment && (
                      <div className="text-xs text-gray-600 bg-gray-50 rounded-lg p-2 text-longform">{selectedRow.comment}</div>
                    )}
                    {/* Actions */}
                    <div className="flex flex-col gap-2 pt-2">
                      <button
                        onClick={() => {
                          setEditItem(selectedRow);
                          reset({ student: selectedRow.student_id || selectedRow.student, subject: selectedRow.subject_id || selectedRow.subject, period: selectedRow.period, bulletin: selectedRow.bulletin || 1, value: selectedRow.value, note_type: selectedRow.note_type, comment: selectedRow.comment, school_year: selectedRow.school_year_id || selectedRow.school_year || currentYear?.id, justification: "" });
                          setAddOpen(true);
                        }}
                        className="w-full flex items-center justify-center gap-2 px-3 py-2.5 rounded-lg bg-primary text-white text-sm font-medium hover:bg-primary-700 transition"
                      >
                        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.232 5.232l3.536 3.536M9 13l6.768-6.768a2 2 0 012.828 2.828L11.828 15.828a2 2 0 01-.707.414l-3.535.707.707-3.536A2 2 0 019 13z" /></svg>{t("Modifier")}</button>
                      <button
                        onClick={() => setHistItem(selectedRow)}
                        className="w-full flex items-center justify-center gap-2 px-3 py-2.5 rounded-lg bg-amber-50 text-amber-700 text-sm font-medium hover:bg-amber-100 transition border border-amber-200"
                      >
                        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>{t("Voir l'historique")}</button>
                      <button
                        onClick={() => setDeleteConfirm(selectedRow)}
                        className="w-full flex items-center justify-center gap-2 px-3 py-2.5 rounded-lg bg-red-50 text-red-600 text-sm font-medium hover:bg-red-100 transition border border-red-200"
                      >
                        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>{t("Supprimer")}</button>
                    </div>
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* SUMMARY VIEW */}
      {view === "summary" && (
        <div>
          {!selectedStudent ? (
            <div className="bg-white rounded-xl border border-gray-200 p-12 text-center text-gray-400">
              <User className="w-12 h-12 mx-auto mb-3 text-gray-300" />
              <p>{t("Sélectionnez un élève pour voir son résumé")}</p>
            </div>
          ) : summaryLoading ? (
            <div className="bg-white rounded-xl border border-gray-200 p-8 text-center text-gray-400">
              <div className="animate-spin w-6 h-6 border-2 border-blue-400 border-t-transparent rounded-full mx-auto mb-2" />{t("Chargement du résumé…")}</div>
          ) : summaryError ? (
            <div className="bg-white rounded-xl border border-red-200 p-8 text-center text-red-400">
              <p className="font-semibold mb-1">{t("Erreur lors du chargement du résumé")}</p>
              <p className="text-sm text-red-300">
                {summaryError?.response?.data?.error || "Vérifiez que cet élève existe et a une classe assignée."}
              </p>
            </div>
          ) : !summary ? (
            <div className="bg-white rounded-xl border border-gray-200 p-8 text-center text-gray-400">{t("Sélectionnez un élève et une période pour voir le résumé de ses notes.")}</div>
          ) : (
            <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
              <div className="p-4 bg-blue-900 text-white flex items-center gap-4">
                <BarChart2 className="w-6 h-6 text-yellow-400" />
                <div>
                  <h3 className="font-bold">{summary.student_name}</h3>
                  <p className="text-blue-200 text-sm">{summary.class_name} : {selectedPeriod} : {summary.school_year}</p>
                </div>
                <div className="ml-auto text-right">
                  <div className="text-2xl font-bold text-yellow-400">{formatNote(summary.average, summary.bareme)}</div>
                  <MentionProvisoire statut={summary.statut} manquants={summary.manquants} couleur="text-amber-200" />
                  <div className="text-blue-200 text-xs">{t("Rang")} : {summary.rank ?? "-"}</div>
                </div>
              </div>
              <table className="w-full">
                <thead className="bg-gray-50">
                  <tr>
                    <th className="px-4 py-2 text-left text-xs font-semibold text-gray-500">{t("Matière")}</th>
                    <th className="px-4 py-2 text-center text-xs font-semibold text-gray-500">{t("Coeff")}</th>
                    <th className="px-4 py-2 text-center text-xs font-semibold text-gray-500">{t("Langue")}</th>
                    <th className="px-4 py-2 text-center text-xs font-semibold text-gray-500">{t("Moyenne")}</th>
                    <th className="px-4 py-2 text-center text-xs font-semibold text-gray-500">{t("Lettre")}</th>
                    <th className="px-4 py-2 text-left text-xs font-semibold text-gray-500">{t("Notes")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {(summary.subjects || []).map((subj, i) => (
                    <tr key={subj.subject_id} className={i % 2 === 0 ? "bg-white" : "bg-gray-50"}>
                      <td className="px-4 py-2 text-sm font-medium text-gray-800">{subj.subject_name}</td>
                      <td className="px-4 py-2 text-center text-sm text-gray-500">{subj.coefficient}</td>
                      <td className="px-4 py-2 text-center">
                        <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${
                          subj.language === 'en' ? 'bg-green-100 text-green-700' : 'bg-primary-100 text-primary-700'
                        }`}>{subj.language === 'en' ? 'EN' : subj.language === 'fr' ? 'FR' : 'BI'}</span>
                      </td>
                      <td className="px-4 py-2 text-center text-sm font-semibold text-gray-800">
                        {formatNote(subj.average, summary.bareme)}
                      </td>
                      <td className="px-4 py-2 text-center"><LetterBadge letter={subj.letter} /></td>
                      <td className="px-4 py-2 text-xs text-gray-500">
                        {(subj.notes || []).map(n => `${n.note_type?.[0]?.toUpperCase()}:${parseFloat(n.value).toFixed(1)}`).join("  ") || "Aucune note"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* BILINGUAL VIEW */}
      {view === "bilingual" && !monolingualCurriculum && (
        <div className="space-y-4">
          {!selectedStudent ? (
            <div className="bg-white rounded-xl border border-gray-200 p-12 text-center text-gray-400">
              <Globe className="w-12 h-12 mx-auto mb-3 text-gray-300" />
              <p>{t("Sélectionnez un élève pour voir ses moyennes bilingues")}</p>
            </div>
          ) : bilingualLoading ? (
            <div className="bg-white rounded-xl border border-gray-200 p-8 text-center text-gray-400">
              <div className="animate-spin w-6 h-6 border-2 border-purple-400 border-t-transparent rounded-full mx-auto mb-2" />{t("Calcul des moyennes bilingues…")}</div>
          ) : bilingualError ? (
            <div className="bg-white rounded-xl border border-orange-200 p-8 text-center text-orange-500">
              <Globe className="w-10 h-10 mx-auto mb-3 text-orange-300" />
              <p className="font-semibold mb-1">{t("Calcul bilingue indisponible")}</p>
              <p className="text-sm text-orange-400">
                {bilingualError?.response?.data?.error || "Vérifiez que cet élève a une classe avec des matières FR et EN assignées."}
              </p>
            </div>
          ) : !bilingual ? (
            <div className="bg-white rounded-xl border border-gray-200 p-8 text-center text-gray-400">{t("Aucune donnée bilingue disponible pour cet élève.")}</div>
          ) : (!bilingual.has_fr_subjects && !bilingual.has_en_subjects) ? (
            <div className="bg-white rounded-xl border border-slate-200 p-8 text-center text-slate-500">
              <Globe className="w-10 h-10 mx-auto mb-3 text-slate-300" />
              <p className="font-semibold mb-1">{t("Pas de calcul bilingue pour cette sélection")}</p>
              <p className="text-sm text-slate-400">{t("Cet élève n'a pas de classe avec des matières FR et EN assignées pour l'année sélectionnée. Vérifiez son inscription et les matières de sa classe dans cette année.")}</p>
            </div>
          ) : (
            <>
              {/* Bilingual formula explanation */}
              <div className="bg-gradient-to-r from-blue-900 to-blue-800 rounded-xl p-4 text-white">
                <h3 className="font-bold text-yellow-400 mb-1">{t("Système bilingue")}</h3>
                <p className="text-blue-200 text-sm">
                  <strong className="text-white">{t("Formule :")}</strong> {t("Moyenne Bilingue = (Moyenne Française × 60%) + (Moyenne Anglaise × 40%)")}</p>
              </div>

              {/* Bilingual averages for current period */}
              {selectedPeriod !== 'annual' ? (
                <div className="grid grid-cols-3 gap-4">
                  {[
                    { label: t("Moyenne Française"), value: bilingual.fr_average, lang: "FR", color: "blue" },
                    { label: t("Moyenne Anglaise"), value: bilingual.en_average, lang: "EN", color: "green" },
                    { label: t("Moyenne Bilingue"), value: bilingual.bilingual_average, lang: "BI", color: "purple" },
                  ].map(item => {
                    const letter = item.value != null ? null : null;
                    return (
                      <div key={item.label} className={`bg-white rounded-xl border-2 ${
                        item.color === 'purple' ? 'border-purple-200' :
                        item.color === 'green' ? 'border-green-200' : 'border-primary-200'
                      } p-4 text-center`}>
                        <span className={`inline-block text-xs font-bold px-2 py-0.5 rounded-full mb-2 ${
                          item.color === 'purple' ? 'bg-purple-100 text-secondary-600' :
                          item.color === 'green' ? 'bg-green-100 text-green-700' : 'bg-primary-100 text-primary-700'
                        }`}>{item.lang}</span>
                        <div className={`text-3xl font-bold ${
                          item.color === 'purple' ? 'text-secondary-600' :
                          item.color === 'green' ? 'text-green-700' : 'text-primary-700'
                        }`}>
                          {item.value != null ? parseFloat(item.value).toFixed(2) : "-"}
                        </div>
                        <div className="text-gray-500 text-sm mt-1">{item.label}</div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                /* Annual bilingual table */
                <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
                  <div className="p-4 border-b border-gray-100">
                    <h3 className="font-semibold text-gray-800">{t("Moyennes Bilingues Annuelles")}</h3>
                  </div>
                  <table className="w-full">
                    <thead className="bg-gray-50">
                      <tr>
                        <th className="px-4 py-2 text-left text-xs font-semibold text-gray-500">{t("Trimestre")}</th>
                        <th className="px-4 py-2 text-center text-xs font-semibold text-primary">{t("Moy. FR")}</th>
                        <th className="px-4 py-2 text-center text-xs font-semibold text-green-600">{t("Moy. EN")}</th>
                        <th className="px-4 py-2 text-center text-xs font-semibold text-secondary-600">{t("Moy. Bilingue")}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {['T1','T2','T3'].map(per => {
                        const td = bilingual[per] || {};
                        return (
                          <tr key={per}>
                            <td className="px-4 py-2 font-medium text-gray-700">{per}</td>
                            <td className="px-4 py-2 text-center text-primary-700">{td.fr_average != null ? parseFloat(td.fr_average).toFixed(2) : "-"}</td>
                            <td className="px-4 py-2 text-center text-green-700">{td.en_average != null ? parseFloat(td.en_average).toFixed(2) : "-"}</td>
                            <td className="px-4 py-2 text-center font-semibold text-secondary-600">{td.bilingual_average != null ? parseFloat(td.bilingual_average).toFixed(2) : "-"}</td>
                          </tr>
                        );
                      })}
                      <tr className="bg-yellow-50 font-bold">
                        <td className="px-4 py-2 text-gray-800">{t("ANNUELLE ★")}</td>
                        <td className="px-4 py-2 text-center text-primary-800">{bilingual.annual?.fr_average != null ? parseFloat(bilingual.annual.fr_average).toFixed(2) : "-"}</td>
                        <td className="px-4 py-2 text-center text-green-800">{bilingual.annual?.en_average != null ? parseFloat(bilingual.annual.en_average).toFixed(2) : "-"}</td>
                        <td className="px-4 py-2 text-center text-purple-800 text-lg">{bilingual.annual?.bilingual_average != null ? parseFloat(bilingual.annual.bilingual_average).toFixed(2) : "-"}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* FIX v20: VUE NOTES SUPPRIMÉES */}
      {view === "deleted" && (
        <div className="card">
          <div className="mb-4 flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <Trash2 className="w-5 h-5 text-red-500" />
              <h3 className="font-semibold text-slate-800">{t("Notes supprimées (soft-deleted)")}</h3>
            </div>
            <button onClick={exportDeletedCSV}
              className="btn-secondary flex items-center gap-2 text-sm">
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>{t("Exporter")}</button>
          </div>
          <div className="overflow-x-auto">
          <table className="w-full text-sm min-w-[600px]">
            <thead className="bg-red-50 text-red-700">
              <tr>
                <th className="px-4 py-2 text-left">{t("Élève")}</th>
                <th className="px-4 py-2 text-left">{t("Matière")}</th>
                <th className="px-4 py-2 text-left">{t("Période")}</th>
                <th className="px-4 py-2 text-right">{t("Note")}</th>
                <th className="px-4 py-2 text-left">{t("Supprimée par")}</th>
                <th className="px-4 py-2 text-left">{t("Actions")}</th>
              </tr>
            </thead>
            <tbody>
              {deletedLoading && (
                <tr><td colSpan={6} className="px-4 py-8 text-center text-slate-400">{t("Chargement…")}</td></tr>
              )}
              {!deletedLoading && deletedGrades.length === 0 && (
                <tr><td colSpan={6} className="px-4 py-8 text-center text-slate-400">{t("Aucune note supprimée.")}</td></tr>
              )}
              {deletedGrades.map(g => (
                <tr key={g.id} className="border-t border-red-100 hover:bg-red-50/50">
                  <td className="px-4 py-2 text-slate-700">{g.student_name}</td>
                  <td className="px-4 py-2 text-slate-600">{g.subject_name}</td>
                  <td className="px-4 py-2 text-slate-500 whitespace-nowrap">{rattachementCourt(g.period, g.bulletin)}</td>
                  <td className="px-4 py-2 text-right font-mono text-red-700 line-through">{formatNote(g.value, g.bareme)}</td>
                  <td className="px-4 py-2 text-slate-400 text-xs">{g.deleted_by_name || "-"}</td>
                  <td className="px-4 py-2">
                    <button onClick={() => restoreMut.mutate(g.id)}
                      className="px-2 py-1 rounded bg-green-100 text-green-700 text-xs hover:bg-green-200">{t("Restaurer")}</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </div>
      )}

      {/* FIX v20: VUE HISTORIQUE GLOBAL */}
      {view === "allhistory" && (
        <div className="card">
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2">
              <History className="w-5 h-5 text-blue-500" />
              <h3 className="font-semibold text-slate-800">{t("Historique global des modifications")}</h3>
              <span className="text-xs text-slate-500 bg-primary-50 px-2 py-0.5 rounded-full">{allHistRows.length} {t("entrée(s)")}</span>
            </div>
            <div className="flex gap-2 ml-auto flex-wrap">
              <select value={histFilterStudent} onChange={e => setHistFilterStudent(e.target.value)}
                className="border border-gray-200 rounded-lg px-3 py-1.5 text-sm">
                <option value="">{t("Tous les élèves")}</option>
                {students.map(s => <option key={s.id} value={s.id}>{s.full_name || `${s.first_name} ${s.last_name}`}</option>)}
              </select>
              <select value={histFilterYear} onChange={e => setHistFilterYear(e.target.value)}
                className="border border-gray-200 rounded-lg px-3 py-1.5 text-sm">
                <option value="">{t("Toutes les années")}</option>
                {years.map(y => <option key={y.id} value={y.id}>{y.name}</option>)}
              </select>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm min-w-[700px]">
              <thead className="bg-primary-50 text-primary-700">
                <tr>
                  <th className="px-4 py-2 text-left">{t("Date")}</th>
                  <th className="px-4 py-2 text-left">{t("Élève")}</th>
                  <th className="px-4 py-2 text-left">{t("Matière")}</th>
                  <th className="px-4 py-2 text-center">{t("Période")}</th>
                  <th className="px-4 py-2 text-center">{t("Action")}</th>
                  <th className="px-4 py-2 text-center">{t("Ancienne valeur")}</th>
                  <th className="px-4 py-2 text-center">{t("Nouvelle valeur")}</th>
                  <th className="px-4 py-2 text-left">{t("Justification")}</th>
                  <th className="px-4 py-2 text-left">{t("Par")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {allHistLoading && (
                  <tr><td colSpan={9} className="px-4 py-8 text-center text-gray-400">{t("Chargement…")}</td></tr>
                )}
                {!allHistLoading && allHistRows.length === 0 && (
                  <tr><td colSpan={9} className="px-4 py-8 text-center text-gray-400">{t("Aucun historique trouvé.")}</td></tr>
                )}
                {allHistRows.map(h => (
                  <tr key={h.id} className="hover:bg-gray-50">
                    <td className="px-4 py-2 text-xs text-gray-500 whitespace-nowrap">
                      {h.changed_at ? new Date(h.changed_at).toLocaleString(dateLocale()) : "-"}
                    </td>
                    <td className="px-4 py-2 font-medium text-gray-800">{h.student_name}</td>
                    <td className="px-4 py-2 text-gray-600">{h.subject_name}</td>
                    <td className="px-4 py-2 text-center">
                      <span className="text-xs font-medium px-2 py-0.5 bg-primary-100 text-primary-700 rounded-full whitespace-nowrap">{rattachementCourt(h.period, h.bulletin)}</span>
                      {deplacementBulletin(h) && (
                        <div className="mt-1 text-xs text-amber-700 whitespace-nowrap">{t("Déplacée : {d}", { d: deplacementBulletin(h) })}</div>
                      )}
                    </td>
                    <td className="px-4 py-2 text-center">
                      <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${h.action === "create" ? "bg-green-100 text-green-700" : h.action === "delete" ? "bg-red-100 text-red-700" : "bg-orange-100 text-orange-700"}`}>
                        {h.action_display}
                      </span>
                    </td>
                    <td className="px-4 py-2 text-center text-gray-500">{formatNote(h.old_value, h.bareme)}</td>
                    <td className="px-4 py-2 text-center font-semibold">{formatNote(h.new_value, h.bareme)}</td>
                    <td className="px-4 py-2 text-xs text-gray-500 max-w-[180px] truncate" title={h.justification}>{h.justification || "-"}</td>
                    <td className="px-4 py-2 text-xs text-gray-500">{h.changed_by}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ADD NOTE MODAL */}
      <Modal open={addOpen} onClose={() => { setAddOpen(false); setEditItem(null); reset(); }} title={editItem ? t("Modifier la note") : t("Ajouter une note")} size="md">
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
          {/* In edit mode: show read-only context, no reselection needed */}
          {editItem ? (
            <div className="bg-primary-50 border border-primary-200 rounded-xl p-3 text-sm">
              <div className="font-semibold text-primary-800 mb-1">{t("Note sélectionnée : modification")}</div>
              <div className="text-primary-700 space-y-0.5 break-words">
                <div><span className="text-blue-500">{t("Élève :")}</span> {editItem.student_name}</div>
                <div><span className="text-blue-500">{t("Matière :")}</span> {editItem.subject_name}</div>
                <div><span className="text-blue-500">{t("Trimestre :")}</span> <span data-testid="edition-trimestre">{t(editItem.period_display || editItem.period)}</span></div>
                <div><span className="text-blue-500">{t("Bulletin actuel :")}</span> <span data-testid="edition-bulletin-actuel">{t(editItem.bulletin_libelle || "")}</span></div>
              </div>
            </div>
          ) : (
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">{t("Élève *")}</label>
              <Controller name="student" control={control} rules={{ required: true }}
                render={({ field }) => (
                  <SearchableSelect options={studentOpts} value={field.value}
                    onChange={(v) => field.onChange(v)} placeholder={t("Choisir un élève...")} />
                )} />
            </div>
          )}
          {!editItem && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">{t("Matière *")}</label>
                <select {...register("subject", { required: true })} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm">
                  <option value="">{t("Choisir...")}</option>
                  {subjects.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">{t("Période *")}</label>
                <select {...register("period", { required: true })} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm">
                  {PERIODS.filter(p => p.value !== 'annual').map(p => <option key={p.value} value={p.value}>{t(p.label)}</option>)}
                </select>
              </div>
              {["T1", "T2", "T3"].includes(periodeSaisie) && (
                <div>
                  <label htmlFor="saisie-bulletin" className="block text-sm font-medium text-gray-700 mb-1">{t("Bulletin *")}</label>
                  <ChoixBulletin id="saisie-bulletin" periode={periodeSaisie} numeros={configBulletins.numeros}
                    value={bulletinSaisi} onChange={(v) => setValue("bulletin", v)} testid="saisie-bulletin"
                    className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm" />
                </div>
              )}
            </div>
          )}
          {/* Note et bulletin côte à côte (à partir de 640 px) ; type d'évaluation sur toute
              la largeur : « Interrogation / Devoir de classe » n'est jamais coupé. */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">{t("Note (/{b}) *", { b: baremeSaisie })}</label>
              {/* V7 : champ TEXTE (inputMode décimal) — insensible molette /
                  flèches / compteurs ; la note tapée n'est jamais altérée. */}
              <input {...register("value", { required: true, validate: v => isValidGrade(v, baremeSaisie) || t("Note entre 0 et {b}.", { b: baremeSaisie }) })}
                type="text" inputMode="decimal" autoComplete="off" placeholder={`0–${baremeSaisie}`} data-testid="saisie-note"
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm" />
            </div>
            {editItem && (
              <ChampBulletinRattachement note={editItem} value={bulletinSaisi}
                onChange={(v) => setValue("bulletin", v)}
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm" />
            )}
          </div>
          <div>
            <label htmlFor="edition-type" className="block text-sm font-medium text-gray-700 mb-1">{t("Type d'évaluation *")}</label>
            <select id="edition-type" data-testid="edition-type" {...register("note_type")} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm">
              {NOTE_TYPES.map(nt => <option key={nt.value} value={nt.value}>{t(nt.label)}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">{t("Commentaire")}</label>
            <textarea {...register("comment")} rows={2}
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm" />
          </div>
          <div className="flex gap-3 pt-2">
            <button type="button" onClick={() => setAddOpen(false)} className="btn-secondary flex-1">{t("Annuler")}</button>
            <button type="submit" disabled={addMut.isPending || editMut.isPending} className="btn-primary flex-1">
              {addMut.isPending || editMut.isPending ? "Enregistrement…" : editItem ? t("Modifier") : t("Ajouter la note")}
            </button>
          </div>
          {/* Hidden: school_year pre-filled by reset() */}
          <input type="hidden" {...register("school_year")} />
        </form>
      </Modal>
      {/* DELETE CONFIRM MODAL */}
      <Modal open={!!deleteConfirm} onClose={() => setDeleteConfirm(null)} title={t("Supprimer la note")} size="sm">
        <div className="space-y-4">
          <div className="bg-red-50 border border-red-200 rounded-xl p-3 text-sm text-red-700">{t("Supprimer")} <strong>{deleteConfirm && formatNote(deleteConfirm.value, deleteConfirm.bareme)}</strong> de <strong>{deleteConfirm?.student_name}</strong> ?
            Cette action est irréversible.
          </div>
          <div>
            <label className="label">{t("Justification de suppression*")}</label>
            <textarea id="del-just" className="input" rows={2} placeholder={t("Motif obligatoire : erreur de saisie, doublon…")} />
          </div>
          <div className="flex gap-3 justify-end">
            <button type="button" onClick={() => setDeleteConfirm(null)} className="btn-secondary">{t("Annuler")}</button>
            <button type="button" onClick={() => {
              const just = document.getElementById("del-just")?.value?.trim() || "";
              if (!just) {
                document.getElementById("del-just").classList.add("border-red-500");
                document.getElementById("del-just").focus();
                return;
              }
              delMut.mutate({ id: deleteConfirm.id, justification: just });
            }} disabled={delMut.isPending}
              className="px-4 py-2 rounded-xl bg-red-600 text-white text-sm font-medium hover:bg-red-700 disabled:opacity-60">
              {delMut.isPending ? t("Suppression…") : t("Supprimer")}
            </button>
          </div>
        </div>
      </Modal>
      {/* HISTORY MODAL */}
      <Modal open={!!histItem} onClose={() => setHistItem(null)} title={`Historique : Note #${histItem?.id || ""}`} size="lg">
        <div className="space-y-3">
          {histData === undefined && histItem && (
            <div className="flex items-center justify-center py-8 text-slate-400">
              <div className="animate-spin w-5 h-5 border-2 border-blue-400 border-t-transparent rounded-full mr-2" />{t("Chargement de l'historique…")}</div>
          )}
          {historyEntries.length === 0 && histData !== undefined && (
            <p className="text-center py-6 text-slate-400">{t("Aucun historique disponible pour cette note.")}</p>
          )}
          {historyEntries.map((h, i) => (
            <div key={h.id || i} className="border border-slate-100 rounded-xl p-4 bg-slate-50">
              <div className="flex items-center justify-between mb-2">
                <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${h.action === 'create' ? 'bg-green-100 text-green-700' : 'bg-amber-100 text-amber-700'}`}>
                  {h.action === 'create' ? t('Création') : h.action === 'delete' ? t('Suppression') : t('Modification')}
                </span>
                <span className="text-xs text-slate-400 flex items-center gap-1">
                  <Clock className="w-3 h-3" />
                  {new Date(h.changed_at).toLocaleString('fr-FR')}
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                <div>
                  <span className="text-slate-500">{t("Ancienne valeur :")}</span>
                  <span className="ml-1 font-semibold text-red-600">{formatNote(h.old_value, h.bareme)}</span>
                </div>
                <div>
                  <span className="text-slate-500">{t("Nouvelle valeur :")}</span>
                  <span className="ml-1 font-semibold text-green-700">{formatNote(h.new_value, h.bareme)}</span>
                </div>
              </div>
              {deplacementBulletin(h) && (
                <div className="mt-2 text-xs text-amber-800 bg-amber-50 rounded-lg p-2 border border-amber-100" data-testid="historique-deplacement">
                  {t("Note déplacée : {d}", { d: deplacementBulletin(h) })}
                </div>
              )}
              {h.justification && (
                <div className="mt-2 text-xs text-slate-600 bg-white rounded-lg p-2 border border-slate-100">
                  <span className="font-semibold">{t("Justification :")}</span> {h.justification}
                </div>
              )}
              {h.changed_by_name && (
                <div className="mt-1 text-xs text-slate-400">{t("Par")} : {h.changed_by_name}</div>
              )}
            </div>
          ))}
        </div>
      </Modal>
    </div>
  );
}
