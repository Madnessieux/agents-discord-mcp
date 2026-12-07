// Worker: OAuth (mot de passe personnel) + serveur MCP Discord sur /mcp.

import OAuthProvider, { AuthorizationError, CimdFetchError } from "@cloudflare/workers-oauth-provider";
import type { ConsentDescription, OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { handleMcp } from "./mcp";

export interface Env {
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER: OAuthHelpers;
  DISCORD_BOT_TOKEN: string;
  ALLOWED_GUILD_ID: string;
  ALLOWED_CHANNEL_IDS?: string;
  OWNER_USER_ID: string;
  LOGIN_PASSWORD: string;
}

const escape = (v: string) => v.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

async function sameSecret(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  return (crypto.subtle as any).timingSafeEqual(ha, hb);
}

function page(details: ConsentDescription, handle: string, error = ""): string {
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Connexion – Agents Discord</title>
<style>body{font-family:system-ui,sans-serif;max-width:420px;margin:40px auto;padding:0 16px}
input,button{font-size:16px;padding:10px;width:100%;box-sizing:border-box;margin:6px 0}
.err{color:#b00}</style></head><body>
<h1>Autoriser ${escape(details.clientName)} ?</h1>
<p>${details.clientDomain ? `Publié par <strong>${escape(details.clientDomain)}</strong>.` : "Nom non vérifié (application auto-enregistrée)."}
L'accès sera envoyé à <strong>${escape(details.redirectHost)}</strong>.</p>
${details.redirectIsLoopback ? "<p><strong>Attention : l'accès part vers une application de cet ordinateur.</strong></p>" : ""}
<p>Cet accès permet à tes agents de lire et d'écrire sur ton serveur Discord privé.</p>
${error ? `<p class="err">${escape(error)}</p>` : ""}
<form method="post">
<input type="hidden" name="handle" value="${escape(handle)}">
<input type="password" name="password" placeholder="Mot de passe" autocomplete="current-password" required>
<button name="decision" value="approve">Autoriser</button>
<button name="decision" value="deny">Refuser</button>
</form></body></html>`;
}

const html = (body: string, headers: Headers, status = 200) => {
  headers.set("Content-Type", "text/html; charset=utf-8");
  return new Response(body, { status, headers });
};

const defaultHandler: ExportedHandler<Env> = {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === "/") return new Response("Agents Discord MCP : en ligne.", { status: 200 });
    if (url.pathname !== "/authorize") return new Response("Introuvable", { status: 404 });

    const oauth = env.OAUTH_PROVIDER;
    try {
      if (req.method === "GET") {
        const request = await oauth.parseAuthRequest(req);
        const details = await oauth.describeConsent(request);
        const consent = await oauth.beginConsent(request);
        return html(page(details, consent.handle), consent.headers);
      }
      if (req.method === "POST") {
        const form = await req.formData();
        const handle = String(form.get("handle") ?? "");
        if (form.get("decision") !== "approve") {
          const denied = await oauth.denyConsent(req, handle);
          return new Response(null, { status: 302, headers: denied.headers });
        }
        if (!env.LOGIN_PASSWORD || !(await sameSecret(String(form.get("password") ?? ""), env.LOGIN_PASSWORD))) {
          await new Promise((r) => setTimeout(r, 1500)); // ralentit les essais
          return new Response("Mot de passe incorrect. Relance la connexion depuis Claude.", {
            status: 401,
            headers: { "Content-Type": "text/plain; charset=utf-8" },
          });
        }
        const approved = await oauth.approveConsent(req, handle);
        const { redirectTo } = await oauth.completeAuthorization({
          request: approved.request,
          userId: env.OWNER_USER_ID,
          metadata: {},
          scope: approved.request.scope,
          props: { userId: env.OWNER_USER_ID },
        });
        approved.headers.set("Location", redirectTo);
        return new Response(null, { status: 302, headers: approved.headers });
      }
      return new Response(null, { status: 405 });
    } catch (error) {
      if (error instanceof AuthorizationError && error.redirectTo) return Response.redirect(error.redirectTo, 302);
      if (error instanceof AuthorizationError || error instanceof CimdFetchError) {
        const message = error instanceof AuthorizationError ? error.description : "Application non vérifiable.";
        return new Response(escape(message ?? "Erreur"), { status: 400, headers: { "Content-Type": "text/plain; charset=utf-8" } });
      }
      throw error;
    }
  },
};

const apiHandler = {
  async fetch(req: Request, env: Env) {
    return handleMcp(req, env);
  },
};

const providers = new Map<string, OAuthProvider<Env>>();

function providerFor(origin: string): OAuthProvider<Env> {
  let p = providers.get(origin);
  if (!p) {
    p = new OAuthProvider<Env>({
      apiRoute: "/mcp",
      apiHandler,
      defaultHandler,
      authorizeEndpoint: "/authorize",
      tokenEndpoint: "/token",
      clientRegistrationEndpoint: "/register",
      clientIdMetadataDocumentEnabled: true,
      scopesSupported: ["mcp", "offline_access"],
      requiredScopes: ["mcp"],
      resourceMetadata: { resource: `${origin}/mcp`, authorization_servers: [origin] },
      accessTokenTTL: 3600,
      refreshTokenTTL: 60 * 60 * 24 * 90,
    });
    providers.set(origin, p);
  }
  return p;
}

// Page publique /outlook : Discord n'accepte que des liens https, cette page bascule vers l'app Outlook.
// Aucune donnée, aucun paramètre lu : elle ne fait qu'ouvrir ms-outlook://.
const OUTLOOK_PAGE = `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Ouvrir Outlook</title>
<style>body{font-family:-apple-system,system-ui,sans-serif;display:flex;align-items:center;justify-content:center;
height:100vh;margin:0;background:#f4f5f7}a{background:#0f6cbd;color:#fff;padding:16px 28px;border-radius:10px;
text-decoration:none;font-size:18px}</style></head>
<body><a id="go" href="ms-outlook://">Ouvrir Outlook</a>
<script>location.href="ms-outlook://";</script></body></html>`;

export default {
  fetch(req: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(req.url);
    if (url.pathname === "/outlook-direct") {
      // Variante : redirection serveur, sans page intermédiaire (à tester dans le navigateur de Discord).
      return new Response(null, { status: 302, headers: { location: "ms-outlook://", "cache-control": "no-store" } });
    }
    if (url.pathname === "/outlook") {
      return new Response(OUTLOOK_PAGE, {
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" },
      });
    }
    return providerFor(url.origin).fetch(req, env, ctx);
  },
} satisfies ExportedHandler<Env>;
