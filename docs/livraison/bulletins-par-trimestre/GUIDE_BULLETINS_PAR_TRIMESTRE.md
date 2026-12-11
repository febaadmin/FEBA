# Bulletins par trimestre — fonctionnement et règles

## 1. Principe

Chaque trimestre d'une année scolaire a **1 ou 2 bulletins**. Le nombre est enregistré en base, **par académie et par année** (`ConfigurationBulletins`, une ligne par année scolaire ; l'année appartient à une académie).

| Trimestre | Configuration initiale (académie présentielle FEBA) |
|---|---|
| T1 | 2 bulletins |
| T2 | 2 bulletins |
| T3 | 1 bulletin (passable à 2 sans modifier le code) |

- **Académie en ligne** (`entity_type = "online"`) : 1 / 1 / 1 par défaut. Elle garde ainsi son fonctionnement antérieur. Ce n'est qu'une valeur de départ, modifiable dans l'écran de configuration.
- **Nouvelle année scolaire** : elle reprend la configuration de la dernière année de la même académie, sinon la valeur par défaut. Le signal `post_save` sur `SchoolYear` s'en charge.
- **Nouvelle académie** : sa première année reçoit la valeur par défaut.

## 2. Configurer

Menu **Bulletins → Configuration des bulletins** (administration de l'académie ; super administrateur avec une académie sélectionnée).

- Choisir l'année, puis 1 ou 2 bulletins pour chaque trimestre, et enregistrer. Le serveur confirme l'enregistrement.
- **Garde-fou** : repasser un trimestre de 2 à 1 bulletin est refusé (HTTP 409) dès que le bulletin 2 contient l'un des éléments suivants :
  - une note ;
  - un bulletin généré ;
  - une épreuve en ligne notée sur ce bulletin.

  Le motif est affiché à l'avance, et l'option est désactivée.
- Chaque changement est historisé : date, auteur, valeurs avant et après.
- Aucun changement de configuration ne modifie une note ni un document déjà produit.
- En mode « Toutes les Académies », la configuration n'est ni lue ni modifiable : il faut choisir une académie.

API :
- `GET /api/bulletins/configuration/?school_year=<id>`
- `PUT /api/bulletins/configuration/` avec `{school_year, T1, T2, T3}`

## 3. Saisie des notes

Chaque note porte une **période** (T1, T2, T3, examen) et un **bulletin** (1 ou 2).

| Interface | Choix du bulletin |
|---|---|
| Notes (administration, super administration) : ajout, modification, filtre de liste, résumé élève | ✅ |
| Notes (enseignant) : saisie, modification, filtre | ✅ |
| Saisie groupée (tous profils) : une colonne « Bulletin » par ligne | ✅ |
| Épreuves en ligne qui produisent une note : bulletin de l'épreuve, repris au transfert | ✅ |

- Les options viennent du serveur, selon la configuration de l'année.
- Un trimestre à un seul bulletin affiche « Bulletin 1 », figé.
- **Contrôles serveur** (`verifier_bulletin`, appelé par le modèle, le sérialiseur, la saisie groupée et les épreuves) :
  - le bulletin doit être 1 ou 2 ;
  - une note d'examen est toujours sur le bulletin 1 ;
  - un bulletin non activé est refusé (400).
- Les permissions existantes sont inchangées :
  - l'enseignant est limité à ses classes et matières ;
  - l'administrateur est limité à son académie ;
  - le super administrateur agit dans l'académie sélectionnée.

### Changer le bulletin d'une note déjà enregistrée

Dans **Notes → (clic sur une note) → Modifier**, le champ **« Bulletin de rattachement »** (distinct du « Type d'évaluation ») déplace la note vers l'autre bulletin de son trimestre.

- Le bloc d'information affiche le trimestre et le bulletin actuel ; le bulletin enregistré est présélectionné.
- Les choix viennent de la configuration de l'**année de la note** ; un trimestre à un seul bulletin affiche « Bulletin 1 », figé.
- Seul le bulletin change : même note (même identifiant), même valeur, même type, même commentaire, même trimestre. Aucune note n'est créée ni supprimée.
- Le serveur refuse (400) un bulletin non activé, un bulletin d'examen autre que 1 et un numéro inconnu ; une note d'une autre académie est introuvable (404).
- L'opération est atomique : en cas d'erreur, la note garde son ancien bulletin.
- L'historique enregistre l'ancien et le nouveau rattachement (« T1 · B1 → T1 · B2 »), l'auteur et la date.
- Les moyennes du bulletin quitté, du bulletin rejoint, du trimestre et de l'année sont recalculées à la lecture (aucun cache). Le PDF déjà généré des **deux** bulletins est signalé « à régénérer » ; il n'est jamais remplacé automatiquement.
- Partout, une note de trimestre est affichée avec son bulletin : « T1 · B1 », « T3 · B2 » (liste, élève, parent, enseignant, tableaux de bord, notes supprimées, historique, exports).

## 4. Calculs (moteur central `apps/grades/models.py`)

| Moyenne | Règle |
|---|---|
| Bulletin (`bulletin=n`) | Moyenne pondérée par coefficient matière, avec les **seules** notes de ce bulletin. Les matières sans note sont ignorées. |
| Matière sur le trimestre | Moyenne des moyennes de la matière dans les bulletins où elle a des notes. |
| Trimestre | Moyenne des moyennes **des bulletins qui ont des notes**. Un bulletin vide ne compte jamais comme 0. Aucune note → `None` (« non calculable »). |
| Annuelle | Moyenne des moyennes **trimestrielles** disponibles. Ce n'est pas la moyenne de tous les bulletins. |
| Bilingue | Même règle pour les moyennes FR, EN et bilingue, avec la pondération du code : FR × 60 %, EN × 40 %. |

Points inchangés :
- l'arrondi est celui de `round()` Python sur `Decimal`, comme pour la moyenne annuelle : 15,285 → 15,28 ;
- l'échelle /10 ou /20 (conversion à l'affichage) ;
- les seuils d'appréciation et les coefficients.

Exemple d'une année 2/2/1 :
- T1 : B1 = 14 et B2 = 16, donc T1 = 15 ;
- T2 : B1 = 12 et B2 = 14, donc T2 = 13 ;
- T3 : B1 = 18, donc T3 = 18 ;
- annuelle : (15 + 13 + 18) / 3 = **15,33**.

Les statistiques (module Analyses) agrègent aussi par bulletin, puis par trimestre (fonction `agreger`). Avec un seul bulletin par trimestre, le résultat est identique à l'ancien calcul.

## 5. Bulletins PDF

- Un document par bulletin activé :
  - T1-B1, T1-B2, T2-B1, T2-B2, T3-B1 ;
  - T3-B2 seulement s'il est activé ;
  - l'annuel.
- Chaque document affiche l'académie, l'année, le trimestre et le numéro (« BULLETIN 2 - 1ER TRIMESTRE »). Il ne contient **que les notes de son bulletin**, avec un récapitulatif « Bulletin 1 · Bulletin 2 · Moyenne du trimestre ».
- Un trimestre à un seul bulletin garde l'en-tête historique.
- Les fonctions suivantes prennent en compte le numéro du bulletin :
  - aperçu ;
  - génération individuelle, par classe et pour toute l'académie ;
  - commentaire du directeur ;
  - liste et téléchargement ;
  - vues élève et parent.
- **Historique** : une régénération ne supprime plus l'ancien PDF. Il est archivé dans `BulletinVersion` (date, auteur, moyenne, remplacé le / par).
  - Le bouton « Versions précédentes » (administration) donne accès à chaque version.
  - Avant, l'ancien fichier était effacé à chaque régénération.

## 6. Données existantes (migration)

Les migrations sont additives : `bulletins.0008_bulletins_par_trimestre`, `grades.0015_note_bulletin` et `evaluations.0003_epreuve_bulletin`.

- Les notes, bulletins, opérations et épreuves existants reçoivent la valeur **1**. Il n'y a ni duplication ni suppression, et les moyennes restent identiques (voir le rapport de migration).
- Contrôle sans modification, relançable à volonté : `python manage.py verifier_bulletins_notes [--school ID] [--json]`. Il compte les notes par trimestre et bulletin et signale, sans rien déplacer, une note sans trimestre reconnu ou un bulletin 2 hors configuration (code de sortie 1).
- Une configuration est créée pour chaque année existante : 2/2/1 pour une académie présentielle, 1/1/1 pour une académie en ligne.
- Contraintes ajoutées :
  - unicité (élève, année, période, numéro) ;
  - bulletin dans {1, 2} ;
  - bulletin annuel = 1 ;
  - note d'examen sur le bulletin 1.
