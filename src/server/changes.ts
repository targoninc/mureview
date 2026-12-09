import type { ChangeCategory, ReviewSetChange, ReviewSetChangeFile } from '../shared/types';
import { loadReadableReviewSetRow } from './access';
import { db } from './db';
import { HttpError } from './http';
import type { Ctx } from './router';

export const CHANGE_CATEGORIES: ChangeCategory[] = [
  'feature',
  'bug',
  'refactor',
  'performance',
  'docs',
  'test',
  'chore',
  'other',
];

export function isChangeCategory(value: unknown): value is ChangeCategory {
  return typeof value === 'string' && (CHANGE_CATEGORIES as string[]).includes(value);
}

export interface ReviewSetChangeImageInput {
  mimeType: string;
  data: Uint8Array;
}

export interface ReviewSetChangeInput {
  category: ChangeCategory;
  title: string;
  description: string;
  files: ReviewSetChangeFile[];
  images: ReviewSetChangeImageInput[];
}

interface ChangeRow {
  id: number;
  category: string;
  title: string;
  description: string;
}

interface ChangeFileRow {
  change_id: number;
  connection_id: number;
  repo: string;
  position: number;
  path: string;
}

/** The change descriptions of a review set, in the order they were written. */
export function listChanges(reviewSetId: number): ReviewSetChange[] {
  const changes = db
    .query<ChangeRow, [number]>(
      'SELECT id, category, title, description FROM review_set_changes WHERE review_set_id = ? ORDER BY position, id',
    )
    .all(reviewSetId);
  if (changes.length === 0) return [];
  const files = db
    .query<ChangeFileRow, [number]>(
      `SELECT f.change_id, f.connection_id, f.repo, f.position, f.path
       FROM review_set_change_files f
       JOIN review_set_changes c ON c.id = f.change_id
       WHERE c.review_set_id = ?
       ORDER BY f.rowid`,
    )
    .all(reviewSetId);
  const byChange = new Map<number, ReviewSetChangeFile[]>();
  for (const file of files) {
    const list = byChange.get(file.change_id) ?? [];
    list.push({ connectionId: file.connection_id, repo: file.repo, position: file.position, path: file.path });
    byChange.set(file.change_id, list);
  }
  const images = db
    .query<{ change_id: number; mime_type: string }, [number]>(
      `SELECT i.change_id, i.mime_type
       FROM review_set_change_images i
       JOIN review_set_changes c ON c.id = i.change_id
       WHERE c.review_set_id = ?
       ORDER BY i.position`,
    )
    .all(reviewSetId);
  const imagesByChange = new Map<number, ReviewSetChange['images']>();
  for (const image of images) {
    const list = imagesByChange.get(image.change_id) ?? [];
    list.push({ mimeType: image.mime_type });
    imagesByChange.set(image.change_id, list);
  }
  return changes.map((change) => ({
    id: change.id,
    category: isChangeCategory(change.category) ? change.category : 'other',
    title: change.title,
    description: change.description,
    files: byChange.get(change.id) ?? [],
    images: imagesByChange.get(change.id) ?? [],
  }));
}

/** Replaces every change description of a review set. */
export function setChanges(reviewSetId: number, changes: ReviewSetChangeInput[]): void {
  const apply = db.transaction(() => {
    db.run('DELETE FROM review_set_changes WHERE review_set_id = ?', [reviewSetId]);
    for (const [position, change] of changes.entries()) {
      const inserted = db.run(
        'INSERT INTO review_set_changes (review_set_id, category, title, description, position) VALUES (?, ?, ?, ?, ?)',
        [reviewSetId, change.category, change.title, change.description, position],
      );
      const id = Number(inserted.lastInsertRowid);
      for (const file of change.files) {
        db.run(
          'INSERT OR IGNORE INTO review_set_change_files (change_id, connection_id, repo, position, path) VALUES (?, ?, ?, ?, ?)',
          [id, file.connectionId, file.repo, file.position, file.path],
        );
      }
      for (const [imagePosition, image] of change.images.entries()) {
        db.run('INSERT INTO review_set_change_images (change_id, position, mime_type, data) VALUES (?, ?, ?, ?)', [
          id,
          imagePosition,
          image.mimeType,
          image.data,
        ]);
      }
    }
  });
  apply();
}

/** Serves one picture attached to a described change, to readers of the set. */
export async function changeImageRoute(ctx: Ctx): Promise<Response> {
  const user = ctx.user!;
  const changeId = Number(ctx.params.id);
  const position = Number(ctx.params.position);
  if (!Number.isInteger(changeId) || changeId <= 0 || !Number.isInteger(position) || position < 0) {
    throw new HttpError(404, 'Image not found');
  }
  const change = db
    .query<{ review_set_id: number }, [number]>('SELECT review_set_id FROM review_set_changes WHERE id = ?')
    .get(changeId);
  if (!change) throw new HttpError(404, 'Image not found');
  await loadReadableReviewSetRow(user.id, change.review_set_id);
  const image = db
    .query<{ mime_type: string; data: Uint8Array }, [number, number]>(
      'SELECT mime_type, data FROM review_set_change_images WHERE change_id = ? AND position = ?',
    )
    .get(changeId, position);
  if (!image) throw new HttpError(404, 'Image not found');
  const body = new Uint8Array(image.data.byteLength);
  body.set(image.data);
  return new Response(body, {
    headers: {
      'Content-Type': image.mime_type,
      'Content-Length': String(body.byteLength),
      'Cache-Control': 'private, max-age=300',
    },
  });
}
