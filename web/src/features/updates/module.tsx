/**
 * Update-Hinweise: neu laden nach einem Server-Update (immer), neue Tellr-Version (Admins) und neue Version von
 * Tellr Desktop (in der App) – die letzten beiden nur mit aktivem Server-Modul „updates“.
 */
import type { WebModule } from '@/modules/types';
import { UpdateNotices } from './UpdateNotices';

const mod: WebModule = {
  id: 'updates',
  services: [UpdateNotices],
};

export default mod;
