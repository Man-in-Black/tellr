/**
 * Export/Import der 3CX-Anbindung: Anlagen samt Zuweisung (System; API-Schlüssel nur zusammen mit ihrer Adresse) und
 * Nebenstellen je Benutzer (nur im Gesamt-Export). Ältere Dateien (eine Anlage, eine Nebenstelle) werden übernommen.
 */
import { z } from 'zod';
import { parseSection, sameOriginUrl, tryDecrypt, type ConfigSection } from '../../core/config-transfer.js';
import { getDb } from '../../core/db.js';
import { assignmentExportFields, importAssignment } from '../../core/instance-access.js';
import { normalizeThreeCxUrl } from './client.js';
import { access, lines, MAX_INSTANCES, moduleSwitch, pbx, sameOrigin, type InstanceInput } from './store.js';

const prefix = z.string().regex(/^\d{0,4}$/).catch('');

const instanceSchema = z.object({
  id: z.string().max(100).optional(),
  name: z.string().max(100).default(''),
  baseUrl: z.string().max(500),
  clientId: z.string().max(200),
  plusPrefix: prefix,
  enabled: z.boolean().default(true),
  ...assignmentExportFields,
});

export function threecxConfigSections(restartMonitors: () => void): ConfigSection[] {
  return [
    {
      id: 'threecx.admin',
      label: '3CX: Telefonanlagen',
      scope: 'system',
      order: 200,
      hasSecrets: true,
      export() {
        const rows = pbx.rows();
        const secrets: Record<string, string> = {};
        for (const r of rows) {
          const s = tryDecrypt(r.secret_enc);
          if (s) secrets[r.id] = s;
        }
        return {
          data: {
            enabled: moduleSwitch.enabled(),
            instances: rows.map((r) => ({
              id: r.id,
              name: r.name,
              baseUrl: r.base_url,
              clientId: r.client_id,
              plusPrefix: r.plus_prefix,
              enabled: !!r.enabled,
              allUsers: !!r.all_users,
              ...access.exportNames(r.id),
            })),
          },
          secrets: Object.keys(secrets).length ? secrets : undefined,
        };
      },
      import(payload, ctx) {
        const v = parseSection(
          z.object({
            enabled: z.boolean(),
            instances: z.array(instanceSchema).max(MAX_INSTANCES).optional(),
            // Format vor den Anlagen: eine Anlage
            baseUrl: z.string().max(500).optional(),
            clientId: z.string().max(200).optional(),
            plusPrefix: prefix.optional(),
          }),
          payload.data,
          '3CX',
        );
        const sec = (payload.secrets && typeof payload.secrets === 'object' ? payload.secrets : {}) as Record<string, unknown>;
        const list = v.instances ?? (v.baseUrl?.trim() ? [{ name: 'Standard', baseUrl: v.baseUrl, clientId: v.clientId ?? '', plusPrefix: v.plusPrefix ?? '', enabled: true, allUsers: true, users: [], groups: [] }] : []);
        moduleSwitch.set(v.enabled);
        let missing = 0;
        for (const [idx, i] of list.entries()) {
          const oldId = 'id' in i && i.id ? i.id : `legacy-${idx}`;
          // Altes Format: Schlüssel unter „secret“
          const raw = sec[oldId] ?? (!v.instances ? sec.secret : undefined);
          const secret = typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
          let url: string;
          try {
            url = normalizeThreeCxUrl(i.baseUrl);
          } catch {
            ctx.warn(`3CX: Anlage „${i.name || i.baseUrl}“ übersprungen – Adresse ungültig`);
            continue;
          }
          const a = importAssignment(i, (e, o) => ctx.userIdByEmail(e, o), ctx.idMap);
          missing += a.missing;
          const input: InstanceInput = {
            name: i.name,
            baseUrl: url,
            clientId: i.clientId,
            secret,
            plusPrefix: i.plusPrefix,
            enabled: i.enabled,
            allUsers: i.allUsers,
            userIds: a.userIds,
            groupIds: a.groupIds,
          };
          const rows = pbx.rows();
          const match = rows.find((r) => r.id === oldId) ?? rows.find((r) => sameOrigin(r.base_url, url) && r.client_id === i.clientId.trim());
          try {
            if (match) {
              // Gespeicherten Schlüssel nie an eine andere Anlage schicken (update prüft das ebenfalls)
              if (!secret && match.secret_enc && !sameOriginUrl(url, match.base_url)) {
                ctx.warn(`3CX: „${i.name || url}“ – andere Adresse, ohne API-Schlüssel nicht übernommen (Export mit Passphrase)`);
                continue;
              }
              // Systemimport nur durch Super-Admins: Adressen gelten als von ihnen gesetzt
              pbx.update(match.id, input, { isAdmin: true }, null);
            } else if (secret) {
              const free = !pbx.row(oldId) && !oldId.startsWith('legacy-');
              if (free) pbx.create(input, { isAdmin: true }, null, oldId);
              else pbx.create(input, { isAdmin: true }, null);
            } else {
              ctx.warn(`3CX: „${i.name || url}“ ohne API-Schlüssel nicht angelegt (Export mit Passphrase)`);
            }
          } catch (err) {
            ctx.warn(`3CX: „${i.name || url}“ übersprungen – ${(err as Error).message}`);
          }
        }
        if (missing) ctx.warn(`3CX: ${missing} Zuweisung(en) übersprungen – Benutzer bzw. Gruppe hier nicht vorhanden`);
        restartMonitors();
      },
    },
    {
      id: 'threecx.extension',
      label: '3CX: Nebenstellen',
      scope: 'user',
      adminOnly: true,
      // Verweist auf die Anlagen aus dem Systemabschnitt
      afterSystem: true,
      order: 201,
      export({ userId }) {
        const own = lines.forUser(userId);
        if (!own.length) return undefined;
        return {
          data: own.map((l) => {
            const inst = pbx.row(l.instance_id);
            return { instanceId: l.instance_id, url: inst?.base_url ?? null, extension: l.extension, device_id: l.device_id, notify_calls: l.notify_calls };
          }),
        };
      },
      import(payload, ctx) {
        const rows = parseSection(
          z
            .array(
              z.object({
                // Format vor den Anlagen: ohne Anlage → erste Anlage
                instanceId: z.string().max(100).nullish(),
                url: z.string().max(500).nullish(),
                extension: z.string().max(20),
                device_id: z.string().max(500).nullish(),
                notify_calls: z.union([z.number(), z.boolean()]).nullish(),
              }),
            )
            .max(MAX_INSTANCES),
          payload.data,
          '3CX: Nebenstellen',
        );
        const all = pbx.rows();
        for (const r of rows) {
          if (!/^\d{1,10}$/.test(r.extension)) {
            ctx.warn('3CX: Ungültige Nebenstelle übersprungen');
            continue;
          }
          // Gleiche ID (Anlagen behalten beim Import ihre ID, wenn frei), sonst gleiche Adresse; altes Format: erste Anlage
          const inst =
            (r.instanceId ? all.find((i) => i.id === r.instanceId) : undefined) ??
            (r.url ? all.find((i) => sameOrigin(i.base_url, r.url!)) : undefined) ??
            (!r.instanceId && !r.url ? [...all].sort((a, b) => a.created_at.localeCompare(b.created_at))[0] : undefined);
          if (!inst) {
            ctx.warn(`3CX: Nebenstelle ${r.extension} übersprungen – Anlage hier nicht vorhanden`);
            continue;
          }
          lines.set(inst.id, ctx.userId, r.extension);
          getDb()
            .prepare('UPDATE threecx_lines SET device_id = ?, notify_calls = ? WHERE instance_id = ? AND user_id = ?')
            .run(r.device_id ?? null, r.notify_calls === undefined || r.notify_calls === null ? 1 : r.notify_calls ? 1 : 0, inst.id, ctx.userId);
        }
      },
    },
  ];
}
