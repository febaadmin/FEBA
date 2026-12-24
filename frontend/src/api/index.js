import axios from "axios";
import { useAuthStore } from "../store/authStore";
import { sansDoublon } from "./sansDoublon";
import { getLang } from "../i18n";
import { SessionExpiredError, readStoredTokens, refreshAccessToken } from "./tokenRefresh";
import {
  HEADER as ACADEMY_SCOPE_HEADER,
  StaleAcademyResponse,
  getAcademyScope,
  isStaleResponse,
  releaseRequest,
  trackRequest,
} from "./academyScope";

const API_URL = import.meta.env.VITE_API_URL || "/api";

const api = axios.create({ baseURL: API_URL, headers: { "Content-Type": "application/json" } });
api.defaults.adapter = sansDoublon(axios.getAdapter(api.defaults.adapter));

// Client des ressources PUBLIQUES (identité visuelle) : ni jeton, ni portée
// d'académie. Passée par `api`, la réponse du branding était rejetée comme
// « périmée » pendant l'amorçage de la portée : la barre latérale retombait
// sur le logo embarqué alors que le serveur avait répondu 200.
const publicApi = axios.create({ baseURL: API_URL });

// Attach JWT + langue courante (LocaleMiddleware côté Django localise les
// messages du framework selon cet en-tête)
api.interceptors.request.use((config) => {
  const token = useAuthStore.getState().accessToken;
  if (token && !config.headers.Authorization) config.headers.Authorization = `Bearer ${token}`;
  config.headers["Accept-Language"] = getLang();

  // P0 — Portée d'académie. La requête annonce la portée sous laquelle elle
  // est émise et reçoit un contrôleur d'annulation : au changement
  // d'académie, tout ce qui est en vol est avorté au lieu d'arriver en
  // retard et de réafficher les données de l'académie quittée.
  const scope = getAcademyScope();
  config.headers[ACADEMY_SCOPE_HEADER] = scope;
  config.__academyScope = scope;
  // `horsPortee` : la requête ne dépend pas de l'académie affichée (profil à la connexion).
  // Une bascule de portée ne doit ni l'annuler ni rejeter sa réponse.
  // Une écriture non plus : annulée en vol, le serveur a pu l'appliquer, et l'écran annoncerait un échec.
  const ecriture = (config.method || "get").toLowerCase() !== "get";
  config.__horsControlePortee = config.horsPortee || ecriture;
  if (!config.signal && !config.__horsControlePortee) {
    const controller = trackRequest();
    config.signal = controller.signal;
    config.__academyController = controller;
  }
  return config;
});

// Réponse arrivée alors que l'utilisateur a changé d'académie entre-temps :
// elle décrit une académie qui n'est plus affichée. La laisser passer
// remplirait le cache de données périmées — c'est exactement le symptôme
// « l'ancien contenu reste visible quelques secondes » que l'on corrige.
api.interceptors.response.use(
  (response) => {
    releaseRequest(response.config?.__academyController);
    const served = response.headers?.[ACADEMY_SCOPE_HEADER.toLowerCase()];
    if (!response.config?.__horsControlePortee && isStaleResponse(served, response.config?.url)) {
      return Promise.reject(
        new StaleAcademyResponse(getAcademyScope(), served, response.config?.url),
      );
    }
    return response;
  },
  (error) => {
    releaseRequest(error.config?.__academyController);
    return Promise.reject(error);
  },
);

// Redémarrage du backend pendant un déploiement : quelques secondes de 502. Une LECTURE est
// rejouée sans risque ; une écriture ne l'est jamais, elle pourrait s'appliquer deux fois.
// Pas le 503 : c'est une réponse de l'application (service coupé, limite), pas un redémarrage.
export const DELAI_REPRISE_MS = 2000;
const REPRISES_MAX = 4;
api.interceptors.response.use(
  (r) => r,
  async (error) => {
    const orig = error.config;
    const statut = error.response?.status;
    if (!orig || (orig.method || "get").toLowerCase() !== "get" || ![502, 504].includes(statut)) {
      return Promise.reject(error);
    }
    orig.__reprises = (orig.__reprises || 0) + 1;
    if (orig.__reprises > REPRISES_MAX) return Promise.reject(error);
    await new Promise((fin) => { setTimeout(fin, DELAI_REPRISE_MS); });
    return api(orig);
  },
);

// Auto-refresh on 401
// FIX v20: Endpoints "non-critiques" qui ne doivent PAS provoquer une déconnexion
//          en cas de 401 (ex: branding appelé avant hydratation du token)
const NON_CRITICAL_ENDPOINTS = [
  // Le contexte d'académie est interrogé par un fournisseur qui enveloppe
  // AUSSI le site vitrine : un 401 y est normal (visiteur non connecté) et
  // ne doit surtout pas provoquer une redirection vers /login.
  "/auth/entity-context/",
  "/schools/branding/",
  "/notifications/",
  "/notifications/unread-count/",
  "/messages/unread-count",
  "/messages/inbox",
];

// Requêtes d'authentification : un 401 y est une réponse métier (mauvais
// mot de passe, jeton de renouvellement refusé), pas un jeton expiré.
const AUTH_ENDPOINTS = ["/auth/login/", "/auth/refresh/"];

const postRefresh = async (refresh) => {
  const { data } = await axios.post(`${API_URL}/auth/refresh/`, { refresh });
  return data;
};

/** Renouvellement préventif (voir hooks/useSessionKeepAlive). */
export const refreshSession = () => refreshAccessToken(null, postRefresh);

api.interceptors.response.use(
  (r) => r,
  async (error) => {
    const orig = error.config;
    if (error.response?.status !== 401 || !orig || orig._retry) return Promise.reject(error);
    const url = orig.url || "";
    if (AUTH_ENDPOINTS.some((ep) => url.includes(ep))) return Promise.reject(error);

    const isNonCritical = NON_CRITICAL_ENDPOINTS.some((ep) => url.includes(ep));
    const { refreshToken } = useAuthStore.getState();
    if (!refreshToken && !readStoredTokens().refreshToken) {
      // Aucune session : un visiteur, ou une session déjà close ailleurs.
      if (!isNonCritical) {
        useAuthStore.getState().clearAuth();
        window.location.href = "/login";
      }
      return Promise.reject(error);
    }

    orig._retry = true;
    const failed = (orig.headers?.Authorization || "").replace(/^Bearer\s+/, "") || null;
    try {
      // UN seul renouvellement pour toutes les requêtes refusées en même
      // temps, et pour tous les onglets (voir api/tokenRefresh.js).
      const access = await refreshAccessToken(failed, postRefresh);
      orig.headers.Authorization = `Bearer ${access}`;
      // Le contrôleur d'annulation de la tentative précédente est
      // consommé : on le retire pour que le rejeu soit à son tour
      // annulable en cas de bascule d'académie.
      delete orig.signal;
      delete orig.__academyController;
      return api(orig);
    } catch (refreshError) {
      if (refreshError instanceof SessionExpiredError) {
        // Le serveur a REFUSÉ le renouvellement : la session est finie
        // (expirée ou révoquée). Seul cas où l'on renvoie à la connexion.
        if (!isNonCritical) window.location.href = "/login";
      }
      // Erreur réseau : la session est conservée ; la requête échoue et
      // sera rejouée plus tard (React Query), sans déconnexion.
      return Promise.reject(error);
    }
  }
);

export default api;

// Helper: always fetch large lists without pagination limit for admin use
const BIG = { page_size: 1000 };

export const authAPI = {
  login: (d)          => api.post("/auth/login/", d),
  logout: (r)         => api.post("/auth/logout/", { refresh: r }),
  me: (config) => api.get("/auth/me/", config),
  updateMe: (d)       => api.patch("/auth/me/", d),
  // Le serveur ferme toutes les sessions du compte et rend de nouveaux jetons
  // à ce poste.
  changePassword: (d) => api.post("/auth/change-password/", d).then((r) => {
    if (r.data?.access) {
      const { user, setAuth } = useAuthStore.getState();
      setAuth(user, r.data.access, r.data.refresh);
    }
    return r;
  }),
  listUsers: (p)      => api.get("/auth/users/", { params: { ...BIG, ...p } }),
  getUser: (id)       => api.get(`/auth/users/${id}/`),
  createUser: (d)     => api.post("/auth/users/", d),
  updateUser: (id, d) => api.patch(`/auth/users/${id}/`, d),
  deleteUser: (id)    => api.delete(`/auth/users/${id}/`),
  toggleActive: (id)  => api.post(`/auth/users/${id}/toggle-active/`),
  adminResetPassword: (id, d) => api.post(`/auth/users/${id}/reset-password/`, d),
  recipients: ()      => api.get("/auth/recipients/"),
};

// Administration du site vitrine public (P4) — permission admin/superadmin.
export const websiteAdminAPI = {
  settings: ()            => api.get("/website/admin/settings/"),
  updateSettings: (d)     => api.patch("/website/admin/settings/", d),
  news: ()                => api.get("/website/admin/news/", { params: BIG }),
  createNews: (d)         => api.post("/website/admin/news/", d),
  updateNews: (id, d)     => api.patch(`/website/admin/news/${id}/`, d),
  deleteNews: (id)        => api.delete(`/website/admin/news/${id}/`),
  contactMessages: ()     => api.get("/website/admin/contact-messages/", { params: BIG }),
  updateContact: (id, d)  => api.patch(`/website/admin/contact-messages/${id}/`, d),
  deleteContact: (id)     => api.delete(`/website/admin/contact-messages/${id}/`),
  // Réponse par e-mail DEPUIS FEBA (adresse officielle) et historique des réponses.
  reponsesContact: (id)   => api.get(`/website/admin/contact-messages/${id}/reponses/`),
  repondreContact: (id, form) => api.post(`/website/admin/contact-messages/${id}/reponses/`, form, { headers: { "Content-Type": "multipart/form-data" } }),
  preregistrations: ()    => api.get("/website/admin/preregistrations/", { params: BIG }),

  // ── FEBA French Heritage Academy (P2) ─────────────────────────────────
  // Ces dossiers étaient enregistrés en base mais AUCUN écran ne les
  // interrogeait : le back-office n'appelait que /preregistrations/, qui
  // ne contient que les demandes FEBA. D'où des soumissions « invisibles ».
  fhaApplications: (params)   => api.get("/website/admin/fha-applications/", { params: { ...BIG, ...params } }),
  fhaApplication: (id)        => api.get(`/website/admin/fha-applications/${id}/`),
  fhaChangeStatus: (id, d)    => api.post(`/website/admin/fha-applications/${id}/change-status/`, d),
  deleteFhaApplication: (id)  => api.delete(`/website/admin/fha-applications/${id}/`),
  // P3/P4 — La fiche PDF et l'export ne passent JAMAIS par une URL
  // publique : ce sont des réponses de requêtes authentifiées, en binaire.
  fhaApplicationSheet: (id)   => api.get(`/website/admin/fha-applications/${id}/sheet/`, { responseType: "blob" }),
  fhaRegenerateSheet: (id)    => api.post(`/website/admin/fha-applications/${id}/regenerate-sheet/`),
  fhaResendConfirmation: (id) => api.post(`/website/admin/fha-applications/${id}/resend-confirmation/`),
  // Envoi groupé : le serveur revalide chaque identifiant dans la portée de
  // l'académie et renvoie un résultat PAR LIGNE.
  fhaBulkResendConfirmation: (ids, skipSent = true) =>
    api.post("/website/admin/fha-applications/bulk-resend-confirmation/", { ids, skip_sent: skipSent }),
  exportFhaApplications: ()   => api.get("/website/admin/fha-applications/export/", { responseType: "blob" }),

  fhaPlacementTests: (params) => api.get("/website/admin/fha-placement-tests/", { params: { ...BIG, ...params } }),
  fhaPlacementTest: (id)      => api.get(`/website/admin/fha-placement-tests/${id}/`),
  schedulePlacementTest: (id, d) => api.post(`/website/admin/fha-placement-tests/${id}/schedule/`, d),
  recordPlacementResult: (id, d) => api.post(`/website/admin/fha-placement-tests/${id}/record-result/`, d),
  deletePlacementTest: (id)   => api.delete(`/website/admin/fha-placement-tests/${id}/`),
  prereg: (id)            => api.get(`/website/admin/preregistrations/${id}/`),
  updatePrereg: (id, d)   => api.patch(`/website/admin/preregistrations/${id}/`, d),
  deletePrereg: (id)      => api.delete(`/website/admin/preregistrations/${id}/`),
  // P2 — La fiche PDF d'une préinscription contient l'adresse et le
  // téléphone d'une famille, et l'âge d'un mineur. Elle sort d'une
  // requête AUTHENTIFIÉE, en binaire, jamais d'une URL /media/ devinable.
  preregSheet: (id)       => api.get(`/website/admin/preregistrations/${id}/sheet/`, { responseType: "blob" }),
  regeneratePreregSheet: (id) => api.post(`/website/admin/preregistrations/${id}/regenerate-sheet/`),
  exportPreregs: ()       => api.get("/website/admin/preregistrations/export/", { responseType: "blob" }),
  heroSlides: ()          => api.get("/website/admin/hero-slides/"),
  updateHeroSlide: (id, d) => api.patch(`/website/admin/hero-slides/${id}/`, d),
};

/**
 * P3 — Rapports mensuels FEBA French Heritage Academy.
 *
 * Le PDF sort d'une requête AUTHENTIFIÉE, en binaire : un rapport
 * mensuel contient les notes, les absences et les appréciations d'un
 * mineur, et une URL /media/ devinable suffirait à l'exposer.
 */
export const monthlyReportsAPI = {
  list:          (params) => api.get("/monthly-reports/reports/", { params: { ...BIG, ...params } }),
  get:           (id)     => api.get(`/monthly-reports/reports/${id}/`),
  create:        (d)      => api.post("/monthly-reports/reports/", d),
  update:        (id, d)  => api.patch(`/monthly-reports/reports/${id}/`, d),
  remove:        (id)     => api.delete(`/monthly-reports/reports/${id}/`),
  pdf:           (id)     => api.get(`/monthly-reports/reports/${id}/pdf/`, { responseType: "blob" }),
  preview:       (id)     => api.get(`/monthly-reports/reports/${id}/pdf/?preview=1`, { responseType: "blob" }),
  regenerate:    (id)     => api.post(`/monthly-reports/reports/${id}/regenerate/`),
  newVersion:    (id)     => api.post(`/monthly-reports/reports/${id}/new-version/`),
  send:          (id)     => api.post(`/monthly-reports/reports/${id}/send/`),
  markReady:     (id)     => api.post(`/monthly-reports/reports/${id}/mark-ready/`),
  cancel:        (id)     => api.post(`/monthly-reports/reports/${id}/cancel/`),
  archive:       (id)     => api.post(`/monthly-reports/reports/${id}/archive/`),
  generateMonth: (d)      => api.post("/monthly-reports/reports/generate-month/", d),
};

// Barème d'appréciations de l'académie active (apps.grades.appreciations).
export const appreciationsAPI = {
  get:     (cycle = "")         => api.get("/grades/appreciations/", { params: { cycle } }),
  save:    (cycle, rules)       => api.put("/grades/appreciations/", { cycle, rules }),
  preview: (d)                  => api.post("/grades/appreciations/preview/", d),
  reset:   (cycle = "")         => api.post("/grades/appreciations/reset/", { cycle, confirm: true }),
};

export const schoolsAPI = {
  list: ()           => api.get("/schools/schools/"),
  get: (id)          => api.get(`/schools/schools/${id}/`),
  update: (id, d)    => api.patch(`/schools/schools/${id}/`, d),
  // Académies (super administrateur) : création typée et initialisée côté serveur.
  createAcademy: (d)  => api.post("/schools/schools/", d),
  deleteAcademy: (id) => api.delete(`/schools/schools/${id}/`),
  setupStatus: (id)   => api.get(`/schools/schools/${id}/setup-status/`),
  languageDiagnostic: (id, mode) => api.get(`/schools/schools/${id}/language-diagnostic/`, { params: { mode } }),
  years: ()          => api.get("/schools/years/", { params: BIG }),
  createYear: (d)    => api.post("/schools/years/", d),
  updateYear: (id,d) => api.patch(`/schools/years/${id}/`, d),
  deleteYear: (id)   => api.delete(`/schools/years/${id}/`),
  activateYear: (id) => api.post(`/schools/years/${id}/set_current/`),
  closeYear: (id)    => api.post(`/schools/years/${id}/close/`),
  levels: ()         => api.get("/schools/levels/", { params: BIG }),
  createLevel: (d)   => api.post("/schools/levels/", d),
  updateLevel: (id,d)=> api.patch(`/schools/levels/${id}/`, d),
  deleteLevel: (id)  => api.delete(`/schools/levels/${id}/`),
  rooms: (p)         => api.get("/schools/rooms/", { params: { ...BIG, ...p } }),
  createRoom: (d)    => api.post("/schools/rooms/", d),
  updateRoom: (id,d) => api.patch(`/schools/rooms/${id}/`, d),
  deleteRoom: (id)   => api.delete(`/schools/rooms/${id}/`),
  // Dynamic room types
  roomTypes: (p)         => api.get("/schools/room-types/", { params: { ...BIG, ...p } }),
  createRoomType: (d)    => api.post("/schools/room-types/", d),
  updateRoomType: (id,d) => api.patch(`/schools/room-types/${id}/`, d),
  deleteRoomType: (id)   => api.delete(`/schools/room-types/${id}/`),
  // Branding / Logo management
  listBranding:     (p)      => api.get("/schools/branding/", { params: { ...BIG, ...p } }),
  activeBranding:   (p)      => api.get("/schools/branding/active/", { params: p }),
  // Identité publique (sans authentification) : logo effectif, favicons, titre visio.
  publicBranding:   (code)   => publicApi.get(`/schools/public-branding/${encodeURIComponent(code)}/`),
  uploadBranding:   (fd)     => api.post("/schools/branding/", fd, { headers: { "Content-Type": "multipart/form-data" } }),
  activateBranding: (id)     => api.post(`/schools/branding/${id}/activate/`),
  deleteBranding:   (id)     => api.delete(`/schools/branding/${id}/`),
};

export const classesAPI = {
  list: (p)         => api.get("/classes/", { params: { ...BIG, ...p } }),
  get: (id)         => api.get(`/classes/${id}/`),
  create: (d)       => api.post("/classes/", d),
  update: (id, d)   => api.patch(`/classes/${id}/`, d),
  delete: (id)      => api.delete(`/classes/${id}/`),
  // Gestion matières M2M
  getSubjects: (id) => api.get(`/classes/${id}/subjects/`),
  setSubjects: (id, subject_ids) => api.post(`/classes/${id}/subjects/`, { subject_ids }),
  removeSubject: (id, subject_id) => api.delete(`/classes/${id}/subjects/`, { data: { subject_id } }),
  mySubjects: () => api.get("/teachers/my_subjects/"),
  myClasses:  () => api.get("/teachers/my_classes/"),
  students:   (id)    => api.get(`/classes/${id}/students/`, { params: BIG }),
  schedule: (id)    => api.get(`/classes/${id}/schedule/`, { params: BIG }),
  homework: (id)    => api.get(`/classes/${id}/homework/`, { params: BIG }),
  copyFromYear: (d)  => api.post(`/classes/copy-from-year/`, d),
};

export const studentsAPI = {
  list: (p)         => api.get("/students/", { params: { ...BIG, ...p } }),
  get: (id)         => api.get(`/students/${id}/`),
  // FIX: send multipart/form-data when payload is FormData (file upload bug fix)
  create: (d)       => d instanceof FormData
    ? api.post("/students/", d, { headers: { "Content-Type": "multipart/form-data" } })
    : api.post("/students/", d),
  update: (id, d)   => d instanceof FormData
    ? api.patch(`/students/${id}/`, d, { headers: { "Content-Type": "multipart/form-data" } })
    : api.patch(`/students/${id}/`, d),
  delete: (id)      => api.delete(`/students/${id}/`),
  bulkDelete: (ids) => api.post(`/students/bulk-delete/`, { ids }),
  // ── Multi-year enrollment ────────────────────────────────────────────────
  enrollments:       (studentId) => api.get("/students/enrollments/", { params: { student: studentId } }),
  addEnrollment:     (d)         => api.post("/students/enrollments/", d),
  updateEnrollment:  (id, d)     => api.patch(`/students/enrollments/${id}/`, d),
  deleteEnrollment:  (id)        => api.delete(`/students/enrollments/${id}/`),
  enroll:            (id, d)     => api.post(`/students/${id}/enroll/`, d),
  removeFromYear:    (id, yearId) => api.post(`/students/${id}/remove-from-year/`, { school_year_id: yearId }),
  bulkRemoveFromYear: (ids, yearId) => api.post(`/students/bulk-remove-from-year/`, { ids, school_year_id: yearId }),
  hardDelete:        (id)        => api.delete(`/students/${id}/`, { params: { hard: true } }),
  reactivate:        (id)        => api.post(`/students/${id}/reactivate/`),
  enrollAllFromYear: (d)         => api.post("/students/enroll-all-from-year/", d),
  enrollClass:       (d)         => api.post("/students/enroll-class/", d),
  promote:           (d)         => api.post("/students/promote/", d),
  // Retirés (audit oct. 2026) : grades / attendance / payments / bulletins
  // pointaient vers /students/<id>/… qui n'existe pas (404) et n'étaient
  // appelés par aucun écran. Utiliser gradesAPI, attendanceAPI, etc.
  checkDuplicate: (p) => api.get("/students/check_duplicate/", { params: p }),
  history: (id)     => api.get(`/students/${id}/history/`),
  endOfYearAssistant: (d) => api.post("/students/end-of-year-assistant/", d),
};

export const teachersAPI = {
  list: (p)         => api.get("/teachers/", { params: { ...BIG, ...p } }),
  get: (id)         => api.get(`/teachers/${id}/`),
  create: (d)       => api.post("/teachers/", d),
  update: (id, d)   => api.patch(`/teachers/${id}/`, d),
  delete: (id)      => api.delete(`/teachers/${id}/`),
  bulkDelete: (ids) => api.post(`/teachers/bulk-delete/`, { ids }),
  schedule: (id)    => api.get(`/teachers/${id}/schedule/`),
  mySubjects: () => api.get("/teachers/my_subjects/"),
  myAssignments: () => api.get("/teachers/my_assignments/"),
  getAssignments: (id) => api.get(`/teachers/${id}/assignments/`),
  setAssignments: (id, assignments) => api.put(`/teachers/${id}/assignments/`, { assignments }),
  myClasses:  () => api.get("/teachers/my_classes/"),
  students:   (id)    => api.get(`/teachers/${id}/students/`),
};

export const parentsAPI = {
  // ── Helpers ────────────────────────────────────────────────────────────────
  checkChildAssignment: (studentId) =>
    api.get("/parents/check_child_assignment/", { params: { student_id: studentId } }),

  // FIX: assign_child via the global endpoint (detail=False)
  assignChild: (parentId, studentId, rel) =>
    api.post("/parents/assign_child/", {
      parent_id: parentId,
      student_id: studentId,
      relationship: rel || "guardian",
    }),

  removeChild: (parentId, studentId) =>
    api.delete("/parents/remove_child/", { params: { parent_id: parentId, student_id: studentId } }),

  // FIX: linkStudent now calls the detail action POST /parents/{id}/link_student/
  linkStudent: (parentId, studentId, rel) =>
    api.post(`/parents/${parentId}/link_student/`, {
      student_id: studentId,
      relationship: rel || "guardian",
    }),

  // FIX: unlinkStudent now calls the detail action POST /parents/{id}/unlink_student/
  unlinkStudent: (parentId, studentId) =>
    api.post(`/parents/${parentId}/unlink_student/`, { student_id: studentId }),

  // ── CRUD ───────────────────────────────────────────────────────────────────
  list: (p)     => api.get("/parents/", { params: { ...BIG, ...p } }),
  me: ()        => api.get("/parents/me/"),
  get: (id)     => api.get(`/parents/${id}/`),
  create: (d)   => api.post("/parents/", d),
  update: (id, d) => api.patch(`/parents/${id}/`, d),
  delete: (id)  => api.delete(`/parents/${id}/`),
  bulkDelete: (ids) => api.post(`/parents/bulk-delete/`, { ids }),
  children: (id) => api.get(`/parents/${id}/children/`),
};

export const subjectsAPI = {
  list: (p)         => api.get("/subjects/", { params: { ...BIG, ...p } }),
  create: (d)       => api.post("/subjects/", d),
  update: (id, d)   => api.patch(`/subjects/${id}/`, d),
  delete: (id)      => api.delete(`/subjects/${id}/`),
};

export const gradesAPI = {
  list: (p)              => api.get("/grades/", { params: { ...BIG, ...p } }),
  listDeleted: ()        => api.get("/grades/", { params: { ...BIG, show_deleted: 1 } }),
  create: (d)            => api.post("/grades/", d),
  update: (id, d)        => api.patch(`/grades/${id}/`, d),
  // FIX v20: justification obligatoire pour soft-delete (envoyée dans le body)
  delete: (id, justification) => api.delete(`/grades/${id}/`, { data: { justification } }),
  bulkDelete: (ids) => api.post(`/grades/bulk-delete/`, { ids }),
  restore: (id)          => api.post(`/grades/${id}/restore/`),
  history: (id)          => api.get(`/grades/${id}/grade_history/`),
  averages: (p)          => api.get("/grades/averages/", { params: p }),
  classAverages: (p)     => api.get("/grades/class-averages/", { params: p }),
  studentSummary: (sid, p) => api.get("/grades/student-summary/", { params: { student: sid, ...p } }),
  bilingual: (p)         => api.get("/grades/bilingual/", { params: p }),
  bulkSave: (d)          => api.post("/grades/bulk_save/", d),
  bulkCreate: (d)        => api.post("/grades/bulk-create/", d),
  allHistory: (p)        => api.get("/grades/all-history/", { params: p }),
  // Barème de saisie et d'affichage de l'élève pour l'année : {"bareme": 10 | 20}.
  bareme: (student, schoolYear) => api.get("/grades/bareme/", { params: { student, school_year: schoolYear } }),
};

export const attendanceAPI = {
  list: (p)         => api.get("/attendance/", { params: { ...BIG, ...p } }),
  create: (d)       => {
    if (d instanceof FormData) {
      return api.post("/attendance/", d, { headers: { "Content-Type": "multipart/form-data" } });
    }
    return api.post("/attendance/", d);
  },
  update: (id, d)   => api.patch(`/attendance/${id}/`, d),
  delete: (id)      => api.delete(`/attendance/${id}/`),
  bulkDelete: (ids) => api.post(`/attendance/bulk-delete/`, { ids }),
  bulk: (d)         => api.post("/attendance/bulk/", d),
  stats: (p)        => api.get("/attendance/stats/", { params: p }),
};

export const scheduleAPI = {
  list: (p)         => api.get("/schedule/", { params: { ...BIG, ...p } }),
  create: (d)       => api.post("/schedule/", d),
  update: (id, d)   => api.patch(`/schedule/${id}/`, d),
  delete: (id)      => api.delete(`/schedule/${id}/`),
  byClass: (id)     => api.get(`/schedule/class/${id}/`, { params: BIG }),
  byTeacher: (id)   => api.get(`/schedule/teacher/${id}/`, { params: BIG }),
};

/**
 * Séances en direct FEBA FHA — endpoint DISTINCT de `scheduleAPI`.
 *
 * P3 : les deux académies ne planifient pas la même chose. FEBA planifie un
 * cours dans une salle physique ; FEBA FHA planifie une séance en ligne,
 * suivie depuis plusieurs fuseaux horaires, donc stockée en UTC. Les
 * mélanger dans un même appel obligeait à laisser vides la moitié des
 * champs et rendait impossible de dire à quelle académie une ligne
 * appartenait.
 *
 * Le serveur refuse cet endpoint (403) à une académie présentielle : ce
 * n'est pas l'onglet React qui protège, c'est l'API.
 */
export const onlineSessionsAPI = {
  list: (p)        => api.get("/schedule/online-sessions/", { params: { ...BIG, ...p } }),
  create: (d)      => api.post("/schedule/online-sessions/", d),
  update: (id, d)  => api.patch(`/schedule/online-sessions/${id}/`, d),
  delete: (id)     => api.delete(`/schedule/online-sessions/${id}/`),
  // Conversion faite côté serveur : laisser chaque client convertir l'UTC
  // lui-même multiplierait les erreurs de changement de jour à minuit.
  week: (timezone) => api.get("/schedule/online-sessions/week/", { params: { timezone } }),
  mine: ()         => api.get("/schedule/online-sessions/my_sessions/"),
};

export const homeworkAPI = {
  list: (p)         => api.get("/homework/", { params: { ...BIG, ...p } }),
  create: (d)       => {
    if (d instanceof FormData) return api.post("/homework/", d, { headers: { "Content-Type": "multipart/form-data" } });
    return api.post("/homework/", d);
  },
  update: (id, d)   => {
    if (d instanceof FormData) return api.patch(`/homework/${id}/`, d, { headers: { "Content-Type": "multipart/form-data" } });
    return api.patch(`/homework/${id}/`, d);
  },
  delete: (id)      => api.delete(`/homework/${id}/`),
  bulkDelete: (ids) => api.post(`/homework/bulk-delete/`, { ids }),
  deleteAttachment: (hwId, attId) => api.delete(`/homework/${hwId}/attachments/${attId}/`),
};

export const paymentsAPI = {
  list: (p)         => api.get("/payments/", { params: { ...BIG, ...p } }),
  // Page « Paiements » : recherche, filtres, tri et pagination côté serveur ;
  // la réponse porte `totaux` (toute la sélection, par devise).
  recherche: (p)    => api.get("/payments/", { params: p }),
  exportXlsx: (p)   => api.get("/payments/", { params: { ...p, export: "xlsx" }, responseType: "blob" }),
  filtres: (p)      => api.get("/payments/filtres/", { params: p }),
  listDeleted: ()   => api.get("/payments/", { params: { ...BIG, show_deleted: 1 } }),
  get: (id)         => api.get(`/payments/${id}/`),
  create: (d)       => api.post("/payments/", d),
  update: (id, d)   => api.patch(`/payments/${id}/`, d),
  delete: (id)      => api.delete(`/payments/${id}/`),
  bulkDelete: (ids) => api.post(`/payments/bulk-delete/`, { ids }),
  restore: (id)     => api.post(`/payments/${id}/restore/`),
  cancel: (id, justification) => api.post(`/payments/${id}/cancel/`, { justification }),
  summary: ()       => api.get("/payments/summary/"),
  tableauDeBord: (p) => api.get("/payments/tableau-de-bord/", { params: p }),
  tableauDeBordDetail: (p) => api.get("/payments/tableau-de-bord/detail/", { params: p }),
  tableauDeBordFiltres: (p) => api.get("/payments/tableau-de-bord/filtres/", { params: p }),
  tableauDeBordExport: (p) => api.get("/payments/tableau-de-bord/detail/", { params: { ...p, export: "csv" }, responseType: "blob" }),
  situation: (p)    => api.get("/payments/situation/", { params: p }),
  situationEleve: (id, p) => api.get(`/payments/situation/eleves/${id}/`, { params: p }),
  situationExport: (p) => api.get("/payments/situation/export/", { params: p, responseType: "blob" }),
  pending: ()       => api.get("/payments/pending/"),
  generateReceipt: (id) => api.post(`/payments/${id}/generate-receipt/`),
  history: (id)     => api.get(`/payments/${id}/history/`),
};

/**
 * Paiement par carte bancaire.
 *
 * Le client n'envoie JAMAIS de montant : il désigne un élève et une nature
 * de frais, et le serveur lit son propre tarif. Un `amount` transmis
 * depuis le navigateur serait, par construction, falsifiable.
 *
 * Aucune donnée de carte ne transite non plus : `checkout()` renvoie une
 * URL vers le formulaire hébergé du prestataire, vers lequel on redirige.
 */
export const cardPaymentsAPI = {
  config:   ()          => api.get("/payments/card/config/"),
  fees:     (studentId) => api.get("/payments/card/fees/", { params: { student: studentId } }),
  checkout: (d)         => api.post("/payments/card/checkout/", d),
  transactions: (p)     => api.get("/payments/card/transactions/", { params: p }),
  // `horsLigne` : remboursement déjà effectué chez le prestataire (FedaPay), constaté ici.
  refund:   (id, amount, horsLigne = false) => api.post(`/payments/card/${id}/refund/`,
                                     { ...(amount ? { amount } : {}), ...(horsLigne ? { rembourse_chez_prestataire: true } : {}) }),
  receipt:  (id)        => api.get(`/payments/card/${id}/receipt/`),
  // Retour du prestataire : le SERVEUR interroge le prestataire (le navigateur ne prouve rien).
  verifier: (id)        => api.post(`/payments/card/${id}/verifier/`),
};

/**
 * Documents officiels — diplômes et certificats.
 *
 * Le fichier n'a JAMAIS d'URL publique : `download()` passe par une route
 * authentifiée qui vérifie l'appartenance avant de diffuser l'octet. Un
 * diplôme accessible par son nom de fichier est un diplôme public.
 */
export const documentsAPI = {
  templates: ()       => api.get("/documents/templates/"),
  list:      (p)      => api.get("/documents/", { params: p }),
  create:    (d)      => api.post("/documents/", d),
  issue:     (id)     => api.post(`/documents/${id}/issue/`),
  revoke:    (id, reason) => api.post(`/documents/${id}/revoke/`, { reason }),
  replace:   (id, d)  => api.post(`/documents/${id}/replace/`, d || {}),
  history:   (id)     => api.get(`/documents/${id}/history/`),
  download:  (id)     => api.get(`/documents/${id}/download/`, { responseType: "blob" }),
  check:     (d)      => api.post("/documents/check/", d),
  preview:   (d)      => api.post("/documents/preview/", d, { responseType: "blob" }),
  batch:     (d)      => api.post("/documents/batch/", d),
  batchIssue: (ids)   => api.post("/documents/batch-issue/", { ids }),
};

/** Gabarits officiels téléversés par l'académie active (diplôme, certificat). */
export const documentTemplatesAPI = {
  list:       ()          => api.get("/documents/academy-templates/"),
  get:        (id)        => api.get(`/documents/academy-templates/${id}/`),
  upload:     (formData)  => api.post("/documents/academy-templates/", formData,
                                     { headers: { "Content-Type": "multipart/form-data" } }),
  configure:  (id, d)     => api.patch(`/documents/academy-templates/${id}/`, d),
  remove:     (id, confirm = false) =>
    api.delete(`/documents/academy-templates/${id}/`, { params: confirm ? { confirm: 1 } : {} }),
  action:     (id, name)  => api.post(`/documents/academy-templates/${id}/${name}/`),
  background: (id)        => api.get(`/documents/academy-templates/${id}/background/`, { responseType: "blob" }),
  original:   (id)        => api.get(`/documents/academy-templates/${id}/original/`, { responseType: "blob" }),
  preview:    (id, d)     => api.post(`/documents/academy-templates/${id}/preview/`, d || {}, { responseType: "blob" }),
};


export const conversationsAPI = {
  // Dossiers personnels, recherche et filtres : dossier, q, non_lus, correspondant, du, au.
  list:     (p)       => api.get("/messages/conversations/", { params: p }),
  compteurs: ()       => api.get("/messages/conversations/compteurs/"),
  correspondants: ()  => api.get("/messages/conversations/correspondants/"),
  marquer:  (id, d)   => api.post(`/messages/conversations/${id}/marquer/`, d),
  important: (id, d)  => api.post(`/messages/conversations/${id}/important/`, d),
  deplacer: (id, d)   => api.post(`/messages/conversations/${id}/deplacer/`, d),
  supprimerDefinitivement: (id) => api.post(`/messages/conversations/${id}/supprimer_definitivement/`),
  get:      (id)      => api.get(`/messages/conversations/${id}/`),
  create:   (d)       => {
    if (d instanceof FormData) return api.post("/messages/conversations/", d, { headers: { "Content-Type": "multipart/form-data" } });
    return api.post("/messages/conversations/", d);
  },
  reply:    (id, d)   => {
    if (d instanceof FormData) return api.post(`/messages/conversations/${id}/reply/`, d, { headers: { "Content-Type": "multipart/form-data" } });
    return api.post(`/messages/conversations/${id}/reply/`, d);
  },
  markRead: (id)      => api.put(`/messages/conversations/${id}/mark_read/`),
  unreadCount: ()     => api.get("/messages/conversations/unread_count/"),
};

// Brouillons de la messagerie interne (privés à leur auteur).
export const messageDraftsAPI = {
  list:   ()       => api.get("/messages/brouillons/"),
  create: (d)      => api.post("/messages/brouillons/", d),
  update: (id, d)  => api.patch(`/messages/brouillons/${id}/`, d),
  delete: (id)     => api.delete(`/messages/brouillons/${id}/`),
};

export const messagesAPI = {
  inbox: ()         => api.get("/messages/inbox/"),
  sent: ()          => api.get("/messages/sent/"),
  unreadCount: ()   => api.get("/messages/unread-count/"),
  // `send` et `delete` retirés (audit oct. 2026) : /messages/ est en lecture
  // seule côté serveur (405) et aucun écran ne les appelait. L'envoi passe
  // par conversationsAPI.
  reply: (id, d) => {
    if (d instanceof FormData) {
      return api.post(`/messages/${id}/reply/`, d, { headers: { "Content-Type": "multipart/form-data" } });
    }
    return api.post(`/messages/${id}/reply/`, d);
  },
  markRead: (id)    => api.put(`/messages/${id}/read/`),
};

export const announcementsAPI = {
  list: (p)         => api.get("/announcements/", { params: { ...BIG, ...p } }),
  create: (d, isFile) => isFile
    ? api.post("/announcements/", d, { headers: { "Content-Type": "multipart/form-data" } })
    : api.post("/announcements/", d),
  update: (id, d, isFile) => isFile
    ? api.patch(`/announcements/${id}/`, d, { headers: { "Content-Type": "multipart/form-data" } })
    : api.patch(`/announcements/${id}/`, d),
  delete: (id)      => api.delete(`/announcements/${id}/`),
  bulkDelete: (ids) => api.post(`/announcements/bulk-delete/`, { ids }),
};

export const notificationsAPI = {
  list: ()          => api.get("/notifications/"),
  unreadCount: ()   => api.get("/notifications/unread-count/"),
  markRead: (id)    => api.put(`/notifications/${id}/read/`),
  markAllRead: ()   => api.put("/notifications/read-all/"),
};

// V8 — Incidents techniques (super administrateur uniquement)
export const incidentsAPI = {
  signalerInterface: (d) => api.post("/incidents/frontend/", d),
  list:    (p)      => api.get("/incidents/", { params: p }),
  detail:  (id)     => api.get(`/incidents/${id}/`),
  stats:   ()       => api.get("/incidents/stats/"),
  update:  (id, d)  => api.patch(`/incidents/${id}/`, d),
  resolve: (id, d)  => api.post(`/incidents/${id}/resolve/`, d || {}),
  reopen:  (id)     => api.post(`/incidents/${id}/reopen/`, {}),
};

export const bulletinsAPI = {
  list: (p)          => api.get("/bulletins/", { params: { ...BIG, ...p } }),
  // Nombre de bulletins (1 ou 2) de chaque trimestre, par année scolaire (et donc par académie).
  configuration: (schoolYear) => api.get("/bulletins/configuration/", { params: { school_year: schoolYear } }),
  setConfiguration: (d) => api.put("/bulletins/configuration/", d),
  versions: (id)     => api.get(`/bulletins/${id}/versions/`),
  generate: (d)      => api.post("/bulletins/generate/", d),
  generateClass: (d) => api.post("/bulletins/generate-class/", d),
  generateAll: (d)   => api.post("/bulletins/generate-all/", d),
  // Commentaire du directeur : un bulletin (PDF régénéré) ou une portée.
  comment: (id, d)   => api.post(`/bulletins/${id}/comment/`, d),
  commentTarget: (d) => api.post("/bulletins/comment-target/", d),
  // Aperçu PDF (moteur officiel, aucune écriture) : renvoyé en mémoire.
  preview: (d)       => api.post("/bulletins/preview/", d, { responseType: "blob" }),
  commentPreview: (d) => api.post("/bulletins/comment-preview/", d),
  createOperation: (d) => api.post("/bulletins/operations/", d),
  operation: (id)    => api.get(`/bulletins/operations/${id}/`),
  operations: ()     => api.get("/bulletins/operations/"),
  delete: (id)       => api.delete(`/bulletins/${id}/`),
  bulkDelete: (ids)  => api.post(`/bulletins/bulk-delete/`, { ids }),
};

export const avatarAPI = {
  upload: (file) => {
    const fd = new FormData();
    fd.append("avatar", file);
    return api.post("/auth/avatar/", fd, { headers: { "Content-Type": "multipart/form-data" } });
  },
  delete: () => api.delete("/auth/avatar/"),
};

export const dashboardAPI = {
  admin:   ()       => api.get("/dashboard/admin/"),
  teacher: ()       => api.get("/dashboard/teacher/"),
  parent:  ()       => api.get("/dashboard/parent/"),
  student: ()       => api.get("/dashboard/student/"),
};

// Module Fichiers Utilisateurs (nouvelle fonctionnalité)
export const userFilesAPI = {
  list:     (params) => api.get("/user-files/", { params }),
  get:      (id)     => api.get(`/user-files/${id}/`),
  create:   (d)      => api.post("/user-files/", d, { headers: { "Content-Type": "multipart/form-data" } }),
  // FIX BUG N°9 : le payload était remplacé par l'objet {headers} —
  // le PATCH envoyait les en-têtes comme données et perdait le contenu.
  update:   (id, d)  => d instanceof FormData
    ? api.patch(`/user-files/${id}/`, d, { headers: { "Content-Type": "multipart/form-data" } })
    : api.patch(`/user-files/${id}/`, d),
  replace:  (id, d)  => api.put(`/user-files/${id}/`, d, { headers: { "Content-Type": "multipart/form-data" } }),
  delete:   (id)     => api.delete(`/user-files/${id}/`),
  download: (id)     => api.get(`/user-files/${id}/download/`, { responseType: "blob" }),
};

/**
 * API de gestion plateforme — superadmin uniquement.
 * Permet la gestion du cycle de vie des établissements clients SaaS
 * (création, suspension, changement de plan...).
 */
export const platformAPI = {
  listSchools: (p)        => api.get("/platform/schools/", { params: p }),
  createSchool: (d)       => api.post("/platform/schools/", d),
  getSchool: (slug)       => api.get(`/platform/schools/${slug}/`),
  updateSchool: (slug, d) => api.patch(`/platform/schools/${slug}/`, d),
  suspendSchool: (slug, reason) =>
    api.post(`/platform/schools/${slug}/suspend/`, { reason }),
  reactivateSchool: (slug) =>
    api.post(`/platform/schools/${slug}/reactivate/`),
  stats: ()               => api.get("/platform/stats/"),
};

/* ── Salles virtuelles (visioconférence Jitsi) ─────────────────────────── */
export const virtualAPI = {
  list: (p)          => api.get("/virtual-rooms/", { params: { ...BIG, ...p } }),
  create: (d)        => api.post("/virtual-rooms/", d),
  update: (id, d)    => api.patch(`/virtual-rooms/${id}/`, d),
  delete: (id)       => api.delete(`/virtual-rooms/${id}/`),
  bulkDelete: (ids)  => api.post(`/virtual-rooms/bulk-delete/`, { ids }),
  join: (id)         => api.post(`/virtual-rooms/${id}/join/`),
  meetingStatus: (id) => api.get(`/virtual-rooms/${id}/meeting-status/`),
  recordings: (id)   => api.get(`/virtual-rooms/${id}/recordings/`),
  recordingDownload: (id, recordId) => api.post(`/virtual-rooms/${id}/recordings/${encodeURIComponent(recordId)}/download/`),
  end: (id)          => api.post(`/virtual-rooms/${id}/end/`),
  leave: (id)        => api.post(`/virtual-rooms/${id}/leave/`),
  participants: (id) => api.get(`/virtual-rooms/${id}/participants/`),
};

/* ── Envois d'e-mails groupés par académie (P1) ────────────────────────
   Le navigateur n'envoie que des RÈGLES d'audience : la liste des
   destinataires est recalculée et revalidée par le serveur. */
export const massEmailAPI = {
  options:    (academyId)        => api.get("/mass-email/options/", { params: { academy_id: academyId || undefined } }),
  recipients: (academyId, p)     => api.get("/mass-email/recipients/", { params: { academy_id: academyId || undefined, ...p } }),
  preview:    (d)                => api.post("/mass-email/preview/", d),
  campaigns:  (academyId, p)     => api.get("/mass-email/campaigns/", { params: { academy_id: academyId || undefined, ...p } }),
  // Brouillons (privés à leur auteur), pièces jointes de brouillon, signature personnelle.
  brouillons: (academyId)        => api.get("/mass-email/brouillons/", { params: { academy_id: academyId || undefined } }),
  creerBrouillon: (academyId, d) => api.post("/mass-email/brouillons/", { ...d, academy_id: academyId || undefined }),
  majBrouillon: (id, academyId, d) => api.patch(`/mass-email/brouillons/${id}/`, d, { params: { academy_id: academyId || undefined } }),
  supprimerBrouillon: (id, academyId) => api.delete(`/mass-email/brouillons/${id}/`, { params: { academy_id: academyId || undefined } }),
  ajouterPieces: (id, academyId, files) => {
    const form = new FormData();
    for (const f of files) form.append("attachments", f);
    return api.post(`/mass-email/brouillons/${id}/pieces/`, form, { params: { academy_id: academyId || undefined }, headers: { "Content-Type": "multipart/form-data" } });
  },
  retirerPiece: (id, pieceId, academyId) => api.delete(`/mass-email/brouillons/${id}/pieces/${pieceId}/`, { params: { academy_id: academyId || undefined } }),
  signature:  ()                 => api.get("/mass-email/signature/"),
  majSignature: (texte)          => api.put("/mass-email/signature/", { texte }),
  // Avec pièces jointes : multipart (`payload` JSON + fichiers). Le
  // serveur revalide formats, signatures et tailles.
  create:     (d, files = [])    => {
    if (!files.length) return api.post("/mass-email/campaigns/", d);
    const form = new FormData();
    form.append("payload", JSON.stringify(d));
    files.forEach((f) => form.append("attachments", f));
    return api.post("/mass-email/campaigns/", form, { headers: { "Content-Type": "multipart/form-data" } });
  },
  campaign:   (id, academyId)    => api.get(`/mass-email/campaigns/${id}/`, { params: { academy_id: academyId || undefined } }),
  retryFailed:(id, academyId)    => api.post(`/mass-email/campaigns/${id}/retry-failed/`, { academy_id: academyId || undefined }),
};

/* ── Échéanciers et relances de paiement (P1) ──────────────────────── */
export const feeSchedulesAPI = {
  list:   ()       => api.get("/payments/fee-schedules/"),
  create: (d)      => api.post("/payments/fee-schedules/", d),
  update: (id, d)  => api.patch(`/payments/fee-schedules/${id}/`, d),
  delete: (id)     => api.delete(`/payments/fee-schedules/${id}/`),
  arrangements:      (feeId) => api.get("/payments/fee-arrangements/", { params: { fee_schedule: feeId } }),
  createArrangement: (d)     => api.post("/payments/fee-arrangements/", d),
  deleteArrangement: (id)    => api.delete(`/payments/fee-arrangements/${id}/`),
  historique:        (p)     => api.get("/payments/fee-schedules/historique/", { params: p }),
};

/** Remises et exonérations (jamais supprimées : annulées avec un motif), échéanciers personnels, journal. */
export const remisesAPI = {
  list:      (p)        => api.get("/payments/regles-remise/", { params: p }),
  create:    (d)        => api.post("/payments/regles-remise/", d),
  update:    (id, d)    => api.patch(`/payments/regles-remise/${id}/`, d),
  annuler:   (id, motif) => api.post(`/payments/regles-remise/${id}/annuler/`, { motif }),
  reactiver: (id, motif) => api.post(`/payments/regles-remise/${id}/reactiver/`, { motif }),
  impact:    (id)       => api.get(`/payments/regles-remise/${id}/impact/`),
};
export const echeanciersAPI = {
  list:     (p) => api.get("/payments/echeanciers-eleves/", { params: p }),
  definir:  (d) => api.post("/payments/echeanciers-eleves/", d),
  retablir: (d) => api.post("/payments/echeanciers-eleves/retablir/", d),
};
export const baremesAPI = {
  list:     ()      => api.get("/payments/baremes/"),
  importer: (fichier) => api.post("/payments/baremes/", { fichier, confirmation: true }),
};
export const journalFinancierAPI = {
  list: (p) => api.get("/payments/journal-financier/", { params: p }),
};

export const remindersAPI = {
  status:  ()      => api.get("/payments/reminders/status/"),
  policy:  ()      => api.get("/payments/reminders/policy/"),
  updatePolicy: (d) => api.patch("/payments/reminders/policy/", d),
  preview: (p)     => api.get("/payments/reminders/preview/", { params: p }),
  run:     ()      => api.post("/payments/reminders/run/", { confirm: true }),
  history: (p)     => api.get("/payments/reminders/history/", { params: p }),
  runs:    ()      => api.get("/payments/reminders/runs/"),
};

/* ── Boîte d'envoi et diagnostic SMTP ──────────────────────────────── */
/**
 * Boîte professionnelle contact@globalfeba.com (Hostinger, IMAP) : copie synchronisée,
 * actions appliquées chez le fournisseur. Aucun identifiant de la boîte ne transite ici.
 */
export const boiteMailAPI = {
  etat:        ()          => api.get("/boite-mail/etat/"),
  messages:    (p)         => api.get("/boite-mail/messages/", { params: p }),
  message:     (id, images) => api.get(`/boite-mail/messages/${id}/`, { params: images ? { images: 1 } : {} }),
  action:      (id, action) => api.post(`/boite-mail/messages/${id}/action/`, { action }),
  actions:     (ids, action) => api.post("/boite-mail/actions/", { ids, action }),
  piece:       (id)        => api.get(`/boite-mail/pieces/${id}/`, { responseType: "blob" }),
  envoyer:     (form)      => api.post("/boite-mail/envoyer/", form, { headers: { "Content-Type": "multipart/form-data" } }),
  synchroniser: ()         => api.post("/boite-mail/synchroniser/"),
  acces:       ()          => api.get("/boite-mail/acces/"),
  majAcces:    (d)         => api.put("/boite-mail/acces/", d),
  journal:     ()          => api.get("/boite-mail/journal/"),
};

export const outboxAPI = {
  list:       (p)        => api.get("/notifications/outbox/", { params: p }),
  detail:     (id, p)    => api.get(`/notifications/outbox/${id}/`, { params: p }),
  retry:      (id, p)    => api.post(`/notifications/outbox/${id}/retry/`, {}, { params: p }),
  // Fichier récupéré AVEC le jeton (jamais par une URL publique).
  attachment: (id, attId, inline = false, p = {}) =>
    api.get(`/notifications/outbox/${id}/attachments/${attId}/`, {
      params: { ...p, inline: inline ? 1 : undefined }, responseType: "blob",
    }),
  config:     (check = false) => api.get("/notifications/email-config/", { params: { check: check ? 1 : undefined } }),
  testSend:   (to)       => api.post("/notifications/email-config/test/", { to }),
  smsList:    (p)        => api.get("/notifications/sms/", { params: p }),
  smsRetry:   (id, p)    => api.post(`/notifications/sms/${id}/retry/`, {}, { params: p }),
};

// Le client envoie du JSON par défaut : un fichier doit le préciser, sinon le serveur le refuse.
const envoi = (d) => (d instanceof FormData ? { headers: { "Content-Type": "multipart/form-data" } } : undefined);

export const suiviAPI = {
  eleves: (p) => api.get("/suivi/eleves/", { params: { page_size: 100, ...p } }),
  fiche: (id, p) => api.get(`/suivi/eleves/${id}/fiche/`, { params: p }),
  comparer: (id, p) => api.get(`/suivi/eleves/${id}/comparer/`, { params: p }),
  niveaux: () => api.get("/suivi/niveaux/"),
  modifierNiveau: (id, d) => api.patch(`/suivi/niveaux/${id}/`, d),
  referentiels: () => api.get("/suivi/referentiels/", { params: BIG }),
  creerReferentiel: (d) => api.post("/suivi/referentiels/", d),
  modifierReferentiel: (id, d) => api.patch(`/suivi/referentiels/${id}/`, d),
  competences: (p) => api.get("/suivi/competences/", { params: { ...BIG, ...p } }),
  creerCompetence: (d) => api.post("/suivi/competences/", d),
  modifierCompetence: (id, d) => api.patch(`/suivi/competences/${id}/`, d),
  evaluationsCompetences: (p) => api.get("/suivi/evaluations-competences/", { params: { ...BIG, ...p } }),
  evaluerCompetence: (d) => api.post("/suivi/evaluations-competences/", d),
  evaluerLot: (d) => api.post("/suivi/evaluations-competences/lot/", d),
  supprimerCompetence: (id) => api.delete(`/suivi/competences/${id}/`),
  exporterCompetences: () => api.get("/suivi/competences/exporter/", { responseType: "blob" }),
  importerCompetences: (d) => api.post("/suivi/competences/importer/", d, envoi(d)),
  dupliquerReferentiel: (id) => api.post(`/suivi/referentiels/${id}/dupliquer/`),
  supprimerReferentiel: (id) => api.delete(`/suivi/referentiels/${id}/`),
  deciderCompetence: (id, d) => api.post(`/suivi/evaluations-competences/${id}/decider/`, d),
  creerEvaluation: (d) => api.post("/suivi/evaluations/", d),
  creerObservation: (d) => api.post("/suivi/observations/", d),
  observations: (p) => api.get("/suivi/observations/", { params: { ...BIG, ...p } }),
  objectifs: (p) => api.get("/suivi/objectifs/", { params: { ...BIG, ...p } }),
  creerObjectif: (d) => api.post("/suivi/objectifs/", d),
  modifierObjectif: (id, d) => api.patch(`/suivi/objectifs/${id}/`, d),
  archiverObjectif: (id) => api.post(`/suivi/objectifs/${id}/archiver/`),
  desarchiverObjectif: (id) => api.post(`/suivi/objectifs/${id}/desarchiver/`),
  plans: (p) => api.get("/suivi/plans/", { params: { ...BIG, ...p } }),
  creerPlan: (d) => api.post("/suivi/plans/", d),
  modifierPlan: (id, d) => api.patch(`/suivi/plans/${id}/`, d),
  creerAction: (d) => api.post("/suivi/actions/", d),
  modifierAction: (id, d) => api.patch(`/suivi/actions/${id}/`, d),
  rapports: (p) => api.get("/suivi/rapports/", { params: { ...BIG, ...p } }),
  creerRapport: (d) => api.post("/suivi/rapports/", d),
  modifierRapport: (id, contenu) => api.patch(`/suivi/rapports/${id}/`, { contenu }),
  validerRapport: (id) => api.post(`/suivi/rapports/${id}/valider/`),
  publierRapport: (id) => api.post(`/suivi/rapports/${id}/publier/`),
  nouvelleVersionRapport: (id) => api.post(`/suivi/rapports/${id}/nouvelle_version/`),
  pdfRapport: (id) => api.get(`/suivi/rapports/${id}/pdf/`, { responseType: "blob" }),
  alertes: (p) => api.get("/suivi/alertes/", { params: { ...BIG, ...p } }),
  deciderAlerte: (id, d) => api.post(`/suivi/alertes/${id}/decider/`, d),
  detecterAlertes: () => api.post("/suivi/alertes/detecter/"),
  reglesAlertes: () => api.get("/suivi/alertes/regles/"),
  modifierRegle: (d) => api.patch("/suivi/alertes/regles/", d),
  activation: () => api.get("/suivi/activation/"),
  activer: (id, d) => api.patch(`/suivi/activation/${id}/`, d),
  parametres: () => api.get("/suivi/parametres/"),
  modifierParametres: (d) => api.patch("/suivi/parametres/modifier/", d),
};

export const evaluationsAPI = {
  questions: (p) => api.get("/evaluations/questions/", { params: { ...BIG, ...p } }),
  creerQuestion: (d) => api.post("/evaluations/questions/", d),
  modifierQuestion: (id, d) => api.patch(`/evaluations/questions/${id}/`, d, envoi(d)),
  archiverQuestion: (id, archive) => api.post(`/evaluations/questions/${id}/archiver/`, { archive }),
  dupliquerQuestion: (id) => api.post(`/evaluations/questions/${id}/dupliquer/`),
  supprimerQuestion: (id) => api.delete(`/evaluations/questions/${id}/`),
  apercu: (id) => api.get(`/evaluations/epreuves/${id}/apercu/`),
  resultatsPdf: (id) => api.get(`/evaluations/epreuves/${id}/resultats_pdf/`, { responseType: "blob" }),
  importerQuestions: (d) => api.post("/evaluations/questions/importer/", d, envoi(d)),
  exporterQuestions: () => api.get("/evaluations/questions/exporter/", { responseType: "blob" }),
  epreuves: (p) => api.get("/evaluations/epreuves/", { params: { ...BIG, ...p } }),
  epreuve: (id) => api.get(`/evaluations/epreuves/${id}/`),
  creerEpreuve: (d) => api.post("/evaluations/epreuves/", d),
  modifierEpreuve: (id, d) => api.patch(`/evaluations/epreuves/${id}/`, d),
  supprimerEpreuve: (id) => api.delete(`/evaluations/epreuves/${id}/`),
  ajouterQuestion: (id, d) => api.post(`/evaluations/epreuves/${id}/ajouter_question/`, d),
  retirerQuestion: (id, ligne) => api.post(`/evaluations/epreuves/${id}/retirer_question/`, { ligne }),
  publier: (id) => api.post(`/evaluations/epreuves/${id}/publier/`),
  ajusterDates: (id, d) => api.post(`/evaluations/epreuves/${id}/ajuster_dates/`, d),
  reordonner: (id, lignes) => api.post(`/evaluations/epreuves/${id}/reordonner/`, { lignes }),
  fermer: (id) => api.post(`/evaluations/epreuves/${id}/fermer/`),
  publierResultats: (id, publies) => api.post(`/evaluations/epreuves/${id}/publier_resultats/`, { publies }),
  statistiques: (id) => api.get(`/evaluations/epreuves/${id}/statistiques/`),
  copies: (id) => api.get(`/evaluations/epreuves/${id}/copies/`),
  transferer: (id, d) => api.post(`/evaluations/epreuves/${id}/transferer/`, d),
  exporterResultats: (id) => api.get(`/evaluations/epreuves/${id}/exporter_resultats/`, { responseType: "blob" }),
  copie: (id) => api.get(`/evaluations/copies/${id}/`),
  corriger: (id, d) => api.post(`/evaluations/copies/${id}/corriger/`, d),
  valider: (id) => api.post(`/evaluations/copies/${id}/valider/`),
  choisir: (id) => api.post(`/evaluations/copies/${id}/choisir/`),
  mesEpreuves: () => api.get("/evaluations/passage/"),
  demarrer: (id) => api.post(`/evaluations/passage/${id}/demarrer/`),
  tentative: (id) => api.get(`/evaluations/passage/${id}/tentative/`),
  repondre: (id, d) => api.post(`/evaluations/passage/${id}/repondre/`, d, envoi(d)),
  remettre: (id) => api.post(`/evaluations/passage/${id}/remettre/`),
  evenement: (id, type) => api.post(`/evaluations/passage/${id}/evenement/`, { type }),
  resultats: () => api.get("/evaluations/passage/resultats/"),
  resultat: (id) => api.get(`/evaluations/passage/${id}/resultat/`),
};

// Centre d'analyse (lecture seule ; périmètre appliqué par le serveur).
export const analyticsAPI = {
  filtres:     (p) => api.get("/analytics/filtres/", { params: p }),
  effectifs:   (p) => api.get("/analytics/effectifs/", { params: p }),
  resultats:   (p) => api.get("/analytics/resultats/", { params: p }),
  matieres:    (p) => api.get("/analytics/matieres/", { params: p }),
  enseignants: (p) => api.get("/analytics/enseignants/", { params: p }),
  presences:   (p) => api.get("/analytics/presences/", { params: p }),
  eleve:       (id, p) => api.get(`/analytics/eleves/${id}/`, { params: p }),
  mesEleves:   () => api.get("/analytics/mes-eleves/"),
  vueEnsemble: (p) => api.get("/analytics/vue-ensemble/", { params: p }),
  matieresDetail: (p) => api.get("/analytics/matieres/detail/", { params: p }),
  classes:     (p) => api.get("/analytics/classes/", { params: p }),
  enseignantsProfils: (p) => api.get("/analytics/enseignants/profils/", { params: p }),
};
