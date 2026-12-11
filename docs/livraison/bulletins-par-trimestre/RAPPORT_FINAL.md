# FEBA — Bulletins par trimestre, calculs, responsive, audit : rapport final

Branche `feat/bulletins-flexibles`, issue de `main` 06cf9f2 (version actuellement en production).
**Rien n'a été fusionné ni déployé.**

Documents liés :
- [GUIDE_BULLETINS_PAR_TRIMESTRE.md](GUIDE_BULLETINS_PAR_TRIMESTRE.md) : règles et utilisation ;
- [RAPPORT_MIGRATION.md](RAPPORT_MIGRATION.md) : migration, copie, sauvegarde et restauration ;
- [RAPPORT_RESPONSIVE.md](RAPPORT_RESPONSIVE.md) : responsive.

---

## A. Ce qui a été réalisé

### Bulletins configurables (P0)
- Le modèle `ConfigurationBulletins` enregistre, pour chaque année scolaire de chaque académie, 1 ou 2 bulletins par trimestre.
- Configuration FEBA : **T1 = 2, T2 = 2, T3 = 1**. Le T3 passe à 2 depuis l'écran, sans changement de code ; c'est vérifié en navigateur.
- Écran « Configuration des bulletins » (administration et super administration) :
  - historique des changements ;
  - **refus (409) de repasser à 1 bulletin** si le bulletin 2 contient des notes, des documents ou des épreuves notées ; le motif est affiché à l'avance.
- Une nouvelle année reprend la configuration de l'année précédente de la même académie.

### Notes rattachées à un trimestre et à un bulletin
- Nouveau champ `Grade.bulletin`, validé côté serveur (`verifier_bulletin`) :
  - un bulletin inexistant ou non activé est refusé (400) ;
  - un examen est toujours sur le bulletin 1.
- Le choix du bulletin a été ajouté dans :
  - les notes de l'administration et de la super administration : ajout, modification, filtre, résumé élève ;
  - les notes de l'enseignant : saisie, modification, filtre ;
  - la **saisie groupée** : colonne par ligne ;
  - les **épreuves en ligne** qui produisent une note : le bulletin est repris au transfert.
- Les options viennent du serveur. Les permissions existantes sont inchangées : enseignant limité à ses classes et matières, administrateur à son académie, super administrateur à l'académie choisie.

### Calculs (moteur central)
- Chaque bulletin est calculé séparément.
- Trimestre = moyenne des bulletins **qui ont des notes**. Un bulletin vide ne compte jamais comme 0 ; aucune note donne « non calculable ».
- Annuelle = moyenne des **trimestres**.
- Inchangés :
  - coefficients ;
  - matières non notées ;
  - arrondi ;
  - barèmes /10 et /20 ;
  - règle bilingue ;
  - seuils d'appréciation.
- Fonctions mises à jour : `get_subject_averages`, `calculate_average`, `calculate_annual_average`, `calculate_bilingual_averages`, statistiques de classe et rang.
- Le module Analyses agrège aussi bulletin par bulletin. Avec un seul bulletin, le résultat est identique à l'ancien.
- L'historique d'inscription d'un élève affichait une moyenne brute des notes, sans coefficients. Il utilise désormais le moteur central.

### Documents
- Un PDF par bulletin activé, plus l'annuel.
- En-tête « BULLETIN n - 1ER TRIMESTRE », **avec les seules notes du bulletin**, et un récapitulatif « Bulletin 1 · Bulletin 2 · Moyenne du trimestre ».
- Le numéro de bulletin est pris en compte dans l'aperçu, la génération (individuelle, classe, académie), le commentaire du directeur, la liste, le téléchargement et les vues élève et parent.
- **Correction d'une anomalie** : une régénération **supprimait** l'ancien PDF officiel. Il est maintenant archivé (`BulletinVersion`) et consultable (« Versions précédentes »). Aucune régénération ne remplace plus un document en silence.

### Responsive (P0) et accessibilité tactile
- Campagne automatisée sur toutes les pages des 5 profils, à 320, 360, 375, 390, 414, 768, 1024, 1280 et 1440 px. Elle contrôle :
  - le défilement horizontal ;
  - le **texte sorti de son bloc**, y compris les libellés de graphiques SVG (contrôle ajouté) ;
  - les erreurs JS et 5xx ;
  - les cibles tactiles.

  Elle produit des captures et un code de sortie en échec si un défaut est trouvé.
- Corrections, sans `overflow: hidden`, sans mise à l'échelle et sans marge négative :
  - libellés de graphiques coupés sur téléphone : radar élève, barres du suivi, courbes Analyses et paiements ;
  - cibles tactiles de moins de 24 px : banque de questions, aide de module, recherche de paiements, fiche de suivi, détails d'analyse.

## B. Fichiers

60 fichiers, environ 2 300 lignes ajoutées et 220 retirées.

| Domaine | Fichiers principaux |
|---|---|
| Modèles et migrations | `bulletins/models.py`, `bulletins/signals.py`, `bulletins/migrations/0008…`, `grades/models.py`, `grades/migrations/0015…`, `evaluations/models.py`, `evaluations/migrations/0003…` |
| API | `bulletins/views.py` (configuration, versions, numéro partout), `bulletins/operations.py`, `bulletins/serializers.py`, `grades/views.py`, `grades/serializers.py`, `evaluations/serializers.py`, `evaluations/services.py` |
| Documents | `bulletins/pdf_generator.py` |
| Statistiques | `analytics/calculs.py` (`agreger`), `students/views.py` |
| Interface | `ChoixBulletin`, `ConfigurationBulletinsDialog`, `DetailBulletins`, `useConfigurationBulletins`, `utils/bulletins.js` ; pages Notes (administration, enseignant, élève, parent), Bulletins (administration, élève, parent), aperçu, commentaires, saisie groupée, épreuves ; graphiques ; traductions FR/EN |
| Tests | `tests/test_bulletins_flexibles.py` (22 tests), `test_evaluations.py` (+2), tests Vitest (+12), E2E `scenarios/bulletins.mjs` (21 contrôles), `audit_responsive.mjs` |

## C. Tests exécutés (local)

| Suite | Résultat |
|---|---|
| Cas 1 à 12 de la demande | ✅ `test_bulletins_flexibles` : 14/16 → 15 ; B1 seul → 14 ; B2 seul → 16 ; aucun → non calculable ; année 2/2/1 → 15 / 13 / 18 / **15,33** ; T3 à 2 bulletins 14/18 → 16 ; B2 activé mais vide ≠ 0 ; coefficients et matières non notées ; droits de l'enseignant ; 2 académies ; bilingue ; /10 et /20 |
| PDF par bulletin, en-tête, archivage, T3 B2 refusé, ordre de la liste | ✅ (6 tests) |
| PostgreSQL complet | **2 471 OK**, 6 ignorés. 15 échecs : voir la ligne suivante |
| Les mêmes 15 tests sur `main` inchangé, même image | **15 échecs identiques**. Ce sont des tests de conversion LibreOffice (gabarits Word/PowerPoint) sensibles à la version et aux polices de l'image locale reconstruite, plus un test qui exige `git` dans le conteneur. Ils ne sont pas liés à ce travail ; la CI GitHub en fera foi. |
| SQLite complet | 2 463 OK ; mêmes 15 échecs d'environnement, aucun nouveau |
| `makemigrations --check` | ✅ aucune migration manquante |
| Mise à jour sur une copie (code de production, puis nouveau code) | ✅ 450 moyennes : **0 différence** ; 2 400 notes et 120 bulletins sur le n° 1 |
| Sauvegarde / restauration (`pg_dump \| gzip`, `psql ON_ERROR_STOP`) | ✅ identique |
| Redémarrage (`migrate` rejoué), retour arrière puis réapplication | ✅ |
| Vitest | ✅ **98 fichiers, 658 tests** |
| ESLint | ✅ 0 erreur ; 68 avertissements, **les mêmes que sur `main`** |
| Build Vite | ✅ |
| E2E navigateur réel, scénario `bulletins` | ✅ **21/21** : configuration 2/2/1, saisie B1/B2 par l'enseignant, T3-B2 refusé (400), T1 = moyenne des bulletins, formulaires administration et enseignant, passage du T3 à 2 puis retour bloqué (409) puis autorisé, génération B1 et B2, archive, liste, 375 px sans débordement |
| E2E campagne complète (22 scénarios, 460 contrôles), puis relance des 7 scénarios en échec | ✅ après relance des scénarios touchés par l'ajout de la colonne d'épreuve sur la base E2E non migrée (erreur de manipulation de ma part, corrigée). Seul `messagerie` reste **intermittent** (corbeille puis restauration : 1 succès, 1 échec en relance). C'est le même défaut déjà noté en phase 9, sans lien avec les bulletins. |
| Responsive (134 pages × 9 largeurs, 1 206 rendus) | ✅ **0 débordement, 0 texte hors bloc (HTML et SVG), 0 erreur, 0 cible < 24 px** après corrections ; 268 captures — [RAPPORT_RESPONSIVE.md](RAPPORT_RESPONSIVE.md) |

## D. Points à connaître

1. **Pondération bilingue.** La demande mentionne 40 % FR / 60 % EN. Le code et les bulletins officiels appliquent **60 % FR / 40 % EN** (`BILINGUAL_FR_WEIGHT = 0.6`). Je n'ai **pas** changé cette règle : elle modifierait toutes les moyennes bilingues déjà publiées. Elle doit être confirmée par FEBA.
2. **Académie en ligne.** Sa configuration de départ est 1/1/1, son fonctionnement antérieur. Elle se change en un clic dans la configuration si FEBA veut 2/2/1 partout.
3. **Arrondi.** C'est l'arrondi existant du moteur (demi au pair) : 15,285 → 15,28. Il est inchangé, comme demandé.
4. **Historique des PDF.** Les anciennes versions sont désormais conservées, ce qui augmente modérément l'espace disque utilisé par les bulletins.
5. **Retour arrière** des migrations : possible tant qu'aucun bulletin 2 n'existe.

## E. Non fait / à faire

- **Fusion, déploiement, tests en production : non faits.** Ils nécessitent votre autorisation explicite.
- Validation avec de vrais comptes FEBA (saisie réelle B1/B2 par un enseignant) : à faire après le déploiement.
- Le test intermittent `messagerie` (corbeille puis restauration) reste à fiabiliser. C'est un travail distinct.

## F. Livraison

Voir la fin du rapport : nom de l'archive, chemin, taille, SHA-256 et commit. L'archive est construite depuis le commit, sans `.env` ni secret, puis extraite à neuf et testée.
