// Client REST Discord, limité à UN serveur (ALLOWED_GUILD_ID).
// Optionnel : ALLOWED_CHANNEL_IDS restreint encore à certains salons (vide = tout le serveur).

const API = "https://discord.com/api/v10";

export interface DiscordEnv {
  DISCORD_BOT_TOKEN: string;
  ALLOWED_GUILD_ID: string;
  ALLOWED_CHANNEL_IDS?: string; // facultatif, séparés par des virgules
  OWNER_USER_ID: string;
}

export class DiscordError extends Error {}

const SNOWFLAKE = /^\d{5,25}$/;

function id(v: unknown, label: string): string {
  const s = String(v ?? "");
  if (!SNOWFLAKE.test(s)) throw new DiscordError(`Identifiant invalide : ${label}`);
  return s;
}

async function call(env: DiscordEnv, method: string, path: string, body?: unknown, reason?: string): Promise<any> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const headers: Record<string, string> = {
      Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`,
      "User-Agent": "AgentsDiscordMCP (https://workers.dev, 2.0)",
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (reason) headers["X-Audit-Log-Reason"] = encodeURIComponent(reason.slice(0, 500));
    const res = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    if (res.status === 429) {
      const data: any = await res.json().catch(() => ({}));
      await new Promise((r) => setTimeout(r, Math.min(5, Number(data.retry_after ?? 1)) * 1000));
      continue;
    }
    if (res.status === 204) return null;
    const data: any = await res.json().catch(() => null);
    if (!res.ok) {
      const err = new DiscordError(`Discord ${res.status} : ${data?.message ?? "erreur"}`);
      (err as any).code = data?.code;
      (err as any).status = res.status;
      throw err;
    }
    return data;
  }
  throw new DiscordError("Discord : trop de requêtes, réessaie plus tard");
}

function channelAllowlist(env: DiscordEnv): Set<string> {
  return new Set((env.ALLOWED_CHANNEL_IDS ?? "").split(",").map((s) => s.trim()).filter(Boolean));
}

// Un salon est utilisable s'il appartient au serveur autorisé (et à la liste de salons si elle est remplie).
// Un fil est utilisable si son salon parent l'est.
async function assertChannel(env: DiscordEnv, channelId: string): Promise<any> {
  id(channelId, "salon");
  const ch = await call(env, "GET", `/channels/${channelId}`);
  if (ch?.guild_id !== env.ALLOWED_GUILD_ID) throw new DiscordError("Salon hors du serveur autorisé");
  const list = channelAllowlist(env);
  if (list.size > 0 && !list.has(ch.id) && !(ch.parent_id && list.has(ch.parent_id))) {
    throw new DiscordError("Salon non autorisé");
  }
  return ch;
}

function chunks(text: string, max = 1900): string[] {
  if (text.length <= max) return [text];
  const out: string[] = [];
  let rest = text;
  while (rest.length > max) {
    let cut = rest.lastIndexOf("\n", max);
    if (cut < max / 2) cut = max;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n/, "");
  }
  if (rest) out.push(rest);
  return out;
}

function emojiKey(e: any): string {
  return e?.id ? `${e.name}:${e.id}` : e?.name;
}

function summarize(env: DiscordEnv, m: any) {
  return {
    id: m.id,
    channel_id: m.channel_id,
    author_id: m.author?.id,
    author_name: m.author?.global_name ?? m.author?.username,
    author_is_owner: m.author?.id === env.OWNER_USER_ID,
    author_is_bot: Boolean(m.author?.bot),
    timestamp: m.timestamp,
    edited_timestamp: m.edited_timestamp ?? null,
    content: m.content,
    attachments: (m.attachments ?? []).map((a: any) => ({ filename: a.filename, url: a.url, size: a.size })),
    reactions: (m.reactions ?? []).map((r: any) => ({ emoji: emojiKey(r.emoji), count: r.count, by_bot: Boolean(r.me) })),
    reply_to: m.message_reference?.message_id ?? null,
    pinned: Boolean(m.pinned),
    thread_id: m.thread?.id ?? null,
    thread_message_count: m.thread?.message_count ?? 0,
  };
}

const CHANNEL_TYPES: Record<number, string> = { 0: "texte", 2: "vocal", 4: "catégorie", 5: "annonces", 10: "fil", 11: "fil", 12: "fil privé", 15: "forum" };

// ---------- Serveur et salons ----------

export async function listChannels(env: DiscordEnv) {
  const chans: any[] = await call(env, "GET", `/guilds/${env.ALLOWED_GUILD_ID}/channels`);
  const list = channelAllowlist(env);
  return chans
    .filter((c) => list.size === 0 || list.has(c.id) || (c.parent_id && list.has(c.parent_id)) || c.type === 4)
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    .map((c) => ({ id: c.id, name: c.name, type: CHANNEL_TYPES[c.type] ?? String(c.type), category_id: c.parent_id ?? null, topic: c.topic ?? null }));
}

export async function listActiveThreads(env: DiscordEnv) {
  const data = await call(env, "GET", `/guilds/${env.ALLOWED_GUILD_ID}/threads/active`);
  const list = channelAllowlist(env);
  return (data?.threads ?? [])
    .filter((t: any) => list.size === 0 || list.has(t.parent_id))
    .map((t: any) => ({ id: t.id, name: t.name, parent_id: t.parent_id, message_count: t.message_count }));
}

export async function createChannel(env: DiscordEnv, name: string, opts: { topic?: string; category_id?: string; kind?: string }) {
  if (channelAllowlist(env).size > 0) throw new DiscordError("Création de salon désactivée quand ALLOWED_CHANNEL_IDS est rempli");
  const type = opts.kind === "categorie" ? 4 : 0;
  const body: any = { name: String(name).slice(0, 100), type };
  if (opts.topic && type === 0) body.topic = String(opts.topic).slice(0, 1024);
  if (opts.category_id) body.parent_id = id(opts.category_id, "catégorie");
  const c = await call(env, "POST", `/guilds/${env.ALLOWED_GUILD_ID}/channels`, body, "Créé par un agent Claude");
  return { id: c.id, name: c.name, type: CHANNEL_TYPES[c.type] };
}

export async function updateChannel(env: DiscordEnv, channelId: string, opts: { name?: string; topic?: string }) {
  await assertChannel(env, channelId);
  const body: any = {};
  if (opts.name) body.name = String(opts.name).slice(0, 100);
  if (opts.topic !== undefined) body.topic = String(opts.topic).slice(0, 1024);
  const c = await call(env, "PATCH", `/channels/${channelId}`, body, "Modifié par un agent Claude");
  return { id: c.id, name: c.name, topic: c.topic ?? null };
}

// ---------- Messages ----------

export async function sendMessage(env: DiscordEnv, channelId: string, content: string, opts: { thread_of_message_id?: string; thread_name?: string; reply_to_message_id?: string }) {
  await assertChannel(env, channelId);
  let target = channelId;
  let newThread = false;
  if (opts.thread_of_message_id) {
    const mid = id(opts.thread_of_message_id, "message");
    try {
      const thread = await call(env, "POST", `/channels/${channelId}/messages/${mid}/threads`, {
        name: String(opts.thread_name ?? "Suivi").slice(0, 100),
        auto_archive_duration: 10080,
      });
      target = thread.id;
      newThread = true;
    } catch (e: any) {
      if (e?.code === 160004) target = mid; // le fil existe déjà : son id est celui du message
      else throw e;
    }
  }
  if (newThread) {
    // La mention suffit : elle notifie Victor une fois et l'ajoute au fil.
    content = `<@${env.OWNER_USER_ID}> ${content}`;
  }
  const ids: string[] = [];
  const parts = chunks(content);
  for (let i = 0; i < parts.length; i++) {
    const body: any = { content: parts[i], allowed_mentions: { parse: [], users: [env.OWNER_USER_ID] } };
    if (i === 0 && opts.reply_to_message_id) body.message_reference = { message_id: id(opts.reply_to_message_id, "message"), fail_if_not_exists: false };
    const msg = await call(env, "POST", `/channels/${target}/messages`, body);
    ids.push(msg.id);
  }
  return { channel_id: target, message_ids: ids, first_message_id: ids[0] };
}

export async function getMessage(env: DiscordEnv, channelId: string, messageId: string) {
  await assertChannel(env, channelId);
  return summarize(env, await call(env, "GET", `/channels/${channelId}/messages/${id(messageId, "message")}`));
}

export async function readChannel(env: DiscordEnv, channelId: string, opts: { limit?: number; before?: string; after?: string }) {
  await assertChannel(env, channelId);
  const q = new URLSearchParams({ limit: String(Math.min(100, Math.max(1, Number(opts.limit ?? 50)))) });
  if (opts.before) q.set("before", id(opts.before, "before"));
  if (opts.after) q.set("after", id(opts.after, "after"));
  const msgs: any[] = await call(env, "GET", `/channels/${channelId}/messages?${q}`);
  return msgs.map((m) => summarize(env, m)); // du plus récent au plus ancien
}

export async function readThread(env: DiscordEnv, channelId: string, messageId: string) {
  await assertChannel(env, channelId);
  const mid = id(messageId, "message");
  try {
    await assertChannel(env, mid); // le fil d'un message porte l'id du message
  } catch (e: any) {
    if (e?.status === 404) return { exists: false, messages: [] };
    throw e;
  }
  const msgs: any[] = await call(env, "GET", `/channels/${mid}/messages?limit=100`);
  return { exists: true, thread_id: mid, messages: msgs.reverse().map((m) => summarize(env, m)) };
}

export async function editMessage(env: DiscordEnv, channelId: string, messageId: string, content: string) {
  await assertChannel(env, channelId);
  const m = await call(env, "PATCH", `/channels/${channelId}/messages/${id(messageId, "message")}`, {
    content: String(content).slice(0, 2000),
    allowed_mentions: { parse: [] },
  });
  return { id: m.id, edited_timestamp: m.edited_timestamp };
}

export async function deleteMessage(env: DiscordEnv, channelId: string, messageId: string) {
  await assertChannel(env, channelId);
  const mid = id(messageId, "message");
  const m = await call(env, "GET", `/channels/${channelId}/messages/${mid}`);
  if (m.author?.id === env.OWNER_USER_ID) throw new DiscordError("Refusé : on ne supprime pas les messages de Victor");
  await call(env, "DELETE", `/channels/${channelId}/messages/${mid}`, undefined, "Supprimé par un agent Claude");
  return { deleted: mid };
}

export async function pinMessage(env: DiscordEnv, channelId: string, messageId: string, pin: boolean) {
  await assertChannel(env, channelId);
  await call(env, pin ? "PUT" : "DELETE", `/channels/${channelId}/pins/${id(messageId, "message")}`);
  return { message_id: messageId, pinned: pin };
}

// ---------- Réactions ----------

export async function getReactions(env: DiscordEnv, channelId: string, messageId: string) {
  await assertChannel(env, channelId);
  const mid = id(messageId, "message");
  const m = await call(env, "GET", `/channels/${channelId}/messages/${mid}`);
  const result = [];
  for (const r of m.reactions ?? []) {
    const key = emojiKey(r.emoji);
    const users: any[] = await call(env, "GET", `/channels/${channelId}/messages/${mid}/reactions/${encodeURIComponent(key)}?limit=100`);
    result.push({ emoji: key, count: r.count, by_owner: users.some((u) => u.id === env.OWNER_USER_ID), user_ids: users.map((u) => u.id) });
  }
  return { message_id: mid, reactions: result };
}

export async function addReaction(env: DiscordEnv, channelId: string, messageId: string, emoji: string) {
  await assertChannel(env, channelId);
  await call(env, "PUT", `/channels/${channelId}/messages/${id(messageId, "message")}/reactions/${encodeURIComponent(emoji)}/@me`);
  return { message_id: messageId, emoji, added: true };
}

export async function removeOwnReaction(env: DiscordEnv, channelId: string, messageId: string, emoji: string) {
  await assertChannel(env, channelId);
  await call(env, "DELETE", `/channels/${channelId}/messages/${id(messageId, "message")}/reactions/${encodeURIComponent(emoji)}/@me`);
  return { message_id: messageId, emoji, removed: true };
}

// ---------- Fils ----------


export async function createThread(env: DiscordEnv, channelId: string, name: string, firstMessage?: string) {
  await assertChannel(env, channelId);
  const t = await call(env, "POST", `/channels/${channelId}/threads`, { name: String(name).slice(0, 100), type: 11, auto_archive_duration: 10080 });
  await call(env, "POST", `/channels/${t.id}/messages`, {
    content: `<@${env.OWNER_USER_ID}> ${String(firstMessage ?? "").slice(0, 1900)}`.trim(),
    allowed_mentions: { parse: [], users: [env.OWNER_USER_ID] },
  });
  return { thread_id: t.id, name: t.name };
}
