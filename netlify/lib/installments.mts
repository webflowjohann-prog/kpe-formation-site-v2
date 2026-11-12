import type Stripe from "stripe";

// Paiement en N fois = abonnement mensuel Stripe borné par un échéancier
// (Subscription Schedule) : N échéances puis annulation, exécuté par Stripe.

export const DEFAULT_INSTALLMENTS = 3;

export function installmentsCount(sub: Stripe.Subscription): number {
  const n = parseInt(sub.metadata?.cancel_after_payments || "", 10);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_INSTALLMENTS;
}

// Attache à l'abonnement un échéancier de N échéances avec end_behavior=cancel.
// Idempotent : si un échéancier existe déjà, il est remis à N échéances.
export async function limitSubscriptionToInstallments(
  stripe: Stripe,
  subscriptionId: string,
  count?: number
): Promise<{ scheduleId: string; endsAt: number }> {
  const sub = await stripe.subscriptions.retrieve(subscriptionId);
  const n = count ?? installmentsCount(sub);

  const existingId =
    typeof sub.schedule === "string" ? sub.schedule : sub.schedule?.id;

  let schedule = existingId
    ? await stripe.subscriptionSchedules.retrieve(existingId)
    : await stripe.subscriptionSchedules.create({
        from_subscription: subscriptionId,
      });

  const first = schedule.phases[0];
  const phase: any = {
    start_date: first.start_date,
    iterations: n,
    items: first.items.map((it) => ({
      price: typeof it.price === "string" ? it.price : it.price.id,
      quantity: it.quantity ?? 1,
    })),
  };
  // Conserver un éventuel code promo appliqué au paiement
  const discounts = (first.discounts || [])
    .map((d: any) => {
      const out: any = {};
      if (d.coupon) out.coupon = typeof d.coupon === "string" ? d.coupon : d.coupon.id;
      if (d.discount) out.discount = typeof d.discount === "string" ? d.discount : d.discount.id;
      if (d.promotion_code)
        out.promotion_code =
          typeof d.promotion_code === "string" ? d.promotion_code : d.promotion_code.id;
      return out;
    })
    .filter((d: any) => Object.keys(d).length > 0);
  if (discounts.length) phase.discounts = discounts;

  schedule = await stripe.subscriptionSchedules.update(schedule.id, {
    end_behavior: "cancel",
    proration_behavior: "none",
    phases: [phase],
  });

  return { scheduleId: schedule.id, endsAt: schedule.phases[0].end_date };
}

// Filet de sécurité : passe en revue les abonnements "paiement en N fois".
// - N paiements encaissés ou plus  -> annulation immédiate
// - pas d'échéancier attaché       -> on le (re)crée
export async function auditInstallmentSubscriptions(
  stripe: Stripe,
  listParams: Record<string, any> = {}
) {
  const report = { checked: 0, cancelled: [] as string[], repaired: [] as string[], errors: [] as string[] };

  for (const status of ["active", "past_due", "unpaid"] as const) {
    for await (const sub of stripe.subscriptions.list({ status, limit: 100, ...listParams })) {
      if (sub.metadata?.payment_mode !== "installments") continue;
      report.checked++;
      try {
        const n = installmentsCount(sub);
        let paid = 0;
        for await (const inv of stripe.invoices.list({
          subscription: sub.id,
          status: "paid",
          limit: 100,
        })) {
          if (inv) paid++;
        }
        if (paid >= n) {
          await stripe.subscriptions.cancel(sub.id, { prorate: false, invoice_now: false });
          report.cancelled.push(sub.id);
        } else if (!sub.schedule) {
          await limitSubscriptionToInstallments(stripe, sub.id, n);
          report.repaired.push(sub.id);
        }
      } catch (err: any) {
        report.errors.push(`${sub.id}: ${err?.message || err}`);
      }
    }
  }
  return report;
}
