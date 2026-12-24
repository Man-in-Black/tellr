/**
 * Mandanten als Modul: mehrere abgeschottete Firmen bzw. Teams in einer Instanz (Verwaltung im Admin-Bereich,
 * Zuordnung neuer Benutzer über die E-Mail-Domain). Die Abschottung selbst steckt im Kern (core/tenants.ts) und
 * gilt immer über users.tenant_id – ohne dieses Modul landen alle neuen Benutzer im Standardmandanten.
 *
 * Abschalten (Admin → Module oder TELLR_DISABLED_MODULES=tenants) geht im Admin-Bereich nur, wenn alle Benutzer
 * im Standardmandanten sind.
 */
import { defineModule } from '../../core/module.js';
import { setTenantsModuleActive } from '../../core/tenants.js';

export default defineModule({
  id: 'tenants',
  networkRestrictable: false,
  name: 'Mandanten',
  description: 'Mehrere voneinander abgeschottete Firmen bzw. Teams in einer Instanz, Zuordnung neuer Benutzer per Domain',
  features: ['tenants'],

  init() {
    setTenantsModuleActive(true);
  },
});
