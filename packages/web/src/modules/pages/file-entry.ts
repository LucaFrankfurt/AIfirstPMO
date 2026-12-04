/**
 * A file as an entry of the wiki: a page of its own, titled by the file, the
 * file on it and shown in it — so it has a place, a path, labels, `[[links]]`,
 * the trash and the search, everything a page has, without a kind of row that
 * would have to learn each of them again.
 *
 * Until now a file could only hang on something: a price list was "the PDF on
 * the Prices page", and found by remembering which page. Put into a space or a
 * section here, it is an entry beside the pages, and the library lists it.
 * A page holds it rather than a new format because every rule a page already
 * has — who may see it, what a share link shows, what the support model may
 * read — is then the file's too, and none of them is written a second time.
 *
 * A short text file's words go into the page as well, so the search finds them
 * and a support model given the page reads them. A PDF's do not: reading one
 * needs a library the server does not have, and adding one is a decision.
 */
import { readableText } from '@kolibri/shared';
import { api } from '../../kernel/sync/api';
import { createPage, update } from '../../kernel/sync/mutations';
import { flush } from '../../kernel/sync/sync';
import { downscale } from '../../kernel/files/uploads';
import { uploadLink } from '../../kernel/files/link';

/** One page per file under `parentId`, each holding its file; the new pages' ids, in the order given. */
export async function addFileEntries(files: File[], parentId: string | null, actorId: string, workspaceId: string): Promise<string[]> {
  const made: string[] = [];
  for (const file of files) {
    const image = file.type.startsWith('image/');
    const id = createPage({ title: file.name, parent_id: parentId, icon: image ? '🖼️' : '📎' }, actorId);
    // The page has to be on the server before a file can hang on it.
    await flush();
    const stored = await api.upload(workspaceId, image ? await downscale(file) : file, file.name, uploadLink({ kind: 'page', id }));
    const embed = image ? `![${file.name}](${stored.url})` : `[📎 ${file.name}](${stored.url})`;
    const text = await readableText(file);
    update('page', id, { content: text ? `${embed}\n\n${text}` : embed });
    made.push(id);
  }
  return made;
}
