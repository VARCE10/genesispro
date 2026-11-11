/**
 * Setup Stripe Products & Prices for User (Gallero) Plans
 * Run once: node scripts/setup-stripe-users.js
 *
 * Creates 3 products with monthly + yearly prices each:
 *   - Basico: $0 MXN/mes, $0 MXN/año
 *   - Pro: $99 MXN/mes, $990 MXN/año (2 meses gratis)
 *   - Premium: $199 MXN/mes, $1,990 MXN/año (2 meses gratis)
 *
 * After running, add the printed Price IDs to your .env:
 *   STRIPE_PRICE_BASICO_MONTHLY=price_xxx
 *   STRIPE_PRICE_BASICO_YEARLY=price_xxx
 *   STRIPE_PRICE_PRO_MONTHLY=price_xxx
 *   STRIPE_PRICE_PRO_YEARLY=price_xxx
 *   STRIPE_PRICE_PREMIUM_MONTHLY=price_xxx
 *   STRIPE_PRICE_PREMIUM_YEARLY=price_xxx
 */

require('dotenv').config();
const Stripe = require('stripe');

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

async function setup() {
  console.log('Creating User (Gallero) products and prices in Stripe...\n');

  // ── Basico (Free) ──────────────────────────────────────────
  const basicProduct = await stripe.products.create({
    name: 'GenesisPro Basico',
    description: 'Plan gratuito para criadores. Registro de aves, genealogia basica, combates.',
    metadata: { plan: 'basico' },
  });

  const basicMonthly = await stripe.prices.create({
    product: basicProduct.id,
    unit_amount: 0,
    currency: 'mxn',
    recurring: { interval: 'month' },
    metadata: { plan: 'basico', interval: 'monthly' },
  });

  const basicYearly = await stripe.prices.create({
    product: basicProduct.id,
    unit_amount: 0,
    currency: 'mxn',
    recurring: { interval: 'year' },
    metadata: { plan: 'basico', interval: 'yearly' },
  });

  console.log('Basico (Free):');
  console.log(`  Product: ${basicProduct.id}`);
  console.log(`  Monthly: ${basicMonthly.id}`);
  console.log(`  Yearly:  ${basicYearly.id}`);
  console.log(`  STRIPE_PRICE_BASICO_MONTHLY=${basicMonthly.id}`);
  console.log(`  STRIPE_PRICE_BASICO_YEARLY=${basicYearly.id}\n`);

  // ── Pro ($99 MXN/mes) ──────────────────────────────────────
  const proProduct = await stripe.products.create({
    name: 'GenesisPro Pro',
    description: 'Plan Pro para criadores. Aves ilimitadas, estadisticas avanzadas, fotos, salud completa.',
    metadata: { plan: 'pro' },
  });

  const proMonthly = await stripe.prices.create({
    product: proProduct.id,
    unit_amount: 9900, // $99 MXN
    currency: 'mxn',
    recurring: { interval: 'month' },
    metadata: { plan: 'pro', interval: 'monthly' },
  });

  const proYearly = await stripe.prices.create({
    product: proProduct.id,
    unit_amount: 99000, // $990 MXN (~2 meses gratis)
    currency: 'mxn',
    recurring: { interval: 'year' },
    metadata: { plan: 'pro', interval: 'yearly' },
  });

  console.log('Pro ($99 MXN/mes):');
  console.log(`  Product: ${proProduct.id}`);
  console.log(`  Monthly: ${proMonthly.id}`);
  console.log(`  Yearly:  ${proYearly.id}`);
  console.log(`  STRIPE_PRICE_PRO_MONTHLY=${proMonthly.id}`);
  console.log(`  STRIPE_PRICE_PRO_YEARLY=${proYearly.id}\n`);

  // ── Premium ($199 MXN/mes) ─────────────────────────────────
  const premiumProduct = await stripe.products.create({
    name: 'GenesisPro Premium',
    description: 'Plan Premium para criadores. Todo lo de Pro mas marketplace, formulas, asistente, soporte prioritario.',
    metadata: { plan: 'premium' },
  });

  const premiumMonthly = await stripe.prices.create({
    product: premiumProduct.id,
    unit_amount: 19900, // $199 MXN
    currency: 'mxn',
    recurring: { interval: 'month' },
    metadata: { plan: 'premium', interval: 'monthly' },
  });

  const premiumYearly = await stripe.prices.create({
    product: premiumProduct.id,
    unit_amount: 199000, // $1,990 MXN (~2 meses gratis)
    currency: 'mxn',
    recurring: { interval: 'year' },
    metadata: { plan: 'premium', interval: 'yearly' },
  });

  console.log('Premium ($199 MXN/mes):');
  console.log(`  Product: ${premiumProduct.id}`);
  console.log(`  Monthly: ${premiumMonthly.id}`);
  console.log(`  Yearly:  ${premiumYearly.id}`);
  console.log(`  STRIPE_PRICE_PREMIUM_MONTHLY=${premiumMonthly.id}`);
  console.log(`  STRIPE_PRICE_PREMIUM_YEARLY=${premiumYearly.id}\n`);

  // ── Resumen para .env ──────────────────────────────────────
  console.log('='.repeat(60));
  console.log('Add these to your .env file:\n');
  console.log(`STRIPE_PRICE_BASICO_MONTHLY=${basicMonthly.id}`);
  console.log(`STRIPE_PRICE_BASICO_YEARLY=${basicYearly.id}`);
  console.log(`STRIPE_PRICE_PRO_MONTHLY=${proMonthly.id}`);
  console.log(`STRIPE_PRICE_PRO_YEARLY=${proYearly.id}`);
  console.log(`STRIPE_PRICE_PREMIUM_MONTHLY=${premiumMonthly.id}`);
  console.log(`STRIPE_PRICE_PREMIUM_YEARLY=${premiumYearly.id}`);
  console.log('='.repeat(60));
}

setup().catch(console.error);
