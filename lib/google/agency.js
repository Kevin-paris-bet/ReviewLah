// ReviewLah's own Google connection ("agency"): the customer approves ReviewLah as a manager of
// the listing on Google, and the admin links that listing to the customer's Pro location.
// The agency connection is the Google connection of a customer account owned by an admin.
import { accessTokenFor } from './sync';
import { listAllLocations } from './api';

/** Active connections usable for managed listings (service-role client). */
export async function agencyConnections(admin) {
  const { data: admins } = await admin.from('admins').select('user_id');
  const ids = (admins || []).map((a) => a.user_id);
  if (!ids.length) return [];
  const { data: companies } = await admin.from('companies').select('id,name,owner_email').in('owner_id', ids);
  const companyIds = (companies || []).map((c) => c.id);
  if (!companyIds.length) return [];
  const { data: connections } = await admin.from('google_connections').select('*').in('company_id', companyIds);
  return (connections || []).map((g) => ({ ...g, company: (companies || []).find((c) => c.id === g.company_id) || null }));
}

/** Every listing the agency connections can manage: [{ connectionId, accountName, locationName, title, address, placeId }]. */
export async function agencyListings(admin, connections, { fetchImpl = fetch } = {}) {
  const out = [];
  const errors = [];
  for (const connection of connections) {
    if (connection.status !== 'active') continue;
    try {
      const token = await accessTokenFor(admin, connection, { fetchImpl });
      if (!token) {
        errors.push(connection.account_label || 'Google account');
        continue;
      }
      const { locations } = await listAllLocations(token, { fetchImpl });
      for (const l of locations) out.push({ ...l, connectionId: connection.id });
    } catch {
      errors.push(connection.account_label || 'Google account');
    }
  }
  return { listings: out, errors };
}
