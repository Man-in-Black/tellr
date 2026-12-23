/**
 * CardDAV-Kontakte. Adressbuch-ID = Collection-URL, Kontakt-ID = vCard-URL.
 * Adressbücher werden kurz zwischengespeichert, gesucht wird clientseitig.
 */
import type { DAVAddressBook, DAVClient } from 'tsdav';
import type { AddressBook, AddressSuggestion, Contact, ContactInput, Paged } from '@tellr/shared';
import { AppError, AuthError, NotFoundError } from '../../core/errors.js';
import type { AccountContext } from '../../core/module.js';
import type { ContactsProvider } from '../../core/providers.js';
import { contactMatches } from '../../core/contact-search.js';
import { DavSession, ensureOk, fetchObjectsChunked, mapDavError, objectUrlsOf } from './session.js';
import { buildVCard, newContactUid, parseVCards, vcardToContact, vcardUid, type VProp } from './vcard.js';

const BOOK_TTL = 5 * 60_000;
const CARD_TTL = 60_000;

/** Zwischengespeicherte Adressbücher: geschätzte Größe je Konto und insgesamt */
const MAX_ACCOUNT_BYTES = 64 * 1024 * 1024;
const MAX_TOTAL_BYTES = 256 * 1024 * 1024;
/** Eigenschaften je vCard (üblich sind 10–40) */
const MAX_PROPS = 1000;

interface CachedBook {
  at: number;
  items: CachedCard[];
  size: number;
}
/** Alle zwischengespeicherten Adressbücher, älteste zuerst */
const allBooks = new Map<CachedBook, () => void>();
let totalBytes = 0;

/** Geschätzter Speicherbedarf: Text des Kontakts und feste Kosten je Eigenschaft */
const cardSize = (chars: number, props: VProp[]) => 1000 + chars + props.reduce((n, p) => n + 200 + Object.keys(p.params).length * 150, 0);

interface CachedCard {
  contact: Contact;
  /** nur bei Einzelabruf (zum Ändern) – im Zwischenspeicher zu groß */
  props?: VProp[];
  size: number;
}

export class DavContactsProvider implements ContactsProvider {
  private books: { at: number; list: DAVAddressBook[] } | null = null;
  private cards = new Map<string, CachedBook>();
  private loading = new Map<string, Promise<CachedCard[]>>();

  constructor(
    private ctx: AccountContext,
    private session: DavSession,
  ) {}

  private get accountId() {
    return this.ctx.account.id;
  }

  private async call<T>(fn: (client: DAVClient) => Promise<T>): Promise<T> {
    try {
      return await fn(await this.session.carddav());
    } catch (err) {
      const mapped = mapDavError(err, 'CardDAV-Server');
      if (mapped instanceof AuthError) this.session.reset();
      throw mapped;
    }
  }

  async listAddressBooks(): Promise<AddressBook[]> {
    if (!this.books || Date.now() - this.books.at > BOOK_TTL) {
      const list = await this.call((c) => c.fetchAddressBooks());
      this.books = { at: Date.now(), list };
    }
    return this.books.list.map((b) => ({
      id: b.url,
      accountId: this.accountId,
      name: typeof b.displayName === 'string' && b.displayName.trim() ? b.displayName : 'Kontakte',
      readOnly: false,
    }));
  }

  /** IDs aus Anfragen sind URLs → nur Adressen dieses Kontos zulassen */
  private book(id: string): Promise<string> {
    return this.session.assertCollection('carddav', id);
  }

  private card(bookId: string, url: string): Promise<string> {
    return this.session.assertObject('carddav', bookId, url);
  }

  private toCached(obj: { url: string; etag?: string; data?: unknown }, bookId: string): CachedCard | undefined {
    if (!obj.data) return undefined;
    const props = parseVCards(String(obj.data))[0];
    if (!props || props.length > MAX_PROPS) return undefined;
    return { props, size: cardSize(String(obj.data).length, props), contact: vcardToContact(props, { id: obj.url, accountId: this.accountId, addressBookId: bookId, etag: obj.etag }) };
  }

  /** Nur Adressbücher dieses Kontos – sonst ließe sich der Zwischenspeicher mit beliebigen Adressen füllen */
  private async listed(bookId: string): Promise<void> {
    await this.book(bookId);
    const has = async () => (await this.listAddressBooks()).some((b) => b.id === bookId);
    if (await has()) return;
    this.books = null; // vielleicht gerade erst angelegt
    if (!(await has())) throw new NotFoundError('Adressbuch');
  }

  private forget(bookId: string) {
    const old = this.cards.get(bookId);
    if (!old) return;
    this.cards.delete(bookId);
    if (allBooks.delete(old)) totalBytes -= old.size;
  }

  private store(bookId: string, items: CachedCard[]) {
    this.forget(bookId);
    for (const [entry, drop] of [...allBooks]) if (Date.now() - entry.at > CARD_TTL) drop();
    const entry: CachedBook = { at: Date.now(), items, size: items.reduce((n, c) => n + c.size, 0) };
    if (entry.size > MAX_ACCOUNT_BYTES) return;
    let own = entry.size;
    for (const b of this.cards.values()) own += b.size;
    for (const [id, b] of [...this.cards]) {
      if (own <= MAX_ACCOUNT_BYTES) break;
      own -= b.size;
      this.forget(id);
    }
    this.cards.set(bookId, entry);
    allBooks.set(entry, () => this.forget(bookId));
    totalBytes += entry.size;
    for (const [other, drop] of [...allBooks]) {
      if (totalBytes <= MAX_TOTAL_BYTES) break;
      if (other !== entry) drop();
    }
  }

  private async load(bookId: string, force = false): Promise<CachedCard[]> {
    const cached = this.cards.get(bookId);
    if (!force && cached && Date.now() - cached.at < CARD_TTL) return cached.items;
    let p = this.loading.get(bookId);
    if (!p) {
      // Eintrag synchron (vor dem ersten await) setzen – gleichzeitige Anfragen teilen sich so denselben Ladevorgang.
      // Die Adressprüfung (book) (listed) läuft mit in der Promise; scheitert sie oder das Laden, fällt der Eintrag wieder weg.
      // Erst nur die vCard-URLs (REPORT mit getetag, klein), dann die Inhalte in Teilen: Große Adressbücher
      // überschritten in einer einzigen multiget-Antwort die Größengrenze für DAV-Antworten
      const loading: Promise<CachedCard[]> = this.listed(bookId)
        .then(() =>
          this.call(async (c) => {
            const refs = await c.addressBookQuery({ url: bookId, props: { 'd:getetag': {} }, depth: '1' });
            const urls = objectUrlsOf(refs, bookId);
            return fetchObjectsChunked(urls, (chunk) => c.fetchVCards({ addressBook: { url: bookId }, objectUrls: chunk }), 'Das Adressbuch');
          }),
        )
        .then((objs) => {
          const items: CachedCard[] = [];
          let size = 0;
          for (const o of objs) {
            const c = this.toCached(o, bookId);
            if (!c) continue;
            delete c.props;
            size += c.size;
            if (size > MAX_TOTAL_BYTES) throw new AppError(502, 'dav_too_large', 'Das Adressbuch ist zu groß');
            items.push(c);
          }
          // Sehr große Adressbücher ohne eingebettete Fotos behalten – sonst lüde jede Suche alles neu
          if (size > MAX_ACCOUNT_BYTES) {
            for (const c of items) {
              const photo = c.contact.photoUrl;
              if (!photo?.startsWith('data:')) continue;
              c.size -= photo.length;
              delete c.contact.photoUrl;
            }
          }
          items.sort((a, b) => a.contact.displayName.localeCompare(b.contact.displayName, 'de'));
          this.store(bookId, items);
          return items;
        })
        .finally(() => {
          if (this.loading.get(bookId) === loading) this.loading.delete(bookId);
        });
      p = loading;
      this.loading.set(bookId, p);
    }
    return p;
  }

  async listContacts(addressBookId: string, opts: { search?: string; cursor?: string; limit?: number }): Promise<Paged<Contact>> {
    const all = await this.load(addressBookId);
    const filtered = opts.search ? all.filter((c) => contactMatches(c.contact, opts.search!)) : all;
    const offset = Math.max(0, Number(opts.cursor ?? 0) || 0);
    const limit = Math.max(1, Math.min(opts.limit ?? 200, 1000));
    return {
      items: filtered.slice(offset, offset + limit).map((c) => c.contact),
      nextCursor: offset + limit < filtered.length ? String(offset + limit) : null,
    };
  }

  async getContact(addressBookId: string, contactId: string): Promise<Contact> {
    const found = (await this.load(addressBookId)).find((c) => c.contact.id === contactId);
    if (found) return found.contact;
    const fresh = await this.fetchOne(addressBookId, contactId);
    return fresh.contact;
  }

  private async fetchOne(bookId: string, url: string): Promise<CachedCard> {
    await this.card(bookId, url);
    const objs = await this.call((c) => c.fetchVCards({ addressBook: { url: bookId }, objectUrls: [url] }));
    const cached = objs.map((o) => this.toCached(o, bookId)).find(Boolean);
    if (!cached) throw new NotFoundError('Kontakt');
    return cached;
  }

  async createContact(addressBookId: string, input: ContactInput): Promise<Contact> {
    await this.book(addressBookId);
    const uid = newContactUid();
    const vcf = buildVCard(input, { uid });
    const filename = `${uid}.vcf`;
    await this.call(async (c) =>
      ensureOk(await c.createVCard({ addressBook: { url: addressBookId }, vCardString: vcf, filename }), 'Kontakt anlegen'),
    );
    this.forget(addressBookId);
    const url = new URL(filename, addressBookId.endsWith('/') ? addressBookId : `${addressBookId}/`).href;
    try {
      return (await this.fetchOne(addressBookId, url)).contact;
    } catch {
      return vcardToContact(parseVCards(vcf)[0]!, { id: url, accountId: this.accountId, addressBookId });
    }
  }

  async updateContact(addressBookId: string, contactId: string, input: ContactInput): Promise<Contact> {
    const current = await this.fetchOne(addressBookId, contactId);
    const vcf = buildVCard(input, { uid: vcardUid(current.props ?? []) ?? newContactUid(), existing: current.props });
    await this.call(async (c) =>
      ensureOk(await c.updateVCard({ vCard: { url: contactId, etag: current.contact.etag, data: vcf } }), 'Kontakt ändern'),
    );
    this.forget(addressBookId);
    try {
      return (await this.fetchOne(addressBookId, contactId)).contact;
    } catch {
      return vcardToContact(parseVCards(vcf)[0]!, { id: contactId, accountId: this.accountId, addressBookId });
    }
  }

  async deleteContact(addressBookId: string, contactId: string): Promise<void> {
    await this.card(addressBookId, contactId);
    await this.call(async (c) => ensureOk(await c.deleteVCard({ vCard: { url: contactId } }), 'Kontakt löschen'));
    this.forget(addressBookId);
  }

  /** Schnelle Vorschläge aus allen Adressbüchern (nutzt den Cache) */
  async suggest(query: string, limit: number): Promise<AddressSuggestion[]> {
    const books = await this.listAddressBooks();
    const out: AddressSuggestion[] = [];
    for (const b of books) {
      for (const c of await this.load(b.id)) {
        if (!contactMatches(c.contact, query)) continue;
        for (const e of c.contact.emails) {
          out.push({ address: e.address, name: c.contact.displayName, source: 'contact', accountId: this.accountId });
          if (out.length >= limit) return out;
        }
      }
    }
    return out;
  }

  async dispose(): Promise<void> {
    for (const id of [...this.cards.keys()]) this.forget(id);
    this.books = null;
  }
}
