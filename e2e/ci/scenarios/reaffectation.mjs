// Réaffectation d'une note existante à l'autre bulletin de son trimestre (déc. 2026) :
// détail (trimestre + bulletin), modification (bulletin actuel présélectionné, champ
// « Bulletin de rattachement » distinct du type), enregistrement réel, liste et calculs
// à jour, historique, retour B2 → B1, responsive des deux fenêtres de 320 à 1440 px.
import { mkdirSync } from "node:fs";
import { BASE, api, connecter, jeton, liste, ok } from "../outils.mjs";

const S = "reaffectation";
const LARGEURS = [320, 360, 375, 390, 414, 768, 1024, 1280, 1440];
const CAPTURES = process.env.CAPTURES || "";
if (CAPTURES) mkdirSync(`${CAPTURES}/responsive`, { recursive: true });
const capture = async (p, nom) => { if (CAPTURES) await p.screenshot({ path: `${CAPTURES}/responsive/${nom}.png`, fullPage: false }); };

async function defauts(p, selecteur) {
  // Débordement de page, élément sorti de la fenêtre ou texte coupé dans la boîte ouverte.
  return p.evaluate((sel) => {
    const pb = [];
    const doc = document.documentElement;
    if (doc.scrollWidth - doc.clientWidth > 0) pb.push(`page +${doc.scrollWidth - doc.clientWidth}px`);
    const boite = document.querySelector(sel);
    if (!boite) return ["boîte absente"];
    for (const el of boite.querySelectorAll("label, span, button, select, input, textarea, div")) {
      const r = el.getBoundingClientRect();
      if (!r.width) continue;
      if (r.right > window.innerWidth + 0.5 || r.left < -0.5) pb.push(`hors écran : ${el.tagName} ${el.textContent.trim().slice(0, 30)}`);
      if (["LABEL", "SPAN", "BUTTON"].includes(el.tagName) && el.scrollWidth - el.clientWidth > 1
          && getComputedStyle(el).overflowX === "visible" && el.children.length === 0) pb.push(`texte coupé : ${el.textContent.trim().slice(0, 30)}`);
    }
    // Texte d'une liste déroulante coupé (« Examen / Évaluatio ») : largeur du libellé
    // choisi, mesurée avec la police réelle, comparée à la place disponible (flèche comprise).
    const ctx = document.createElement("canvas").getContext("2d");
    for (const sel of boite.querySelectorAll("select")) {
      const st = getComputedStyle(sel);
      ctx.font = `${st.fontWeight} ${st.fontSize} ${st.fontFamily}`;
      const texte = sel.options[sel.selectedIndex]?.text || "";
      const place = sel.clientWidth - parseFloat(st.paddingLeft) - parseFloat(st.paddingRight);
      if (ctx.measureText(texte).width > place) pb.push(`liste coupée : « ${texte} » (${Math.round(ctx.measureText(texte).width)} > ${Math.round(place)} px)`);
    }
    return pb;
  }, selecteur);
}

export default async function () {
  const adm = await jeton("admin");
  const annees = liste((await api("GET", "/schools/years/", adm)).donnees);
  const annee = annees.find((a) => a.is_current) || annees[0];
  const eleves = liste((await api("GET", "/students/", adm)).donnees);
  const matieres = liste((await api("GET", "/subjects/", adm)).donnees);
  // Un élève actif, une matière de sa classe sans aucune note au T1 (calculs lisibles).
  let cible = null;
  for (const e of eleves.slice(0, 40)) {
    const notes = liste((await api("GET", `/grades/?student=${e.id}&school_year=${annee.id}&period=T1`, adm)).donnees);
    for (const m of matieres) {
      const creation = await api("POST", "/grades/", adm, { student: e.id, subject: m.id, school_year: annee.id, period: "T1",
        bulletin: 1, value: "17.5", note_type: "interrogation", comment: "E2E réaffectation", note_coefficient: 1 });
      if (creation.statut === 201) { cible = { eleve: e, matiere: m, note: creation.donnees, avant: notes.length }; break; }
    }
    if (cible) break;
  }
  ok(S, "note de départ créée en T1 · B1", Boolean(cible) && cible.note.bulletin === 1 && cible.note.bulletin_libelle === "Bulletin 1"
    && cible.note.period_display === "Trimestre 1");
  if (!cible) return;
  const id = cible.note.id;
  const moy = async (q) => (await api("GET", `/grades/averages/?student=${cible.eleve.id}&school_year=${annee.id}&${q}`, adm)).donnees;
  const avantB1 = await moy("period=T1&bulletin=1");

  const p = await connecter("admin");
  await p.goto(BASE + "/admin/grades");
  await p.waitForTimeout(1500);
  await p.getByTestId("filtre-eleve").selectOption(String(cible.eleve.id));
  await p.waitForTimeout(1200);
  const ligne = p.getByTestId(`note-${id}`);
  ok(S, "liste : la note affiche « T1 · B1 »", (await ligne.count()) === 1 && (await ligne.innerText()).includes("T1 · B1"));

  // Détail de la note : trimestre ET bulletin.
  await ligne.click();
  await p.waitForTimeout(500);
  ok(S, "détail : Trimestre 1 et Bulletin 1 affichés",
    (await p.getByTestId("detail-trimestre").innerText()) === "Trimestre 1" && (await p.getByTestId("detail-bulletin").innerText()) === "Bulletin 1");

  // Modifier la note : bloc d'information + champ « Bulletin de rattachement ».
  await p.getByRole("button", { name: "Modifier", exact: true }).first().click();
  await p.waitForTimeout(600);
  const champ = p.getByTestId("edition-bulletin");
  ok(S, "modification : trimestre, bulletin actuel et champ distinct du type",
    (await p.getByTestId("edition-trimestre").innerText()) === "Trimestre 1"
      && (await p.getByTestId("edition-bulletin-actuel").innerText()) === "Bulletin 1"
      && (await p.getByLabel("Bulletin de rattachement").count()) === 1
      && (await p.getByText("Type d'évaluation *").count()) === 1);
  ok(S, "modification : bulletin actuel présélectionné (B1), B2 proposé", (await champ.inputValue()) === "1"
    && JSON.stringify(await champ.locator("option").evaluateAll((o) => o.map((x) => x.value))) === '["1","2"]');

  // Responsive de la fenêtre de modification, avec le libellé de type le plus long.
  await p.getByRole("dialog").locator('select[name="note_type"]').selectOption("interrogation");
  const defModif = [];
  for (const w of LARGEURS) {
    await p.setViewportSize({ width: w, height: 760 });
    await p.waitForTimeout(250);
    const d = await defauts(p, '[role="dialog"]');
    if (d.length) defModif.push(`${w}px : ${d.slice(0, 3).join(", ")}`);
    await capture(p, `modifier_${w}`);
    const bouton = p.getByRole("dialog").getByRole("button", { name: "Modifier", exact: true });
    await bouton.scrollIntoViewIfNeeded();
    if (!(await bouton.isVisible())) defModif.push(`${w}px : bouton Modifier inaccessible`);
  }
  ok(S, "modification : aucun débordement ni texte coupé de 320 à 1440 px, action accessible", defModif.length === 0, defModif.join(" | "));
  await p.setViewportSize({ width: 1366, height: 900 });

  // B1 → B2 sans toucher au reste.
  await champ.selectOption("2");
  ok(S, "modification : déplacement annoncé avant l'enregistrement", (await p.getByTestId("edition-bulletin-deplacement").count()) === 1);
  await p.getByRole("dialog").getByRole("button", { name: "Modifier", exact: true }).click();
  await p.waitForTimeout(1500);
  const lue = (await api("GET", `/grades/${id}/`, adm)).donnees;
  ok(S, "enregistré en base : T1 · B2, note 17.5, type et commentaire inchangés",
    lue.period === "T1" && lue.bulletin === 2 && Number(lue.value) === 17.5 && lue.note_type === "interrogation" && lue.comment === "E2E réaffectation",
    JSON.stringify(lue).slice(0, 200));
  ok(S, "liste actualisée : « T1 · B2 »", (await p.getByTestId(`note-${id}`).innerText()).includes("T1 · B2"));
  ok(S, "détail actualisé : Bulletin 2", (await p.getByTestId("detail-bulletin").innerText()) === "Bulletin 2");

  // Responsive du détail.
  const defDetail = [];
  for (const w of LARGEURS) {
    await p.setViewportSize({ width: w, height: 760 });
    await p.waitForTimeout(250);
    // Même contrôle complet que la fenêtre de modification (débordement, hors écran,
    // texte coupé), plus chaque ligne du détail visible dans la fenêtre.
    const d = await defauts(p, '[data-testid="panneau-detail-note"]');
    const lignes = await p.evaluate(() => ["detail-trimestre", "detail-bulletin"].filter((t) => {
      const r = document.querySelector(`[data-testid="${t}"]`)?.getBoundingClientRect();
      return !r || !r.width || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5 || r.top < 0;
    }));
    if (lignes.length) d.push(`invisible : ${lignes.join(", ")}`);
    if (d.length) defDetail.push(`${w}px : ${d.slice(0, 3).join(", ")}`);
    await capture(p, `detail_${w}`);
  }
  ok(S, "détail : lisible sans débordement de 320 à 1440 px", defDetail.length === 0, defDetail.join(" | "));
  await p.setViewportSize({ width: 1366, height: 900 });

  // Calculs : la note quitte B1 et entre dans B2.
  const apresB1 = await moy("period=T1&bulletin=1");
  const apresB2 = await moy("period=T1&bulletin=2");
  const t1 = await moy("period=T1");
  ok(S, "calculs : B1 ne compte plus la note, B2 la compte, trimestre recalculé",
    String(t1.bulletins?.["2"]) === String(apresB2.average) && apresB2.average != null
      && (avantB1.average !== apresB1.average || cible.avant === 0),
    `B1 avant ${avantB1.average} après ${apresB1.average} · B2 ${apresB2.average} · T1 ${t1.average}`);

  // Historique : ancien et nouveau bulletin.
  const hist = (await api("GET", `/grades/${id}/grade_history/`, adm)).donnees;
  ok(S, "historique : déplacement B1 → B2 tracé (auteur, date)", hist[0]?.old_bulletin === 1 && hist[0]?.new_bulletin === 2
    && hist[0]?.changed_by_name && hist[0]?.changed_at, JSON.stringify(hist[0]).slice(0, 200));
  await p.getByRole("button", { name: "Voir l'historique" }).click();
  await p.waitForTimeout(800);
  ok(S, "historique : « T1 · B1 → T1 · B2 » affiché", (await p.getByTestId("historique-deplacement").first().innerText()).includes("T1 · B1 → T1 · B2"));
  await p.keyboard.press("Escape");

  // Retour B2 → B1 par l'API (mise à jour partielle).
  const retour = await api("PATCH", `/grades/${id}/`, adm, { bulletin: 1 });
  ok(S, "retour B2 → B1 : seul le bulletin change", retour.statut === 200 && retour.donnees.bulletin === 1 && Number(retour.donnees.value) === 17.5);
  ok(S, "aucune erreur JS ni 5xx", p.erreurs.length === 0, p.erreurs.join(" | "));
  await p.contexte.close();

  // Nettoyage (suppression douce, tracée).
  await fetch(`${process.env.E2E_API_URL || "http://127.0.0.1:8000/api"}/grades/${id}/`, {
    method: "DELETE", headers: { Authorization: `Bearer ${adm}`, "Content-Type": "application/json" },
    body: JSON.stringify({ justification: "Nettoyage E2E réaffectation" }) });
}
