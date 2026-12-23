/**
 * Womit sich ein Konto beim Anbieter anmeldet (Typ, Anmeldename, bei IMAP der Server). Nach einer erfolgreichen Anmeldung
 * merkt sich Tellr diesen Wert am Konto (accounts.login_identity). Stimmt er später nicht mehr mit der Konfiguration
 * überein – oder fehlt er, z. B. nach einem Konfigurationsimport –, ist nicht belegt, dass das Konto das Postfach wirklich
 * öffnen kann (AccountRecord.loginProven). Darauf stützt sich z. B. der Zugang zu Team-Postfächern.
 */
export function loginIdentity(type: string, config: Record<string, unknown> | undefined, email: string | undefined): string | null {
  const norm = (v: unknown) => (typeof v === 'string' ? v.trim().toLowerCase() : '');
  const c = config ?? {};
  let id = '';
  if (type === 'microsoft') id = norm(c.userPrincipalName);
  else if (type === 'google') id = norm(email);
  else if (type === 'imap' || type === 'mailcow') {
    const login = norm(c.imapUser) || norm(c.email) || norm(email);
    const host = norm(c.imapHost);
    id = login && host ? `${login}|${host}` : '';
  }
  return id ? `${type}|${id}` : null;
}
