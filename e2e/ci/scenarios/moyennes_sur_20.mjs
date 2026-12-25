// Moyennes et échelle unique sur 20 (déc. 2026), sur les vraies pages :
// - API : 20,01 et -2 refusés, 0 / 17,5 / 20 acceptés ; épreuve en ligne « sur 10 » refusée ;
// - moyenne annuelle = (T1 + T2 + T3) / 3 avec statut ; provisoire signalée si un trimestre manque ;
// - centre d'analyse : la moyenne d'un élève = celle du bulletin (moteur unique), barème 20 ;
// - pages élève, parent, administration : « /20 », mention « Provisoire » cohérente, aucun « /10 ».
import { BASE, api, connecter, jeton, liste, ok } from "../outils.mjs";

const S = "moyennes_sur_20";
const proche = (a, b) => a != null && b != null && Math.abs(Number(a) - Number(b)) <= 0.0101;

export default async function () {
  const adm = await jeton("admin");
  const annee = liste((await api("GET", "/schools/years/", adm)).donnees).find((a) => a.is_current);
  const eleves = liste((await api("GET", "/students/", adm)).donnees);
  const matieres = liste((await api("GET", "/subjects/", adm)).donnees);

  // 1. Validation 0-20 côté serveur (route simple).
  let cible = null;
  const essai = async (valeur) => {
    for (const e of (cible ? [cible.e] : eleves.slice(0, 30))) {
      for (const m of (cible ? [cible.m] : matieres)) {
        const r = await api("POST", "/grades/", adm, { student: e.id, subject: m.id, school_year: annee.id, period: "T3",
          bulletin: 1, value: valeur, note_type: "devoir" });
        if (r.statut === 201 || (r.statut === 400 && JSON.stringify(r.donnees).includes("value"))) {
          cible = cible || { e, m };
          return r;
        }
      }
    }
    return { statut: 0, donnees: "aucune matière notable" };
  };
  const ok20 = await essai("20");
  ok(S, "API : 20 accepté", ok20.statut === 201, JSON.stringify(ok20.donnees).slice(0, 160));
  for (const v of ["20.01", "-2", "21"]) {
    const r = await essai(v);
    ok(S, `API : ${v} refusé (400, champ value)`, r.statut === 400 && JSON.stringify(r.donnees).includes("value"),
      `${r.statut} ${JSON.stringify(r.donnees).slice(0, 160)}`);
  }
  const r175 = await essai("17.5");
  ok(S, "API : 17,5 accepté tel quel", r175.statut === 201 && Number(r175.donnees.value) === 17.5, JSON.stringify(r175.donnees).slice(0, 120));
  for (const r of [ok20, r175]) if (r.statut === 201) await api("DELETE", `/grades/${r.donnees.id}/`, adm);

  // 2. Moyenne annuelle et statut : contrôle arithmétique sur des élèves réels.
  let controles = 0, provisoires = 0;
  for (const e of eleves.slice(0, 12)) {
    const r = (await api("GET", `/grades/averages/?student=${e.id}&school_year=${annee.id}&period=annual`, adm)).donnees;
    if (!r || r.average == null) continue;
    const t = Object.values(r.trimestres || {}).filter((x) => x != null);
    const attendu = t.reduce((a, b) => a + b, 0) / t.length;
    const statutAttendu = t.length === 3 ? "complet" : "provisoire";
    controles += 1;
    if (statutAttendu === "provisoire") provisoires += 1;
    ok(S, `élève ${e.id} : année = moyenne des trimestres (${t.join(" ; ")})`, proche(r.average, attendu), `${r.average} ≠ ${attendu}`);
    ok(S, `élève ${e.id} : statut ${statutAttendu}`, r.statut === statutAttendu && r.provisoire === (statutAttendu === "provisoire"),
      JSON.stringify({ statut: r.statut, manquants: r.manquants }));
  }
  ok(S, "au moins un élève contrôlé", controles > 0, `${controles} élève(s), ${provisoires} provisoire(s)`);

  // 3. Centre d'analyse : même moyenne générale que le bulletin, barème 20.
  const res = (await api("GET", `/analytics/resultats/?school_year=${annee.id}`, adm)).donnees;
  ok(S, "centre d'analyse : barème unique 20", res?.bareme === 20 && res?.bareme_mixte === false, JSON.stringify({ b: res?.bareme, m: res?.bareme_mixte }));
  const e0 = eleves.find((e) => e.id === cible?.e.id) || eleves[0];
  const vue = (await api("GET", `/analytics/eleves/${e0.id}/?school_year=${annee.id}`, adm));
  if (vue.statut === 200) {
    for (const g of vue.donnees.moyennes_generales || []) {
      if (!["T1", "T2", "T3"].includes(g.periode)) continue;
      const b = (await api("GET", `/grades/averages/?student=${e0.id}&school_year=${annee.id}&period=${g.periode}`, adm)).donnees;
      ok(S, `centre d'analyse = bulletin (${g.periode})`, proche(g.moyenne, b.average), `${g.moyenne} ≠ ${b.average}`);
    }
  } else {
    ok(S, "vue élève du centre d'analyse joignable", false, `statut ${vue.statut}`);
  }

  // 4. Épreuve en ligne : note maximale autre que 20 refusée.
  const ep = liste((await api("GET", "/evaluations/epreuves/", adm)).donnees)[0];
  if (ep) {
    const r = await api("PATCH", `/evaluations/epreuves/${ep.id}/`, adm, { note_max: "10" });
    ok(S, "épreuve « sur 10 » refusée", r.statut === 400 && JSON.stringify(r.donnees).includes("sur 20"), `${r.statut} ${JSON.stringify(r.donnees).slice(0, 140)}`);
  }

  // 5. Pages réelles.
  const pe = await connecter("student");
  await pe.goto(BASE + "/student/grades");
  await pe.waitForTimeout(2500);
  const texteEleve = await pe.locator("main").innerText();
  ok(S, "élève : moyennes affichées sur 20", /\d+\.\d{2}\/20/.test(texteEleve), texteEleve.slice(0, 160));
  ok(S, "élève : aucun affichage sur 10", !/\d\/10\b/.test(texteEleve));
  const jEleve = await jeton("student");
  // Une carte par période (T1, T2, T3, année) : la mention apparaît sur CHAQUE période dont
  // le statut est provisoire (trimestre à deux bulletins dont un seul rempli, ou année
  // incomplète). Le nombre attendu se lit donc sur les quatre périodes, pas sur l'année seule.
  const statuts = {};
  for (const periode of ["T1", "T2", "T3", "annual"]) {
    statuts[periode] = (await api("GET", `/grades/averages/?school_year=${annee.id}&period=${periode}`, jEleve)).donnees?.statut;
  }
  const attenduesEleve = Object.values(statuts).filter((x) => x === "provisoire").length;
  const mentions = await pe.getByTestId("moyenne-provisoire").count();
  ok(S, "élève : une mention « Provisoire » par période provisoire (trimestres et année)",
    mentions === attenduesEleve, `${JSON.stringify(statuts)} / ${mentions} mention(s)`);
  await pe.context().close();

  const pp = await connecter("parent");
  await pp.goto(BASE + "/parent");
  await pp.waitForTimeout(2500);
  const jParent = await jeton("parent");
  const dash = (await api("GET", "/dashboard/parent/", jParent)).donnees;
  const enfants = dash?.children || [];
  const attendues = enfants.filter((c) => c.average_status === "provisoire").length;
  ok(S, "parent : statut de la moyenne annuelle fourni", enfants.length > 0 && enfants.every((c) => ["complet", "provisoire", "indisponible"].includes(c.average_status)),
    JSON.stringify(enfants.map((c) => c.average_status)));
  ok(S, "parent : une mention « Provisoire » par enfant concerné", (await pp.getByTestId("moyenne-provisoire").count()) === attendues, `${attendues} attendue(s)`);
  ok(S, "parent : aucun affichage sur 10", !/\d\/10\b/.test(await pp.locator("main").innerText()));
  await pp.context().close();
}
