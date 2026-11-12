import type { Config } from "@netlify/functions";
import Stripe from "stripe";
import { auditInstallmentSubscriptions } from "../lib/installments.mts";

// Contrôle quotidien des paiements en plusieurs fois : aucun abonnement
// ne doit dépasser son nombre d'échéances, même si le webhook a échoué.
export default async function handler() {
  const stripe = new Stripe(Netlify.env.get("STRIPE_SECRET_KEY") || "", {
    apiVersion: "2024-12-18.acacia" as any,
  });
  const report = await auditInstallmentSubscriptions(stripe);
  const log = report.errors.length ? console.error : console.log;
  log(`[installments-guard] ${JSON.stringify(report)}`);
  return new Response(JSON.stringify(report), { status: 200 });
}

export const config: Config = {
  schedule: "30 5 * * *",
};
