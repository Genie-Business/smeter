// An owner's price per kWh for each power source. Set by the owner in the app,
// or by smeter staff from the admin dashboard; same rules either way.
import { z } from 'zod';
import { db } from '../db.js';
import { asUpstream } from '../geni/client.js';
import { badRequest } from '../util/errors.js';
import { nairaToKobo } from '../util/http.js';
import { syncTariff, syncTariffB } from './head-end-tariffs.js';
import { notify } from './notifications.js';
import { getTariffSettings } from './settings.js';

export const ownerPricesSchema = z.object({
  unitPrice: z.coerce.number().positive('Enter a price per kWh').optional(),
  // Price of the second source on dual-source meters (e.g. a generator).
  unitPriceB: z.coerce.number().positive('Enter a price per kWh').optional(),
}).refine((b) => b.unitPrice !== undefined || b.unitPriceB !== undefined, { message: 'Enter a price per kWh' });

/**
 * Save an owner's prices, update their head-end tariffs (rolling back if that
 * fails) and tell their tenants. Returns the updated landlord row.
 */
export async function setOwnerPrices(previous, { unitPrice, unitPriceB }) {
  const limits = await getTariffSettings();
  if (unitPrice !== undefined) {
    if (unitPrice > limits.maxUnitPriceNaira) {
      throw badRequest(`The regulated maximum is ₦${limits.maxUnitPriceNaira} per kWh`, { unitPrice: `At most ₦${limits.maxUnitPriceNaira}` });
    }
    if (unitPrice < limits.baseUnitCostNaira) {
      throw badRequest(`Price can't be below the utility cost of ₦${limits.baseUnitCostNaira} per kWh`, { unitPrice: `At least ₦${limits.baseUnitCostNaira}` });
    }
  }
  // The utility's regulated floor applies to source A only; source B is the owner's own supply.
  if (unitPriceB !== undefined && unitPriceB > limits.maxUnitPriceBNaira) {
    throw badRequest(`The maximum for the second source is ₦${limits.maxUnitPriceBNaira} per kWh`, { unitPriceB: `At most ₦${limits.maxUnitPriceBNaira}` });
  }
  await db().run(
    'UPDATE landlords SET unit_price_kobo = ?, unit_price_b_kobo = ? WHERE id = ?',
    unitPrice === undefined ? previous.unit_price_kobo : nairaToKobo(unitPrice),
    unitPriceB === undefined ? previous.unit_price_b_kobo : nairaToKobo(unitPriceB),
    previous.id,
  );
  const landlord = await db().get('SELECT * FROM landlords WHERE id = ?', previous.id);
  try {
    if (unitPrice !== undefined) await syncTariff(landlord);
    if (landlord.tariff_id_b) await syncTariffB(landlord);
  } catch (err) {
    await db().run(
      'UPDATE landlords SET unit_price_kobo = ?, unit_price_b_kobo = ? WHERE id = ?',
      previous.unit_price_kobo, previous.unit_price_b_kobo, previous.id,
    );
    throw asUpstream(err);
  }
  const tenants = await db().all("SELECT meter_id, dual_source, source_b_label FROM meters WHERE landlord_id = ? AND status = 'active'", landlord.id);
  for (const t of tenants) {
    if (unitPrice !== undefined) {
      await notify({
        recipientType: 'tenant', recipientId: t.meter_id, kind: 'tariff',
        title: 'Unit price updated',
        body: `Power now costs ₦${unitPrice.toFixed(2)} per kWh on your meter.`,
      });
    }
    if (unitPriceB !== undefined && t.dual_source) {
      await notify({
        recipientType: 'tenant', recipientId: t.meter_id, kind: 'tariff',
        title: 'Unit price updated',
        body: `${t.source_b_label || 'Source B'} power now costs ₦${unitPriceB.toFixed(2)} per kWh on your meter.`,
      });
    }
  }
  return db().get('SELECT * FROM landlords WHERE id = ?', previous.id);
}
