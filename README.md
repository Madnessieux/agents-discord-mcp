# Agents Discord MCP — donner à un agent Claude un accès sûr à Discord

**Le problème** : je pilote plusieurs agents IA depuis un serveur Discord privé. Je voulais qu'un agent Claude puisse lire les salons, poster, créer des fils et réagir, sans lui ouvrir tout mon compte Discord, ni exposer le jeton du bot.

**La solution** : un serveur [MCP](https://modelcontextprotocol.io) (Model Context Protocol) hébergé sur Cloudflare Workers, qui expose 15 outils Discord à Claude.

- **Connexion OAuth 2.1** (`@cloudflare/workers-oauth-provider`) avec page de consentement et mot de passe personnel (comparaison à temps constant, essais ralentis).
- **Accès borné** : un seul serveur Discord autorisé, liste de salons facultative, identifiants vérifiés, mentions limitées au propriétaire, jamais de suppression de ses messages.
- **Contenu non fiable** : chaque message porte `author_is_owner` ; seules les consignes du propriétaire comptent.
- Serveur MCP minimal écrit à la main (JSON-RPC, Streamable HTTP, sans état), gestion des limites de débit de l'API Discord.

**Stack** : TypeScript, Cloudflare Workers et KV, API REST Discord v10, MCP.

**Vérifier et déployer** :

```bash
npm install
npm run check        # vérification des types (tsc)
npx wrangler secret put DISCORD_BOT_TOKEN
npx wrangler secret put LOGIN_PASSWORD
npm run deploy
```

Exemple : dans Claude, « lis les 10 derniers messages de #agent-mail et réponds dans le fil du dernier » donne des appels `discord_list_channels` → `discord_read_channel` → `discord_send_message`.

Réglages : remplacer les valeurs `ID_…` de `wrangler.jsonc`. Code : `src/index.ts` (OAuth et routes), `src/mcp.ts` (outils MCP), `src/discord.ts` (client Discord et garde-fous).
