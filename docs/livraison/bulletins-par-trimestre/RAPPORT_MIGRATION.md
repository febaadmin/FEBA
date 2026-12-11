# Migration « bulletins par trimestre » — rapport

## 1. Migrations

| Migration | Opérations | Nature |
|---|---|---|
| `bulletins.0008_bulletins_par_trimestre` | `ConfigurationBulletins` (une ligne par année) ; `Bulletin.numero` et `BulletinOperation.numero` (défaut 1) ; unicité (élève, année, période, **numéro**) au lieu de (élève, année, période) ; contraintes numéro ∈ {1, 2} et annuel = 1 ; `BulletinVersion` (historique des PDF) ; création des configurations des années existantes | additive |
| `grades.0015_note_bulletin` | `Grade.bulletin` (défaut 1) ; contraintes bulletin ∈ {1, 2} et examen = 1 ; index (élève, année, période, bulletin) | additive |
| `evaluations.0003_epreuve_bulletin` | `Epreuve.bulletin` (défaut 1) | additive |

**Règle appliquée aux données existantes :**
- toute note, tout bulletin, toute opération et toute épreuve existants sont rattachés au **bulletin 1** ;
- rien n'est dupliqué ni supprimé ;
- chaque année existante reçoit une configuration : **2/2/1** pour une académie présentielle, **1/1/1** pour une académie en ligne (comportement antérieur conservé ; modifiable dans l'écran de configuration).

Les notes existantes restant toutes sur le bulletin 1, chaque trimestre n'a qu'un bulletin renseigné. Sa moyenne est donc exactement la moyenne antérieure : le moteur ne fait la moyenne que des bulletins qui ont des notes.

## 2. Essai de mise à jour sur une copie (local)

Le protocole reproduit la production sans y toucher :

1. Base construite avec le code de **production** (`main`, 06cf9f2) : `migrate`, puis `seed_demo_data`, ce qui donne 2 académies, 4 années, 2 400 notes et 120 bulletins.
2. Instantané avec le moteur de production : moyennes T1, T2, T3, annuelle et bilingue de 90 élèves-années, soit **450 valeurs**, plus les moyennes des 120 bulletins.
3. **Copie** de la base (`CREATE DATABASE … TEMPLATE`), puis `migrate` avec le nouveau code.
4. Nouvel instantané avec le nouveau moteur, puis comparaison.

| Contrôle | Avant | Après |
|---|---|---|
| Notes | 2 400 | 2 400 (toutes sur le bulletin 1) |
| Bulletins | 120 | 120 (tous numéro 1) |
| Configurations créées | — | 4 (2/2/1 et 1/1/1 selon l'académie) |
| Moyennes générales, trimestrielles, annuelles et bilingues | 450 | **0 différence numérique** |
| Moyennes enregistrées des bulletins | 120 | 0 différence |

Seule différence de contenu : une clé informative `par_bulletin` est ajoutée au détail par matière. Aucune valeur ne change.

## 3. Sauvegarde, restauration, redémarrage, retour arrière

| Contrôle | Résultat |
|---|---|
| Sauvegarde `pg_dump \| gzip` (méthode de `scripts/backup_database.sh`) de la base migrée, puis restauration `psql -v ON_ERROR_STOP=1` dans une base neuve | ✅ volumes, contraintes et 450 moyennes identiques |
| `migrate` rejoué deux fois (redémarrage) | ✅ « No migrations to apply » |
| Retour arrière `evaluations 0002`, `grades 0014`, `bulletins 0007`, puis réapplication | ✅ sans perte (2 400 notes) |

Le retour arrière n'est possible que tant qu'aucun bulletin 2 n'existe : l'ancienne contrainte d'unicité ne permet qu'un bulletin par trimestre. Une fois des bulletins 2 créés en production, un retour arrière demanderait une décision explicite sur ces données. Ce rapport n'en propose pas.

## 4. Nouvelle académie, nouvelle année

- Nouvelle année : elle reprend la configuration de la dernière année de la même académie (signal `post_save` sur `SchoolYear`). Vérifié par `ConfigurationTests`.
- Nouvelle académie : sa première année reçoit la valeur par défaut selon son type.
- Les configurations sont indépendantes d'une académie et d'une année à l'autre (test « 2 académies »).

## 5. En production

**Rien n'a été déployé.** Le déploiement applique les trois migrations ci-dessus via le flux habituel (« Deploy FEBA Production »), après une sauvegarde. Il nécessite une autorisation explicite.
