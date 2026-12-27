# ReviewLah — avancement du logiciel (dashboard client)

Mis à jour à chaque étape. Pour reprendre dans une nouvelle conversation : « reprends depuis PROGRESS.md ».

Dernière mise à jour : 20 déc. 2026 — nouvelle offre RM39 / RM19 et code promo automatique (voir « Nouvelle offre et code promo »). 16 déc. 2026 — WhatsApp, alertes Telegram, fiche Google confirmée par l’admin, connexion Google gérée par ReviewLah, email « first week ». Voir « Suite des retours (16 déc. 2026) ».

## Où on en est

| Phase | Contenu | État |
| --- | --- | --- |
| 1 | Données et performances | Livré. Migrations 0001–0008 appliquées en production |
| 2 | Dashboard Basic | Livré |
| 3 | Dashboard Pro (hors Google) | Livré |
| 4 | Abonnement et paiement | Livré et validé en mode test Stripe le 29 nov. (paiement, Pro, facture, emails, annulation, reprise, fin immédiate admin). Passé en live le 29 nov. et validé par un vrai paiement (RM29, Pro activé, webhook live reçu, abonnement arrêté depuis l’admin, paiement à rembourser dans Stripe). Un remboursement complet fait dans Stripe passe le paiement en « REFUNDED » côté site (depuis le 8 déc.) |
| 5 | Admin | Livré |
| 6 | Google Business Profile (GBP_ENABLED) | Livré et activé. Testé avec la vraie API ; application Google publiée (« In production ») le 9 déc. |
| 7 | Finitions et checklist | Livré |

## Phase 1 — ce qui est fait

- **Modèle** : `companies` (l'entreprise cliente, un login) → `businesses` (un lieu) → `plates`. `subscriptions` par lieu. Les colonnes historiques de `plates` (`business_name`, `owner_email`, `owner_id`, `plan`) restent en place pendant la transition et sont tenues à jour.
- **Pro** : lu depuis `subscriptions` par `business_is_pro(lieu)`. `plates.plan` n'est plus lu. La plaque existante en `plan = 'pro'` reçoit un abonnement manuel à la migration.
- **Statistiques en SQL** : `dashboard_bootstrap()` (toute la page d'accueil en un appel), `scan_stats()`, `scan_compare()`, `export_scans()`, `monthly_summary_data()`. Compteurs `total_scans` / `last_scan_at` sur la plaque : le Basic ne lit jamais la table `scans`.
- **Fuseau** : tous les découpages jour / heure / jour de semaine / mois se font en `Asia/Kuala_Lumpur`.
- **Dédoublonnage** : un même appareil qui retape la même plaque dans les 15 secondes ne compte qu'une fois. Aucune IP n'est envoyée ni stockée : le serveur envoie une empreinte (hash de IP + navigateur + plaque + jour), la base la re-hache avec un sel qui ne sort jamais de la base, et l'efface après 2 jours.
- **Route `/go`** : un seul appel base, délai max 2 s. Si la base ne connaît pas encore la nouvelle fonction (migration pas appliquée), repli sur l'ancienne. Si la base ne répond pas, redirection immédiate vers la dernière destination connue (mémoire du serveur + cache partagé) et nouvel essai d'enregistrement après la réponse. Aperçus de liens, robots et préchargements : redirigés, jamais comptés.
- **RLS** : aucun accès direct aux tables pour les visiteurs anonymes ; un patron ne lit que ses lignes ; toute écriture passe par des fonctions qui vérifient le propriétaire ; les lignes de scans ne sont lisibles que pour un lieu Pro.
- **Tests** (`npm test`) : 111 tests. Les migrations tournent telles quelles sur un vrai PostgreSQL en mémoire (PGlite) : migration des données existantes, idempotence, compatibilité avec l'ancienne version de l'app, RLS, fuseau horaire, dédoublonnage, événements de paiement, admin.
- **Test de bout en bout de `/go`** (`npm run smoke:go`) : contre une fausse API de base, y compris base en panne et serveur à froid.

## Phases 2 et 3 — ce qui est fait

- **Overview** (`/dashboard`) : tous les lieux et toutes les plaques, total des scans, dernier scan. Rappel permanent : un scan n'est pas un avis.
- **Lieu** (`/dashboard/locations/<id>`) : le patron change lui-même le lien Google (validé côté app et côté base, appliqué à toutes les plaques du lieu), renomme ses plaques, modifie nom et adresse.
- **Compte** (`/dashboard/account`) : nom, contact, téléphone, WhatsApp, préférences d'emails, changement d'email de connexion (confirmé par lien).
- **Aide** (`/dashboard/help`) : FAQ, formulaire de support (enregistré en base et transmis à `SUPPORT_EMAIL`), WhatsApp.
- **Upsell Pro** : un seul encart discret sur l'overview et un écran « ce que Pro ajoute » à la place des écrans Pro. Aucun chiffre Pro n'est calculé ni envoyé pour un lieu Basic.
- **Analytics** (`/dashboard/analytics`) : 7 / 30 / 90 jours, par jour / semaine / mois, comparaison avec la période précédente, NFC / QR, heures et jours de pointe, par plaque.
- **Comparaison** (`/dashboard/compare`) : lieux et plaques côte à côte.
- **Page de liens** (`/dashboard/links`, publique sur `/l/<slug>`) : le bouton d'avis Google est toujours le premier, identique pour tout le monde.
- **Export CSV** (`/dashboard/export`) : en flux, heure de Malaisie.
- **Connexion** : lien email (marche sur n'importe quel appareil) ou code à 8 chiffres saisi sur la page `/login`.
- **Vérification des pages** (`npm run smoke:app`) : toutes les pages sont rendues contre une base locale (le vrai SQL), pour le patron, un second client, un nouveau login, l'admin et un visiteur.

- **Résumé mensuel par email** (Resend) : envoyé le 1er du mois à 9 h (heure de Malaisie) aux clients qui ont au moins un lieu Pro. Scans, évolution par rapport au mois précédent, NFC / QR, meilleur jour, heure et jour de pointe, par plaque. Un client ne le reçoit qu'une fois par mois même si la tâche tourne plusieurs fois (`email_log`). Désactivable dans Compte.
- **Cron Vercel** (`vercel.json`, une seule tâche par jour, compatible offre Hobby) : `/api/cron/daily` ferme les abonnements arrivés à échéance, efface les empreintes de dédoublonnage, envoie le résumé mensuel les premiers jours du mois. Protégé par `CRON_SECRET`.

## Phase 4 — ce qui est fait

- **Couche paiement** (`lib/payments/index.js`) : l'app ne connaît qu'une interface (ouvrir un paiement, vérifier un webhook, traduire un événement, arrêter / reprendre le renouvellement). Changer de fournisseur = écrire un adaptateur et changer `PAYMENT_PROVIDER`.
- **Adaptateur Airwallex Billing** (`lib/payments/airwallex.js`) : page de paiement hébergée (mode abonnement), webhooks signés (HMAC-SHA256 sur horodatage + corps, refus au-delà de 5 minutes), renouvellement, échec de paiement (Pro maintenu pendant les relances), annulation, factures. Écrit d'après la documentation publique d'Airwallex Billing ; **à valider en sandbox dès que tu as les clés**.
- **Webhook** : `/api/webhooks/airwallex`. Le Pro n'est accordé que par un événement signé (ou par la relecture serveur à serveur au retour du paiement), jamais par le navigateur. Un événement livré deux fois n'est appliqué qu'une fois ; un événement ancien n'écrase jamais un état plus récent.
- **Page « Plan and payments »** (`/dashboard/billing`) : par lieu, passer en Pro mensuel ou annuel, annuler le renouvellement, le reprendre, voir les paiements et les factures. Tant que le paiement en ligne n'est pas ouvert, la page propose de nous écrire.
- **Promesse du site respectée** : l'annulation ou la fin du Pro ne touche ni la plaque ni le Basic (testé).
- **Emails de facturation** : Pro activé, paiement échoué (avec lien de la facture), Pro terminé.
- `scripts/airwallex-setup.mjs` : crée le produit et les deux prix (RM29 / mois, RM290 / an) dans ton compte Airwallex et affiche les deux identifiants à mettre dans Vercel.

### Passage à Stripe (29 nov. 2026)

- Airwallex a refusé l'inscription. Nouvel adaptateur `lib/payments/stripe.js` (Stripe Checkout en mode abonnement, webhooks `Stripe-Signature` vérifiés, arrêt / reprise du renouvellement, fin immédiate admin), sans SDK. Webhook : `/api/webhooks/stripe`. 14 tests dédiés, smoke de l'app basculé sur Stripe.
- Stripe (mode test, compte ReviewLah) : produit `prod_ViVPgWpyQN8KuI`, prix mensuel `price_1Uh4OhRdQHgRfTTeRVEuC9hk`, annuel `price_1Uh4OiRdQHgRfTTe7r5CosmQ`, webhook `we_1Uh4OqRdQHgRfTTecBPLwiMh`.
- Vercel : les 5 variables Stripe sont en place (mode test). `LEGAL_ENTITY_NAME` = Maison Momentum LLC, `LEGAL_ENTITY_ADDRESS` = 395 S End Ave, 35D, New York, NY 10280, USA.
- Test de bout en bout réussi sur le site en production (carte test 4242) avec un client « TEST Stripe (to delete) » (plaque supprimée, client et paiement test restent visibles dans l'admin).
- Site : vraie page « Shipping, returns & refunds » (résiliation et remboursement du Pro), email de contact visible, note « 4.9 / 5 · 3,866 reviews » retirée de la fiche produit et avis Digifeel attribués à Digifeel.
- Live (29 nov.) : compte ReviewLah `acct_1Uh4BqDRAxB5aDQR`, produit `prod_ViVsG7m2G7P0sB`, prix mensuel `price_1Uh4qJDRAxB5aDQRczex2YwS`, annuel `price_1Uh4rPDRAxB5aDQRSDvegRBl`, webhook `we_1Uh4tUDRAxB5aDQR6rHc7jdu` (API 2026-11-18). Clé secrète live « ReviewLah Vercel » (accès complet sauf opérations sensibles) et secret du webhook live dans Vercel. Un client enregistré en mode test est remplacé automatiquement par un nouveau client en live.

### Commande en ligne des plaques (29 nov. – 8 déc. 2026)

- Le site vend la plaque directement : Basic RM99/plaque (paiement unique) ou Pro (plaque RM79 + RM29/mois ou RM290/an, un seul paiement Stripe Checkout). Adresse de livraison (Malaisie) et téléphone demandés par Stripe.
- `POST /api/orders` enregistre une commande `pending` et ouvre Stripe. Le webhook `checkout.session.completed` appelle `order_fulfill()` (migration `0006_orders.sql`, appliquée le 29 nov. via le notebook Supabase « ReviewLah — 07 ») : client (ou nouveau lieu d'un client existant), lieu, plaques, Pro rattaché, paiement enregistré, emails client et équipe (`SUPPORT_EMAIL`).
- Sans lien Google, les plaques pointent vers une recherche Google Maps du commerce en attendant que la fiche soit trouvée.
- `/admin/orders` : à programmer et expédier (adresse, codes NFC/QR, bouton « Mark as shipped » + suivi), expédiées, non payées (supprimées après 7 jours par la tâche quotidienne).
- Remboursement complet dans Stripe (`charge.refunded`) → paiement marqué « REFUNDED ».
- Webhook live : 8 événements (6 de facturation + `checkout.session.completed` + `charge.refunded`).
- Bandeau « Private preview » retiré, textes de prévisualisation nettoyés, formulaire « Setup » relié au checkout.
- Test réel le 8 déc. (code promo 100 % `RLTEST100`, une utilisation) : commande Pro + 1 plaque → client, lieu, plaque GDSDU, Pro, paiement et 2 emails OK. Abonnement test arrêté, plaque supprimée, commande marquée « TEST - nothing shipped ».

### Emails de connexion (9 déc. 2026)

- Supabase envoyait les emails de connexion avec son serveur intégré, limité à environ 2 par heure : « Too many attempts » bloquait la connexion. L'envoi passe maintenant par Resend : SMTP `smtp.resend.com:465`, utilisateur `resend`, mot de passe = clé Resend « Supabase SMTP » (envoi seul, domaine reviewlah.my), expéditeur `ReviewLah <hello@reviewlah.my>`. Limite : 100 emails par heure, 60 s minimum entre deux emails à la même personne. Envoi vérifié.
- Modèles d'email Supabase (Authentication > Emails) refaits : « Magic link or OTP » et « Confirm sign up » pointent vers `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email` et contiennent le code `{{ .Token }}` (8 chiffres, valable 1 h) ; « Change email address » pointe vers `…&type=email_change`. Avant, le lien ne marchait que dans le navigateur qui l'avait demandé (sinon « lien expiré »). La page `/login` affiche directement le champ du code. Le changement d'email demande une confirmation sur l'ancienne et la nouvelle adresse (réglage Supabase « Secure email change ») : les messages le disent.

### Audit complet (9 déc. 2026)

Vérifié : 182 tests, smoke complet (paiement, commande, remboursement, Google, sécurité), 92 vues mobile (390 px) et ordinateur sans débordement ni erreur console ni image cassée, les emails de commande et de facturation sur téléphone ; en production : toutes les pages publiques, admin et dashboard (mobile et ordinateur), fonctions Vercel (0 % d'erreur), cron quotidien actif, webhooks Stripe live (0 échec), domaine Resend vérifié et emails tous délivrés, Supabase (les alertes restantes sont voulues : fonctions admin protégées par un contrôle du rôle, 3 fonctions publiques prévues), redirection reviewlah.my → www.

Corrigé : tableaux admin et paiements lisibles sur téléphone (une carte par ligne) ; barre du haut admin trop large sur téléphone ; textes du site qui annonçaient encore comme « planned » les alertes d'avis, brouillons IA et résumé mensuel (déjà en ligne) ; espaces manquants dans des titres sur téléphone ; chiffre du panier décentré ; lien de connexion qui ne marchait pas sur un autre appareil.

À savoir : « Boost your reviews by 5x in the first 28 days » sur l'accueil est une promesse chiffrée sans source (à justifier ou adoucir) ; le paiement test ZKPGORA2 remboursé dans Stripe reste « PAID » côté site (remboursé avant que la synchro des remboursements existe ; les prochains se mettent à jour) ; la commande test garde le code de plaque supprimé GDSDU dans son historique ; les tableaux de comparaison du site défilent horizontalement sur téléphone (voulu) ; le cron Vercel est au format « Legacy » (fonctionne, migration vers Schedules un jour).

### Pro amélioré (10 déc. 2026)

Validé par Kevin sur la planche avant / après, puis construit :
- **Accueil** : total des scans gardé en haut (plus compact) ; par lieu Pro : « Since your plate » (avis Google par mois avant / depuis le premier scan, note Google et son évolution, graphique 6 mois), « To do » (avis à traiter, la note la plus basse d'abord ; plaque sans scan depuis 7 jours), « Last 30 days » (scans, nouveaux avis, part de chaque plaque). Nombre d'avis en attente sur l'onglet Reviews.
- **Analytics** : avec Google, 4 chiffres clés (nouveaux avis, note Google, taux de réponse, scans) ; « Scans per day » gardé ; nouveau « Scans and new reviews, week by week » (12 semaines) ; « What to do this week » (3 conseils tirés des chiffres) ; « How customers open your review page » avec les nombres NFC et QR (le lien direct n'apparaît qu'en note s'il y en a) ; plaques en barres ; jours et heures de pointe comme avant.
- **Avis** : note officielle Google en tête, « What customers say » (thèmes résumés par l'IA, une fois par semaine par lieu au plus, sans les noms), onglet « To reply » par défaut avec la note la plus basse en premier, réponse repliée, brouillon IA au choix English ou Bahasa Malaysia (le chinois n'est plus proposé ; la langue de l'avis est suggérée).
- **Email mensuel** : objet et titre sur les nouveaux avis, comparaison avec la moyenne d'avant la plaque, bouton « Reply now », puis toutes les données des plaques (scans, NFC, QR, meilleur jour, jour et heure de pointe, total, chaque plaque) et un conseil du mois.
- Aucune migration SQL : tout est calculé à partir des données existantes. Politique de confidentialité mise à jour (résumé des thèmes).

### Retours client et admin (12 déc. 2026)

Après la relecture « dans la peau du client » puis de l’admin, points validés par Kevin et construits :
- **Suivi de commande** : carte « Your order » sur l’accueil du client tant que la plaque n’a pas été scannée (payée, fiche Google confirmée, préparation, expédiée avec le suivi, poser et taper la plaque, connecter Google pour un Pro). Dans `/admin/orders`, choix du transporteur + numéro ou lien de suivi ; « Mark as shipped » envoie l’email « Your plate is on the way » (une seule fois par commande, noté dans `email_log`).
- **Pro facturé à partir du premier scan** : une commande avec Pro ouvre l’abonnement Stripe en essai de 14 jours (`trial_period_days`), seule la plaque est payée le jour de la commande. La tâche quotidienne termine l’essai (`trial_end=now`, premier mois prélevé) dès qu’une plaque du lieu est scannée après l’expédition (nos tests avant envoi ne comptent pas) ; sans scan, Stripe facture au bout de 14 jours. Textes mis à jour : site (fiche, panier, paiement, FAQ), conditions (section 5), email de commande, page Plan, admin. Le Pro reste présélectionné (demande de Kevin).
- **Adresse saisie une fois** : rue, complément, code postal (5 chiffres), ville, État (liste des 16) sur le site, adresse de livraison différente en option, nom et téléphone obligatoires. Stripe ne redemande plus l’adresse ni le téléphone (sauf pour une commande venant d’une ancienne page encore ouverte). 20 plaques maximum en ligne, partout (bouton + désactivé et message « contact us »).
- **Mots** : « scan » partout pour le client (au lieu de « tap »), sauf « NFC taps ». Aide accessible en haut sur mobile. Page Links expliquée (bio Instagram, WhatsApp, reçus ; la plaque ouvre Google directement). Anglais seulement pour l’instant.
- **Bug corrigé** : une plaque neuve jamais scannée ne donne plus « All caught up » mais « Test your plate once it arrives ».
- **Déconnexion** : une fenêtre de confirmation (« Log out of ReviewLah? »). Pas de frais à la reconnexion (voir la réponse à Kevin du 12 déc.).
- **Admin** : chiffres d’argent sur l’accueil (reçu ce mois-ci, Pro par mois, commandes à expédier, renouvellements annulés) ; « View their dashboard » ouvre le dashboard du client en lecture seule (bandeau, toutes les actions refusées, cookie de 2 h, sans migration) ; « Delete this customer » (nom à retaper, refusé tant qu’un Pro payant tourne) via la migration `0007_admin_delete_customer.sql`.
- Tests : 214 tests unitaires, smoke de l’app (109 vérifications + parcours Google) dont commande complète, essai, fin d’essai au premier scan, vue client.

### Suite des retours (16 déc. 2026)

- **WhatsApp (+60 17-816 0732)** : bouton flottant sur tout le site (au-dessus de la barre d’achat sur téléphone), boutons « WhatsApp » dans l’admin avec un message prêt : commande non payée (relance de panier), commande payée ou expédiée, demande de support, fiche client. Rien n’est envoyé automatiquement.
- **Alertes Telegram** (`TELEGRAM_BOT_TOKEN` dans Vercel, chat choisi dans `/admin/system`, enregistré dans `app_settings`) : commande payée, message au support, paiement échoué, Pro démarré / terminé, renouvellement annulé ou repris, facturation Pro démarrée au premier scan, avis 1–2 étoiles, problème de webhook ou de tâche quotidienne, et un résumé chaque matin à 9 h.
- **Fiche Google à confirmer** : badge « LISTING TO CONFIRM » dans `/admin/orders`, champ pour coller le lien + « Confirm listing and email the customer » (toutes les plaques du lieu suivent, email « We found your Google listing »), avertissement avant « Mark as shipped ».
- **Connexion Google gérée par ReviewLah** : le client approuve ReviewLah comme gestionnaire de sa fiche sur Google ; dans `/admin/google`, Kevin relie la fiche au lieu Pro avec le compte Google de ReviewLah (celui connecté depuis son propre dashboard). Les alertes d’avis partent au client, un client ne voit que ses lieux, les réponses passent par la connexion de la fiche. « Connect Google » reste possible pour le client. Textes mis à jour : carte commande, emails, page Google, conditions, confidentialité.
- **Emails** : pas de résumé mensuel si le premier scan date de moins de 14 jours avant la fin du mois ; email « Your first week » 7 jours après le premier scan (scans, NFC / QR, heure de pointe, plaque la plus utilisée, avis Google de la semaine, un conseil).
- Migration `0008_google_agency_settings.sql` (appliquée le 16 déc. au plus tard, vérifié le 27 déc.). Tests : 223 tests unitaires, smoke 112 vérifications + parcours Google.

### Nouvelle offre et code promo (20 déc. 2026)

- **Prix** : plaque RM99 seule, RM19 avec le Pro. Pro à RM39/mois ou RM390/an, sans minimum, **un Pro par plaque** (3 plaques = 3 × RM19 puis 3 × RM39/mois). Décidé par Kevin. Les montants sont dans `lib/plans.js` et `public/js/content.js`.
- **Stripe** : le montant facturé vient de `lib/plans.js`. Le prix Stripe des variables est utilisé s'il a ce montant, sinon le même montant est envoyé directement sous le même produit (`proLine` dans `lib/payments/stripe.js`). Rien à changer dans Vercel. La quantité de l'abonnement = nombre de plaques (commande et passage en Pro depuis le dashboard).
- **Code promo automatique `WELCOMELAH`** : appliqué à toutes les commandes du site, rien à saisir. Il donne la livraison offerte et la garantie 30 jours. Visible en bandeau, sur la page plaque, dans le panier, au paiement, sur la page Stripe, dans l'email de confirmation et dans la page livraison et remboursements. Enregistré dans les métadonnées Stripe (`promo_code`). Le champ de code promo de la page Stripe est retiré pour les commandes du site.
- **Textes** : le Pro est présenté par ce qui se vend (alerte à chaque avis, réponses IA à valider, résumé mensuel, connexion Google faite pour le client avec un email à approuver).
- **Admin** : revenu Pro mensuel calculé par plaque.
- **À savoir** : une plaque ajoutée plus tard par l'admin n'augmente pas toute seule l'abonnement Stripe. Un abonnement pris avant le 20 déc. garde son ancien prix chez Stripe.
- Tests : 225 tests unitaires, smoke de l'app et smoke `/go` complets.

### Suivi d'audience et réseaux sociaux (27 déc. 2026)

- `public/js/track.js` : Meta Pixel et Google Analytics 4, sur le site public seulement (jamais le dashboard, l'admin ni `/go`). Identifiants publics dans `public/js/content.js` (`tracking.metaPixelId`, `tracking.ga4Id`) ; vides = éteint.
- Événements : pages vues, fiche produit, ajout au panier, début de commande, clic WhatsApp (`Contact`), achat (`Purchase`, montant payé le jour même, une seule fois par commande), Pro démarré (`StartTrial`). Aucun nom, email, téléphone ou adresse envoyé.
- Liens Facebook et Instagram en pied de page (`social` dans `content.js`). `/privacy` mise à jour.

### Design des emails client (27 déc. 2026)

- Nouvelle mise en page de marque pour les emails 1 à 8 et 11 à 13 du catalogue (`brandEmail` et ses blocs dans `lib/email/layout.js`) : bandeau, barre de progression de la commande, tableaux, étapes, cartes d'avis. Les versions texte sont inchangées. Résumés mensuels (9 et 10) et emails internes : pas touchés.
- Photo des emails de commande : `public/assets/email-plate.jpg` (JPG, car Outlook n'affiche pas le webp).
- Tests : 226 tests unitaires.

## Phase 5 — ce qui est fait

- `/admin` : chiffres clés et **un seul formulaire** pour créer entreprise + lieu + plaques (+ Pro manuel). Les codes et les deux adresses à programmer (NFC, QR) s'affichent sur la page suivante.
- `/admin/customers` et la fiche client : lieux, plaques (pause, nom, déplacement, suppression si jamais scannée, ajout), lien Google, **Pro manuel on / off avec date de fin**, arrêt ou reprise d'un abonnement payé, coordonnées, email de connexion, notes internes, paiements, demandes de support, historique.
- `/admin/plates`, `/admin/subscriptions`, `/admin/support`, `/admin/system` (quelles variables sont configurées, sans jamais afficher leur valeur ; derniers webhooks ; derniers emails).
- Un non-admin est renvoyé vers son dashboard ; chaque fonction SQL revérifie le rôle admin.

## Phase 6 — ce qui est fait (`GBP_ENABLED` = `true` en production)

- **Connect Google** (`/dashboard/google`) : OAuth web, scope `business.manage` uniquement, retour sur `/api/google/callback` avec contrôle du `state`, jeton chiffré (AES-256-GCM, clé `TOKEN_ENCRYPTION_KEY`) dans une table illisible par l'API. Jamais de mot de passe Google.
- **Choix des lieux** : le patron associe une fiche Google à chaque lieu Pro ; la fiche est revérifiée chez Google avant d'être liée.
- **Avis** (`/dashboard/reviews`) : import via l'API v4, note moyenne, répartition, filtres (à répondre, répondu, 1 à 3 étoiles).
- **Alertes** : Pub/Sub en push sur `/api/google/notifications`, jeton OIDC vérifié (signature Google, audience, compte de service) ; email au patron ; synchro de secours dans la tâche quotidienne.
- **Brouillons IA** en anglais, malais, chinois (API Claude). Seuls la note, le texte de l'avis et le nom du commerce sont envoyés, pas le nom de l'auteur. Le patron modifie puis appuie sur « Approve and publish » : c'est le seul chemin vers `reviews.updateReply`. **Aucune publication automatique** (testé).
- **Tendances des avis** dans le résumé mensuel, séparées des scans.
- **Disconnect Google and delete data** : révoque l'accès chez Google et supprime jetons, fiches liées, avis et brouillons. Les données Google d'un lieu sont aussi supprimées 30 jours après la fin du Pro.
- **`/privacy` et `/terms`** : pages publiques, liées depuis le pied de page du site.
- **Script de la vidéo de démo** : `docs/google-oauth-demo-video.md`.

Le code Google a été validé avec la vraie API (connexion, import des avis) ; le code Airwallex n'est plus utilisé.

## Phase 7 — finitions

- Next.js mis à jour en 16.4.6 (la version précédente était signalée comme vulnérable et bloquait le build).
- Contrôle dans un vrai navigateur (largeur mobile 390 px) : pages principales sans défilement horizontal, formulaires réels soumis (lien Google, brouillon, création admin, Pro manuel, pause de plaque).
- Deux liens du site modifiés : « Log in » pointe vers la vraie page `/login`, « Privacy » et « Terms » du pied de page vers `/privacy` et `/terms`. Rien d'autre n'a été touché sur le site.

## Migrations SQL

Dans `supabase/migrations/`, à lancer dans l'ordre. Toutes sont idempotentes (relançables) et compatibles avec les plaques déjà programmées.

| Fichier | Contenu | En production |
| --- | --- | --- |
| `0001_core.sql` | entreprises, lieux, abonnements, dédoublonnage, RLS, `record_scan` | Oui (18 nov.) |
| `0002_stats.sql` | statistiques en SQL, fuseau KL | Oui (18 nov.) |
| `0003_owner_features.sql` | lien Google modifiable, compte, page de liens, support | Oui (18 nov.) |
| `0004_billing_admin.sql` | paiements, webhooks, outils admin, maintenance | Oui (18 nov.) |
| `0005_google.sql` | connexion Google, fiches liées, avis, brouillons (inutilisé tant que `GBP_ENABLED` est éteint) | Oui (18 nov.) |
| `0006_orders.sql` | commandes du site, `order_fulfill`, expédition | Oui (29 nov., notebook « 07 ») |
| `0007_admin_delete_customer.sql` | suppression d’un client depuis l’admin (`admin_delete_customer`) | Oui (13 déc., SQL Editor) |
| `0008_google_agency_settings.sql` | fiches Google gérées par ReviewLah, réglages admin (chat Telegram) | Oui (16 déc. au plus tard, vérifié le 27 déc.) |

Appliquées en production le 18 nov. 2026 via les notebooks Supabase « ReviewLah — 01 » à « 05 ». Vérification (notebook « 06 ») : les 55 fonctions, les 20 règles de sécurité et les colonnes des 17 tables sont identiques, au caractère près, à la base testée localement. Ta plaque 64Y3N est rattachée à l'entreprise et au lieu « NoMoneyBet », ses 5 scans sont conservés, et son Pro manuel est actif. Copie de sauvegarde des tables d'origine dans le schéma privé `backup_20261116`.

Sauvegarde avant migration : export complet des tables `plates`, `scans`, `admins` relu le 16 nov. 2026 (1 plaque, 5 scans, 1 admin), conservé dans le notebook Supabase « ReviewLah — table export before migration (read-only) ».

## Décisions prises

- **Entreprise et lieu sont deux tables.** `businesses` = un lieu, comme demandé ; `companies` porte le propriétaire (email de connexion), ce qui permet plusieurs lieux par entreprise sans dupliquer le compte.
- **Un lien Google par lieu**, appliqué à toutes les plaques du lieu. Seuls des liens Google (avis ou Maps, en https) sont acceptés, côté app et côté base.
- **Pas de review gating** : la plaque redirige tout le monde vers la même page Google, sans page intermédiaire.
- **Période de grâce** : 3 jours après la fin de période payée (retard de webhook), 8 jours si le paiement est en échec et en cours de relance. Aucun délai pour un Pro manuel.
- **Commits sans ligne `Co-Authored-By`** : sur Vercel, un co-auteur qui n'est pas membre du projet peut bloquer le déploiement.

## Actions attendues de ta part

1. ~~Appliquer les migrations~~ : fait le 18 nov. 2026.
2. ~~Variables d'environnement Vercel~~ : en place (voir `/admin/system`).
3. ~~Supabase > Authentication, modèles d'email~~ : fait le 9 déc. 2026.
4. **Dérouler `docs/TEST-CHECKLIST.md`** (parties A à D) avec ta plaque.
5. ~~Airwallex~~ : refusé, remplacé par Stripe (live depuis le 29 nov. 2026).
6. ~~Google~~ : accès accordé, variables en place, vidéo publiée, application publiée le 9 déc. 2026.
7. **Faire relire `/privacy` et `/terms`** (vente en ligne ouverte : à faire en priorité) par un juriste et renseigner `LEGAL_ENTITY_NAME`, `LEGAL_ENTITY_ADDRESS`, `LEGAL_GOVERNING_LAW`. La loi PDPA demande aussi un avis en malais : à faire traduire.
8. ~~Bandeau « Private preview » et tunnel de démonstration~~ : remplacés par la vraie commande Stripe le 8 déc. 2026.
9. ~~Lancer `0007_admin_delete_customer.sql`~~ : fait le 13 déc. 2026.
10. ~~Lancer `0008_google_agency_settings.sql` et relier le chat Telegram~~ : fait le 16 déc. 2026 au plus tard (vérifié dans Supabase le 27 déc.).
