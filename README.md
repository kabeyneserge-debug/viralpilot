# ViralPilot — studio vidéo IA (version publique)

ViralPilot est une application web installable (téléphone et ordinateur) : chacun crée son compte, puis génère scénarios, mini-séries, pubs, podcasts, influenceurs IA, prompts prêts à copier-coller, montage et plans média.

- **Interface** : néo-morphe bleu nuit (Today's activity, Viral · Pub · Story · Éducatif, Cloner vidéo, Prompts IA, Démonter/Couper, Monter & Étalonner, Projets récents, barre Home · Création · Setting · Profil).
- **Hub Création** : mini-séries & films (Shanys & Raphaël, adulte, short drama, comédie, romance, aventure, film court), formats viraux (podcasts solo ou à deux, YouTube face caméra, motivation, vlog, story, éducatif), pubs & influenceurs IA (présentation produit, Virtual Try-On, influenceurs, IA Media Buyer), idées IA et prompts catégorisés, création en 1 clic avec sublimation automatique.
- **Hébergement de l'app** : GitHub Pages (gratuit).
- **Comptes, données et IA** : Supabase (gratuit pour démarrer) + API Claude d'Anthropic (payante à l'usage, sur ton compte).

---

## Comment ça marche

| Élément | Où | Rôle |
|---|---|---|
| `index.html`, `vp-cloud.js`, `vendor/` | GitHub Pages | L'application (même interface sur mobile et ordinateur) |
| `install.html` | GitHub Pages | Page à partager : QR code + tutoriel d'installation |
| `manifest.webmanifest`, `sw.js`, `icons/` | GitHub Pages | Installation comme une vraie app (icône, plein écran) |
| `supabase/schema.sql` | Supabase › SQL Editor | Table des données + sécurité : chaque utilisateur ne voit que ses projets |
| `supabase/functions/ai` | Supabase › Edge Functions | Appelle l'IA Claude avec ta clé, gardée secrète, et applique les quotas |
| `supabase/functions/observatory` + `supabase/cron.sql` | Supabase (optionnel) | Veille automatique chaque lundi : nouvelles tendances et nouveaux prompts |

La clé API Anthropic n'est **jamais** dans le navigateur : seul le serveur Supabase la connaît.

---

## Mise en ligne, pas à pas (environ 20 minutes)

### 1. Publier l'app sur GitHub Pages
1. Dans ce dépôt : **Settings › Pages**.
2. **Source : Deploy from a branch**, branche **main**, dossier **/ (root)**, puis **Save**.
3. Après une minute, l'app est en ligne à l'adresse `https://TON-PSEUDO.github.io/viralpilot/`.

### 2. Créer la base Supabase
1. Sur [supabase.com](https://supabase.com), crée un projet (région Europe conseillée).
2. **SQL Editor › New query**, colle tout le contenu de `supabase/schema.sql`, puis **Run**.

### 3. Régler les comptes utilisateurs
1. **Authentication › URL Configuration** :
   - **Site URL** : l'adresse GitHub Pages de l'étape 1.
   - **Redirect URLs** : ajoute la même adresse.
2. **Authentication › Sign In / Providers › Email** : laisse « Email » activé.
   - Par défaut, chaque nouvel utilisateur doit confirmer son e-mail. L'envoi d'e-mails intégré à Supabase est limité à quelques messages par heure : pour une formation avec beaucoup d'inscriptions, configure ton propre serveur d'e-mails (**Authentication › Emails › SMTP Settings**) ou désactive temporairement « Confirm email ».

### 4. Relier l'app à Supabase
1. **Project Settings › API** (ou **API Keys**) : copie la **Project URL** et la clé publique **anon** (ou **publishable**).
2. Dans ce dépôt, ouvre `config.js`, clique sur le crayon ✏️, colle les deux valeurs, puis **Commit changes**.
   - Ne colle jamais la clé `service_role` ni ta clé Anthropic dans ce fichier.

### 5. Brancher l'IA
1. Sur [console.anthropic.com](https://console.anthropic.com) : ajoute un moyen de paiement, puis crée une **clé API**.
2. Supabase › **Edge Functions › Secrets** : ajoute `ANTHROPIC_API_KEY` = ta clé.
3. **Edge Functions › Deploy a new function › Via Editor** :
   - nom : `ai`
   - colle le contenu de `supabase/functions/ai/index.ts`
   - **Deploy function** (laisse la vérification JWT activée).

### 6. Devenir administrateur
1. Ouvre l'app, crée ton compte et connecte-toi.
2. Supabase › **SQL Editor** : `select public.vp_make_admin('ton-adresse@email.com');`
3. Recharge l'app : **Setting › Administration** apparaît (mode bêta, offres, liens de paiement, membres, rôles).

### 7. (Optionnel) Veille automatique chaque lundi
1. Secret `CRON_SECRET` = un mot de passe de ton choix.
2. Déploie la fonction `observatory` (même méthode, contenu de `supabase/functions/observatory/index.ts`) en **désactivant** « Verify JWT ».
3. **Database › Extensions** : active `pg_cron` et `pg_net`.
4. Ouvre `supabase/cron.sql`, remplace `VOTRE-PROJET` et `VOTRE_CRON_SECRET`, puis exécute-le dans le SQL Editor.

### 8. Partager
- Lien de l'app : `https://TON-PSEUDO.github.io/viralpilot/`
- Page d'installation avec QR code : `https://TON-PSEUDO.github.io/viralpilot/install.html`

---

## Offres, quotas et coûts

- Chaque appel IA consomme des **crédits** (production complète = 2, autre action = 1). Le serveur vérifie le quota : impossible à contourner depuis le navigateur.
- Par défaut : **Gratuit** = 15 crédits/mois, **Créateur** = 200, **Pro** = illimité. Modifiables dans **Administration**, avec tes liens de paiement (Stripe Payment Links, etc.).
- **Mode bêta** (dans Administration) : tous les nouveaux membres ont un accès illimité. À n'activer que pour une équipe de test, puisque c'est ton compte Anthropic qui paie.
- Pour donner un accès illimité à un élève : **Administration › Membres** → rôle « Bêta testeur » ou « Pro ».
- L'IA est facturée par Anthropic selon les modèles utilisés (Haiku pour les actions rapides, Sonnet par défaut). Les modèles se changent avec les secrets `AI_MODEL_QUICK`, `AI_MODEL_DEFAULT` et `AI_MODEL_COMPLEX`.

## Mises à jour

Chaque modification poussée sur la branche `main` est en ligne en une minute pour tout le monde, sans rien réinstaller.
