# Moyennes et échelle unique sur 20 (décembre 2026)

## Règles

| Résultat | Formule | Statut |
|---|---|---|
| Note | 0 ≤ note ≤ 20, deux décimales au plus | refusée sinon (interface, API, saisie groupée, ancienne route `bulk_save`, base) |
| Matière dans un bulletin | moyenne arithmétique de ses notes | une matière sans note n'a pas de moyenne (jamais 0) |
| Bulletin | moyennes de matières pondérées par le coefficient de la matière | le coefficient pondère, il ne borne pas la note |
| Trimestre | (B1 + B2) / 2 ; un seul bulletin noté → sa moyenne | `complet` si tous les bulletins prévus sont notés, `provisoire` sinon, `indisponible` si aucun |
| Année | (T1 + T2 + T3) / 3, chaque trimestre pèse 1 | `complet` seulement si les trois trimestres ont une moyenne ; sinon `provisoire` (jamais officielle), `indisponible` si aucun |
| Bilingue | FR × 60 % + EN × 40 % (pondération du projet, inchangée) | une seule langue notée → la moyenne de cette langue |

- Le nombre de bulletins d'un trimestre vient de la configuration de l'année (`ConfigurationBulletins`) : aucune règle « T3 = un bulletin » n'est codée.
- L'examen n'entre pas dans la moyenne annuelle.
- Calculs en décimal exact, sans arrondi intermédiaire ; un seul arrondi au centième, demi vers le haut (12,125 → 12,13).

## Source unique

`backend/apps/grades/moteur.py` contient toutes les formules (fonctions pures).
Ils l'utilisent : `Grade` (pages, API, tableaux de bord, rangs), les bulletins PDF, le centre d'analyse (`apps/analytics/calculs.py`), les documents officiels (diplôme : moyenne annuelle officielle exigée).

## API

`GET /api/grades/averages/` et `GET /api/grades/student-summary/` renvoient `statut` (`complet` | `provisoire` | `indisponible`), `provisoire` et `manquants` (bulletins `[2]` ou trimestres `["T3"]`). En vue annuelle, `trimestres` donne T1, T2, T3.
Les tableaux de bord élève et parent renvoient `average_status` et `average_missing_terms`.
Rangs (`class-averages`, `student-summary`) : les ex æquo ont le même rang (1, 1, 3), un élève sans moyenne n'est pas classé.

## Échelle sur 20 : pas de conversion des notes

Les notes ont toujours été enregistrées sur 20. L'affichage « sur 10 » de la Garderie au CM2 (V8) était une division par deux faite à l'affichage seulement. Il est supprimé ; aucune note n'est modifiée. Multiplier par deux les notes ≤ 10 serait faux (8/20 deviendrait 16/20).

- `grades/0017_note_sur_20` : contrôle préalable, puis contrainte en base 0 ≤ note ≤ 20. S'il trouve une note hors échelle, il s'arrête sans rien modifier.
- `evaluations/0004_epreuve_note_sur_20` : une épreuve en ligne notée sur une autre échelle passe sur 20. Le résultat de chaque tentative est recalculé exactement (score corrigé / total des points × 20). L'opération est idempotente ; la note transférée était déjà sur 20.
- `python manage.py audit_notes_sur_20 [--school ID] [--json]` : audit en lecture seule, à lancer avant toute migration en production (après une sauvegarde vérifiée).
