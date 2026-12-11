// Audit responsive : chaque page de chaque profil, à plusieurs largeurs.
// Relève le défilement horizontal de la page (et les éléments qui débordent, hors
// conteneurs défilants prévus), les erreurs JavaScript / 5xx et les cibles tactiles
// trop petites sur téléphone, et le TEXTE qui sort de son bloc (élément texte dont le
// contenu dépasse sa boîte sans conteneur défilant prévu). Captures d'écran optionnelles
// (CAPTURES=<dossier>) ; code de sortie 1 si un débordement, un texte hors bloc ou une
// erreur est relevé. Usage : node audit_responsive.mjs [largeurs] [profils] > rapport.json
import { mkdirSync, readFileSync } from "node:fs";
import { lancer, fermer, connecter, BASE } from "./outils.mjs";

const ROUTES = JSON.parse(readFileSync(new URL("./routes.json", import.meta.url)));
const TAILLES = { 320: 640, 360: 800, 375: 812, 390: 844, 414: 896, 430: 932, 768: 1024, 1024: 768, 1280: 800, 1440: 900, 1920: 1080, 2560: 1440 };
const largeurs = (process.argv[2] || "320,390,768,1024,1440").split(",").map(Number);
const profils = (process.argv[3] || "superadmin,admin,teacher,parent,student").split(",");
const CAPTURES = process.env.CAPTURES || "";
const LARGEURS_CAPTURES = (process.env.CAPTURES_LARGEURS || "375,1280").split(",").map(Number);
if (CAPTURES) mkdirSync(CAPTURES, { recursive: true });

await lancer();
const constats = [];
for (const role of profils) {
  let p;
  for (let essai = 1; essai <= 3 && !p; essai++) {
    try { p = await connecter(role); } catch (e) { console.error(`connexion ${role} (essai ${essai}) : ${String(e).slice(0, 80)}`); }
  }
  if (!p) { constats.push({ role, type: "connexion", detail: "impossible après 3 essais" }); continue; }
  for (const w of largeurs) {
    await p.setViewportSize({ width: w, height: TAILLES[w] || 900 });
    for (const route of ROUTES[role]) {
      p.erreurs.length = 0;
      try {
        await p.goto(BASE + route, { waitUntil: "domcontentloaded" });
        await p.waitForTimeout(1100);
      } catch (e) { constats.push({ role, w, route, type: "chargement", detail: String(e).slice(0, 120) }); continue; }
      const r = await p.evaluate((largeur) => {
        const deborde = document.documentElement.scrollWidth - window.innerWidth;
        const fautifs = [];
        if (deborde > 1) {
          for (const el of document.querySelectorAll("body *")) {
            const b = el.getBoundingClientRect();
            if (b.width === 0 || b.right <= window.innerWidth + 1) continue;
            let parent = el.parentElement, cache = false;
            while (parent) {
              const st = getComputedStyle(parent);
              if (["auto", "scroll", "hidden", "clip"].includes(st.overflowX)) { cache = true; break; }
              parent = parent.parentElement;
            }
            if (cache) continue;
            fautifs.push(`${el.tagName.toLowerCase()}.${String(el.className).split(" ").slice(0, 4).join(".")} [${Math.round(b.right)}px] ${el.textContent.trim().slice(0, 40)}`);
            if (fautifs.length > 4) break;
          }
        }
        const petits = largeur < 768 ? [...document.querySelectorAll("main button, main a[href], main [role=button]")]
          .filter((el) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0 && (b.height < 24 || b.width < 24); }).length : 0;
        // Texte hors de son bloc : un élément qui porte du texte et dont le contenu
        // dépasse sa largeur, sans défilement prévu (ni lui ni un ancêtre) et sans
        // troncature volontaire (ellipsis / line-clamp).
        const horsBloc = [];
        for (const el of document.querySelectorAll("main *, header *, nav *, [role=dialog] *")) {
          if (horsBloc.length > 4) break;
          const texte = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
          if (!texte || el.clientWidth === 0) continue;
          const st = getComputedStyle(el);
          if (st.overflowX !== "visible" || st.textOverflow === "ellipsis" || st.webkitLineClamp !== "none") continue;
          if (el.scrollWidth <= el.clientWidth + 1) continue;
          if (["INPUT", "TEXTAREA", "SELECT", "OPTION", "svg", "CODE", "PRE"].includes(el.tagName)) continue;
          let parent = el.parentElement, prevu = false;
          while (parent) {
            const sp = getComputedStyle(parent);
            if (["auto", "scroll", "hidden", "clip"].includes(sp.overflowX)) { prevu = true; break; }
            parent = parent.parentElement;
          }
          if (prevu) continue;
          horsBloc.push(`${el.tagName.toLowerCase()} [${el.scrollWidth}>${el.clientWidth}px] ${el.textContent.trim().slice(0, 40)}`);
        }
        // Libellés de graphiques (SVG) coupés par le bord du graphique.
        for (const tx of document.querySelectorAll("main svg text")) {
          if (horsBloc.length > 4) break;
          const svg = tx.ownerSVGElement;
          const b = tx.getBoundingClientRect(), c = svg?.getBoundingClientRect();
          if (!c || b.width === 0 || !tx.textContent.trim()) continue;
          if (b.left < c.left - 1 || b.right > c.right + 1) horsBloc.push(`svg text [${Math.round(b.left)}..${Math.round(b.right)} hors ${Math.round(c.left)}..${Math.round(c.right)}] ${tx.textContent.trim().slice(0, 30)}`);
        }
        return { deborde, fautifs, petits, horsBloc };
      }, w);
      if (r.deborde > 1) constats.push({ role, w, route, type: "debordement", px: r.deborde, fautifs: r.fautifs });
      if (r.horsBloc.length) constats.push({ role, w, route, type: "texte_hors_bloc", elements: r.horsBloc });
      if (CAPTURES && LARGEURS_CAPTURES.includes(w)) {
        await p.screenshot({ path: `${CAPTURES}/${role}_${w}_${route.replace(/[^a-z0-9]+/gi, "_").replace(/^_|_$/g, "")}.png`, fullPage: false }).catch(() => {});
      }
      if (r.petits > 6) constats.push({ role, w, route, type: "cibles_tactiles", nombre: r.petits });
      if (p.erreurs.length) constats.push({ role, w, route, type: "erreurs", detail: [...new Set(p.erreurs)].slice(0, 3) });
    }
  }
  await p.contexte.close();
}
await fermer();
console.log(JSON.stringify({ largeurs, profils, pages: profils.reduce((n, r) => n + ROUTES[r].length, 0), constats }, null, 1));
const bloquants = constats.filter((c) => ["debordement", "texte_hors_bloc", "erreurs", "chargement", "connexion"].includes(c.type));
console.error(`${bloquants.length} constat(s) bloquant(s) sur ${constats.length}`);
process.exit(bloquants.length ? 1 : 0);
