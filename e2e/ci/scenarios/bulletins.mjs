// Bulletins par trimestre : configuration 2/2/1, saisie rattachée à un bulletin (admin,
// enseignant), calculs B1 / B2 / trimestre, refus d'un bulletin non activé, passage du T3
// à deux bulletins puis retour, génération du bulletin 2, affichage élève, téléphone.
import { BASE, api, connecter, jeton, liste, ok } from "../outils.mjs";

const S = "bulletins";
const arrondi = (x) => Math.round(x * 100) / 100;

async function debordement(p) {
  return p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

export default async function () {
  const adm = await jeton("admin");
  const annees = liste((await api("GET", "/schools/years/", adm)).donnees);
  const annee = annees.find((a) => a.is_current) || annees[0];
  const cfg = await api("GET", `/bulletins/configuration/?school_year=${annee.id}`, adm);
  ok(S, "configuration initiale 2/2/1", cfg.statut === 200 && JSON.stringify(cfg.donnees.trimestres) === JSON.stringify({ T1: 2, T2: 2, T3: 1 }),
    JSON.stringify(cfg.donnees).slice(0, 200));
  // Remise en état si un passage précédent a laissé le T3 à 2.
  if (cfg.donnees.trimestres?.T3 === 2) await api("PUT", "/bulletins/configuration/", adm, { school_year: annee.id, T1: 2, T2: 2, T3: 1 });

  // Élève de l'enseignant (permission réelle) et une matière qui lui est affectée.
  const prof = await jeton("teacher");
  const affectations = liste((await api("GET", "/teachers/my_assignments/", prof)).donnees);
  const eleves = liste((await api("GET", "/students/", prof)).donnees);
  let cible = null;
  for (const a of affectations) {
    const e = eleves.find((x) => String(x.current_class ?? x.class_id) === String(a.class_id));
    if (e) { cible = { eleve: e.id, matiere: a.subject_id }; break; }
  }
  ok(S, "un élève et une matière de l'enseignant", Boolean(cible));
  if (!cible) return;

  // 1. Saisie par l'enseignant : T1 B1 = 14, T1 B2 = 16 ; T3 B2 refusé (non activé).
  const note = (jt, period, bulletin, value) => api("POST", "/grades/", jt, {
    student: cible.eleve, subject: cible.matiere, school_year: annee.id, period, bulletin, value: String(value),
    note_type: "devoir", note_coefficient: 1, justification: "E2E bulletins" });
  const b1 = await note(prof, "T1", 1, 14);
  const b2 = await note(prof, "T1", 2, 16);
  ok(S, "enseignant : note rattachée au bulletin 1 puis au bulletin 2", b1.statut === 201 && b2.statut === 201 && b2.donnees.bulletin === 2,
    `${b1.statut} ${b2.statut} ${JSON.stringify(b2.donnees).slice(0, 200)}`);
  const refus = await note(prof, "T3", 2, 12);
  ok(S, "bulletin 2 du T3 refusé tant qu'il n'est pas activé (400)", refus.statut === 400 && JSON.stringify(refus.donnees).includes("bulletin"),
    `${refus.statut} ${JSON.stringify(refus.donnees).slice(0, 200)}`);

  // 2. Calculs : chaque bulletin séparément, trimestre = moyenne des bulletins.
  const moy = async (q) => (await api("GET", `/grades/averages/?student=${cible.eleve}&school_year=${annee.id}&${q}`, adm)).donnees;
  const m1 = await moy("period=T1&bulletin=1");
  const m2 = await moy("period=T1&bulletin=2");
  const mt = await moy("period=T1");
  const attendu = arrondi((Number(m1.average) + Number(m2.average)) / 2);
  ok(S, "moyenne du T1 = moyenne des deux bulletins (jamais un mélange des notes)",
    m1.average != null && m2.average != null && Math.abs(Number(mt.average) - attendu) <= 0.0101 /* arrondi du moteur : demi au pair */
      && String(mt.bulletins?.["1"]) === String(m1.average) && String(mt.bulletins?.["2"]) === String(m2.average),
    `B1 ${m1.average} B2 ${m2.average} T1 ${mt.average} attendu ${attendu}`);

  // 3. Interface administration : saisie avec choix du bulletin.
  const p = await connecter("admin");
  await p.goto(BASE + "/admin/grades");
  await p.waitForTimeout(1500);
  const ajouter = p.getByRole("button", { name: /Ajouter une note|Nouvelle note|Saisir une note/ }).first();
  if (await ajouter.count()) {
    await ajouter.click();
    await p.waitForTimeout(600);
    const choix = p.getByTestId("saisie-bulletin");
    ok(S, "admin : sélecteur de bulletin dans le formulaire (B1, B2 au T1)",
      (await choix.count()) === 1 && JSON.stringify(await choix.locator("option").evaluateAll((o) => o.map((x) => x.value))) === '["1","2"]');
    const form = p.locator("form").filter({ has: choix });
    await form.locator('select[name="period"]').selectOption("T3");
    await p.waitForTimeout(300);
    ok(S, "admin : T3 à un seul bulletin, choix figé", await choix.isDisabled()
      && JSON.stringify(await choix.locator("option").evaluateAll((o) => o.map((x) => x.value))) === '["1"]');
    await p.keyboard.press("Escape");
  } else ok(S, "admin : bouton d'ajout de note", false);

  // 4. Configuration : passer le T3 à deux bulletins par l'interface.
  await p.goto(BASE + "/admin/bulletins");
  await p.waitForTimeout(1500);
  await p.getByTestId("ouvrir-configuration-bulletins").click();
  await p.waitForTimeout(1000);
  ok(S, "configuration : T1 verrouillé à 2 (notes dans le bulletin 2)", await p.getByTestId("cfg-T1-1").isDisabled());
  await p.getByTestId("cfg-T3-2").check();
  await p.getByTestId("cfg-enregistrer").click();
  await p.waitForTimeout(1200);
  const apres = await api("GET", `/bulletins/configuration/?school_year=${annee.id}`, adm);
  ok(S, "configuration : T3 passé à 2 bulletins (enregistré, historique)", apres.donnees.trimestres?.T3 === 2,
    JSON.stringify(apres.donnees).slice(0, 200));
  ok(S, "configuration : message du serveur affiché", (await p.getByTestId("cfg-message").innerText()).includes("serveur"));
  await p.setViewportSize({ width: 375, height: 800 });
  await p.waitForTimeout(400);
  ok(S, "configuration : aucun débordement horizontal à 375 px", (await debordement(p)) <= 0);
  await p.setViewportSize({ width: 1280, height: 900 });
  await p.keyboard.press("Escape");

  const t3b2 = await note(prof, "T3", 2, 18);
  ok(S, "T3 B2 accepté une fois activé, sans changement de code", t3b2.statut === 201, `${t3b2.statut} ${JSON.stringify(t3b2.donnees).slice(0, 150)}`);
  const reduire = await api("PUT", "/bulletins/configuration/", adm, { school_year: annee.id, T1: 2, T2: 2, T3: 1 });
  ok(S, "retour du T3 à 1 bulletin refusé tant que le bulletin 2 a des notes (409)", reduire.statut === 409, reduire.statut);
  if (t3b2.statut === 201) {
    await fetch(`${process.env.E2E_API_URL || "http://127.0.0.1:8000/api"}/grades/${t3b2.donnees.id}/`, {
      method: "DELETE", headers: { Authorization: `Bearer ${adm}`, "Content-Type": "application/json" },
      body: JSON.stringify({ justification: "Nettoyage E2E" }) });
  }
  const retour = await api("PUT", "/bulletins/configuration/", adm, { school_year: annee.id, T1: 2, T2: 2, T3: 1 });
  ok(S, "retour du T3 à 1 bulletin accepté une fois le bulletin 2 vide", retour.statut === 200 && retour.donnees.trimestres.T3 === 1, retour.statut);

  // 5. Génération du bulletin 2 du T1 : document distinct du bulletin 1, liste à jour.
  const gen2 = await api("POST", "/bulletins/generate/", adm, { student_id: cible.eleve, school_year_id: annee.id, period: "T1", numero: 2 });
  const gen1 = await api("POST", "/bulletins/generate/", adm, { student_id: cible.eleve, school_year_id: annee.id, period: "T1", numero: 1 });
  ok(S, "génération des bulletins 1 et 2 du T1 (deux documents)", gen1.statut === 201 && gen2.statut === 201 && gen1.donnees.id !== gen2.donnees.id
    && gen2.donnees.numero === 2 && Number(gen2.donnees.average) === Number(m2.average),
    `${gen1.statut} ${gen2.statut} ${JSON.stringify(gen2.donnees).slice(0, 160)}`);
  const regen = await api("POST", "/bulletins/generate/", adm, { student_id: cible.eleve, school_year_id: annee.id, period: "T1", numero: 2 });
  const versions = await api("GET", `/bulletins/${gen2.donnees.id}/versions/`, adm);
  ok(S, "régénération : l'ancien PDF est archivé (aucun remplacement silencieux)",
    regen.statut === 201 && versions.statut === 200 && versions.donnees.length >= 1 && versions.donnees[0].pdf_url, JSON.stringify(versions.donnees).slice(0, 160));
  await p.goto(BASE + "/admin/bulletins");
  await p.waitForTimeout(1500);
  ok(S, "liste : « Bulletin 2 » affiché", (await p.locator("body").innerText()).includes("Bulletin 2"));
  ok(S, "aucune erreur JS ni 5xx (administration)", p.erreurs.length === 0, p.erreurs.join(" | "));
  await p.contexte.close();

  // 6. Interface enseignant : filtre et saisie avec bulletin.
  const pp = await connecter("teacher");
  await pp.goto(BASE + "/teacher/grades");
  await pp.waitForTimeout(1500);
  await pp.getByRole("button", { name: "T1", exact: true }).click();
  await pp.waitForTimeout(800);
  ok(S, "enseignant : filtre par bulletin au T1", (await pp.getByTestId("filtre-bulletin").count()) === 1);
  await pp.getByRole("button", { name: "Saisir une note" }).click();
  await pp.waitForTimeout(600);
  ok(S, "enseignant : choix du bulletin dans la saisie", (await pp.getByTestId("saisie-bulletin").count()) === 1);
  await pp.getByRole("button", { name: "Saisie groupée" }).click().catch(() => {});
  await pp.keyboard.press("Escape");
  ok(S, "aucune erreur JS ni 5xx (enseignant)", pp.erreurs.length === 0, pp.erreurs.join(" | "));
  await pp.contexte.close();
}
