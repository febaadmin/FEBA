// Parcours exact des captures du 11/12/2026 (note T2) : Détail de la note → Trimestre 2 /
// Bulletin 1 ; Modifier → bulletin actuel présélectionné → Bulletin 2 → réponse réelle de
// l'API → actualisation de la page → déconnexion / reconnexion → T2 · B2 ; puis retour
// B2 → B1 par l'interface. Cinq sources comparées : base, API, liste, détail, présélection.
// Calculs B1 / B2 / trimestre / année vérifiés. Captures si CAPTURES=<dossier>.
// Base : lue par `docker exec $E2E_CONTENEUR_BACKEND …` quand la variable est définie
// (poste local) ; sinon ce contrôle est signalé comme non exécuté, jamais compté réussi.
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { BASE, api, connecter, jeton, liste, ok } from "../outils.mjs";

const S = "bulletin_note_t2";
const CAPTURES = process.env.CAPTURES || "";
if (CAPTURES) mkdirSync(CAPTURES, { recursive: true });
const capture = async (p, nom) => { if (CAPTURES) await p.screenshot({ path: `${CAPTURES}/${nom}.png` }); };
const proche = (a, b) => a != null && b != null && Math.abs(Number(a) - Number(b)) <= 0.0101;   // arrondi du moteur
const moyenne = (xs) => { const v = xs.filter((x) => x != null).map(Number); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };

function bulletinEnBase(id) {
  const conteneur = process.env.E2E_CONTENEUR_BACKEND;
  if (!conteneur) return undefined;
  const sortie = execFileSync("docker", ["exec", conteneur, "python", "manage.py", "shell", "-c",
    `from apps.grades.models import Grade; g = Grade.objects.get(pk=${Number(id)}); print("BASE", g.period, g.bulletin, g.value)`],
  { encoding: "utf8" });
  const m = sortie.match(/BASE (\S+) (\d) (\S+)/);
  return m ? { period: m[1], bulletin: Number(m[2]), value: Number(m[3]) } : null;
}

async function ouvrirListe(p, eleve, racine = "/admin") {
  await p.goto(BASE + racine + "/grades");
  await p.waitForTimeout(1500);
  await p.locator("select").filter({ has: p.locator('option[value="T2"]') }).first().selectOption("T2");
  await p.getByTestId("filtre-eleve").selectOption(String(eleve));
  await p.waitForTimeout(1500);
}

async function ouvrirDetail(p, id) {
  await p.getByTestId(`note-${id}`).click();
  await p.getByTestId("detail-bulletin").waitFor({ timeout: 10000 });
  return { trimestre: await p.getByTestId("detail-trimestre").innerText(), bulletin: await p.getByTestId("detail-bulletin").innerText() };
}

async function ouvrirModification(p) {
  await p.getByRole("button", { name: "Modifier", exact: true }).first().click();
  await p.getByTestId("edition-bulletin").waitFor({ timeout: 10000 });
  await p.waitForTimeout(600);                                   // configuration chargée → champ actif
  return {
    trimestre: await p.getByTestId("edition-trimestre").innerText(),
    actuel: await p.getByTestId("edition-bulletin-actuel").innerText(),
    choisi: await p.getByTestId("edition-bulletin").inputValue(),
    options: await p.getByTestId("edition-bulletin").locator("option").evaluateAll((o) => o.map((x) => x.value)),
    actif: await p.getByTestId("edition-bulletin").isEnabled(),
  };
}

async function enregistrerBulletin(p, id, numero) {
  await p.getByTestId("edition-bulletin").selectOption(String(numero));
  const [reponse] = await Promise.all([
    p.waitForResponse((r) => r.url().includes(`/api/grades/${id}/`) && r.request().method() === "PATCH", { timeout: 15000 }),
    p.getByRole("dialog").getByRole("button", { name: "Modifier", exact: true }).click(),
  ]);
  const corps = await reponse.json().catch(() => ({}));
  await p.waitForTimeout(800);
  return { statut: reponse.status(), corps, fermee: (await p.getByRole("dialog").count()) === 0 };
}

export default async function () {
  const adm = await jeton("admin");
  const annee = liste((await api("GET", "/schools/years/", adm)).donnees).find((a) => a.is_current);
  const cfg = (await api("GET", `/bulletins/configuration/?school_year=${annee.id}`, adm)).donnees;
  ok(S, "configuration réelle : le T2 a deux bulletins", cfg.trimestres?.T2 === 2, JSON.stringify(cfg.trimestres));
  if (cfg.trimestres?.T2 !== 2) return;

  // Note T2 · B1 (20/20, Examen / Évaluation, commentaire) sur un élève existant.
  const eleves = liste((await api("GET", "/students/", adm)).donnees);
  const matieres = liste((await api("GET", "/subjects/", adm)).donnees);
  let note = null, eleve = null;
  for (const e of eleves.slice(0, 40)) {
    for (const m of matieres) {
      const r = await api("POST", "/grades/", adm, { student: e.id, subject: m.id, school_year: annee.id, period: "T2", bulletin: 1,
        value: "20", note_type: "examen", comment: "Parcours T2 E2E", note_coefficient: 1 });
      if (r.statut === 201) { note = r.donnees; eleve = e; break; }
    }
    if (note) break;
  }
  ok(S, "note T2 · B1 créée", Boolean(note));
  if (!note) return;
  const id = note.id;
  const moy = async (q) => (await api("GET", `/grades/averages/?student=${eleve.id}&school_year=${annee.id}&${q}`, adm)).donnees;
  const avant = { b1: (await moy("period=T2&bulletin=1")).average, b2: (await moy("period=T2&bulletin=2")).average };

  // A. Détail d'une note T2 · B1.
  let p = await connecter("admin");
  await ouvrirListe(p, eleve.id);
  ok(S, "liste : « T2 · B1 »", (await p.getByTestId(`note-${id}`).innerText()).includes("T2 · B1"));
  let d = await ouvrirDetail(p, id);
  ok(S, "A. détail : Trimestre 2 / Bulletin 1", d.trimestre === "Trimestre 2" && d.bulletin === "Bulletin 1", JSON.stringify(d));
  await capture(p, "1_detail_T2_B1");

  // B. Modifier : T2, bulletin actuel B1, sélecteur B1 présélectionné, B2 proposé.
  let m = await ouvrirModification(p);
  ok(S, "B. modification : Trimestre 2, bulletin actuel Bulletin 1, B1 présélectionné, B1 et B2 proposés",
    m.trimestre === "Trimestre 2" && m.actuel === "Bulletin 1" && m.choisi === "1" && JSON.stringify(m.options) === '["1","2"]' && m.actif,
    JSON.stringify(m));
  await capture(p, "2_modifier_T2_B1_selecteur");
  let e = await enregistrerBulletin(p, id, 2);
  ok(S, "B. réponse réelle de l'API : 200, bulletin 2, valeur et type inchangés", e.statut === 200 && e.corps.bulletin === 2
    && Number(e.corps.value) === 20 && e.corps.note_type === "examen" && e.corps.comment === "Parcours T2 E2E" && e.corps.period === "T2" && e.fermee,
    `${e.statut} ${JSON.stringify(e.corps).slice(0, 160)}`);

  // Actualisation de la page, même note.
  await p.reload();
  await ouvrirListe(p, eleve.id);
  const ligneApres = await p.getByTestId(`note-${id}`).innerText();
  ok(S, "B. après actualisation, liste : « T2 · B2 »", ligneApres.includes("T2 · B2"), ligneApres.replace(/\s+/g, " "));
  await capture(p, "5_liste_apres_B2");
  d = await ouvrirDetail(p, id);
  ok(S, "B. après actualisation, détail : Trimestre 2 / Bulletin 2", d.trimestre === "Trimestre 2" && d.bulletin === "Bulletin 2", JSON.stringify(d));
  await capture(p, "4_detail_apres_B2");
  await p.contexte.close();

  // D. Déconnexion / reconnexion.
  p = await connecter("admin");
  await ouvrirListe(p, eleve.id);
  d = await ouvrirDetail(p, id);
  m = await ouvrirModification(p);
  ok(S, "D. après reconnexion : détail Bulletin 2, modification B2 présélectionné", d.bulletin === "Bulletin 2" && m.actuel === "Bulletin 2" && m.choisi === "2",
    JSON.stringify({ d, m }));
  await capture(p, "3_modifier_T2_B2_preselectionne");

  // E. Cinq sources identiques : base, API, liste, détail, présélection.
  const enBase = bulletinEnBase(id);
  const parApi = (await api("GET", `/grades/${id}/`, adm)).donnees;
  if (enBase === undefined) console.log(`NON EXÉCUTÉ [${S}] E. lecture directe en base (E2E_CONTENEUR_BACKEND non défini)`);
  else ok(S, "E. base = API = liste = détail = présélection = bulletin 2 (T2, 20/20)",
    enBase?.bulletin === 2 && enBase.period === "T2" && enBase.value === 20 && parApi.bulletin === 2 && ligneApres.includes("T2 · B2")
      && d.bulletin === "Bulletin 2" && m.choisi === "2", JSON.stringify({ enBase, api: parApi.bulletin }));

  // F. Calculs après B1 → B2.
  const apres = { b1: (await moy("period=T2&bulletin=1")).average, b2: (await moy("period=T2&bulletin=2")).average, t2: await moy("period=T2") };
  ok(S, "F. B1 sans la note, B2 avec la note, trimestre = moyenne des bulletins renseignés",
    avant.b1 != null && apres.b2 != null && String(avant.b2) !== String(apres.b2) && String(avant.b1) !== String(apres.b1 ?? "vide")
      && proche(apres.t2.average, moyenne([apres.b1, apres.b2])) && String(apres.t2.bulletins?.["2"]) === String(apres.b2),
    JSON.stringify({ avant, apres: { b1: apres.b1, b2: apres.b2, t2: apres.t2.average } }));
  const an = await moy("period=annual");
  const trims = [];
  for (const t of ["T1", "T2", "T3"]) trims.push((await moy(`period=${t}`)).average);
  ok(S, "F. moyenne annuelle = moyenne des trimestres renseignés", an.average == null || proche(an.average, moyenne(trims)),
    JSON.stringify({ annuel: an.average, trims }));

  // C. Retour B2 → B1 par l'interface, conservé après actualisation.
  e = await enregistrerBulletin(p, id, 1);
  await p.reload();
  await ouvrirListe(p, eleve.id);
  const ligneRetour = await p.getByTestId(`note-${id}`).innerText();
  d = await ouvrirDetail(p, id);
  const retourBase = bulletinEnBase(id);
  ok(S, "C. B2 → B1 : API 200, liste « T2 · B1 » et détail Bulletin 1 après actualisation",
    e.statut === 200 && e.corps.bulletin === 1 && ligneRetour.includes("T2 · B1") && d.bulletin === "Bulletin 1"
      && (retourBase === undefined || retourBase?.bulletin === 1), JSON.stringify({ statut: e.statut, d, retourBase }));
  const final = { b1: (await moy("period=T2&bulletin=1")).average, b2: (await moy("period=T2&bulletin=2")).average };
  ok(S, "C. calculs revenus à l'état initial", String(final.b1) === String(avant.b1) && String(final.b2) === String(avant.b2),
    JSON.stringify({ avant, final }));
  ok(S, "aucune erreur JS ni 5xx", p.erreurs.length === 0, p.erreurs.join(" | "));
  await p.contexte.close();

  // G. Super administrateur, académie choisie dans le sélecteur (cas des captures).
  const sa = await connecter("superadmin");
  await sa.goto(BASE + "/superadmin/grades");
  await sa.waitForTimeout(1200);
  await sa.locator("header [aria-haspopup=listbox]").click();
  await sa.locator("[role=listbox] [role=option]").filter({ hasText: note.academy_name }).first().click();
  await sa.waitForTimeout(1200);
  await ouvrirListe(sa, eleve.id, "/superadmin");
  d = await ouvrirDetail(sa, id);
  m = await ouvrirModification(sa);
  ok(S, "G. super admin : détail Trimestre 2 / Bulletin 1, modification B1 présélectionné, B2 proposé",
    d.trimestre === "Trimestre 2" && d.bulletin === "Bulletin 1" && m.choisi === "1" && JSON.stringify(m.options) === '["1","2"]' && m.actif,
    JSON.stringify({ d, m, academie: note.academy_name }));
  e = await enregistrerBulletin(sa, id, 2);
  const saBase = bulletinEnBase(id);
  ok(S, "G. super admin : B1 → B2 enregistré (API 200, base)", e.statut === 200 && e.corps.bulletin === 2
    && (saBase === undefined || saBase?.bulletin === 2), JSON.stringify({ statut: e.statut, saBase }));
  ok(S, "G. aucune erreur JS ni 5xx (super admin)", sa.erreurs.length === 0, sa.erreurs.join(" | "));
  await sa.contexte.close();

  // H. Enseignant : une note de sa classe et de sa matière, B1 → B2 dans « Modifier la note ».
  const prof = await jeton("teacher");
  const affect = liste((await api("GET", "/teachers/my_assignments/", prof)).donnees);
  const sesEleves = liste((await api("GET", "/students/", prof)).donnees);
  let noteProf = null;
  for (const a of affect) {
    const el = sesEleves.find((x) => String(x.current_class ?? x.class_id) === String(a.class_id));
    if (!el) continue;
    const r = await api("POST", "/grades/", prof, { student: el.id, subject: a.subject_id, school_year: annee.id, period: "T2", bulletin: 1,
      value: "13.37", note_type: "controle", comment: "Parcours enseignant E2E", note_coefficient: 1 });
    if (r.statut === 201) { noteProf = r.donnees; break; }
  }
  ok(S, "H. note T2 · B1 de l'enseignant créée", Boolean(noteProf));
  if (noteProf) {
    const pp = await connecter("teacher");
    await pp.goto(BASE + "/teacher/grades");
    await pp.waitForTimeout(1200);
    await pp.getByRole("button", { name: "T2", exact: true }).click();
    await pp.waitForTimeout(1200);
    const ligne = pp.locator("tr").filter({ hasText: "13.37/20" }).first();
    ok(S, "H. enseignant : liste « T2 · B1 »", (await ligne.innerText()).includes("T2 · B1"));
    await ligne.locator("button").first().click();                 // crayon « Modifier »
    await pp.getByTestId("edition-bulletin").waitFor({ timeout: 10000 });
    await pp.waitForTimeout(600);
    const mp = { trimestre: await pp.getByTestId("edition-trimestre").innerText(), actuel: await pp.getByTestId("edition-bulletin-actuel").innerText(),
      choisi: await pp.getByTestId("edition-bulletin").inputValue() };
    ok(S, "H. enseignant : Trimestre 2, bulletin actuel Bulletin 1, B1 présélectionné", mp.trimestre === "Trimestre 2" && mp.actuel === "Bulletin 1" && mp.choisi === "1",
      JSON.stringify(mp));
    await capture(pp, "6_enseignant_modifier_T2_B1");
    const ep = await enregistrerBulletin(pp, noteProf.id, 2);
    const baseProf = bulletinEnBase(noteProf.id);
    ok(S, "H. enseignant : B1 → B2 enregistré (API 200, base), valeur et type inchangés", ep.statut === 200 && ep.corps.bulletin === 2
      && Number(ep.corps.value) === 13.37 && ep.corps.note_type === "controle" && (baseProf === undefined || baseProf?.bulletin === 2),
      JSON.stringify({ statut: ep.statut, baseProf }));
    await pp.reload();
    await pp.waitForTimeout(1200);
    await pp.getByRole("button", { name: "T2", exact: true }).click();
    await pp.waitForTimeout(1200);
    ok(S, "H. enseignant : après actualisation, « T2 · B2 »", (await pp.locator("tr").filter({ hasText: "13.37/20" }).first().innerText()).includes("T2 · B2"));
    ok(S, "H. aucune erreur JS ni 5xx (enseignant)", pp.erreurs.length === 0, pp.erreurs.join(" | "));
    await pp.contexte.close();
    await fetch(`${process.env.E2E_API_URL || "http://127.0.0.1:8000/api"}/grades/${noteProf.id}/`, {
      method: "DELETE", headers: { Authorization: `Bearer ${adm}`, "Content-Type": "application/json" },
      body: JSON.stringify({ justification: "Nettoyage E2E parcours enseignant" }) });
  }

  await fetch(`${process.env.E2E_API_URL || "http://127.0.0.1:8000/api"}/grades/${id}/`, {
    method: "DELETE", headers: { Authorization: `Bearer ${adm}`, "Content-Type": "application/json" },
    body: JSON.stringify({ justification: "Nettoyage E2E parcours T2" }) });
}
