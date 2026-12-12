/**
 * Fernwartung (AnyDesk): Abschnitt „Fernwartung“ auf der Firmenseite, Knopf auf der Anrufkarte und die Leiste der
 * laufenden Sitzung. Verlauf und Tagesabschluss bekommen die Sitzungen vom Server.
 */
import type { WebModule } from '@/modules/types';
import { ActiveSessionBar, RemoteCallAction, RemotePanel } from './components';

const mod: WebModule = {
  id: 'remote',
  feature: 'remote',
  companyPanels: [{ id: 'remote', order: 30, component: RemotePanel }],
  companyActions: [RemoteCallAction],
  services: [ActiveSessionBar],
};

export default mod;
