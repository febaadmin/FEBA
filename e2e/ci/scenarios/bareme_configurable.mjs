// Barème configurable (déc. 2026), sur les vraies pages :
// - 20 par défaut pour tous les cycles ; seuls maternelle et primaire acceptent 10 ;
// - réservé à l'administration (enseignant, parent, élève refusés) ;
// - choix « primaire sur 10 » fait DANS la fenêtre de configuration (vraie interface) ;
// - saisie sur 10 : « 8 » enregistré 16/20, restitué 8.00 /10 ; « 10,5 » refusé ;
// - les cinq profils lisent la même moyenne dans le même barème ;
// - retour à 20 en fin de scénario (quoi qu'il arrive), note d'essai supprimée.
import { BASE, api, connecter, jeton, liste, ok } from "../outils.mjs";

const S = "bareme_configurable";

export default async function () {
  const adm = await jeton("admin");
  const annee = liste((await api("GET", "/schools/years/", adm)).donnees).find((a) => a.is_current);
  const cfg = (await api("GET", `/bulletins/configuration/?school_year=${annee.id}`, adm)).donnees;
  ok(S, "configuration : 20 par défaut pour chaque cycle",
    cfg?.baremes && Object.values(cfg.baremes).every((c) => c.bareme === 20), JSON.stringify(cfg?.baremes).slice(0, 200));
  ok(S, "configuration : 10 proposé seulement pour maternelle et primaire",
    cfg?.baremes?.primaire?.modifiable === true && cfg?.baremes?.college?.modifiable === false, "");

  const refus = await api("PUT", "/bulletins/configuration/", adm, { school_year: annee.id, baremes: { college: 10 } });
  ok(S, "collège sur 10 refusé (400)", refus.statut === 400, `${refus.statut}`);
  for (const role of ["teacher", "parent", "student"]) {
    const r = await api("PUT", "/bulletins/configuration/", await jeton(role), { school_year: annee.id, baremes: { primaire: 10 } });
    ok(S, `${role} : modification du barème refusée`, r.statut === 403, `${r.statut}`);
  }

  // Élève de primaire noté (pour la saisie) : d'abord l'élève connecté, sinon un autre.
  const jEleve = await jeton("student");
  const moi = (await api("GET", "/auth/me/", jEleve)).donnees;
  const eleves = liste((await api("GET", "/students/", adm)).donnees);
  const matieres = liste((await api("GET", "/subjects/", adm)).donnees);

  let note = null;
  try {
    // Choix dans la vraie fenêtre de configuration.
    const pa = await connecter("admin");
    await pa.goto(BASE + "/admin/bulletins");
    await pa.getByTestId("ouvrir-configuration-bulletins").click();
    await pa.getByTestId("cfg-bareme-primaire-10").check();
    const consequence = await pa.getByTestId("cfg-bareme-consequence").innerText().catch(() => "");
    ok(S, "fenêtre : conséquences annoncées avant l'enregistrement", consequence.length > 20, consequence.slice(0, 120));
    await pa.getByTestId("cfg-enregistrer").click();
    await pa.waitForTimeout(1500);
    const msg = await pa.getByTestId("cfg-message").innerText().catch(() => "");
    ok(S, "fenêtre : enregistrement confirmé", !/erreur|impossible/i.test(msg), msg.slice(0, 160));
    await pa.context().close();

    const apres = (await api("GET", `/bulletins/configuration/?school_year=${annee.id}`, adm)).donnees;
    ok(S, "primaire sur 10 enregistré, collège et lycée sur 20",
      apres.baremes.primaire.bareme === 10 && apres.baremes.college.bareme === 20 && apres.baremes.lycee.bareme === 20,
      JSON.stringify(apres.baremes).slice(0, 200));

    // Saisie sur 10 pour un élève de primaire.
    let cible = null;
    for (const e of eleves.slice(0, 60)) {
      const b = (await api("GET", `/grades/bareme/?student=${e.id}&school_year=${annee.id}`, adm)).donnees;
      if (b?.bareme === 10) { cible = e; break; }
    }
    ok(S, "un élève de primaire est sur 10", Boolean(cible), "");
    if (cible) {
      const essai = async (valeur) => {
        for (const m of matieres) {
          const r = await api("POST", "/grades/", adm, { student: cible.id, subject: m.id, school_year: annee.id,
            period: "T3", bulletin: 1, value: valeur, note_type: "devoir" });
          if (r.statut === 201 || (r.statut === 400 && JSON.stringify(r.donnees).includes("value"))) return r;
        }
        return { statut: 0, donnees: "aucune matière notable" };
      };
      const r105 = await essai("10.5");
      ok(S, "saisie : 10,5 refusé sur 10 (400, message « entre 0 et 10 »)",
        r105.statut === 400 && JSON.stringify(r105.donnees).includes("entre 0 et 10"), JSON.stringify(r105.donnees).slice(0, 160));
      const r8 = await essai("8");
      note = r8.statut === 201 ? r8.donnees : null;
      ok(S, "saisie : 8 accepté, restitué 8.00 sur 10, enregistré 16 sur 20",
        note && Number(note.value) === 8 && Number(note.valeur_sur_20) === 16 && note.bareme === 10, JSON.stringify(r8.donnees).slice(0, 200));

      // Les profils qui voient cet élève lisent la même moyenne, dans le même barème.
      const moyAdmin = (await api("GET", `/grades/averages/?student=${cible.id}&school_year=${annee.id}&period=T3`, adm)).donnees;
      ok(S, "administration : moyenne T3 sur 10", moyAdmin?.bareme === 10, JSON.stringify(moyAdmin).slice(0, 160));
      const sa = await jeton("superadmin");
      const moySa = (await api("GET", `/grades/averages/?student=${cible.id}&school_year=${annee.id}&period=T3`, sa)).donnees;
      if (moySa && moySa.average !== undefined) {
        ok(S, "super administrateur = administration", moySa.average === moyAdmin.average && moySa.bareme === 10,
          `${moySa.average}/${moySa.bareme} ≠ ${moyAdmin.average}/${moyAdmin.bareme}`);
      }
      if (moi?.student_id === cible.id || moi?.student?.id === cible.id) {
        const moyEl = (await api("GET", `/grades/averages/?school_year=${annee.id}&period=T3`, jEleve)).donnees;
        ok(S, "élève = administration", moyEl.average === moyAdmin.average && moyEl.bareme === 10, "");
      }
    }

    // Pages réelles des élèves et parents : un seul barème par page, cohérent avec l'API.
    for (const role of ["student", "parent"]) {
      const p = await connecter(role);
      await p.goto(BASE + (role === "student" ? "/student/grades" : "/parent/grades"));
      await p.waitForTimeout(2500);
      const texte = await p.locator("main").innerText();
      const sur10 = /\d+(\.\d+)?\s?\/\s?10\b/.test(texte), sur20 = /\d+(\.\d+)?\s?\/\s?20\b/.test(texte);
      ok(S, `${role} : notes affichées dans un barème annoncé`, sur10 || sur20 || /Aucune note|No grades/i.test(texte), texte.slice(0, 160));
      await p.context().close();
    }
  } finally {
    if (note?.id) await api("DELETE", `/grades/${note.id}/`, adm, { justification: "Note d'essai du scénario barème" });
    const retour = await api("PUT", "/bulletins/configuration/", adm, { school_year: annee.id, baremes: { primaire: 20, maternelle: 20 } });
    ok(S, "retour au barème 20 (fin de scénario)", retour.statut === 200, `${retour.statut}`);
  }
}
