# Vigie

Une page web locale pour piloter les projets de `~/prj` : démarrer et arrêter leurs serveurs de dev, voir leur journal, et faire le git courant (état, différences, commit, fetch, pull, push).

- `node server.mjs` sert la page sur `127.0.0.1:3999`. Caddy la publie sous `https://vigie.localhost` (`/opt/homebrew/etc/Caddyfile`).
- Elle tourne en service macOS : `~/Library/LaunchAgents/local.vigie.plist` la démarre à l’ouverture de session et la relance si elle s’arrête. Sa sortie va dans `logs/vigie.log`. La page (`public/`) et `projects.json` sont relus à chaque requête ; après une modification de `server.mjs` ou de `lib/`, il faut la relancer : `launchctl kickstart -k gui/$(id -u)/local.vigie`.
- Aucune dépendance npm : Node seul (`engines`), une page en HTML, CSS et JS sans étape de build.
- `projects.json` (hors du dépôt, propre à chaque machine ; à défaut, `projects.example.json` est lu) est la liste des projets, de leur port fixe, de leur nom en `.localhost` et de leur commande de dev. Elle est relue à chaque requête. Un projet sans `servers` n’a que la partie git. Le port et le nom doivent correspondre au Caddyfile et au script `dev` du projet.

## Interface

- Elle doit avoir l’allure d’une application de bureau macOS, pas d’une page web : barre latérale des projets, barre d’outils avec des onglets en contrôle segmenté, polices et mesures du système, texte non sélectionnable hors des contenus (diff, journal, commandes), aucune barre de défilement.
- Elle est installable : `manifest.webmanifest` (avec `window-controls-overlay`), et les icônes `icon.svg`, `icon-192.png` et `icon-512.png`. Les PNG sont tirés du SVG avec `qlmanage -t -s 512`, puis `sips -z 192 192`.
- Les données sont relues toutes les 2 s (serveurs) et toutes les 15 s (git). `swap()` ne remplace un bloc que si son HTML a changé, pour qu’aucun clic ne se perde. Les vues en deux colonnes ne rebâtissent que la colonne de gauche, pour garder le défilement du diff et le curseur dans le message de commit.
- `app.js` est un script classique, pas un module. On peut ainsi l’ouvrir en `file://` avec un faux `fetch` et des données réelles, puis prendre des captures avec Chrome sans fenêtre (`--headless=new --screenshot`), sans lancer la Vigie.

## Règles

- **Un seul serveur de dev par dossier.** Deux serveurs sur le même dossier se corrompent leur build. La Vigie refuse de démarrer un serveur si un processus de ce dossier écoute déjà sur un port qui n’est pas le sien, et le signale sur la carte.
- **Arrêter sans débordement.** `stopServer` remonte depuis le processus qui écoute tant que le parent travaille dans le dossier du projet et n’est pas un shell interactif, puis tue cette branche et toute sa descendance. Il ne touche jamais au shell du terminal d’où le serveur a été lancé, à un processus d’un autre dossier, ni à la Vigie et à ses ancêtres.
- **Les commandes passent par un shell de connexion** (`zsh -lc`), en processus détaché. Un serveur survit donc à un redémarrage de la Vigie, et son journal va dans `logs/`.
- **Un commit ne contient que les fichiers cochés.** On fait `git add -A -- <chemins>` puis `git commit -- <chemins>`. Le serveur n’accepte que des chemins qui figurent dans l’état git courant.
- **Sécurité.** La Vigie n’écoute que sur `127.0.0.1` et refuse tout autre en-tête `Host` que `localhost`, `127.0.0.1` ou `vigie.localhost`. Toute action (`POST`) exige l’en-tête `X-Vigie: 1`, qu’un autre site ne peut pas envoyer. Aucune commande arbitraire : seules celles de `projects.json` sont lancées.
- Pas de barre de défilement visible.
- Texte de l’interface en anglais : la page, le manifeste et les messages d’erreur renvoyés par le serveur.
