# Responsive : campagne automatisée et corrections

## 1. Méthode

Script : `e2e/ci/audit_responsive.mjs`. Il s'exécute dans un navigateur réel (Chrome piloté par Playwright), sur l'environnement E2E local.

- **Couverture** :
  - 134 pages, soit toutes les entrées de menu des 5 profils (`e2e/ci/routes.json`) : super administrateur 43, administrateur 42, enseignant 17, parent 17, élève 15 ;
  - largeurs **320, 360, 375, 390, 414, 768, 1024, 1280 et 1440 px**, soit 1 206 rendus.
- **Assertions** (code de sortie 1 si l'une échoue) :
  - aucun défilement horizontal de la page ;
  - aucun **texte sorti de son bloc**, c'est-à-dire un élément texte dont le contenu dépasse sa boîte sans défilement prévu ni troncature volontaire. Contrôle ajouté ;
  - aucun **libellé de graphique SVG** coupé par le bord du graphique. Contrôle ajouté ;
  - aucune erreur JavaScript ni réponse 5xx.
- **Signalé** : les cibles tactiles de moins de 24 px sur téléphone (WCAG 2.2, critère 2.5.8).
- **Fiabilité des détecteurs** : ils ont été vérifiés sur des pages piégées. Chaque défaut planté est détecté (texte qui sort, page trop large, libellé SVG coupé) et aucun faux positif n'apparaît (défilement prévu, texte qui passe à la ligne, libellé dans le cadre).
- **Captures** : 268 captures (toutes les pages à 375 et à 1280 px), livrées à part (`captures_responsive.zip`) pour ne pas alourdir le dépôt.
- Le scénario E2E `bulletins` contrôle en plus la fenêtre de configuration à 375 px.

## 2. Défauts trouvés et corrigés

| Défaut | Pages | Correction |
|---|---|---|
| Libellés du radar coupés (« athematics », « Social Studi ») | Élève, Mes notes (≤ 414 px) | Libellés courts (8 caractères et « … »), nom complet dans l'infobulle, rayon réduit |
| Nom de matière coupé sous les barres (« Éducation Civique ») | Fiche de suivi (320 px) | Libellé court sur l'axe, nom complet dans l'infobulle, marge droite |
| Dernier mois ou trimestre coupé à droite (« déc. 26 », « Trimestre 2 ») | Tableau de bord paiements (super administrateur), Analyses, Mes analyses | Marge droite du graphique suffisante pour le dernier libellé |
| Cibles tactiles de 15 à 20 px (liens « Modifier », « Dupliquer »…, « Masquer l'aide », « Plus de filtres », en-têtes de tri) | Banque de questions, aide de module, recherche de paiements, fiche de suivi, analyses | Hauteur minimale de 24 px (`min-h-6`) |

Aucun `overflow: hidden`, aucune mise à l'échelle, aucune marge négative n'a été ajouté pour masquer un défaut.

## 3. Résultat final (après corrections)

| Largeurs | Pages | Débordement | Texte hors bloc (HTML et SVG) | Erreurs | Cibles < 24 px |
|---|---|---|---|---|---|
| 320 → 1440 (9 largeurs) | 134 × 5 profils | **0** | **0** | **0** | **0** |

Le contrôle a été fait en émulation Chrome, pas sur un vrai téléphone. Les fenêtres modales ne sont contrôlées que là où un scénario les ouvre (configuration des bulletins) ; les pages, elles, le sont toutes.
