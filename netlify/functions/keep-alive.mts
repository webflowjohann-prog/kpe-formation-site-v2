import type { Config } from "@netlify/functions";

// Garde-fou Supabase (projet Free) : la base ne doit jamais s'endormir.
//
// 1. Battement de coeur : une vraie écriture en base (upsert dans la table
//    keep_alive) avec la clé service_role, deux fois par jour. Une simple
//    lecture anonyme ne suffisait pas : le projet s'est mis en pause malgré
//    le ping quotidien de novembre 2026.
// 2. Si la base ne répond pas : relance automatique du projet via l'API de
//    gestion Supabase (variable SUPABASE_ACCESS_TOKEN, jeton personnel).
// 3. Dans tous les cas d'échec : email d'alerte immédiat (Resend).

const PROJECT_REF = "xiglhxtsukjgkgfkqlnp";
const ALERT_TO = "contact@ikonik-ac.com";

async function sendAlert(subject: string, html: string) {
  const key = Netlify.env.get("RESEND_API_KEY");
  const to = (Netlify.env.get("KEEPALIVE_ALERT_EMAIL") || ALERT_TO)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!key) return;
  try {
    await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: "KPE Monitoring <noreply@ikonik-ac.com>", to, subject, html }),
    });
  } catch (err) {
    console.error("[keep-alive] alerte email impossible :", err);
  }
}

async function heartbeat(url: string, key: string) {
  const res = await fetch(`${url}/rest/v1/keep_alive?on_conflict=id`, {
    method: "POST",
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      Prefer: "resolution=merge-duplicates,return=minimal",
    },
    body: JSON.stringify({ id: 1, pinged_at: new Date().toISOString(), source: "netlify-keep-alive" }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${await res.text()}`);
}

async function projectStatus(token: string) {
  const res = await fetch(`https://api.supabase.com/v1/projects/${PROJECT_REF}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`Management API HTTP ${res.status}`);
  return ((await res.json()) as { status: string }).status;
}

async function restoreProject(token: string) {
  const res = await fetch(`https://api.supabase.com/v1/projects/${PROJECT_REF}/restore`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15000),
  });
  return `HTTP ${res.status} ${await res.text()}`;
}

export default async function handler() {
  const url = Netlify.env.get("SUPABASE_URL") || Netlify.env.get("PUBLIC_SUPABASE_URL") || `https://${PROJECT_REF}.supabase.co`;
  const key = Netlify.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const token = Netlify.env.get("SUPABASE_ACCESS_TOKEN") || "";

  try {
    await heartbeat(url, key);
    console.log(`[keep-alive] OK ${new Date().toISOString()}`);
    return new Response(JSON.stringify({ status: "alive" }), { status: 200 });
  } catch (err) {
    const error = String(err);
    console.error("[keep-alive] battement en échec :", error);

    let action = "Aucune relance automatique : variable SUPABASE_ACCESS_TOKEN absente dans Netlify.";
    if (token) {
      try {
        const status = await projectStatus(token);
        if (status === "INACTIVE" || status === "PAUSED") {
          action = `Projet en pause (${status}), relance automatique demandée : ${await restoreProject(token)}`;
        } else {
          action = `Statut Supabase : ${status} (pas de relance nécessaire).`;
        }
      } catch (e) {
        action = `Relance automatique impossible : ${String(e)}`;
      }
    }
    console.error(`[keep-alive] ${action}`);

    await sendAlert(
      "⚠️ KPE : la base Supabase ne répond pas",
      `<p>Le contrôle automatique de formation-kinesiologie.com a échoué le ${new Date().toLocaleString("fr-FR", { timeZone: "Europe/Paris" })}.</p>
       <p><b>Erreur :</b> ${error.replace(/</g, "&lt;")}</p>
       <p><b>Action :</b> ${action.replace(/</g, "&lt;")}</p>
       <p>Tableau de bord : <a href="https://supabase.com/dashboard/project/${PROJECT_REF}">https://supabase.com/dashboard/project/${PROJECT_REF}</a></p>`
    );
    return new Response(JSON.stringify({ status: "error", error, action }), { status: 500 });
  }
}

// Deux passages par jour (6h et 18h UTC)
export const config: Config = {
  schedule: "0 6,18 * * *",
};
