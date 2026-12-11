# Réaffectation des notes à un bulletin — rapport (11 décembre 2026)

Suite de la livraison « bulletins par trimestre ». Demande : pouvoir changer le bulletin
d'une note déjà enregistrée, rattacher les anciennes notes au bulletin 1 de leur
trimestre, afficher le trimestre ET le bulletin dans « Détail de la note » et « Modifier
la note », tracer et recalculer.

## A. Corrections

| # | Problème | Cause | Correction |
|---|---|---|---|
| 1 | « Modifier la note » ne permettait pas de changer le bulletin | Le champ n'existait qu'à la création | Champ **« Bulletin de rattachement »** (distinct du type d'évaluation), bulletin enregistré présélectionné, choix issus de la configuration de l'**année de la note** ; envoi partiel (valeur, type, commentaire, bulletin) |
| 1 bis | Risque de retour silencieux B2 → B1 à l'enregistrement | Le formulaire lisait la configuration de l'année des **filtres** et ramenait à 1 tout bulletin absent de ses options (configuration pas encore chargée, autre année) | Le bulletin enregistré est toujours proposé et jamais remplacé par défaut ; le champ reste figé tant que la configuration n'est pas chargée ; le serveur est seul juge |
| 2 | Anciennes notes | — | Déjà rattachées au bulletin 1 par `grades/0015` (colonne créée avec la valeur 1, trimestre inchangé). Prouvé par un test de migration réel (état 0014 → 0016). Nouvelle commande de contrôle sans écriture `verifier_bulletins_notes` |
| 3 | « Détail de la note » sans bulletin | Ligne « Période : T1 » seulement | Lignes **Trimestre** (« Trimestre 1 ») et **Bulletin** (« Bulletin 2 »), libellés fournis par le serveur (`period_display`, `bulletin_libelle`) |
| 4 | « Modifier la note » sans bulletin | Idem | Bloc « Trimestre : … / Bulletin actuel : … » + champ de choix, annonce « La note sera déplacée du bulletin 1 au bulletin 2 du T1 » |
| 5 | Historique muet sur un changement de bulletin | `GradeHistory` ne gardait que la valeur et le commentaire | Colonnes `old_period`, `old_bulletin`, `new_period`, `new_bulletin` (migration additive `grades/0016`) ; affichage « T1 · B1 → T1 · B2 » (fiche de la note, onglet Historique, enseignant) |
| 6 | PDF du bulletin **quitté** non signalé à régénérer | `pdf_outdated` cherchait les notes par leur bulletin **actuel** | Le bulletin quitté (ancien rattachement dans l'historique) est aussi signalé ; jamais régénéré automatiquement |
| 7 | Modification non atomique | Note puis historique, sans transaction | `transaction.atomic` + verrou de ligne : en cas d'erreur, la note garde son bulletin |
| 8 | Affichage du bulletin selon la configuration | « T1 » seul quand le trimestre n'avait qu'un bulletin | Toute note de trimestre affiche « T1 · B1 » : liste admin, enseignant, élève, parent, tableaux de bord élève et enseignant, notes supprimées, historiques |

### Corrections supplémentaires (audit)

- **Restauration d'une note supprimée** dans un bulletin désactivé depuis (la configuration ignore à raison les notes supprimées) : la note revenait dans un bulletin inexistant. Désormais refus 400 explicite, sans déplacement silencieux ; l'écran enseignant affiche enfin le refus (il n'avait pas de gestion d'erreur).
- **Onglet Historique** : une suppression était libellée « Modification ». Libellé « Suppression » (serveur et écrans).
- **Export « Notes supprimées »** : la colonne « Justification » était toujours vide (champ inexistant côté serveur). Champ `deleted_justification` ajouté ; colonne « Bulletin » ajoutée.
- **Export des notes** : plus de « 1 » supposé si le bulletin manque.
- **Formulaires à 320 px** : « Type » tronqué (« Examen / Évaluatio ») dans une grille à 3 colonnes fixes → une colonne sur téléphone.

## B. Fichiers

- Backend : `apps/grades/{models,serializers,views}.py`, `apps/grades/migrations/0016_historique_bulletin.py`, `apps/grades/management/commands/verifier_bulletins_notes.py`, `apps/bulletins/models.py` (`pdf_outdated`), `apps/dashboard/views.py`.
- Frontend : `components/bulletins/ChampBulletinRattachement.jsx` (+ test), `utils/bulletins.js` (`rattachementCourt`, `deplacementBulletin`, + tests), `pages/admin/Grades.jsx`, `pages/teacher/Grades.jsx`, `pages/teacher/Dashboard.jsx`, `pages/student/{Grades,Home}.jsx`, `pages/parent/Grades.jsx`, `i18n/translations.js`.
- Tests : `backend/tests/test_reaffectation_bulletin.py`, `e2e/ci/scenarios/reaffectation.mjs`.

## C. Tests

Voir la section « Résultats » ci-dessous (remplie avec les résultats réels).
